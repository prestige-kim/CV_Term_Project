import { createMatchContinuity, MATCH_HOLD_MS } from './match-continuity.mjs';
import { createLiveEvaluation, createSearchRehearsal } from './live-evaluation.js';
import { createYaleCapture } from './yale-capture.js';

const byId = (id) => document.getElementById(id);
const video = byId('video');
const overlay = byId('overlay');
const viewport = byId('viewport');
const cameraButton = byId('camera');
const stopButton = byId('stop');
const sampleSelect = byId('sample');
const videoFile = byId('video-file');
const sourceStatus = byId('source-status');
const emptyVideo = byId('empty-video');
const matchMessage = byId('match-message');
const matchHeading = byId('match-heading');
const productEvidence = byId('product-evidence');
const productEvidenceName = byId('product-evidence-name');
const productEvidenceScore = byId('product-evidence-score');
const productEvidenceReason = byId('product-evidence-reason');
const matchName = byId('match-name');
const matchImage = byId('match-image');
const matchCaption = byId('match-caption');
const matchMeta = byId('match-meta');
const matchLinks = byId('match-links');
const modeControls = byId('match-mode');
const productModeButton = byId('use-product-search');
const demoModeButton = byId('use-demo-reference');
const liveModeButton = byId('use-live-reference');
const productPanel = byId('product-panel');
const productResultsPanel = byId('product-results-panel');
const posePanel = byId('pose-check');
const poseEvidence = byId('pose-evidence');
const poses = Object.entries({ front: '정면', turned: '회전' }).map(([pose, label]) => ({
  label, button: byId('check-' + pose), output: byId(pose + '-result'),
  details: byId(pose + '-details'), rows: byId(pose + '-frames') }));
const poseWarmupFrames = 4;
const poseMeasuredFrames = 8;
const cropped = byId('crop');
const capture = document.createElement('canvas');
const catalog = new Map();
const searchPrompt = '검색 대기';
const continuity = createMatchContinuity();
const liveEvaluation = createLiveEvaluation({ onStart: resetMatch, onExclusionChange: setLiveExclusion });
const searchRehearsal = createSearchRehearsal();
const yaleId = 'yale-2517087-navy';
const yaleCapture = createYaleCapture({ captureReference: captureYaleReference, playRecording: playYaleRecording,
  getCameraStream: () => session?.playing && session.stream?.active ? session.stream : null });

let session;
let matchRevision = 0;
let matchExpiry;
let lastAnalysis = null;
let matchScope = { id: '', candidates: new Map(), message: searchPrompt, demo: false };
let demoReference;
let liveReference;
let activePose;

function node(tag, content) {
  const element = document.createElement(tag);
  if (content) element.textContent = content;
  return element;
}

function link(label, href) {
  const anchor = node('a', label);
  anchor.href = href;
  anchor.target = '_blank';
  anchor.rel = 'noreferrer noopener';
  return anchor;
}

async function api(url, init) {
  const response = await fetch(url, init);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || '요청에 실패했습니다.');
  return body;
}

function showMessage(message, kind = 'waiting') {
  if (matchMessage.textContent !== message) matchMessage.textContent = message;
  matchMessage.dataset.kind = kind;
  const matched = kind === 'matched' || kind === 'tracked';
  const showReference = matched || matchScope.legacy;
  matchHeading.hidden = !showReference;
  matchImage.hidden = !showReference;
  matchLinks.hidden = !showReference;
}

function showMatchPrompt() {
  const message = matchScope.message || (session?.playing ? '분석 중' : matchScope.registered ? '등록 상의 비교 · 영상 대기' : '영상 대기');
  showMessage(message, matchScope.candidates.size ? 'waiting' : 'empty');
}

function renderReference(entry, photo = entry) {
  if (matchImage.getAttribute('src') === photo.image) return;
  matchImage.src = photo.image;
  matchImage.alt = entry.name + ' 비교 사진';
  matchName.textContent = matchScope.legacy ? 'TETRALAND' : entry.name;
  matchCaption.textContent = matchScope.registered ? '등록 기준 사진'
    : photo.local ? '직접 촬영한 기준 사진' : matchScope.demo ? '시연 기준 사진' : '상품 사진';
  const metadata = [matchScope.demo ? entry.productId : entry.itemNumber, entry.color].filter(Boolean);
  matchMeta.hidden = !metadata.length;
  matchMeta.textContent = metadata.join(' · ');
  matchLinks.replaceChildren();
  if (photo.source) matchLinks.append(link('상품 상세', photo.source));
  if (photo.imageSource) matchLinks.append(link('사진 출처', photo.imageSource));
  if (entry.wornSource) matchLinks.append(link('착용 기준 사진 출처', entry.wornSource));
}

