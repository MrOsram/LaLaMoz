/*!
 * LaLaMoz local Persian TTS bridge.
 * Loads tiny-ava in a dedicated Web Worker and keeps model files in CacheStorage.
 * No LaLaMoz backend or AI API is used for speech synthesis.
 */
(function (global) {
  'use strict';

  const MODEL_REVISION = 'cfc21c2fda8c5808096db5e5fbb6d10ff36adbbf';
  const CACHE_NAME = 'lalamoz-tiny-ava-v2-' + MODEL_REVISION.slice(0, 7);
  const MODEL_URLS = [
    'https://raw.githubusercontent.com/mallahyari/tiny-ava/' + MODEL_REVISION + '/demo/assets/g2p/g2p_encoder.onnx',
    'https://raw.githubusercontent.com/mallahyari/tiny-ava/' + MODEL_REVISION + '/demo/assets/g2p/g2p_decoder.onnx',
    'https://raw.githubusercontent.com/mallahyari/tiny-ava/' + MODEL_REVISION + '/demo/assets/lexicon_en.tsv',
    'https://raw.githubusercontent.com/mallahyari/tiny-ava/' + MODEL_REVISION + '/demo/assets/tiny-ava-v2.onnx'
  ].map(function (url) { return url.replace('mallahyari', 'mallahyari'); });

  const scriptUrl = document.currentScript && document.currentScript.src;
  const workerUrl = scriptUrl
    ? new URL('./tiny-ava-worker.js', scriptUrl).href
    : './assets/js/tiny-ava-worker.js';

  let worker = null;
  let loadPromise = null;
  let loadResolve = null;
  let loadReject = null;
  let requestId = 1;
  let activeSpeechId = null;
  let speechToken = 0;
  const pending = new Map();
  let status = { state: 'idle', progress: 0, message: 'مدل فارسی هنوز روی این دستگاه دریافت نشده است.' };

  function announce(next) {
    status = Object.assign({}, status, next || {});
    try {
      global.dispatchEvent(new CustomEvent('aop:tiny-ava-status', { detail: Object.assign({}, status) }));
    } catch (e) { /* status display is optional */ }
  }

  function failAll(error) {
    const err = error instanceof Error ? error : new Error(String(error || 'tiny-ava worker failed'));
    if (loadReject) {
      const reject = loadReject;
      loadResolve = null;
      loadReject = null;
      reject(err);
    }
    pending.forEach(function (item) { item.reject(err); });
    pending.clear();
    activeSpeechId = null;
    loadPromise = null;
    announce({ state: 'error', progress: 0, message: err.message || 'بارگذاری موتور گفتار فارسی ناموفق بود.' });
  }

  function ensureWorker() {
    if (worker) return worker;
    if (typeof global.Worker !== 'function') throw new Error('مرورگر این دستگاه از Web Worker پشتیبانی نمی‌کند.');
    const instance = new global.Worker(workerUrl);
    worker = instance;

    instance.onmessage = function (event) {
      const msg = event.data || {};
      if (msg.type === 'status') {
        announce({
          state: 'loading',
          progress: Number.isFinite(msg.progress) ? msg.progress : status.progress,
          message: String(msg.text || 'در حال آماده‌سازی موتور گفتار فارسی…')
        });
        return;
      }
      if (msg.type === 'ready') {
        announce({ state: 'ready', progress: 1, message: 'موتور فارسی روی همین دستگاه آماده است.' });
        if (loadResolve) {
          const resolve = loadResolve;
          loadResolve = null;
          loadReject = null;
          resolve(true);
        }
        return;
      }
      if (msg.type === 'done') {
        const item = pending.get(msg.id);
        if (!item) return;
        pending.delete(msg.id);
        if (activeSpeechId === msg.id) activeSpeechId = null;
        const audio = msg.audio instanceof Float32Array ? msg.audio : new Float32Array(msg.audio || []);
        if (!audio.length) {
          item.reject(new Error('مدل خروجی صوتی تولید نکرد.'));
          return;
        }
        item.resolve({
          audio: audio,
          sampleRate: Number(msg.sampleRate) || 24000,
          stats: msg.stats || null,
          voice: msg.voice || (msg.stats && msg.stats.voice) || 'parisa'
        });
        return;
      }
      if (msg.type === 'error') {
        const err = new Error(String(msg.message || 'خطای موتور گفتار فارسی'));
        const item = pending.get(msg.id);
        if (item) {
          pending.delete(msg.id);
          if (activeSpeechId === msg.id) activeSpeechId = null;
          item.reject(err);
        } else if (loadReject) {
          const reject = loadReject;
          loadResolve = null;
          loadReject = null;
          loadPromise = null;
          announce({ state: 'error', progress: 0, message: err.message });
          reject(err);
        } else {
          announce({ state: 'error', progress: 0, message: err.message });
        }
      }
    };

    instance.onerror = function (event) {
      const message = event && event.message ? event.message : 'اجرای موتور محلی در مرورگر شکست خورد.';
      failAll(new Error(message));
      try { instance.terminate(); } catch (e) { /* ignore */ }
      if (worker === instance) worker = null;
    };
    return instance;
  }

  function load() {
    if (status.state === 'ready') return Promise.resolve(true);
    if (loadPromise) return loadPromise;

    let instance;
    try {
      instance = ensureWorker();
    } catch (error) {
      announce({ state: 'error', progress: 0, message: error.message || 'Web Worker در دسترس نیست.' });
      return Promise.reject(error);
    }

    announce({ state: 'loading', progress: 0, message: 'در حال دریافت و آماده‌سازی مدل فارسی روی دستگاه…' });
    loadPromise = new Promise(function (resolve, reject) {
      loadResolve = resolve;
      loadReject = reject;
      try {
        instance.postMessage({ type: 'load' });
      } catch (error) {
        loadResolve = null;
        loadReject = null;
        loadPromise = null;
        announce({ state: 'error', progress: 0, message: error.message || 'شروع موتور محلی ناموفق بود.' });
        reject(error);
      }
    });
    return loadPromise;
  }

  async function checkCache() {
    if (status.state === 'ready' || status.state === 'loading') return status.state === 'ready';
    if (!global.caches || typeof global.caches.open !== 'function') {
      announce({ state: 'idle', progress: 0, message: 'حافظهٔ کش مرورگر در دسترس نیست؛ مدل فقط تا پایان نشست قابل استفاده خواهد بود.' });
      return false;
    }
    try {
      const cache = await global.caches.open(CACHE_NAME);
      const hits = await Promise.all(MODEL_URLS.map(function (url) { return cache.match(url); }));
      const cached = hits.every(Boolean);
      announce({
        state: cached ? 'cached' : 'idle',
        progress: cached ? 1 : 0,
        message: cached
          ? 'فایل‌های مدل فارسی قبلاً روی این دستگاه ذخیره شده‌اند.'
          : 'برای بار اول حدود ۴۶ مگابایت دریافت می‌شود؛ پس از آن فایل‌های مدل در کش مرورگر می‌مانند.'
      });
      return cached;
    } catch (error) {
      announce({ state: 'idle', progress: 0, message: 'وضعیت کش قابل بررسی نیست؛ می‌توان دریافت مدل را شروع کرد.' });
      return false;
    }
  }

  function synthesize(text, options) {
    const opts = options || {};
    const token = ++speechToken;
    const cleanText = String(text || '').trim();
    if (!cleanText) return Promise.reject(new Error('متن فارسی خالی است.'));

    return load().then(function () {
      if (token !== speechToken) throw new Error('درخواست گفتار لغو شد.');
      const instance = ensureWorker();
      const id = requestId++;
      activeSpeechId = id;
      return new Promise(function (resolve, reject) {
        pending.set(id, { resolve: resolve, reject: reject });
        try {
          instance.postMessage({
            type: 'speak',
            id: id,
            text: cleanText,
            voice: opts.voice === 'mana' ? 'mana' : 'parisa',
            speed: Math.max(0.7, Math.min(1.4, Number(opts.speed) || 1)),
            pitchShift: 0,
            pitchRange: 1.05
          });
        } catch (error) {
          pending.delete(id);
          activeSpeechId = null;
          reject(error);
        }
      });
    });
  }

  function cancel() {
    speechToken += 1;
    if (activeSpeechId === null || !worker) return;
    const id = activeSpeechId;
    activeSpeechId = null;
    try { worker.postMessage({ type: 'cancel', id: id }); } catch (e) { /* ignore */ }
    const item = pending.get(id);
    if (item) {
      pending.delete(id);
      item.reject(new Error('درخواست گفتار لغو شد.'));
    }
  }

  function getStatus() {
    return Object.assign({}, status);
  }

  global.AOPTinyAva = Object.freeze({
    load: load,
    checkCache: checkCache,
    synthesize: synthesize,
    cancel: cancel,
    getStatus: getStatus,
    modelRevision: MODEL_REVISION
  });
})(window);
