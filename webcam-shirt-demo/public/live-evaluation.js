import { MATCH_HOLD_MS } from './match-continuity.mjs';

export const LIVE_READY_MS = 3000;
const leaveTransitionMs = 1250;
const drainMs = 1500;
export const LIVE_PHASES = [
  { id: 'front', label: '정면', cue: '카메라를 정면으로 보세요.', duration: 5000 },
  { id: 'turn', label: '회전', cue: '몸을 살짝 돌린 뒤 그 자세를 유지하세요.', duration: 4000 },
  { id: 'return', label: '정면 복귀', cue: '다시 정면을 보세요.', duration: 4000 },
  { id: 'leave', label: '퇴장', cue: '카메라 밖으로 한 걸음 나가세요.', duration: 4000 },
];

const repeatCount = 3;
const repeatPhases = [
  { id: 'front', label: '정면', cue: '정면 · 가슴 프린트가 보이게 서세요.', duration: 4000 },
  { id: 'short_turn', label: '짧은 회전', cue: '짧은 회전 · 몸을 살짝 돌리세요.', duration: 1000 },
  { id: 'return_short', label: '짧은 회전 후 복귀', cue: '정면 복귀 · 다시 정면을 보세요.', duration: 2500 },
  { id: 'long_turn', label: '긴 회전', cue: '긴 회전 · 같은 방향으로 돌리고 유지하세요.', duration: 3500 },
  { id: 'return_long', label: '긴 회전 후 복귀', cue: '정면 복귀 · 다시 정면을 보세요.', duration: 2500 },
  { id: 'leave', label: '퇴장', cue: '퇴장 · 화면 밖으로 완전히 나가세요.', duration: 3000 },
  { id: 'reentry', label: '재진입', cue: '재진입 · 화면 가운데로 돌아와 정면을 보세요.', duration: 4500 },
];

const protocols = {
  standard: { count: 1, phases: LIVE_PHASES },
  repeat: { count: repeatCount, phases: repeatPhases },
  expiry: {
    count: 2,
    phases: [
      { id: 'front', label: '정면', cue: '정면 · 가슴 프린트가 보이게 서세요.', duration: 6000 },
      { id: 'expiry_turn', label: '만료 확인', cue: '발은 그대로 · 상체만 천천히 돌리세요.', duration: 9000 },
      { id: 'return', label: '정면 복귀', cue: '정면 복귀 · 다시 정면을 보세요.', duration: 4000 },
    ],
  },
};

function buildTimeline({ count, phases }) {
  let from = 0;
  return Array.from({ length: count }, (_, index) => phases.map((phase) => {
    const current = { ...phase, cycle: index + 1, from, to: from + phase.duration };
    from = current.to;
    return current;
  })).flat();
}

function summarize(samples) {
  const totals = { assessed: 0, baselineCorrect: 0, displayedCorrect: 0, baselineFalse: 0, displayedFalse: 0,
    baselineCorrectMs: 0, displayedCorrectMs: 0, baselineFalseMs: 0, displayedFalseMs: 0 };
  for (const [index, sample] of samples.entries()) {
    if (sample.expected_id === undefined) continue;
    totals.assessed++;
    const next = samples[index + 1];
    const interval = next?.expected_id === undefined ? 0 : Math.max(0, next.presented_ms - sample.presented_ms);
    const displayedInterval = sample.display_limit_ms == null ? interval : Math.min(interval, sample.display_limit_ms);
    if (sample.baseline_id === sample.expected_id) {
      totals.baselineCorrect++;
      totals.baselineCorrectMs += interval;
    } else if (sample.baseline_id) {
      totals.baselineFalse++;
      totals.baselineFalseMs += interval;
    }
    if (sample.displayed_id === sample.expected_id) {
      totals.displayedCorrect++;
      totals.displayedCorrectMs += displayedInterval;
    } else if (sample.displayed_id) {
      totals.displayedFalse++;
      totals.displayedFalseMs += displayedInterval;
      if (sample.expected_id === null) totals.displayedCorrectMs += interval - displayedInterval;
    }
  }
  return totals;
}

