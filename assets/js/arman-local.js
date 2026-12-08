/* آرمانِ محلی — مدل زبانی کوچک روی CPU دستگاه کاربر (WASM، بدون WebGPU الزامی).
   چرا؟ وقتی سرور در دسترس نیست (قطعی شبکه/خطای سرور/سقف نرخ)، به‌جای شکستِ
   غیرصادقانه، یک پاسخ واقعیِ برچسب‌خوردهٔ «محلی» بدهیم. سرور همچنان اولویت اول است.

   قواعد (تعهدات آرمان):
   - فقط با رضایت صریح کاربر دانلود می‌شود (≈۵۱۲MB یک‌بار، سپس آفلاین).
   - هیچ داده‌ای از گفتگو به مدل یا جای دیگر فرستاده نمی‌شود؛ همه‌چیز همین‌جاست.
   - پاسخ هرگز به‌جای سرور جا زده نمی‌شود: `source: 'local'` + برچسب ظاهری/صوتی.
   - مدل محلی فقط «گفتگو» است؛ ابزار/اعمال (ماموریت، تعهد و…) فقط از مسیر سرور.
   - بدون CDN خارجی: runtime داخل `vendor/ai` است؛ وزن‌ها از HF با آینهٔ پشتیبان.

   تست: scripts/test_arman_local.mjs (با هوک `window.__AOP_LOCAL_HOOK__` —
   دانلود واقعی مدل در CI انجام نمی‌شود و ادعای استنتاج واقعی نداریم). */