function resetMatch() {
  matchRevision++;
  window.clearTimeout(matchExpiry);
  continuity.reset();
  lastAnalysis = null;
  productEvidence.hidden = true;
  cropped.width = 0;
  cropped.hidden = true;
  if (matchScope.legacy) {
    renderReference(matchScope.candidates.values().next().value);
  } else {
    matchImage.removeAttribute('src');
    matchImage.alt = '';
    matchName.textContent = '';
    matchCaption.textContent = '상품 사진';
    matchMeta.hidden = true;
    matchLinks.replaceChildren();
  }
  drawOverlay();
  showMatchPrompt();
}

function setMatchScope(report, message = searchPrompt) {
  const id = report?.searchId || '';
  const demo = report?.demo === true;
  const live = report?.live === true;
  const registered = report?.registered === true;
  const legacy = demo && !live && !registered;
  const candidates = new Map((id ? report.candidates : [])
    .filter((candidate) => candidate.matchable !== false)
    .map((candidate) => [candidate.id, candidate]));
  if (session && (id !== matchScope.id || demo !== matchScope.demo)) session.id = crypto.randomUUID();
  if (candidates.size) {
    message = '';
  } else if (report) {
    message = report.candidates.length ? '비교 가능한 사진 없음' : '검색 후보 없음';
  }
  matchScope = { id, candidates, message, demo, live, registered, legacy, excludedId: report?.excludedId || '' };
  modeControls.hidden = !(demoReference || liveReference || registered);
  productModeButton.setAttribute('aria-pressed', String(!demo));
  demoModeButton.setAttribute('aria-pressed', String(legacy));
  liveModeButton.setAttribute('aria-pressed', String(live));
  productPanel.hidden = demo;
  updateSearchResultsVisibility();
  resetPoses();
  resetMatch();
}

function updatePoseControls() {
  const legacy = matchScope.legacy === true;
  posePanel.hidden = !legacy;
  for (const { button } of poses) button.disabled = !legacy || !session?.playing || Boolean(activePose);
  liveEvaluation.setEnabled(matchScope.live === true, Boolean(session?.playing), matchScope.candidates.keys(), matchScope.excludedId);
  searchRehearsal.setContext(!matchScope.demo, matchScope.id, session?.playing ? session.id : null);
  yaleCapture.setEnabled(matchScope.live === true, hasYaleReference());
}

function resetPoses() {
  activePose = undefined;
  poseEvidence.hidden = true;
  poseEvidence.open = false;
  for (const { output, details, rows } of poses) {
    output.textContent = '대기';
    details.hidden = true;
    details.open = false;
    rows.replaceChildren();
  }
  updatePoseControls();
}

function poseSummary(pose) {
  return `매칭 ${pose.matched} · 보류 ${pose.hold} · 상의 미검출 ${pose.missed}`;
}

function stopPose(message) {
  if (activePose) {
    const pose = activePose;
    const measured = Math.max(0, pose.frames - poseWarmupFrames);
    pose.output.textContent = measured ? `${message} (${measured}/${poseMeasuredFrames}) · ${poseSummary(pose)}` : message;
    activePose = undefined;
  }
  updatePoseControls();
}

function frameScore(score) {
  if (!score) return '—';
  const reasons = { score: '종합 점수 미달', orb: 'ORB 일치점 부족', color: '색상 점수 미달', geometry: '기하 보정 조건 미달' };
  const decision = !score.rejection ? '통과' : score.geometricPass
    ? `기하 보정 통과 (${reasons[score.rejection]})` : reasons[score.rejection];
  return `${score.detailMatches}점 (기하 일치 ${score.consistent ?? 0}) · ${score.score.toFixed(3)} · ${score.color.toFixed(3)} · ${decision}`;
}

function recordPose(outcome, result) {
  const pose = activePose;
  if (!pose) return;
  const track = result.trackId ? result.personTrackId + ':' + result.trackId : '';
  if (!track || track !== pose.baselineTrack) pose.baselineVotes = [];
  pose.baselineTrack = track;
  const { baseline, alternate, perspective } = result.demoScores ?? {};
  const baselinePassed = Boolean(track && baseline && !baseline.rejection);
  if (track) pose.baselineVotes = [...pose.baselineVotes, baselinePassed].slice(-4);
  const baselineMatched = baselinePassed && pose.baselineVotes.filter(Boolean).length >= 3;
  pose.frames++;
  if (pose.frames <= poseWarmupFrames) {
    if (pose.frames === poseWarmupFrames) pose.output.textContent = '측정 중 · 자세를 유지해 주세요.';
    return;
  }
  pose[outcome]++;
  if (baselineMatched) pose.baselineMatched++;
  const outcomeLabels = { matched: '매칭', hold: '보류', missed: '상의 미검출' };
  const row = node('tr');
  row.append(...[pose.frames - poseWarmupFrames, frameScore(baseline), frameScore(alternate), frameScore(perspective),
    outcomeLabels[outcome]].map((value) => node('td', String(value))));
  pose.rows.append(row);
  pose.details.hidden = false;
  poseEvidence.hidden = false;
  pose.details.querySelector('summary').textContent =
    `${pose.label} · 기존 기준 매칭 ${pose.baselineMatched}/${pose.frames - poseWarmupFrames}`;
  if (pose.frames === poseWarmupFrames + poseMeasuredFrames) {
    pose.output.textContent = poseSummary(pose);
    activePose = undefined;
    updatePoseControls();
  }
}