function timeAndCount(count, milliseconds) {
  return `${count}회 (${(milliseconds / 1000).toFixed(1)}초)`;
}

function exportSamples(samples, prefix = 'shirt-live') {
  const columns = Object.keys(samples[0]);
  const lines = samples.map((sample) => columns.map((column) => sample[column] ?? '').join('\t'));
  const blob = new Blob([columns.join('\t'), '\n', lines.join('\n'), '\n'], { type: 'text/tab-separated-values;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${prefix}-${new Date().toISOString().replaceAll(':', '-')}.tsv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const searchPhases = buildTimeline({ count: 1, phases: [
  { id: 'front', cue: '정면 · 상체를 화면 가운데에 두세요.', duration: 4000 },
  { id: 'turn', cue: '회전 · 어깨만 살짝 돌리세요.', duration: 1000 },
  { id: 'return', cue: '정면 복귀 · 다시 카메라를 보세요.', duration: 3000 },
] });
const searchDuration = searchPhases.at(-1).to;

export function createSearchRehearsal() {
  const controls = document.getElementById('search-rehearsal');
  const startButton = document.getElementById('search-rehearsal-start');
  const stopButton = document.getElementById('search-rehearsal-stop');
  const downloadButton = document.getElementById('search-rehearsal-download');
  const overlay = document.getElementById('search-rehearsal-overlay');
  const cue = document.getElementById('search-rehearsal-cue');
  const countdown = document.getElementById('search-rehearsal-countdown');
  const status = document.getElementById('search-rehearsal-status');
  const samples = [];
  let context = { enabled: true, searchId: '', streamId: null };
  let runNumber = 0;
  let active;

  function updateControls() {
    controls.hidden = !context.enabled;
    startButton.disabled = !context.streamId || Boolean(active);
    stopButton.disabled = !active;
    stopButton.hidden = !active;
    downloadButton.disabled = !samples.length;
  }

  function stop() {
    if (!active) return;
    window.clearInterval(active.timer);
    const total = samples.length - active.firstSample;
    status.textContent = total ? `${active.number}회차 · ${total}프레임 기록` : '기록된 프레임이 없습니다.';
    active = undefined;
    overlay.hidden = true;
    updateControls();
  }

  function setContext(enabled, searchId, streamId) {
    context = { enabled, searchId, streamId };
    if (active && (!enabled || searchId !== active.searchId || streamId !== active.streamId)) stop();
    updateControls();
  }

  function updateCue() {
    const elapsed = performance.now() - active.startedAt;
    if (elapsed >= searchDuration + drainMs) {
      stop();
      return;
    }
    const phase = searchPhases.find(({ to }) => elapsed < to);
    overlay.dataset.phase = phase?.id ?? 'finish';
    const message = phase?.cue ?? '기록을 마무리하고 있습니다.';
    if (cue.textContent !== message) cue.textContent = message;
    const label = phase ? `${Math.ceil((phase.to - elapsed) / 1000)}초` : '';
    if (countdown.textContent !== label) countdown.textContent = label;
  }

  startButton.addEventListener('click', () => {
    if (!context.enabled || !context.streamId || active) return;
    active = { ...context, number: ++runNumber, startedAt: performance.now(), firstSample: samples.length };
    status.textContent = '';
    overlay.hidden = false;
    updateCue();
    active.timer = window.setInterval(updateCue, 100);
    updateControls();
  });
  stopButton.addEventListener('click', stop);
  downloadButton.addEventListener('click', () => exportSamples(samples, 'shirt-search'));

  function record({ result, shown, capturedAt, presentedAt, remaining }) {
    if (!active) return;
    const elapsed = capturedAt - active.startedAt;
    if (elapsed < 0 || elapsed >= searchDuration) return;
    const phase = searchPhases.find(({ to }) => elapsed < to);
    const top = result.ranked?.[0];
    const awaitingVotes = result.status === 'candidate' && result.candidate && shown.reason === result.productDecision?.evidence;
    const holdReason = awaitingVotes ? 'awaiting_votes' : shown.reason;
    samples.push({
      run: active.number,
      phase: phase.id,
      elapsed_ms: Math.round(elapsed),
      phase_ms: Math.round(elapsed - phase.from),
      presented_ms: Math.round(presentedAt - active.startedAt),
      search_id: active.searchId,
      stream_id: active.streamId,
      person_track_id: result.personTrackId || null,
      shirt_track_id: result.trackId || null,
      shirt_visible: result.shirt ? 1 : 0,
      frame_status: result.status,
      top_id: top?.garment,
      top_orb: top?.detailMatches,
      top_score: top?.score,
      top_color: top?.color,
      orb_reason: result.productDecision?.evidence,
      displayed_id: shown.id,
      display_mode: shown.mode,
      display_reason: shown.reason,
      hold_reason: shown.id ? null : holdReason,
      direct_match_age_ms: shown.ageMs == null ? null : Math.round(shown.ageMs),
      hold_elapsed_ms: shown.mode === 'tracked' ? Math.round(MATCH_HOLD_MS - remaining) : null,
      display_remaining_ms: shown.id && remaining > 0 ? Math.round(remaining) : null,
      continuity_color: shown.colorSimilarity,
    });
    downloadButton.disabled = false;
  }

  updateControls();
  return { setContext, record, stop };
}