(function () {
  'use strict';

  var CFG = {
    repo: 'onnx-community/Qwen2.5-0.5B-Instruct',
    dtype: 'int8', /* در این مخزن کوچک‌ترین فایلِ باکیفیت: 512MB (q4 با جاسازی fp32 بزرگ‌تر است) */
    hosts: ['https://huggingface.co/', 'https://hf-mirror.com/'],
    modelFile: 'onnx/model_int8.onnx',
    approxMB: 512,
    maxNewTokens: 160,
    consentKey: 'aop.arman.local.consent.v1',
    system:
      'تو «آرمان» هستی، دستیار فارسیِ پلتفرم LaLaMoz. ' +
      'کوتاه و صمیمی جواب بده؛ حداکثر سه جمله؛ فقط فارسی بنویس. ' +
      'تو فقط گفتگو می‌کنی و هیچ کاری را انجام نمی‌دهی؛ هرگز ادعای انجام کاری نکن. ' +
      'اگر اطلاعات کافی نداری، صادقانه بگو.'
  };

  var state = {
    generator: null,
    loading: null,      /* Promise بارگذاری در جریان (تک‌بار) */
    hostIdx: 0,
    proxy: true,        /* نخست تلاش با worker جدا؛ شکست → بدون proxy */
    consented: false,
    lastPercent: -1,
    lastEmit: 0
  };

  function emit(detail) {
    try {
      window.dispatchEvent(new CustomEvent('aop:arman-local', { detail: detail }));
    } catch (e) { /* noop */ }
  }

  function fail(code, message) {
    var err = new Error(message);
    err.code = code;
    err.local = true;
    return err;
  }

  /* ── رضایت: فقط وقتی مدل واقعاً در کش نیست ─────────────────────────── */
  function modelCached() {
    if (!window.caches || typeof window.caches.open !== 'function') return Promise.resolve(false);
    var urls = CFG.hosts.map(function (h) {
      return h + CFG.repo + '/resolve/main/' + CFG.modelFile;
    });
    return window.caches.open('transformers-cache').then(function (cache) {
      return Promise.all(urls.map(function (u) {
        return cache.match(u).catch(function () { return null; });
      })).then(function (hits) { return hits.some(Boolean); });
    }).catch(function () { return false; });
  }

  function consentGranted() {
    try { return window.localStorage.getItem(CFG.consentKey) === 'granted'; }
    catch (e) { return false; }
  }

  function saveConsent() {
    try { window.localStorage.setItem(CFG.consentKey, 'granted'); } catch (e) { /* noop */ }
  }

  function askConsent() {
    if (consentGranted()) return Promise.resolve(true);
    return modelCached().then(function (hit) {
      if (hit) { saveConsent(); return true; }
      return new Promise(function (resolve) {
        var gate = document.createElement('div');
        gate.className = 'aop-auth-gate';
        var card = document.createElement('section');
        card.className = 'aop-dialog aop-auth-card aop-local-card';
        card.setAttribute('role', 'dialog');
        card.setAttribute('aria-modal', 'true');
        card.setAttribute('aria-labelledby', 'aop-local-title');

        var title = document.createElement('h2');
        title.id = 'aop-local-title';
        title.className = 'aop-auth-title';
        title.textContent = 'مدل محلی آرمان';

        var body = document.createElement('p');
        body.className = 'aop-auth-note aop-local-body';
        body.textContent =
          'سرور در دسترس نیست. برای ادامهٔ گفتگو بدون اینترنت، یک مدل کوچکِ متن‌باز ' +
          '(حدود ' + CFG.approxMB + ' مگابایت، فقط یک بار) روی همین دستگاه دانلود و ذخیره می‌شود؛ ' +
          'بعداً بدون شبکه هم کار می‌کند. گفتگوهایت به هیچ‌جا فرستاده نمی‌شود.';

        var mem = navigator.deviceMemory;
        if (typeof mem === 'number' && mem < 4) {
          var warn = document.createElement('p');
          warn.className = 'aop-auth-err';
          warn.textContent = 'این دستگاه ' + mem + ' گیگابایت حافظه دارد؛ ممکن است مدل اجرا نشود (تلاش می‌کنیم و صادقانه می‌گوییم).';
          card.appendChild(title); card.appendChild(body); card.appendChild(warn);
        } else {
          card.appendChild(title); card.appendChild(body);
        }

        var row = document.createElement('div');
        row.className = 'aop-auth-tabs aop-local-row';
        var yes = document.createElement('button');
        yes.type = 'button';
        yes.className = 'aop-auth-submit';
        yes.textContent = 'دانلود و فعال‌سازی';
        var no = document.createElement('button');
        no.type = 'button';
        no.className = 'aop-auth-tab';
        no.textContent = 'فعلاً نه';
        row.appendChild(yes); row.appendChild(no);
        card.appendChild(row);
        gate.appendChild(card);
        document.body.appendChild(gate);

        function done(ok) {
          try { gate.remove(); } catch (e) { /* noop */ }
          if (ok) saveConsent();
          resolve(ok);
        }
        yes.addEventListener('click', function () { done(true); });
        no.addEventListener('click', function () { done(false); });
        gate.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') { ev.stopPropagation(); done(false); } });
        window.setTimeout(function () { try { yes.focus({ preventScroll: true }); } catch (e) { yes.focus(); } }, 40);
      });
    });
  }

  /* ── بارگذاری runtime + مدل (تک‌بار، با پلکان proxy و میزبان) ───────── */
  function progressCb(p) {
    if (!p || p.status !== 'progress') return;
    var now = Date.now();
    if (p.file && p.file.indexOf('model_') === 0 && typeof p.total === 'number' && p.total > 0) {
      var pct = Math.max(0, Math.min(100, Math.round((p.loaded / p.total) * 100)));
      if (pct !== state.lastPercent && now - state.lastEmit > 400) {
        state.lastPercent = pct; state.lastEmit = now;
        emit({ phase: 'download', percent: pct, message: 'دانلود مدل محلی ' + pct + '٪' });
      }
    }
  }

  function importRuntime() {
    /* مسیر نسبی به همین ماژول: assets/js/arman-local.js → assets/js/vendor/ai/ */
    return import('./vendor/ai/transformers.min.js').then(function (T) {
      var env = T.env;
      env.allowLocalModels = false;
      env.allowRemoteModels = true;
      try { env.useBrowserCache = !!(window.caches); } catch (e) { env.useBrowserCache = false; }
      var wasm = env.backends && env.backends.onnx && env.backends.onnx.wasm;
      if (wasm) {
        wasm.numThreads = 1; /* بدون COOP/COEP روی همهٔ مرورگرها */
        wasm.proxy = state.proxy;
        var base = new URL('./vendor/ai/', import.meta.url).href;
        wasm.wasmPaths = { wasm: base + 'ort-wasm-simd-threaded.wasm', mjs: base + 'ort-wasm-simd-threaded.mjs' };
      }
      return T;
    });
  }

  function tryHosts(T) {
    var lastErr = null;
    function attempt() {
      if (state.hostIdx >= CFG.hosts.length) {
        return Promise.reject(lastErr || fail('local_unavailable', 'منبع مدل در دسترس نیست.'));
      }
      T.env.remoteHost = CFG.hosts[state.hostIdx];
      emit({ phase: 'loading', message: 'آماده‌سازی مدل محلی…' });
      return T.pipeline('text-generation', CFG.repo, {
        dtype: CFG.dtype,
        progress_callback: progressCb
      }).catch(function (err) {
        lastErr = err;
        state.hostIdx += 1;
        return attempt();
      });
    }
    return attempt();
  }

  function loadGenerator() {
    if (state.generator) return Promise.resolve(state.generator);
    if (state.loading) return state.loading;

    var hook = window.__AOP_LOCAL_HOOK__;
    if (hook && typeof hook.createPipeline === 'function') {
      state.loading = hook.createPipeline(CFG).then(function (gen) {
        state.generator = gen;
        state.loading = null;
        return gen;
      });
      return state.loading;
    }

    state.loading = importRuntime()
      .then(function (T) {
        return tryHosts(T).catch(function (err) {
          /* پلکان proxy: اگر worker مشکل داشت، دوباره بدون proxy. */
          if (state.proxy) {
            state.proxy = false;
            state.hostIdx = 0;
            state.generator = null;
            emit({ phase: 'loading', message: 'تلاش بدون worker…' });
            return importRuntime().then(tryHosts);
          }
          throw err;
        });
      })
      .then(function (gen) {
        state.generator = gen;
        state.loading = null;
        emit({ phase: 'ready', message: 'مدل محلی آماده است' });
        return gen;
      })
      .catch(function (err) {
        state.loading = null;
        state.generator = null;
        throw err;
      });
    return state.loading;
  }

  /* ── پرسش و پاسخ ───────────────────────────────────────────────────── */
  function extractReply(out) {
    try {
      var first = Array.isArray(out) ? out[0] : out;
      var gen = first && first.generated_text;
      var last = Array.isArray(gen) ? gen[gen.length - 1] : gen;
      var text = last && typeof last.content === 'string' ? last.content : '';
      return text.trim();
    } catch (e) { return ''; }
  }

  function ask(text) {
    var q = String(text || '').slice(0, 1500);
    if (!q) return Promise.reject(fail('local_empty', 'پرسش خالی است.'));
    return askConsent().then(function (ok) {
      if (!ok) throw fail('local_declined', 'مدل محلی فعال نشد؛ پاسخ سرور در دسترس نیست.');
      emit({ phase: 'prepare', message: 'در حال آماده‌سازی مدل محلی…' });
      return loadGenerator();
    }).then(function (gen) {
      emit({ phase: 'generate', message: 'پردازش محلی…' });
      var messages = [
        { role: 'system', content: CFG.system },
        { role: 'user', content: q }
      ];
      var opts = {
        max_new_tokens: CFG.maxNewTokens,
        do_sample: true,
        temperature: 0.7,
        top_p: 0.9,
        repetition_penalty: 1.1
      };
      if (window.__AOP_LOCAL_HOOK__ && typeof window.__AOP_LOCAL_HOOK__.generate === 'function') {
        return window.__AOP_LOCAL_HOOK__.generate(messages, opts);
      }
      return gen(messages, opts);
    }).then(function (out) {
      var reply = extractReply(out);
      if (!reply) throw fail('local_empty', 'مدل محلی پاسخی تولید نکرد.');
      emit({ phase: 'done', message: '' });
      return {
        reply: reply,
        source: 'local',
        session_id: null,
        message_id: null,
        action: null,
        pending: null,
        ui_action: null
      };
    }).catch(function (err) {
      if (err && err.local) throw err;
      emit({ phase: 'error', message: '' });
      throw fail('local_unavailable', 'مدل محلی اجرا نشد؛ ' + ((err && err.message) ? String(err.message).slice(0, 120) : 'جزئیات نامشخص.'));
    });
  }

  /* آیا شکستِ سرور از نوعی است که مدل محلی می‌تواند جایگزین شود؟
     (401/403 و خطاهای اعتبارسنجی اینجا نیستند: محلی مشکل حساب را حل نمی‌کند.) */
  function canFallback(err) {
    if (!err) return false;
    var st = err.status;
    if (st === 401 || st === 403 || st === 400 || st === 404 || st === 409 || st === 413 || st === 422) return false;
    if (st === 0) return true; /* قطع شبکه/timeout مرورگر */
    if (typeof st === 'number') return st === 429 || st >= 500;
    /* بدون status: خطای شبکه/timeout */
    return true;
  }

  window.AOPArmanLocal = {
    ask: ask,
    canFallback: canFallback,
    config: CFG,
    isReady: function () { return !!state.generator; }
  };
})();
