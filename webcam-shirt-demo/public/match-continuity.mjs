const voteWindow = 4;
const requiredVotes = 3;
const colorBins = 16;
const channelWeights = [0.40, 0.30, 0.30];
export const MATCH_HOLD_MS = 1500;
export const MATCH_COLOR_SIMILARITY = 0.70;

function normalizeColor(values) {
  if (!Array.isArray(values) || values.length !== channelWeights.length * colorBins ||
      values.some((value) => !Number.isFinite(value) || value < 0)) return null;

  const normalized = [];
  for (let start = 0; start < values.length; start += colorBins) {
    const channel = values.slice(start, start + colorBins);
    const total = channel.reduce((sum, value) => sum + value, 0);
    if (!Number.isFinite(total) || total <= 0) return null;
    normalized.push(channel.map((value) => value / total));
  }
  return normalized;
}

function compareColor(current, reference) {
  let distance = 0;
  for (const [channel, weight] of channelWeights.entries()) {
    let cumulative = 0;
    for (let bin = 0; bin < colorBins - 1; bin += 1) {
      cumulative += current[channel][bin] - reference[channel][bin];
      distance += weight * Math.abs(cumulative) / (colorBins - 1);
    }
  }
  return Math.max(0, 1 - 5 * distance);
}

function match(mode, reason, candidate = null, ageMs = null, colorSimilarity = null) {
  return { mode, id: candidate?.id ?? null, photo: candidate?.photo ?? null, reason, ageMs, colorSimilarity };
}

export function createMatchContinuity({ holdMs = MATCH_HOLD_MS, minimumColorSimilarity = MATCH_COLOR_SIMILARITY } = {}) {
  let scope;
  let track;
  let votes;
  let strongVotes;
  let anchor;
  let lastFrameMs;

  function clearTrack() {
    track = null;
    votes = [];
    strongVotes = [];
    anchor = null;
  }

  function reset() {
    scope = null;
    lastFrameMs = null;
    clearTrack();
  }
  reset();

  function update({ result, nowMs, scopeId, sessionId, candidate = null }) {
    if (!scope || scope.id !== scopeId || scope.session !== sessionId) {
      reset();
      scope = { id: scopeId, session: sessionId };
    }
    if (!Number.isFinite(nowMs) || (lastFrameMs !== null && nowMs <= lastFrameMs)) {
      const stale = match('missed', 'stale_frame');
      return { baseline: stale, decision: stale };
    }
    if (lastFrameMs !== null && nowMs - lastFrameMs > holdMs) strongVotes = [];
    lastFrameMs = nowMs;

    if (!result.shirt || !result.trackId || result.status === 'multiple_people') {
      clearTrack();
      const missed = match('missed', result.status === 'hold' ? 'missing_shirt' : result.status);
      return { baseline: missed, decision: missed };
    }
    const nextTrack = `${result.personTrackId}:${result.trackId}`;
    const trackChanged = track !== null && track !== nextTrack;
    if (track !== nextTrack) {
      clearTrack();
      track = nextTrack;
    }

    const current = result.status === 'candidate' ? candidate : null;
    votes = [...votes, current?.id ?? null].slice(-voteWindow);
    const baselineMatched = current && votes.filter((id) => id === current.id).length >= requiredVotes;
    const rawReason = result.productDecision?.evidence || (current ? 'awaiting_votes' : result.status);
    const baseline = baselineMatched
      ? match(current.strong ? 'verified' : 'appearance', current.strong ? 'catalog_orb' : 'appearance', current)
      : match('hold', rawReason);
    if (!result.personTrackId) {
      anchor = null;
      strongVotes = [];
      return { baseline, decision: match('hold', 'missing_person_track') };
    }

    const color = normalizeColor(result.continuityColor);
    const strong = current?.strong === true;
    const contradiction = Boolean(anchor && strong && current.id !== anchor.id);
    if (contradiction) {
      anchor = null;
      strongVotes = [];
    }
    strongVotes = [...strongVotes, strong ? { id: current.id, color } : null].slice(-voteWindow);
    const supporting = strong ? strongVotes.filter((vote) => vote?.id === current.id) : [];

    const ageMs = anchor ? nowMs - anchor.confirmedMs : null;
    const expired = anchor && ageMs >= holdMs;
    if (expired) anchor = null;

    if (strong && (supporting.length >= requiredVotes || anchor?.id === current.id)) {
      const referenceColors = anchor?.colors ?? supporting.flatMap((vote) => vote.color ? [vote.color] : []);
      // Poor frames never enter the reference set. A directly confirmed frame can supply a missing color.
      if (!referenceColors.length && color) referenceColors.push(color);
      anchor = { id: current.id, photo: current.photo, confirmedMs: nowMs, colors: referenceColors };
      return { baseline, decision: match('verified', 'catalog_orb', current, 0) };
    }

    if (contradiction) return { baseline, decision: match('hold', 'different_candidate') };
    // A directly accepted, different appearance candidate cannot extend the previous label.
    if (anchor && current && current.id !== anchor.id) {
      anchor = null;
      strongVotes = [];
      return { baseline, decision: match('hold', 'different_candidate') };
    }

    if (anchor) {
      const similarity = color && anchor.colors.length
        ? Math.max(...anchor.colors.map((reference) => compareColor(color, reference))) : null;
      if (similarity !== null && similarity >= minimumColorSimilarity) {
        return { baseline, decision: match('tracked', 'same_track_color', anchor, ageMs, similarity) };
      }
      anchor = null;
      strongVotes = [];
      return { baseline, decision: match('hold', similarity === null ? 'missing_color' : 'changed_color', null, ageMs, similarity) };
    }

    if (baselineMatched) return { baseline, decision: baseline };
    const reason = expired ? 'expired' : trackChanged ? 'changed_track' : rawReason;
    return { baseline, decision: match('hold', reason, null, ageMs) };
  }

  return { reset, update };
}