for (const { label, button, output, details, rows } of poses) {
  button.addEventListener('click', () => {
    activePose = { label, output, details, rows, frames: 0, matched: 0, hold: 0, missed: 0,
      baselineTrack: '', baselineVotes: [], baselineMatched: 0 };
    details.hidden = true;
    poseEvidence.hidden = poses.every((pose) => pose.details.hidden);
    rows.replaceChildren();
    resetMatch();
    output.textContent = '준비 중 · 자세를 유지해 주세요.';
    updatePoseControls();
  });
}

function renderCatalog() {
  const cards = Array.from(catalog.values(), (entry) => {
    const card = node('article');
    card.className = 'catalog-card';
    const photo = node('img');
    photo.src = entry.photos[0].image;
    photo.alt = entry.name;
    photo.loading = 'lazy';
    const details = node('div');
    details.append(node('h3', entry.name));
    const note = entry.demo ? '시연 기준 사진' : entry.sample ? '기본 예제' : entry.kind === 'product' ? '상품 등록' : '참조 이미지';
    details.append(node('p', note + ' · 사진 ' + entry.photos.length + '장'));
    if (!entry.sample) {
      const button = node('button', '이 상의로 비교');
      button.type = 'button';
      button.className = 'catalog-compare';
      button.addEventListener('click', () => {
        const references = entry.photos.map(({ id, image, source }) => ({ id, image, source: entry.source, imageSource: source }));
        const candidate = { ...references[0], id: entry.id, name: entry.name, references };
        setMatchScope({ searchId: 'registered-' + entry.id, demo: true, registered: true, candidates: [candidate] });
        referenceLibrary.open = false;
        cameraButton.scrollIntoView({ block: 'center' });
      });
      details.append(button);
    }
    card.append(photo, details);
    return card;
  });
  byId('catalog-count').textContent = catalog.size + '벌';
  byId('catalog').replaceChildren(...cards);
}

function drawOverlay() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  const pixelRatio = window.devicePixelRatio || 1;
  overlay.width = Math.round(width * pixelRatio);
  overlay.height = Math.round(height * pixelRatio);
  if (!lastAnalysis) return;
  const context = overlay.getContext('2d');
  context.scale(pixelRatio, pixelRatio);
  const { result, frameWidth, frameHeight } = lastAnalysis;
  const scale = Math.min(width / frameWidth, height / frameHeight);
  const offsetX = (width - scale * frameWidth) / 2;
  const offsetY = (height - scale * frameHeight) / 2;
  const draw = (box, stroke, label, dashed) => {
    if (!box) return;
    const [x, y, w, h] = box;
    const left = offsetX + x * scale;
    const top = offsetY + y * scale;
    context.lineWidth = dashed ? 1.5 : 2;
    context.strokeStyle = stroke;
    context.setLineDash(dashed ? [5, 4] : []);
    context.strokeRect(left, top, w * scale, h * scale);
    if (label) {
      context.font = 'bold 13px sans-serif';
      const labelWidth = context.measureText(label).width + 12;
      const labelTop = Math.max(0, top - 22);
      context.fillStyle = stroke;
      context.fillRect(left, labelTop, labelWidth, 20);
      context.fillStyle = '#10211a';
      context.fillText(label, left + 6, labelTop + 14);
    }
  };
  draw(result.person, '#89a6c9', '', true);
  draw(result.shirt, '#a7f6d4', '상의 #' + result.trackId, false);
}

function renderProductEvidence(result) {
  const top = result.ranked?.[0];
  const candidate = top && matchScope.candidates.get(top.garment);
  const decision = result.productDecision;
  productEvidence.hidden = (matchScope.demo && !matchScope.registered) || !candidate || !decision;
  if (productEvidence.hidden) return;
  const reasons = {
    appearance: '색상과 옷감 유사도 기준 통과',
    margin: '보류 · 상위 두 후보의 점수가 비슷함',
    score: '보류 · 종합 점수 미달', orb: '보류 · ORB 일치점 부족', color: '보류 · 색상 점수 미달',
  };
  productEvidenceName.textContent = '비교 1위 · ' + candidate.name;
  const margin = decision.margin === null ? '단독 후보' : '1·2위 점수 차 ' + decision.margin.toFixed(4);
  productEvidenceScore.textContent =
    `ORB ${top.detailMatches}점 · 종합 ${top.score.toFixed(3)} · 색상 ${top.color.toFixed(3)} · ${margin}`;
  productEvidenceReason.textContent = result.candidate && decision.evidence === 'orb'
    ? 'ORB 특징 기준 통과' : reasons[decision.evidence] || '';
}