export function createLiveEvaluation({ onStart, onExclusionChange } = {}) {
  const panel = document.getElementById('live-evaluation');
  const garment = document.getElementById('live-garment');
  const exclusion = document.getElementById('live-exclusion');
  const startButton = document.getElementById('live-start');
  const repeatButton = document.getElementById('live-repeat');
  const expiryButton = document.getElementById('live-expiry');
  const stopButton = document.getElementById('live-stop');
  const downloadButton = document.getElementById('live-download');
  const cue = document.getElementById('live-cue');
  const countdown = document.getElementById('live-countdown');
  const results = document.getElementById('live-results');
  const rows = document.getElementById('live-results-rows');
  const samples = [];
  let active;
  let runNumber = 0;
  let enabled = false;
  let playing = false;
  let pendingScope = false;
  let candidateIds = new Set();
  let excludedId = '';

  function tell(message, seconds = '') {
    if (cue.textContent !== message) cue.textContent = message;
    const label = seconds === '' ? '' : `${seconds}초`;
    if (countdown.textContent !== label) countdown.textContent = label;
  }

  function available() {
    const included = candidateIds.has(garment.value);
    return candidateIds.size > 0 && included !== (garment.value === excludedId);
  }

  function updateControls() {
    panel.hidden = !enabled;
    panel.dataset.guided = String(Boolean(active && active.protocol !== 'standard'));
    garment.disabled = Boolean(active) || pendingScope;
    exclusion.disabled = Boolean(active) || pendingScope || !onExclusionChange;
    startButton.disabled = !enabled || !playing || Boolean(active) || pendingScope || !available();
    repeatButton.disabled = startButton.disabled || !candidateIds.has(garment.value);
    expiryButton.disabled = repeatButton.disabled;
    stopButton.disabled = !active;
    downloadButton.disabled = !samples.length;
  }

  function readyCue() {
    if (active || pendingScope) return;
    if (!playing) tell('카메라를 켜거나 영상을 여세요.');
    else if (!available()) tell('입은 옷의 비교 사진을 불러올 수 없습니다.');
    else if (garment.value === excludedId) tell('입은 옷을 후보에서 뺀 상태로 측정합니다.');
    else tell('정면·회전·복귀·퇴장 순서로 측정합니다.');
  }

  function stop() {
    if (!active) return;
    const trial = active;
    active = undefined;
    clearInterval(trial.timer);
    if (!trial.samples.length) {
      tell('측정된 프레임이 없습니다.');
      updateControls();
      return;
    }
    for (const phase of trial.timeline) {
      const phaseSamples = trial.samples.filter((sample) => sample.phase === phase.id && sample.cycle === phase.cycle);
      if (!phaseSamples.length) continue;
      const totals = summarize(phaseSamples);
      const row = rows.insertRow();
      for (const value of [trial.number, trial.garmentLabel + (trial.expectedId ? '' : ' · 후보 제외'),
        trial.protocol !== 'standard' ? `${phase.cycle}세트 · ${phase.label}` : phase.label,
        totals.assessed, timeAndCount(totals.baselineCorrect, totals.baselineCorrectMs),
        timeAndCount(totals.displayedCorrect, totals.displayedCorrectMs),
        `${timeAndCount(totals.baselineFalse, totals.baselineFalseMs)} / ${timeAndCount(totals.displayedFalse, totals.displayedFalseMs)}`]) {
        row.insertCell().textContent = value;
      }
    }
    const first = trial.expectedId && trial.samples.find((sample) =>
      sample.expected_id === trial.expectedId && sample.displayed_id === trial.expectedId && sample.display_mode === 'verified');
    if (trial.expectedId) {
      const item = document.createElement('li');
      item.textContent = first
        ? `${trial.number}회차 ${trial.garmentLabel} · 첫 DB 확인 ${(first.elapsed_ms / 1000).toFixed(2)}초 (${trial.timeline.find(({ id }) => id === first.phase).label})`
        : `${trial.number}회차 ${trial.garmentLabel} · 첫 DB 확인 없음`;
      document.getElementById('live-first-confirmation').append(item);
    }
    results.hidden = false;
    results.open = true;
    tell(`${trial.number}회차 · ${trial.samples.length}프레임 저장 가능`);
    updateControls();
  }

  function setEnabled(nextEnabled, nextPlaying, ids, currentExclusion) {
    const changed = enabled !== nextEnabled || playing !== nextPlaying;
    const nextIds = ids ? new Set(ids) : candidateIds;
    const scopeChanged = candidateIds.size !== nextIds.size || [...candidateIds].some((id) => !nextIds.has(id))
      || (typeof currentExclusion === 'string' && currentExclusion !== excludedId);
    enabled = nextEnabled;
    playing = nextPlaying;
    candidateIds = nextIds;
    if (typeof currentExclusion === 'string') {
      excludedId = currentExclusion;
      exclusion.value = currentExclusion;
    }
    if (!enabled || !playing || scopeChanged) stop();
    if (changed || scopeChanged) readyCue();
    updateControls();
  }

  function updateCue(trial) {
    const elapsed = performance.now() - trial.startedAt;
    if (elapsed < 0) {
      tell('준비 · 상의가 화면에 들어오게 서세요.', Math.ceil(-elapsed / 1000));
    } else if (elapsed < trial.duration) {
      if (!trial.measuring) {
        trial.measuring = true;
        onStart?.();
      }
      const phase = trial.timeline.find(({ to }) => elapsed < to);
      const count = protocols[trial.protocol].count;
      let instruction = phase.cue;
      if (phase.id === 'expiry_turn') {
        if (trial.expiredTurns.has(phase.cycle)) instruction = '만료 확인 · 자세를 유지하세요.';
        else if (trial.trackedTurns.has(phase.cycle)) instruction = '유지 시작 확인 · 이 자세를 고정하세요.';
      }
      const message = count > 1 ? `${phase.cycle}/${count} · ${instruction}` : instruction;
      tell(message, Math.ceil((phase.to - elapsed) / 1000));
    } else if (elapsed < trial.duration + drainMs) {
      tell('마지막 프레임을 기록하는 중입니다.');
    } else {
      stop();
    }
  }

  function start(id = garment.value, protocol = 'standard') {
    if (!enabled || !playing || active || pendingScope || (id !== excludedId && !candidateIds.has(id))) return false;
    garment.value = id;
    if (!available()) return false;
    onStart?.();
    const timeline = buildTimeline(protocols[protocol]);
    const trial = {
      number: ++runNumber,
      garment: garment.value,
      garmentLabel: garment.selectedOptions[0].textContent,
      expectedId: garment.value === excludedId ? null : garment.value,
      excludedId,
      candidateIds: [...candidateIds].join(','),
      protocol,
      timeline,
      duration: timeline.at(-1).to,
      observedExit: new Set(),
      trackedTurns: new Set(),
      expiredTurns: new Set(),
      startedAt: performance.now() + LIVE_READY_MS,
      samples: [],
    };
    active = trial;
    trial.timer = setInterval(() => updateCue(trial), 100);
    updateCue(trial);
    updateControls();
    return true;
  }

  startButton.addEventListener('click', () => start());
  repeatButton.addEventListener('click', () => start(garment.value, 'repeat'));
  expiryButton.addEventListener('click', () => start(garment.value, 'expiry'));
  stopButton.addEventListener('click', stop);
  downloadButton.addEventListener('click', () => exportSamples(samples));
  garment.addEventListener('change', () => {
    readyCue();
    updateControls();
  });
  exclusion.addEventListener('change', async () => {
    const previous = excludedId;
    const selected = exclusion.value;
    pendingScope = true;
    tell('비교 후보를 변경하고 있습니다.');
    updateControls();
    try {
      await onExclusionChange?.(selected);
      excludedId = selected;
      pendingScope = false;
      readyCue();
    } catch {
      excludedId = previous;
      exclusion.value = previous;
      pendingScope = false;
      tell('비교 후보를 변경하지 못했습니다. 다시 시도해 주세요.');
    }
    updateControls();
  });

  function record({ result, baselineId, displayedId, mode, reason, capturedAt, presentedAt = capturedAt, expiresInMs, continuity }) {
    if (!active?.measuring || !Number.isFinite(capturedAt)) return;
    const elapsed = capturedAt - active.startedAt;
    if (elapsed < 0 || elapsed >= active.duration) return;
    const phase = active.timeline.find(({ to }) => elapsed < to);
    if (phase.id === 'expiry_turn') {
      if (mode === 'tracked') active.trackedTurns.add(phase.cycle);
      if (reason === 'expired' && continuity?.ageMs >= MATCH_HOLD_MS) active.expiredTurns.add(phase.cycle);
    }
    let expectedId = active.expectedId;
    if (phase.id === 'leave') {
      if (active.protocol === 'repeat') {
        if (!result.personTrackId && !result.shirt && result.status === 'no_shirt') active.observedExit.add(phase.cycle);
        expectedId = active.observedExit.has(phase.cycle) ? null : undefined;
      } else {
        expectedId = elapsed - phase.from < leaveTransitionMs ? undefined : null;
      }
    }
    const top = result.ranked?.[0];
    const target = result.ranked?.find(({ garment }) => garment === active.garment);
    const sample = {
      run: active.number,
      protocol: active.protocol,
      cycle: phase.cycle,
      phase: phase.id,
      elapsed_ms: Math.round(elapsed),
      phase_ms: Math.round(elapsed - phase.from),
      presented_ms: Math.round(presentedAt - active.startedAt),
      worn_id: active.garment,
      excluded_id: active.excludedId,
      candidates: active.candidateIds,
      assessed: expectedId === undefined ? 0 : 1,
      expected_id: expectedId,
      person_track_id: result.personTrackId,
      shirt_track_id: result.trackId,
      shirt_visible: result.shirt ? 1 : 0,
      frame_status: result.status,
      orb_candidate: result.candidate?.garment,
      orb_photo: result.candidate?.photo,
      orb_reason: result.productDecision?.evidence,
      top_id: top?.garment,
      top_orb: top?.detailMatches,
      top_inliers: top?.consistent,
      top_score: top?.score,
      top_color: top?.color,
      worn_orb: target?.detailMatches,
      worn_inliers: target?.consistent,
      worn_score: target?.score,
      worn_color: target?.color,
      margin: result.productDecision?.margin,
      ranked_json: result.ranked && JSON.stringify(result.ranked),
      baseline_id: baselineId || null,
      displayed_id: displayedId || null,
      display_mode: mode,
      display_reason: reason,
      age_ms: continuity?.ageMs == null ? null : Math.round(continuity.ageMs),
      display_limit_ms: displayedId && (mode === 'tracked' || mode === 'verified')
        ? Math.max(0, Math.round(expiresInMs ?? MATCH_HOLD_MS - (continuity?.ageMs ?? 0))) : null,
      continuity_color: continuity?.colorSimilarity,
      detection_ms: result.timing?.detection_ms,
      matching_ms: result.timing?.matching_ms,
    };
    active.samples.push(sample);
    samples.push(sample);
    if (downloadButton.disabled) downloadButton.disabled = false;
  }

  return { setEnabled, record, start, stop };
}
