/*
 * Local-first Persian speech capture.
 * Audio stays in browser memory until a speech segment is complete, then travels
 * only over same-origin HTTPS to LaLaMoz's self-hosted Faster-Whisper endpoint.
 * No Web Speech API, browser-vendor STT, external endpoint, persistence or logging.
 */
const ENDPOINT = '/api/v1/ai/transcribe/';
const CSRF_ENDPOINT = '/api/v1/auth/csrf/';
const MAX_AUDIO_BYTES = 1_500_000;
const MIN_SEGMENT_MS = 300;
const MAX_SEGMENT_MS = 12_000;
const SILENCE_MS = 720;
const SAMPLE_MS = 40;

function secureOrigin() {
  if (typeof window === 'undefined' || !window.location) return false;
  if (window.isSecureContext) return true;
  return ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
}

function cookieToken() {
  try {
    const match = String(document.cookie || '').match(/(?:^|;\s*)csrftoken=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : '';
  } catch (_) {
    return '';
  }
}

function preferredMime() {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
  for (const type of ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4']) {
    try { if (MediaRecorder.isTypeSupported(type)) return type; } catch (_) {}
  }
  return '';
}

function fileExtension(mime) {
  if (/ogg/i.test(mime)) return 'ogg';
  if (/mp4/i.test(mime)) return 'mp4';
  if (/wav/i.test(mime)) return 'wav';
  return 'webm';
}

export function createLocalVoiceRecognizer({
  onTranscript = () => {},
  onStatus = () => {},
  onError = () => {},
  onActivity = () => {},
} = {}) {
  let stream = null;
  let audioContext = null;
  let analyser = null;
  let source = null;
  let sampleTimer = 0;
  let recorder = null;
  let recorderStartedAt = 0;
  let lastVoiceAt = 0;
  let speechCandidateAt = 0;
  let busy = false;
  const segmentQueue = [];
  let noiseFloor = 0.0025;
  let started = false;
  let stopped = false;
  let generation = 0;
  let mimeType = '';

  function current(token) {
    return started && !stopped && token === generation;
  }

  async function getCsrf(forceRefresh = false) {
    if (!forceRefresh) {
      const currentCookie = cookieToken();
      if (currentCookie) return currentCookie;
    }
    const response = await fetch(CSRF_ENDPOINT, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error('csrf_unavailable');
    const data = await response.json();
    const token = data && data.csrf ? String(data.csrf) : cookieToken();
    if (!token) throw new Error('csrf_unavailable');
    return token;
  }

  async function upload(blob, token) {
    if (!secureOrigin()) throw new Error('https_required');
    if (!blob || blob.size < 128) return '';
    if (blob.size > MAX_AUDIO_BYTES) throw new Error('audio_too_large');

    const csrf = await getCsrf();
    const form = new FormData();
    form.append('audio', blob, 'voice.' + fileExtension(blob.type || mimeType));

    let response = await fetch(ENDPOINT, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-CSRFToken': csrf, Accept: 'application/json' },
      body: form,
    });

    if (response.status === 403 && current(token)) {
      const refreshed = await getCsrf(true);
      response = await fetch(ENDPOINT, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-CSRFToken': refreshed, Accept: 'application/json' },
        body: form,
      });
    }

    if (!response.ok) {
      if (response.status === 429) throw new Error('speech_capacity');
      if (response.status === 413) throw new Error('audio_too_large');
      if (response.status === 503) throw new Error('local_stt_unavailable');
      if (response.status === 403) throw new Error('csrf_forbidden');
      throw new Error('local_stt_failed');
    }
    const data = await response.json();
    if (!data || typeof data.text !== 'string') throw new Error('bad_transcript');
    return data.text.trim().slice(0, 2000);
  }

  async function drainSegments() {
    if (busy || stopped || !segmentQueue.length) return;
    const item = segmentQueue.shift();
    if (!item || !current(item.token)) { void drainSegments(); return; }
    busy = true;
    onStatus('در حال تبدیل گفتار با Whisper محلی…');
    try {
      const transcript = await upload(item.blob, item.token);
      if (transcript && current(item.token)) onTranscript(transcript);
    } catch (error) {
      if (current(item.token)) onError(error && error.message ? error.message : 'local_stt_failed');
    } finally {
      if (current(item.token)) {
        busy = false;
        onStatus('در حال شنیدن فرمان فارسی…');
        void drainSegments();
      }
    }
  }

  function enqueueSegment(blob, token) {
    if (!blob || blob.size < 128 || !current(token)) return;
    if (segmentQueue.length >= 3) {
      onError('speech_queue_full');
      return;
    }
    segmentQueue.push({ blob, token });
    void drainSegments();
  }

  function beginSegment() {
    if (!stream || recorder || stopped || typeof MediaRecorder === 'undefined') return;
    let instance;
    try {
      instance = mimeType ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000 }) : new MediaRecorder(stream);
    } catch (_) {
      onError('media_recorder_unavailable');
      return;
    }
    const chunks = [];
    const token = generation;
    recorder = instance;
    recorderStartedAt = Date.now();
    lastVoiceAt = recorderStartedAt;
    instance.addEventListener('dataavailable', event => {
      if (event.data && event.data.size) chunks.push(event.data);
    });
    instance.addEventListener('error', () => {
      if (recorder === instance) recorder = null;
      if (current(token)) onError('media_recording_failed');
    });
    instance.addEventListener('stop', () => {
      if (recorder === instance) recorder = null;
      if (!current(token)) return;
      const blob = new Blob(chunks, { type: instance.mimeType || mimeType || 'audio/webm' });
      chunks.length = 0;
      if (Date.now() - recorderStartedAt < MIN_SEGMENT_MS || blob.size < 128) return;
      enqueueSegment(blob, token);
    });
    try {
      instance.start();
    } catch (_) {
      recorder = null;
      onError('media_recording_failed');
    }
  }

  function finishSegment() {
    const instance = recorder;
    if (!instance || instance.state !== 'recording') return;
    try { instance.stop(); } catch (_) { recorder = null; }
  }

  function sample() {
    if (stopped || !analyser) return;
    const values = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(values);
    let sum = 0;
    for (let i = 0; i < values.length; i += 1) {
      const value = (values[i] - 128) / 128;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / values.length);
    const now = Date.now();
    const threshold = Math.max(0.007, Math.min(0.022, noiseFloor * 3.2 + 0.003));

    if (rms >= threshold) {
      onActivity();
      if (!speechCandidateAt) speechCandidateAt = now;
      lastVoiceAt = now;
      if (!recorder && now - speechCandidateAt >= 40) beginSegment();
    } else {
      speechCandidateAt = 0;
      if (!recorder) noiseFloor = (noiseFloor * 0.92) + (rms * 0.08);
      if (recorder && now - lastVoiceAt >= SILENCE_MS &&
          now - recorderStartedAt >= MIN_SEGMENT_MS) {
        finishSegment();
      }
    }
    if (recorder && now - recorderStartedAt >= MAX_SEGMENT_MS) finishSegment();
  }

  async function start() {
    if (started && !stopped) return;
    if (!secureOrigin()) throw new Error('https_required');
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      throw new Error('microphone_unsupported');
    }
    if (typeof MediaRecorder === 'undefined') throw new Error('media_recorder_unavailable');
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error('audio_context_unavailable');

    stopped = false;
    started = true;
    generation += 1;
    const token = generation;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (!current(token)) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      audioContext = new AudioContextClass();
      if (audioContext.state === 'suspended' && audioContext.resume) await audioContext.resume();
      source = audioContext.createMediaStreamSource(stream);
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      mimeType = preferredMime();
      sampleTimer = window.setInterval(sample, SAMPLE_MS);
      onStatus('در حال شنیدن فرمان فارسی با تشخیص محلی…');
    } catch (error) {
      stop();
      if (error && error.name === 'NotAllowedError') throw new Error('microphone_denied');
      if (error && error.name === 'NotFoundError') throw new Error('microphone_not_found');
      throw error;
    }
  }

  function stop() {
    generation += 1;
    stopped = true;
    started = false;
    busy = false;
    segmentQueue.length = 0;
    clearInterval(sampleTimer);
    sampleTimer = 0;
    const activeRecorder = recorder;
    recorder = null;
    if (activeRecorder && activeRecorder.state === 'recording') {
      try { activeRecorder.stop(); } catch (_) {}
    }
    if (stream) {
      for (const track of stream.getTracks()) {
        try { track.stop(); } catch (_) {}
      }
    }
    stream = null;
    try { source && source.disconnect(); } catch (_) {}
    source = null;
    analyser = null;
    if (audioContext && audioContext.close) {
      try { void audioContext.close(); } catch (_) {}
    }
    audioContext = null;
    speechCandidateAt = 0;
    lastVoiceAt = 0;
  }

  return Object.freeze({ start, stop });
}