function renderMatch(result, frameWidth, frameHeight, capturedAt) {
  lastAnalysis = { result, frameWidth, frameHeight };
  drawOverlay();
  renderProductEvidence(result);
  cropped.hidden = !result.shirt;
  if (result.shirt) {
    const [x, y, width, height] = result.shirt;
    cropped.width = width;
    cropped.height = height;
    cropped.getContext('2d').drawImage(capture, x, y, width, height, 0, 0, width, height);
  }
  window.clearTimeout(matchExpiry);
  if (!matchScope.candidates.size) {
    searchRehearsal.record({ result, capturedAt, presentedAt: performance.now(),
      shown: { mode: 'missed', id: null, reason: 'empty_catalog' } });
    showMatchPrompt();
    return 'missed';
  }
  const candidate = matchScope.candidates.has(result.candidate?.garment) ? {
    id: result.candidate.garment, photo: result.candidate.photo, strong: result.candidate.strongOrb === true,
  } : null;
  const { baseline, decision } = continuity.update({ result, nowMs: capturedAt, scopeId: matchScope.id,
    sessionId: session.id, candidate });
  const isTimed = decision.mode === 'tracked' || decision.mode === 'verified';
  const presentedAt = performance.now();
  const remaining = isTimed ? MATCH_HOLD_MS - (decision.ageMs ?? 0) - (presentedAt - capturedAt) : 0;
  const shown = isTimed && remaining <= 0 ? { ...decision, mode: 'hold', reason: 'expired', id: null } : decision;
  searchRehearsal.record({ result, shown, capturedAt, presentedAt, remaining });
  liveEvaluation.record({ result, baselineId: baseline.id || null, displayedId: shown.id || null,
    mode: shown.mode, reason: shown.reason, capturedAt, presentedAt,
    expiresInMs: isTimed && shown.id ? remaining : undefined, continuity: shown });
  const entry = matchScope.candidates.get(shown.id);
  if (entry && result.shirt) {
    const tracked = shown.mode === 'tracked';
    const label = tracked ? '매칭 유지 · 추적 중'
      : shown.mode === 'appearance' ? '외형이 비슷한 상품 후보' : matchScope.demo ? '매칭 확인' : '유력한 상품 후보';
    showMessage(label, tracked ? 'tracked' : 'matched');
    const reference = entry.references?.find(({ id }) => id === shown.photo);
    renderReference(entry, reference || (entry.alternate?.id === shown.photo ? entry.alternate : entry));
    if (isTimed) matchExpiry = window.setTimeout(() => showMessage('매칭 보류', 'hold'), remaining);
    return 'matched';
  }
  const messages = {
    multiple_people: '한 사람씩 보여 주세요.',
    no_shirt: '상의 전체를 보여 주세요.',
    empty_catalog: '비교 가능한 사진 없음',
    candidate: shown.reason === 'expired' || !candidate ? '매칭 보류' : '매칭 확인 중',
    hold: '매칭 보류',
  };
  const held = shown.reason === 'expired' || result.status === 'hold' || (result.status === 'candidate' && !candidate);
  showMessage(messages[result.status] || '분석 중', held ? 'hold' : 'waiting');
  return result.shirt && result.trackId ? 'hold' : 'missed';
}

function clearSource({ keepPoseResults = false } = {}) {
  yaleCapture.stop();
  if (session) {
    session.aborter.abort();
    session.stream?.getTracks().forEach((track) => track.stop());
    if (session.objectUrl) URL.revokeObjectURL(session.objectUrl);
  }
  session = undefined;
  video.pause();
  video.srcObject = null;
  video.removeAttribute('src');
  video.load();
  if (keepPoseResults) stopPose('측정 중지');
  else resetPoses();
  resetMatch();
  emptyVideo.hidden = false;
  cameraButton.disabled = false;
  stopButton.disabled = true;
  sourceStatus.textContent = '대기 중';
  sourceStatus.dataset.active = 'false';
}

function newSession() {
  clearSource();
  const current = { id: crypto.randomUUID(), aborter: new AbortController() };
  session = current;
  stopButton.disabled = false;
  return current;
}

function nextFrame(current) {
  window.setTimeout(() => {
    if (session === current && !current.aborter.signal.aborted) analyze(current);
  }, 180);
}

