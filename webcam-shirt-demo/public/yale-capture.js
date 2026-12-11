import { LIVE_PHASES, LIVE_READY_MS } from './live-evaluation.js';

const recorderTypes = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/mp4'];

function recordingCue(elapsed) {
  if (elapsed < LIVE_READY_MS) {
    return ['준비 · 화면 가운데에서 정면을 보세요.', LIVE_READY_MS - elapsed];
  }
  let end = LIVE_READY_MS;
  for (const phase of LIVE_PHASES) {
    end += phase.duration;
    if (elapsed < end) return [phase.cue, end - elapsed];
  }
  return null;
}

export function createYaleCapture({ captureReference, playRecording, getCameraStream }) {
  const byId = (id) => document.getElementById(id);
  const panel = byId('yale-capture');
  const photoButton = byId('yale-photo');
  const recordButton = byId('yale-record');
  const stopButton = byId('yale-record-stop');
  const replayButton = byId('yale-replay');
  const downloadButton = byId('yale-download-video');
  const cue = byId('yale-capture-cue');
  const countdown = byId('yale-capture-countdown');

  let enabled = false;
  let hasReference = false;
  let cameraReady = false;
  let busy = false;
  let recording;
  let clip;

  function tell(message, remainingMs = 0) {
    if (cue.textContent !== message) cue.textContent = message;
    const remaining = remainingMs > 0 ? `${Math.ceil(remainingMs / 1000)}초` : '';
    if (countdown.textContent !== remaining) countdown.textContent = remaining;
  }

  function updateControls() {
    panel.hidden = !enabled;
    panel.dataset.recording = String(Boolean(recording && !recording.stopping));
    const unavailable = !enabled || busy || Boolean(recording);
    photoButton.disabled = unavailable || !cameraReady;
    recordButton.disabled = unavailable || !cameraReady || !hasReference || typeof MediaRecorder === 'undefined';
    stopButton.disabled = !recording || recording.stopping;
    replayButton.disabled = unavailable || !clip || !hasReference;
    downloadButton.disabled = unavailable || !clip;
  }

  function readyCue() {
    if (!hasReference) {
      tell(cameraReady ? '가슴 로고가 선명하게 보이도록 정면으로 서서 참조 사진을 찍으세요.'
        : 'YALE 남색을 입고 카메라를 켜세요.');
    } else if (clip) {
      tell('검증 영상 준비 완료 · 영상을 검사하거나 저장하세요.');
    } else {
      tell(cameraReady ? '정면 참조 등록 완료 · 이제 별도 검증 영상을 녹화하세요.'
        : '정면 참조 등록 완료 · 녹화하려면 카메라를 켜세요.');
    }
  }

  function stop() {
    if (!recording || recording.stopping) return;
    recording.stopping = true;
    clearInterval(recording.timer);
    if (recording.recorder.state !== 'inactive') recording.recorder.stop();
    tell('검증 영상을 준비하고 있습니다.');
    updateControls();
  }

  function setEnabled(nextEnabled, nextHasReference) {
    const nextCameraReady = Boolean(getCameraStream());
    const changed = nextEnabled !== enabled || nextHasReference !== hasReference || nextCameraReady !== cameraReady;
    enabled = nextEnabled;
    if (!nextHasReference) clip = undefined;
    hasReference = nextHasReference;
    cameraReady = nextCameraReady;
    if (recording && (!enabled || !cameraReady || !hasReference)) stop();
    if (changed && !busy && !recording) readyCue();
    updateControls();
  }

  photoButton.addEventListener('click', async () => {
    if (photoButton.disabled) return;
    busy = true;
    updateControls();
    tell('정면 참조 사진을 등록하고 있습니다.');
    try {
      await captureReference();
      hasReference = true;
      clip = undefined;
      readyCue();
    } catch (error) {
      tell(error.message || '정면 참조 사진을 등록하지 못했습니다.');
    } finally {
      busy = false;
      updateControls();
    }
  });

  recordButton.addEventListener('click', () => {
    if (recordButton.disabled) return;
    const stream = getCameraStream();
    const videoTracks = stream?.getVideoTracks().filter((track) => track.readyState === 'live') ?? [];
    if (!videoTracks.length) {
      setEnabled(enabled, hasReference);
      return;
    }
    try {
      const mimeType = recorderTypes.find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(new MediaStream(videoTracks), mimeType ? { mimeType } : undefined);
      const current = { recorder, chunks: [], startedAt: performance.now(), stopping: false };
      recording = current;
      recorder.addEventListener('dataavailable', ({ data }) => {
        if (data.size) current.chunks.push(data);
      });
      recorder.addEventListener('error', () => {
        if (recording !== current) return;
        clearInterval(current.timer);
        recording = undefined;
        tell('녹화를 완료하지 못했습니다. 카메라를 확인하고 다시 시도하세요.');
        updateControls();
      }, { once: true });
      recorder.addEventListener('stop', () => {
        if (recording !== current) return;
        clearInterval(current.timer);
        recording = undefined;
        if (hasReference && current.chunks.length && performance.now() - current.startedAt >= LIVE_READY_MS + 1000) {
          clip = new Blob(current.chunks, { type: recorder.mimeType || current.chunks[0].type });
          readyCue();
        } else {
          tell('영상이 너무 짧습니다. 정면 자세가 충분히 담기도록 다시 녹화하세요.');
        }
        updateControls();
      }, { once: true });
      recorder.start();
      const updateCue = () => {
        const elapsed = performance.now() - current.startedAt;
        const prompt = recordingCue(elapsed);
        if (prompt) tell(...prompt);
        else stop();
      };
      current.timer = setInterval(updateCue, 100);
      updateCue();
    } catch {
      recording = undefined;
      tell('이 브라우저에서 검증 영상 녹화를 시작하지 못했습니다.');
    }
    updateControls();
  });

  stopButton.addEventListener('click', stop);

  replayButton.addEventListener('click', async () => {
    if (replayButton.disabled) return;
    busy = true;
    tell('별도 녹화 영상의 첫 매칭을 확인하고 있습니다.');
    updateControls();
    try {
      await playRecording(clip);
      tell('별도 녹화 영상 검사 중 · 실측 비교에서 결과를 확인하세요.');
    } catch (error) {
      tell(error.message || '녹화 영상을 재생하지 못했습니다.');
    } finally {
      busy = false;
      updateControls();
    }
  });

  downloadButton.addEventListener('click', () => {
    if (downloadButton.disabled) return;
    const url = URL.createObjectURL(clip);
    const link = document.createElement('a');
    const extension = clip.type.startsWith('video/mp4') ? 'mp4' : 'webm';
    link.href = url;
    link.download = `yale-verification-${new Date().toISOString().replaceAll(':', '-')}.${extension}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  return { setEnabled, stop };
}
