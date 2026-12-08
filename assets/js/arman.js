/* assets/js/arman.js — «آرمان»، دستیار صوتی/متنی LalaMoz (پنل اصلی).
 *
 * معماری: این فایل فقط UI است و هیچ کلید/مدل/حافظه‌ای در مرورگر ندارد.
 *   • ارتباط با بک‌اند: POST /api/v1/arman/message و /audio و /confirm و /cancel
 *   • گفتار (P1): ضبط با MediaRecorder → WAV/WebM به سرور → STT محلی (Faster-Whisper)
 *   • پاسخ صوتی (P2): POST /api/v1/arman/speech → Blob → <audio> پخش می‌شود
 *   • «موز قرمز را بردم» → همان‌جایی که صدا می‌رود (P4): ui_action=commitment-open
 * قواعد AGENTS.md: بدون innerHTML، بدون style inline، RTL، WCAG 2.2 AA،
 * فقط replaceChildren، جای دکمه/ویدیو در این فایل تغییر نمی‌کند.
 */
(function () {
  'use strict';

  var API = '/api/v1/arman';
  var MAX_TEXT = 2000;          // باید با سرور یکی باشد
  var MAX_REC_MS = 60000;       // سقف ضبط
  var MAX_REC_BYTES = 1500000;  // نزدیک سقف سرور (2MB) — قبل از ارسال کنترل می‌شود
  var STATES = {
    ready: 'آماده‌ام — بپرسید یا ضبط کنید',
    listening: 'در حال گوش دادن…',
    transcribing: 'در حال تبدیل صدا به متن…',
    thinking: 'در حال فکر کردن…',
    executing: 'در حال انجام کار…',
    confirming: 'منتظر تأیید شما…',
    speaking: 'در حال پخش پاسخ…',
    error: 'خطایی رخ داد — جزئیات را ببینید',
  };

  var AOP = {
    root: null, input: null, sendBtn: null, micBtn: null, stopBtn: null,
    freshBtn: null, clearBtn: null, list: null, stateEl: null, statusChip: null,
    openBtn: null,
    session: localStorage.getItem('aop_arman_session') || '',
    idemKey: newIdem(),
    recorder: null, chunks: [], recTimer: 0, recStart: 0,
    playing: null, busy: false, status: null,
  };

  function newIdem() {
    // الگوی سرور: ^[A-Za-z0-9._-]{8,64}$ (crypto.randomUUID با خط تیره مناسب است)
    try { return 'aop-' + crypto.randomUUID(); }
    catch (e) { return 'aop-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); }
  }

  function sessionId() {
    return /^\d+$/.test(String(AOP.session || '')) ? parseInt(AOP.session, 10) : null;
  }

  function saveSession(id) {
    AOP.session = id || '';
    try {
      if (id) localStorage.setItem('aop_arman_session', id);
      else localStorage.removeItem('aop_arman_session');
    } catch (e) { /* noop */ }
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }

  /* ───────────────────────── build ───────────────────────── */

  function build() {
    var root = el('div', 'arman-root');
    root.setAttribute('id', 'aop-arman-root');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'دستیار آرمان');
    root.hidden = true;

    var scrim = el('div', 'arman-scrim');
    scrim.addEventListener('click', close);

    var panel = el('div', 'arman-panel');

    /* هدر */
    var head = el('header', 'arman-head');
    var titleWrap = el('div', 'arman-head-titles');
    titleWrap.appendChild(el('h2', 'arman-title', 'آرمان — دستیار هوشمند لالاموز'));
    var chip = el('span', 'arman-chip', '…');
    chip.setAttribute('id', 'aop-arman-chip');
    chip.setAttribute('aria-live', 'polite');
    titleWrap.appendChild(chip);
    head.appendChild(titleWrap);
    var closeBtn = el('button', 'arman-x', '✕');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'بستن دستیار');
    closeBtn.title = 'بستن';
    closeBtn.addEventListener('click', close);
    head.appendChild(closeBtn);
    panel.appendChild(head);

    /* خط وضعیت */
    var stateBar = el('div', 'arman-state');
    stateBar.setAttribute('id', 'aop-arman-state');
    stateBar.setAttribute('aria-live', 'assertive');
    stateBar.appendChild(el('span', 'arman-state-dot'));
    stateBar.appendChild(el('span', 'arman-state-text', STATES.ready));
    panel.appendChild(stateBar);

    /* پیام‌ها */
    var list = el('div', 'arman-list');
    list.setAttribute('id', 'aop-arman-list');
    list.setAttribute('role', 'log');
    list.setAttribute('aria-label', 'گفتگو');
    list.setAttribute('aria-live', 'polite');
    panel.appendChild(list);

    /* ردیف ورودی */
    var inputRow = el('div', 'arman-inputrow');
    var mic = el('button', 'arman-mic');
    mic.type = 'button';
    mic.setAttribute('aria-label', 'ضبط پیام صوتی');
    mic.title = 'ضبط پیام صوتی';
    mic.setAttribute('id', 'aop-arman-mic');
    mic.appendChild(el('span', 'arman-mic-glyph', '🎙'));
    inputRow.appendChild(mic);

    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'arman-input';
    input.setAttribute('id', 'aop-arman-input');
    input.setAttribute('placeholder', 'پیام خود را بنویسید…');
    input.setAttribute('aria-label', 'متن پیام');
    input.maxLength = MAX_TEXT;
    inputRow.appendChild(input);

    var send = el('button', 'arman-send', 'ارسال');
    send.type = 'button';
    send.setAttribute('id', 'aop-arman-send');
    send.setAttribute('aria-label', 'ارسال پیام');
    inputRow.appendChild(send);
    panel.appendChild(inputRow);

    /* ابزارها */
    var tools = el('div', 'arman-tools');
    var stop = el('button', 'arman-tool', 'توقف پخش');
    stop.type = 'button';
    stop.setAttribute('id', 'aop-arman-stop');
    stop.hidden = true;
    stop.setAttribute('aria-label', 'توقف پخش صدا');
    var fresh = el('button', 'arman-tool', 'گفتگوی تازه');
    fresh.type = 'button';
    fresh.setAttribute('id', 'aop-arman-fresh');
    fresh.setAttribute('aria-label', 'شروع گفتگوی تازه');
    var clear = el('button', 'arman-tool arman-tool-warn', 'پاک کردن تاریخچه');
    clear.type = 'button';
    clear.setAttribute('id', 'aop-arman-clear');
    clear.setAttribute('aria-label', 'پاک کردن تاریخچه گفتگو');
    tools.appendChild(stop);
    tools.appendChild(fresh);
    tools.appendChild(clear);
    panel.appendChild(tools);

    var foot = el('div', 'arman-foot',
      'این پنل از چت اصلی و فرمان صوتی هم فعال می‌شود؛ کاشی جداگانه ندارد.');
    panel.appendChild(foot);

    root.appendChild(scrim);
    root.appendChild(panel);
    document.body.appendChild(root);

    AOP.root = root;
    AOP.input = input;
    AOP.sendBtn = send;
    AOP.micBtn = mic;
    AOP.stopBtn = stop;
    AOP.freshBtn = fresh;
    AOP.clearBtn = clear;
    AOP.list = list;
    AOP.stateEl = stateBar;
    AOP.statusChip = chip;

    send.addEventListener('click', onSend);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); onSend(); }
    });
    mic.addEventListener('click', onMic);
    stop.addEventListener('click', stopPlayback);
    fresh.addEventListener('click', newConversation);
    clear.addEventListener('click', clearHistory);
    root.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
  }

  function onDocKeydown(e) {
    if (e.key === 'Escape' && isOpen()) close();
  }

  /* ───────────────────────── state & bubbles ───────────────────────── */

  function setState(key, extra) {
    if (!AOP.stateEl) return;
    var text = STATES[key] || key;
    if (extra) text += ' ' + extra;
    var t = AOP.stateEl.querySelector('.arman-state-text');
    if (t) t.textContent = text;
    AOP.stateEl.setAttribute('data-state', key);
    AOP.root.setAttribute('data-state', key);
  }

  function setBusy(b) {
    AOP.busy = b;
    if (!AOP.sendBtn) return; /* پنل هنوز ساخته نشده (مثلاً از مسیر صوتی) */
    AOP.sendBtn.disabled = b;
    AOP.micBtn.disabled = b;
    AOP.input.disabled = b;
  }

  function addBubble(kind, text, meta) {
    var wrap = el('div', 'arman-msg arman-msg-' + kind);
    if (meta) wrap.setAttribute('data-meta', meta);
    wrap.appendChild(el('div', 'arman-bubble', text));
    AOP.list.appendChild(wrap);
    AOP.list.scrollTop = AOP.list.scrollHeight;
    return wrap;
  }

  function addConfirmCard(msgId, summary, token, expiresAt) {
    removeConfirmCards();
    var card = el('div', 'arman-confirm');
    card.setAttribute('data-token', token);
    card.appendChild(el('div', 'arman-confirm-title', 'تأیید لازم است'));
    card.appendChild(el('div', 'arman-confirm-sum', summary));
    var row = el('div', 'arman-confirm-row');
    var yes = el('button', 'arman-confirm-yes', 'تأیید می‌کنم');
    yes.type = 'button';
    yes.setAttribute('aria-label', 'تأیید اجرای عملیات');
    var no = el('button', 'arman-confirm-no', 'لغو');
    no.type = 'button';
    no.setAttribute('aria-label', 'لغو عملیات');
    row.appendChild(yes);
    row.appendChild(no);
    card.appendChild(row);
    var exp = el('div', 'arman-confirm-exp', '');
    if (expiresAt) {
      try {
        var d = new Date(expiresAt);
        exp.textContent = 'اعتبار تا ' + d.toLocaleTimeString('fa-IR');
      } catch (e) { exp.hidden = true; }
    }
    card.appendChild(exp);
    yes.addEventListener('click', function () { doConfirm(token, yes, no); });
    no.addEventListener('click', function () { doCancel(token, card); });
    AOP.list.appendChild(card);
    AOP.list.scrollTop = AOP.list.scrollHeight;
    setState('confirming');
  }

  function removeConfirmCards() {
    var cards = AOP.list.querySelectorAll('.arman-confirm');
    for (var i = 0; i < cards.length; i++) cards[i].remove();
  }

  /* ───────────────────────── networking ───────────────────────── */

  function csrfToken() {
    var m = document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/);
    return m ? m[1] : '';
  }

  function apiPost(path, body, idem) {
    var headers = { 'X-CSRFToken': csrfToken() };
    var opts = { method: 'POST', credentials: 'same-origin', headers: headers };
    if (idem) headers['Idempotency-Key'] = idem;
    if (body instanceof FormData) {
      opts.body = body;
    } else {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(API + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) {
          var err = new Error(data.code || ('http_' + r.status));
          err.status = r.status;
          err.code = data.code || '';
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  function onSend() {
    var text = (AOP.input.value || '').trim();
    if (!text || AOP.busy) return;
    if (text.length > MAX_TEXT) { addBubble('error', 'پیام خیلی طولانی است.'); return; }
    AOP.input.value = '';
    addBubble('user', text);
    sendText(text);
  }

  /* ── آرمان محلی: وقتی سرور در دسترس نیست، مدل دستگاه جایگزین صادقانه می‌شود ── */
  function localFallbackThen(text, onOk, onFail) {
    if (!window.AOPArmanLocal || typeof window.AOPArmanLocal.ask !== 'function') { onFail(); return; }
    window.AOPArmanLocal.ask(text).then(onOk, function () { onFail(); });
  }
  window.addEventListener('aop:arman-local', function (ev) {
    var d = ev && ev.detail;
    if (d && d.message && AOP.busy) setState('thinking', '· ' + d.message);
  });

  /* درخواست عمومی برای پل‌های بیرونی (فرمان صوتی): بدون باز کردن پنل. */
  function askAssistant(text, done) {
    var retried = false, fin = false;
    function finish(err, data) {
      if (fin) return;
      fin = true;
      setState('ready');
      setBusy(false);
      try { done(err, data); } catch (e) { /* noop */ }
    }
    function ensureCsrf() {
      if (csrfToken()) return Promise.resolve();
      return fetch('/api/v1/auth/csrf/', { credentials: 'same-origin' }).catch(function () {});
    }
    function attempt() {
      return ensureCsrf()
        .then(function () { return apiPost('/message/', { text: text, session_id: sessionId() }, AOP.idemKey); })
        .then(function (data) {
          AOP.idemKey = newIdem();
          if (data.session_id) saveSession(data.session_id);
          if (data.ui_action === 'commitment-open') {
            try { window.dispatchEvent(new CustomEvent('aop:commitment-open', { detail: {} })); } catch (e) { /* noop */ }
          }
          if (data.pending && data.pending.token && AOP.root) open();
          finish(null, data);
        })
        .catch(function (err) {
          err = err || new Error('net');
          if (!retried && (err.status === 404 || (err.status === 403 && err.code !== 'not_authenticated'))) {
            retried = true;
            if (err.status === 404) saveSession('');
            else document.cookie = 'csrftoken=; Max-Age=0; path=/';
            return attempt();
          }
          /* شکست سرور → تلاش مدل محلی (فقط برای خطاهای جایگزین‌پذیر)؛
             در صورت شکست محلی، همان خطای اصلیِ سرور صادقانه نمایش داده می‌شود. */
          var fallbackable = window.AOPArmanLocal && window.AOPArmanLocal.canFallback && window.AOPArmanLocal.canFallback(err);
          if (fallbackable) {
            localFallbackThen(text, function (data) { finish(null, data); }, function () { finish(err); });
          } else {
            /* 401 بدون ورود: دروازهٔ حساب را باز کن (بازآزمایی با همان عبارت را پل صوتی اضافه می‌کند). */
            if (err && (err.status === 401 || err.code === 'not_authenticated') && window.AOPAuthUI) {
              window.AOPAuthUI.open();
            }
            finish(err);
          }
        });
    }
    setBusy(true);
    setState('thinking');
    attempt();
  }

  function sendText(text) {
    setBusy(true);
    setState('thinking');
    apiPost('/message/', { text: text, session_id: sessionId() }, AOP.idemKey)
      .then(function (data) { AOP.idemKey = newIdem(); handleReply(data); })
      .catch(function (err) {
        var showServerError = function () {
          handleApiError(err);
          /* 401 بدون ورود: دروازهٔ حساب را باز کن؛ بعد از ورود همان متن دوباره ارسال شود. */
          if (err && err.status === 401 && window.AOPAuthUI) {
            window.AOPAuthUI.open(function () { sendText(text); });
          }
        };
        if (window.AOPArmanLocal && window.AOPArmanLocal.canFallback && window.AOPArmanLocal.canFallback(err)) {
          localFallbackThen(text, function (data) { handleReply(data); }, showServerError);
        } else {
          showServerError();
        }
      })
      .then(function () { setBusy(false); });
  }

  function handleReply(data) {
    if (data.session_id) saveSession(data.session_id);
    if (data.transcript) addBubble('user', data.transcript, 'صوتی');
    if (data.reply) addBubble('assistant', data.reply, data.source === 'local' ? 'پاسخ محلی' : '');
    if (data.reply && data.transcript && data.message_id && !(data.pending && data.pending.token)) speak(data.message_id, null);
    if (data.ui_action === 'commitment-open') {
      // همان مسیر P4: صوت/متن → باز شدن تعهد روزانه (بدون دکمه نمایشی)
      try { window.dispatchEvent(new CustomEvent('aop:commitment-open', { detail: {} })); } catch (e) { /* noop */ }
      try { window.dispatchEvent(new Event('aop:commitment-daily-open')); } catch (e) { /* noop */ }
    }
    if (data.pending && data.pending.token) {
      addConfirmCard(data.message_id || '', data.pending.summary || '', data.pending.token, data.pending.expires_at);
      return;
    }
    removeConfirmCards();
    if (!AOP.playing) setState('ready');
  }

  function handleApiError(err) {
    var msg;
    var code = err.code || (err.data && err.data.code) || '';
    switch (err.status) {
      case 400: msg = (err.data && err.data.detail) || 'درخواست نامعتبر است.'; break;
      case 401:
      case 403: msg = 'برای استفاده از آرمان ابتدا وارد حساب خود شوید.'; break;
      case 404: msg = 'نشست پیدا نشد؛ گفتگوی تازه شروع شد.'; saveSession(''); break;
      case 409: msg = (err.data && err.data.detail) || 'این عملیات قبلاً انجام یا لغو شده است.'; break;
      case 422: msg = 'هیچ صدایی تشخیص داده نشد؛ دوباره صحبت کنید.'; break;
      case 413: msg = 'فایل صوتی خیلی بزرگ است (سقف ' + Math.round(MAX_REC_BYTES / 1000) + ' کیلوبایت).'; break;
      case 429: msg = 'درخواست‌ها زیاد است؛ چند لحظه بعد دوباره تلاش کنید.'; break;
      case 500: msg = 'خطای داخلی سرور؛ گزارش ثبت شد.'; break;
      case 502: msg = 'سرویس گفتار پاسخ نداد (متن/صدا ناقص).'; break;
      case 503: msg = 'دستیار یا گفتار موقتاً در دسترس نیست — جزئیات را از مدیر بخواهید.'; break;
      default: msg = 'ارتباط برقرار نشد؛ اینترنت را بررسی کنید.';
    }
    if (code === 'speech_busy') msg = 'یک پردازش صوتی دیگر در جریان است؛ لحظه‌ای صبر کنید.';
    if ((code === 'brain_unavailable' || code === 'stt_unavailable') && err.data && err.data.detail) msg = err.data.detail;
    addBubble('error', msg);
    setState('error');
    setTimeout(function () { setState('ready'); }, 3500);
  }

  function doConfirm(token, yesBtn, noBtn) {
    yesBtn.disabled = true;
    noBtn.disabled = true;
    setState('executing');
    apiPost('/confirm/', { token: token }, newIdem())
      .then(function (data) {
        removeConfirmCards();
        addBubble('system', data.reply || 'انجام شد ✓');
        setState('ready');
      })
      .catch(function (err) {
        if (err.status === 409 && err.code === 'expired') {
          removeConfirmCards(); addBubble('error', 'مهلت تأیید تمام شد؛ دوباره درخواست دهید.'); setState('ready'); return;
        }
        yesBtn.disabled = false; noBtn.disabled = false;
        handleApiError(err);
      });
  }

  function doCancel(token, card) {
    setState('executing');
    apiPost('/cancel/', { token: token }, newIdem())
      .then(function () {
        card.remove();
        addBubble('system', 'لغو شد؛ هیچ اجرایی نداشت.');
        setState('ready');
      })
      .catch(function (err) {
        if (err.status === 409) { card.remove(); addBubble('system', 'دیگر قابل لغو نبود.'); setState('ready'); return; }
        handleApiError(err);
      });
  }

  /* ───────────────────────── speech out (P2) ───────────────────────── */

  function speak(messageId, sourceBubble) {
    if (!messageId) return;
    stopPlayback();
    setState('speaking');
    if (AOP.stopBtn) AOP.stopBtn.hidden = false;
    var headers = { 'X-CSRFToken': csrfToken(), 'Content-Type': 'application/json' };
    fetch(API + '/speech/', {
      method: 'POST', credentials: 'same-origin', headers: headers,
      body: JSON.stringify({ message_id: messageId }),
    }).then(function (r) {
      if (!r.ok) throw new Error('speech_' + r.status);
      return r.blob();
    }).then(function (blob) {
      var url = URL.createObjectURL(blob);
      var audio = new Audio(url);
      AOP.playing = { audio: audio, url: url };
      audio.addEventListener('ended', function () { stopPlayback(); });
      audio.addEventListener('error', function () { stopPlayback(); });
      if (sourceBubble) sourceBubble.setAttribute('data-audible', '1');
      var p = audio.play();
      if (p && p.catch) p.catch(function () { stopPlayback(); });
    }).catch(function () {
      if (AOP.list) addBubble('error', 'پخش صدا ممکن نشد (سرویس TTS در دسترس نیست).');
      stopPlayback();
    });
  }

  function stopPlayback() {
    if (AOP.playing) {
      try { AOP.playing.audio.pause(); } catch (e) { /* noop */ }
      try { URL.revokeObjectURL(AOP.playing.url); } catch (e) { /* noop */ }
      AOP.playing = null;
    }
    if (AOP.stopBtn) AOP.stopBtn.hidden = true;
    if (AOP.root && AOP.root.getAttribute('data-state') === 'speaking') setState('ready');
  }

  /* ───────────────────────── speech in (P1) ───────────────────────── */

  function onMic() {
    if (AOP.busy) return;
    if (AOP.recorder && AOP.recorder.state === 'recording') { stopRecording(); return; }
    if (!navigator.mediaDevices || !window.MediaRecorder) {
      addBubble('error', 'مرورگر شما ضبط صدا را پشتیبانی نمی‌کند؛ متنی بنویسید.');
      return;
    }
    navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      .then(function (stream) {
        var mime = '';
        if (window.MediaRecorder.isTypeSupported) {
          if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) mime = 'audio/webm;codecs=opus';
          else if (MediaRecorder.isTypeSupported('audio/webm')) mime = 'audio/webm';
          else if (MediaRecorder.isTypeSupported('audio/mp4')) mime = 'audio/mp4';
        }
        var rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
        AOP.recorder = rec;
        AOP.chunks = [];
        AOP.recStart = Date.now();
        rec.ondataavailable = function (e) { if (e.data && e.data.size) AOP.chunks.push(e.data); };
        rec.onstop = function () {
          stream.getTracks().forEach(function (t) { t.stop(); });
          var blob = new Blob(AOP.chunks, { type: rec.mimeType || 'audio/webm' });
          AOP.recorder = null;
          sendAudio(blob);
        };
        rec.start();
        setState('listening');
        AOP.micBtn.setAttribute('data-recording', '1');
        AOP.micBtn.setAttribute('aria-label', 'توقف ضبط');
        AOP.recTimer = setTimeout(stopRecording, MAX_REC_MS);
      })
      .catch(function () {
        addBubble('error', 'دسترسی به میکروفون داده نشد؛ از تنظیمات مرورگر اجازه دهید.');
        setState('ready');
      });
  }

  function stopRecording() {
    if (!AOP.recorder || AOP.recorder.state !== 'recording') return;
    clearTimeout(AOP.recTimer);
    try { AOP.recorder.stop(); } catch (e) { /* noop */ }
    AOP.micBtn.removeAttribute('data-recording');
    AOP.micBtn.setAttribute('aria-label', 'ضبط پیام صوتی');
    setState('transcribing');
  }

  function sendAudio(blob) {
    if (!blob.size) { addBubble('error', 'صدایی ضبط نشد.'); setState('ready'); return; }
    if (blob.size > MAX_REC_BYTES) {
      addBubble('error', 'صدای ضبط‌شده خیلی بلند است؛ کوتاه‌تر صحبت کنید.');
      setState('ready');
      return;
    }
    setBusy(true);
    setState('transcribing');
    var form = new FormData();
    form.append('audio', blob, 'arman-rec.' + ((blob.type || '').indexOf('mp4') >= 0 ? 'm4a' : 'webm'));
    if (sessionId()) form.append('session_id', sessionId());
    apiPost('/audio/', form, AOP.idemKey)
      .then(function (data) { AOP.idemKey = newIdem(); handleReply(data); })
      .catch(function (err) { handleApiError(err); })
      .then(function () { setBusy(false); });
  }

  /* ───────────────────────── history / status / session ───────────────────────── */

  function apiGet(path) {
    return fetch(API + path, { credentials: 'same-origin', headers: { 'X-CSRFToken': csrfToken() } })
      .then(function (r) { return r.json().catch(function () { return {}; }); });
  }

  function loadStatus() {
    apiGet('/status/').then(function (data) {
      AOP.status = data;
      var ok = !!(data && data.enabled && data.brain && data.brain.available);
      var chip = AOP.statusChip;
      chip.textContent = ok ? 'آنلاین' : 'غیرفعال';
      chip.setAttribute('data-ok', ok ? '1' : '0');
      chip.title = 'مغز: ' + (data.brain && data.brain.available ? 'آماده' : 'در دسترس نیست') +
        ' · گفتار: ' + (data.speech && data.speech.stt && data.speech.stt.available ? 'آماده' : 'در دسترس نیست');
      if (!ok) addBubble('system', 'دستیار فعلاً در دسترس نیست؛ کمی بعد دوباره تلاش کنید.');
    }).catch(function () {
      AOP.statusChip.textContent = 'نامشخص';
      AOP.statusChip.setAttribute('data-ok', '0');
    });
  }

  function loadHistory() {
    var url = '/history/' + (sessionId() ? ('?session_id=' + sessionId()) : '');
    apiGet(url).then(function (data) {
      if (data && data.code === 'not_found') { saveSession(''); return loadHistory(); }
      AOP.list.replaceChildren();
      removeConfirmCards();
      var msgs = (data && data.messages) || [];
      if (!msgs.length) {
        addBubble('system', 'هنوز گفتگویی نیست. بپرسید: «امروز چه کارهایی دارم؟» یا میکروفون را بزنید و بگویید «موز قرمز را بردم».');
        return;
      }
      for (var i = 0; i < msgs.length; i++) {
        var m = msgs[i];
        if (m.role === 'user') addBubble('user', m.content, m.kind === 'audio' ? 'صوتی' : null);
        else if (m.role === 'assistant') addBubble(m.is_error ? 'error' : 'assistant', m.content);
      }
      if (data.session_id) saveSession(data.session_id);
      setState('ready');
    }).catch(function () {
      AOP.list.replaceChildren();
      addBubble('system', 'تاریخچه بارگذاری نشد؛ می‌توانید از نو شروع کنید.');
    });
  }

  function newConversation() {
    stopPlayback();
    saveSession('');
    AOP.idemKey = newIdem();
    AOP.list.replaceChildren();
    removeConfirmCards();
    addBubble('system', 'گفتگوی تازه شروع شد.');
    setState('ready');
    AOP.input.focus();
  }

  function clearHistory() {
    if (!sessionId()) { addBubble('system', 'چیزی برای پاک کردن نیست.'); return; }
    var headers = { 'X-CSRFToken': csrfToken(), 'Content-Type': 'application/json' };
    fetch(API + '/history/', {
      method: 'DELETE', credentials: 'same-origin', headers: headers,
      body: JSON.stringify({ session_id: sessionId() }),
    }).then(function (r) {
      if (!r.ok && r.status !== 204) throw new Error('' + r.status);
      saveSession('');
      AOP.list.replaceChildren();
      removeConfirmCards();
      addBubble('system', 'تاریخچه این گفتگو پاک شد.');
      setState('ready');
    }).catch(function () { addBubble('error', 'پاک کردن تاریخچه ممکن نشد.'); });
  }

  /* ───────────────────────── open / close ───────────────────────── */

  function open() {
    if (!AOP.root) build();
    document.addEventListener('keydown', onDocKeydown, true);
    AOP.root.hidden = false;
    document.documentElement.setAttribute('data-arman-open', '1');
    loadStatus();
    loadHistory();
    setState('ready');
    AOP.input.focus();
  }

  function close() {
    document.removeEventListener('keydown', onDocKeydown, true);
    stopPlayback();
    if (AOP.recorder && AOP.recorder.state === 'recording') stopRecording();
    if (AOP.root) AOP.root.hidden = true;
    document.documentElement.removeAttribute('data-arman-open');
    if (AOP.openBtn) { try { AOP.openBtn.focus(); } catch (e) { /* noop */ } }
  }

  function isOpen() { return !!AOP.root && !AOP.root.hidden; }

  /* ───────────────────────── export ───────────────────────── */

  window.AOPArman = {
    open: function () { open(); },
    ask: function (text, done) { askAssistant(String(text || '').trim(), done || function () {}); },
    close: function () { close(); },
    isOpen: isOpen,
    speak: function (messageId, bubble) { speak(messageId, bubble); },
    // رابط کوتاه‌شدن مسیر: «موز قرمز را بردم» → ui_action=commitment-open
    applyUiAction: function (uiAction, messageId) {
      if (uiAction === 'commitment-open') {
        try { window.dispatchEvent(new CustomEvent('aop:commitment-open', { detail: {} })); } catch (e) { /* noop */ }
        try { window.dispatchEvent(new Event('aop:commitment-daily-open')); } catch (e) { /* noop */ }
        return true;
      }
      if (uiAction === 'speak' && messageId) { speak(messageId, null); return true; }
      return false;
    },
  };
})();