async function analyze(current) {
  const scope = matchScope;
  const pose = activePose;
  const revision = matchRevision;
  try {
    if (video.paused || video.readyState < 2 || !video.videoWidth) return;
    const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.round(video.videoWidth * scale);
    const height = Math.round(video.videoHeight * scale);
    capture.width = width;
    capture.height = height;
    const capturedAt = performance.now();
    capture.getContext('2d').drawImage(video, 0, 0, width, height);
    const body = await new Promise((resolve) => capture.toBlob(resolve, 'image/jpeg', .85));
    if (session !== current || current.aborter.signal.aborted || scope !== matchScope || pose !== activePose || revision !== matchRevision || !body) return;
    const headers = { 'content-type': 'image/jpeg', 'x-shirt-stream': current.id, 'x-shirt-search': scope.id };
    if (scope.demo) headers['x-shirt-demo'] = scope.registered ? 'registered' : scope.live ? 'live' : 'tetraland';
    const response = await fetch('/api/frame', { method: 'POST', body, signal: current.aborter.signal,
      headers });
    if (session !== current || current.aborter.signal.aborted || scope !== matchScope || pose !== activePose || revision !== matchRevision || response.status === 429) return;
    if (!scope.demo && response.status === 409) {
      await syncProductsAfterChange();
      return;
    }
    const result = await response.json();
    if (session !== current || current.aborter.signal.aborted || scope !== matchScope || pose !== activePose || revision !== matchRevision) return;
    if (!scope.demo && result.status === 'search_changed') {
      await syncProductsAfterChange();
      return;
    }
    if (!response.ok) throw new Error(result.error);
    const searchChanged = typeof result.activeSearchId === 'string' && result.activeSearchId !== scope.id;
    if (scope.demo && (result.searchId !== scope.id || searchChanged)) {
      throw new Error('시연 기준 사진을 다시 불러오려면 페이지를 새로고침해 주세요.');
    }
    if (!scope.demo && (result.searchId !== scope.id || (searchChanged && allowRemoteSync))) {
      await syncProductsAfterChange();
      return;
    }
    recordPose(renderMatch(result, width, height, capturedAt), result);
  } catch (error) {
    if (session === current && !current.aborter.signal.aborted && scope === matchScope && pose === activePose && revision === matchRevision) {
      clearSource({ keepPoseResults: true });
      showMessage(error.message || '영상 분석 실패', 'error');
    }
  } finally {
    if (session === current && !current.aborter.signal.aborted) nextFrame(current);
  }
}

async function play(current, label, onPlaying) {
  try {
    await video.play();
    if (session !== current) return false;
    current.playing = true;
    emptyVideo.hidden = true;
    sourceStatus.textContent = label;
    sourceStatus.dataset.active = 'true';
    showMatchPrompt();
    updatePoseControls();
    onPlaying?.();
    analyze(current);
    return true;
  } catch (error) {
    if (session === current) {
      clearSource();
      showMessage('재생할 수 없는 영상입니다.', 'error');
    }
    return false;
  }
}

cameraButton.addEventListener('click', async () => {
  const current = newSession();
  cameraButton.disabled = true;
  sourceStatus.textContent = '카메라 연결 중';
  sampleSelect.value = '';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: {
      width: { ideal: 720 }, height: { ideal: 540 }, facingMode: 'user',
    }, audio: false });
    if (session !== current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    current.stream = stream;
    video.srcObject = stream;
    for (const track of stream.getTracks()) {
      track.addEventListener('ended', () => {
        if (session === current) {
          clearSource({ keepPoseResults: true });
          showMessage('카메라 연결 종료', 'error');
        }
      }, { once: true });
    }
    await play(current, '카메라 켜짐');
  } catch (error) {
    if (session === current) {
      clearSource();
      showMessage('카메라 권한과 연결을 확인해 주세요.', 'error');
    }
  }
});

sampleSelect.addEventListener('change', () => {
  if (!sampleSelect.value) return;
  const current = newSession();
  video.src = '/api/sample/' + sampleSelect.value;
  play(current, '예제 영상 재생 중');
});

videoFile.addEventListener('change', () => {
  const file = videoFile.files[0];
  if (!file) return;
  const current = newSession();
  sampleSelect.value = '';
  current.objectUrl = URL.createObjectURL(file);
  video.src = current.objectUrl;
  videoFile.value = '';
  play(current, '내 영상 재생 중');
});

stopButton.addEventListener('click', () => {
  clearSource({ keepPoseResults: true });
  sampleSelect.value = '';
});
video.addEventListener('ended', () => {
  if (!session) return;
  session.aborter.abort();
  session.playing = false;
  stopPose('영상 종료');
  resetMatch();
  stopButton.disabled = false;
  sampleSelect.value = '';
  sourceStatus.textContent = '영상 종료';
  sourceStatus.dataset.active = 'false';
});
window.addEventListener('pagehide', () => clearSource());
new ResizeObserver(drawOverlay).observe(viewport);

const searchForm = byId('search-form');
const searchFeedback = byId('search-feedback');
const searchResults = byId('search-results');
const registerForm = byId('register-form');
const registerFeedback = byId('register-feedback');
const upload = byId('upload');
const selected = new Set();
const referenceLibrary = byId('reference-library');
document.querySelector('.nav-link').addEventListener('click', () => { referenceLibrary.open = true; });
if (['#register', '#reference-library'].includes(location.hash)) referenceLibrary.open = true;

function feedback(element, message, error = false) {
  element.textContent = message;
  element.dataset.error = error;
}

const productForm = byId('product-form');
const productBrand = byId('product-brand');
const productType = byId('product-type');
const productColor = byId('product-color');
const productPrintHint = byId('product-print-hint');
const productButton = productForm.querySelector('button');
const productSubmitLabel = byId('product-submit-label');
const productFeedback = byId('product-feedback');
const productResults = byId('product-results');
const productSkips = byId('product-skips');
let productRevision = 0;
let allowRemoteSync = true;
let productFormEdited = false;
let productReport;
let productMessage = searchPrompt;

function updateProductScope(report, message = searchPrompt, activate = false) {
  productReport = report;
  productMessage = message;
  if (activate || !matchScope.demo) setMatchScope(report, message);
}

productModeButton.addEventListener('click', () => {
  if (matchScope.demo) setMatchScope(productReport, productMessage);
  productBrand.focus({ preventScroll: true });
});
demoModeButton.addEventListener('click', () => {
  if (demoReference && !matchScope.legacy) setMatchScope(demoReference);
});
liveModeButton.addEventListener('click', () => {
  if (liveReference && !matchScope.live) setLiveExclusion('');
});

function setLiveExclusion(excludedId) {
  if (!liveReference) return;
  if (excludedId && !liveReference.candidates.some((candidate) => candidate.id === excludedId && candidate.matchable))
    throw new Error('실측 후보 사진을 불러올 수 없습니다.');
  const searchId = excludedId ? `${liveReference.searchId}-without-${excludedId}` : liveReference.searchId;
  setMatchScope({ ...liveReference, searchId, excludedId,
    candidates: liveReference.candidates.filter(({ id }) => id !== excludedId) });
}

async function restoreSamples() {
  try {
    const available = new Set(await api('/api/samples'));
    for (const option of Array.from(sampleSelect.options)) {
      if (option.value && !available.has(option.value)) option.remove();
    }
    sampleSelect.hidden = sampleSelect.options.length < 2;
  } catch (error) {
    console.warn('예제 영상 목록을 불러오지 못했습니다.', error);
  }
}

async function restoreDemoReference() {
  try {
    const report = await api('/api/demo-reference');
    if (report?.demo === true && report.candidates.some((candidate) => candidate.matchable !== false)) {
      demoReference = report;
      demoModeButton.hidden = false;
      modeControls.hidden = false;
    }
  } catch (error) {
    console.warn('TETRALAND 시연 사진을 불러오지 못했습니다.', error);
  }
}

async function restoreLiveReference() {
  try {
    const report = await api('/api/live-reference');
    if (report?.live === true && report.candidates.some((candidate) => candidate.matchable)) {
      liveReference = report;
      liveModeButton.hidden = false;
      modeControls.hidden = false;
    }
  } catch (error) {
    console.warn('실측 기준 사진을 불러오지 못했습니다.', error);
  }
}

function hasYaleReference() {
  return liveReference?.candidates.some(({ id, alternate }) => id === yaleId && alternate?.local) === true;
}

async function captureYaleReference() {
  if (!matchScope.live || !session?.playing || !session.stream?.active || video.readyState < 2 || !video.videoWidth)
    throw new Error('카메라를 켜고 상의가 화면에 들어오도록 서 주세요.');
  const still = document.createElement('canvas');
  const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
  still.width = Math.round(video.videoWidth * scale);
  still.height = Math.round(video.videoHeight * scale);
  still.getContext('2d').drawImage(video, 0, 0, still.width, still.height);
  const body = await new Promise((resolve) => still.toBlob(resolve, 'image/jpeg', .9));
  if (!body) throw new Error('참조 사진을 만들지 못했습니다.');
  liveEvaluation.stop();
  liveReference = await api('/api/live-reference/yale', { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body });
  if (matchScope.live) setLiveExclusion(matchScope.excludedId);
  const entry = catalog.get(yaleId);
  if (entry) {
    const photo = liveReference.candidates.find(({ id }) => id === yaleId).alternate;
    entry.photos = [...entry.photos.filter(({ id }) => id !== photo.id), photo];
    renderCatalog();
  }
}

async function playYaleRecording(blob) {
  if (!matchScope.live || !hasYaleReference()) throw new Error('YALE 정면 사진을 먼저 등록해 주세요.');
  setLiveExclusion('');
  const current = newSession();
  sampleSelect.value = '';
  current.objectUrl = URL.createObjectURL(blob);
  video.src = current.objectUrl;
  const playing = await play(current, 'YALE 검증 영상 재생 중', () => {
    if (!liveEvaluation.start(yaleId)) throw new Error('YALE 검증 측정을 시작하지 못했습니다.');
  });
  if (!playing) throw new Error('YALE 검증 영상을 재생하지 못했습니다.');
}

function clearProductResults() {
  productResults.replaceChildren();
  productSkips.hidden = true;
  productSkips.open = false;
  byId('product-skip-list').replaceChildren();
  updateSearchResultsVisibility();
}

function updateSearchResultsVisibility() {
  productResultsPanel.hidden = matchScope.demo || (!productResults.childElementCount && productSkips.hidden);
}

function renderProducts(result) {
  const { candidates, skipped, reportedMatches, returnedRecords, savedImages, imageLimit } = result;
  productPanel.dataset.searchState = candidates.length ? 'complete' : 'empty';
  const printLabels = { verified_reference: '참조 사진의 프린트 단서 일치', catalog_text: '상품명·설명의 단서 일치' };
  const providerLabels = { verified: '색상 확인 카탈로그', official: '브랜드 공식몰', datafiniti: 'Datafiniti' };
  const cards = candidates.map((candidate) => {
    const card = node('article');
    card.className = 'catalog-card';
    const photo = node('img');
    photo.src = candidate.image;
    photo.alt = candidate.name + ' 상품 사진';
    photo.loading = 'lazy';
    photo.addEventListener('error', () => {
      photo.alt = '임시 상품 사진을 열 수 없습니다. 검색 결과를 새로고침해 주세요.';
    }, { once: true });
    const details = node('div');
    details.append(node('h3', candidate.name));
    details.append(node('p', [candidate.brand, candidate.color, candidate.type, candidate.itemNumber,
      providerLabels[candidate.provider], candidate.retailer,
      printLabels[candidate.printEvidence]].filter(Boolean).join(' · ')));
    const links = node('div');
    links.className = 'match-links product-links';
    links.append(link('상품 상세', candidate.source), link('사진 출처', candidate.imageSource));
    if (candidate.alternate?.imageSource) links.append(link('추가 사진 출처', candidate.alternate.imageSource));
    details.append(links);
    if (candidate.matchable === false) {
      const issue = node('p');
      issue.className = 'feedback';
      feedback(issue, candidate.matchIssue || '이 사진은 웹캠 비교에 사용할 수 없습니다.', true);
      details.append(issue);
    }
    card.append(photo, details);
    return card;
  });
  productResults.replaceChildren(...cards);
  productSkips.hidden = skipped.length === 0;
  productSkips.open = skipped.length > 0 && candidates.length === 0;
  updateSearchResultsVisibility();
  byId('product-skip-summary').textContent = '제외된 기록 ' + skipped.length + '건 보기';
  byId('product-skip-list').replaceChildren(...skipped.map(({ name, reason }) =>
    node('li', [name, reason].filter(Boolean).join(' · '))));
  const status = candidates.length
    ? '후보 ' + candidates.length + '벌'
    : skipped.length ? '검증된 후보 없음' : '검색 결과 없음';
  const counts = [status];
  if (candidates.length) counts.push('웹캠 색인 ' + candidates.filter((candidate) => candidate.matchable).length + '벌');
  const imageCount = Number.isInteger(savedImages) ? savedImages
    : candidates.reduce((count, candidate) => count + 1 + Number(Boolean(candidate.alternate)), 0);
  const imageBudget = Number.isInteger(imageLimit) ? ' / ' + imageLimit + '장' : '';
  counts.push('후보 사진 ' + imageCount + '장' + imageBudget);
  if (Number.isInteger(reportedMatches) && Number.isInteger(returnedRecords)) {
    const remote = candidates.filter((candidate) => candidate.provider === 'datafiniti');
    const indexed = remote.filter((candidate) => candidate.matchable === true).length;
    counts.push('Datafiniti 응답 ' + returnedRecords.toLocaleString('ko-KR') + '/' + reportedMatches.toLocaleString('ko-KR') + '건');
    counts.push('Datafiniti 저장 ' + remote.length + '벌 · 색인 ' + indexed + '벌');
  }
  if (result?.datafinitiIssue) counts.push(result.datafinitiIssue);
  if (result.officialIssue) counts.push(result.officialIssue);
  if (Number.isInteger(result.officialOffers)) counts.push('브랜드 공식몰 ' + result.officialOffers + '건');
  if (result.printHintStatus === 'matched') counts.push('프린트 단서 반영');
  if (result.printHintStatus === 'unverified') {
    counts.push('프린트 단서 미확인');
    if (candidates.length) counts.push(result.query?.color ? '브랜드·색상 후보 표시' : '브랜드 후보 표시');
  }
  const verifiedCount = candidates.filter((candidate) => candidate.provider === 'verified').length;
  if (verifiedCount) counts.push('색상 확인 카탈로그 ' + verifiedCount + '벌');
  feedback(productFeedback, counts.join(' · '));
}

productForm.addEventListener('input', () => { productFormEdited = true; });

productForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (productButton.disabled) return;
  const form = new FormData(productForm);
  const brand = form.get('brand').trim();
  if (!brand) {
    feedback(productFeedback, '브랜드 이름을 입력해 주세요.', true);
    productBrand.focus();
    return;
  }
  productFormEdited = true;
  productRevision++;
  allowRemoteSync = false;
  searchRehearsal.stop();
  productPanel.dataset.searchState = 'loading';
  productSubmitLabel.textContent = '검색 중';
  productButton.setAttribute('aria-busy', 'true');
  productButton.disabled = true;
  productBrand.readOnly = true;
  productType.disabled = true;
  productColor.disabled = true;
  productPrintHint.readOnly = true;
  clearProductResults();
  updateProductScope(null, '검색 중', true);
  feedback(productFeedback, '검색 중');
  try {
    const result = await api('/api/product-search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ brand, color: form.get('color'), type: form.get('type'), printHint: form.get('printHint').trim() }),
    });
    updateProductScope(result);
    renderProducts(result);
    allowRemoteSync = true;
  } catch (error) {
    productPanel.dataset.searchState = 'error';
    updateProductScope(null, '검색 실패');
    feedback(productFeedback, error.message, true);
  } finally {
    productButton.removeAttribute('aria-busy');
    productSubmitLabel.textContent = '상품 검색';
    productBrand.readOnly = false;
    productType.disabled = false;
    productColor.disabled = false;
    productPrintHint.readOnly = false;
    productButton.disabled = false;
  }
});

async function restoreProducts() {
  const revision = ++productRevision;
  try {
    const result = await api('/api/product-search');
    if (revision !== productRevision) return;
    if (!productFormEdited && result?.query?.brand) {
      const { brand, color, printHint, type } = result.query;
      productBrand.value = brand;
      productType.value = Array.from(productType.options).some((option) => option.value === type) ? type : '반팔 티셔츠';
      productColor.value = Array.from(productColor.options).some((option) => option.value === color) ? color : '';
      productPrintHint.value = printHint ?? '';
    }
    updateProductScope(result);
    if (result) {
      renderProducts(result);
    } else {
      delete productPanel.dataset.searchState;
      clearProductResults();
      feedback(productFeedback, '');
    }
    allowRemoteSync = true;
  } catch (error) {
    if (revision === productRevision) {
      productPanel.dataset.searchState = 'error';
      updateProductScope(null, '검색 결과 불러오기 실패');
      feedback(productFeedback, error.message, true);
    }
  }
}

async function syncProductsAfterChange() {
  if (!allowRemoteSync) return;
  allowRemoteSync = false;
  clearProductResults();
  updateProductScope(null, '현재 검색 결과를 불러오는 중입니다.');
  feedback(productFeedback, '현재 검색 결과를 불러오는 중입니다.');
  await restoreProducts();
}

function renderSearch(results) {
  const cards = results.map((item) => {
    const card = node('div');
    card.className = 'search-card';
    const select = node('input');
    select.type = 'checkbox';
    select.setAttribute('aria-label', item.title + ' 선택');
    select.addEventListener('change', () => {
      if (select.checked && selected.size + upload.files.length >= 3) {
        select.checked = false;
        feedback(searchFeedback, '업로드 파일을 포함해 사진을 최대 3장 고를 수 있습니다.', true);
        return;
      }
      if (select.checked) selected.add(item.key);
      else selected.delete(item.key);
      feedback(searchFeedback, '검색 결과 ' + results.length + '장 · 선택 ' + selected.size + '장');
    });
    const label = node('label');
    const photo = node('img');
    photo.src = item.preview;
    photo.alt = '';
    photo.loading = 'lazy';
    const title = node('span', item.title);
    title.title = item.title;
    label.append(select, photo, title);
    card.append(label, link(item.license, item.source));
    return card;
  });
  searchResults.replaceChildren(...cards);
}

searchForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = searchForm.querySelector('button');
  button.disabled = true;
  selected.clear();
  searchResults.replaceChildren();
  feedback(searchFeedback, '검색 중입니다.');
  try {
    const query = byId('query').value.trim();
    const results = await api('/api/search?q=' + encodeURIComponent(query));
    renderSearch(results);
    feedback(searchFeedback, results.length ? '검색 결과 ' + results.length + '장 · 선택 0장'
      : '사진을 찾지 못했습니다. 다른 검색어를 사용하거나 사진을 올려 주세요.');
  } catch (error) {
    feedback(searchFeedback, error.message, true);
  } finally {
    button.disabled = false;
  }
});

upload.addEventListener('change', () => {
  if (upload.files.length + selected.size > 3) {
    upload.value = '';
    feedback(registerFeedback, '검색 결과와 업로드 사진을 합해 최대 3장 등록할 수 있습니다.', true);
  }
});

registerForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!selected.size && !upload.files.length) {
    feedback(registerFeedback, '검색 결과를 선택하거나 사진 파일을 올려 주세요.', true);
    return;
  }
  const button = registerForm.querySelector('button');
  button.disabled = true;
  feedback(registerFeedback, '사진에서 상의를 확인하고 있습니다.');
  try {
    const form = new FormData(registerForm);
    for (const key of selected) form.append('key', key);
    const entry = await api('/api/catalog', { method: 'POST', body: form });
    catalog.set(entry.id, entry);
    renderCatalog();
    registerForm.reset();
    selected.clear();
    searchResults.querySelectorAll('input').forEach((input) => { input.checked = false; });
    feedback(searchFeedback, '');
    feedback(registerFeedback, entry.name + ' · 사진 ' + entry.photos.length + '장 등록 완료');
  } catch (error) {
    feedback(registerFeedback, error.message, true);
  } finally {
    button.disabled = false;
  }
});

restoreProducts();
restoreSamples();
restoreDemoReference();
restoreLiveReference();
try {
  for (const entry of await api('/api/catalog')) catalog.set(entry.id, entry);
  renderCatalog();
} catch (error) {
  feedback(registerFeedback, error.message, true);
}
