/* AOP Auth Gate — ورود/ثبت‌نام + پنل حساب، فقط در پوستهٔ اصلی (index.html).
 *
 * چرا بازنویسی شد:
 *  - این فایل قبلاً در aop-entry.html هم بارگذاری می‌شد، پس کارت ورود/ثبت‌نام روی
 *    «ورود به هسته» (آنبوردینگ) می‌افتاد و آنبوردینگ اصلاً دیده نمی‌شد.
 *  - هر کادر به‌صورت label>input بدون for/id ساخته می‌شد؛ در بعضی مرورگرهای موبایل
 *    (و با خوانندهٔ صفحه) برچسب‌ها تکراری/چسبیده خوانده می‌شدند و چیدمان می‌شکست.
 *    حالا هر ورودی id و نام مستقل دارد و برچسب با for به آن وصل است.
 *  - دادهٔ محلیِ آنبوردینگ پس از اولین ورود/ثبت‌نام به حساب منتقل می‌شود (بدون
 *    پنجرهٔ اضافه)، چون آنبوردینگ «مالک» پروفایل تازه است.
 *
 * رفتار:
 *  - فقط index.html (پوستهٔ اصلی) دروازه را می‌سازد؛ در aop-entry.html هیچ کاری نمی‌کند.
 *  - اگر بک‌اند در دسترس نباشد (GitHub Pages/آفلاین) یا ثبت‌نام بسته باشد، حالت
 *    خودکار انتخاب می‌شود: «بدون حساب» (اعلام‌شده، بدون پنهان‌کاری).
 */
(function () {
  'use strict';
  var root = typeof window !== 'undefined' ? window : globalThis;
  var doc = root.document;
  if (!doc || !root.AOPApi || !root.AOPSync) return;

  /* فقط در پوستهٔ اصلی؛ صفحهٔ آنبوردینگ هرگز دروازه نمی‌سازد. */
  var shell = doc.body ? doc.body.getAttribute('data-aop-shell') : '';
  if (shell !== 'main') return;

  var STATE_KEY = 'aop.state.v1';
  var MIGRATED_KEY = 'aop.migrated.local.v1';
  var els = {};
  var mode = 'unknown'; /* unknown | static | backend */
  var healthCache = null;
  var currentUser = null;
  var gateView = 'login';
  var resetPair = null;
  var booted = false;

  /* ───────────────────────── ساخت DOM ───────────────────────── */
  function field(id, name, label, opts) {
    opts = opts || {};
    var attrs = [
      'id="' + id + '"',
      'name="' + name + '"',
      'type="' + (opts.type || 'text') + '"',
      opts.autocomplete ? 'autocomplete="' + opts.autocomplete + '"' : '',
      opts.required ? 'required' : '',
      opts.minlength ? 'minlength="' + opts.minlength + '"' : '',
      opts.maxlength ? 'maxlength="' + opts.maxlength + '"' : '',
      opts.dirltr ? 'dir="ltr"' : '',
      opts.inputmode ? 'inputmode="' + opts.inputmode + '"' : '',
      opts.capitalize === false ? 'autocapitalize="none"' : '',
      opts.spellcheck === false ? 'spellcheck="false"' : '',
      opts.placeholder ? 'placeholder="' + opts.placeholder + '"' : '',
      opts.hint ? 'aria-describedby="' + id + '-hint"' : ''
    ].filter(Boolean).join(' ');
    return '<div class="aop-field">' +
      '<label for="' + id + '">' + label + (opts.hint ? ' <span class="aop-opt">' + opts.hint + '</span>' : '') + '</label>' +
      '<input ' + attrs + '>' +
      (opts.note ? '<p class="aop-help" id="' + id + '-hint">' + opts.note + '</p>' : '') +
      '</div>';
  }

  function build() {
    var wrap = doc.createElement('div');
    wrap.innerHTML =
      '<div id="aop-auth-gate" class="aop-auth-gate" role="dialog" aria-modal="true" aria-labelledby="aop-auth-title" hidden>' +
        '<div class="aop-auth-card" role="document">' +
          '<h1 id="aop-auth-title" class="aop-auth-title">ورود به <span class="aop-auth-wordmark">LaLaMoz</span></h1>' +
          '<p class="aop-auth-sub" id="aop-auth-sub">داده‌هایت در حساب خودت روی سرور ذخیره می‌شوند.</p>' +
          '<div class="aop-auth-tabs" role="tablist" aria-label="ورود یا ساخت حساب">' +
            '<button type="button" role="tab" id="aop-tab-login" aria-selected="true" data-view="login">ورود</button>' +
            '<button type="button" role="tab" id="aop-tab-register" aria-selected="false" data-view="register">ساخت حساب</button>' +
          '</div>' +
          '<form id="aop-form-login" class="aop-auth-form" novalidate>' +
            field('aop-login-username', 'username', 'نام کاربری', { autocomplete: 'username', required: true, maxlength: 150, capitalize: false, spellcheck: false, dirltr: true }) +
            field('aop-login-password', 'password', 'رمز عبور', { type: 'password', autocomplete: 'current-password', required: true, maxlength: 128 }) +
            '<button type="submit" class="aop-auth-primary">ورود</button>' +
            '<div class="aop-auth-links">' +
              '<button type="button" class="aop-auth-link" data-view="reset">رمز را فراموش کردم</button>' +
              '<button type="button" class="aop-auth-link" id="aop-skip-login">بدون حساب ادامه بده</button>' +
            '</div>' +
          '</form>' +
          '<form id="aop-form-register" class="aop-auth-form" novalidate hidden>' +
            field('aop-reg-username', 'username', 'نام کاربری', { autocomplete: 'username', required: true, maxlength: 150, capitalize: false, spellcheck: false, dirltr: true, note: 'حروف لاتین/عدد؛ نام نمایشی جدا است.' }) +
            field('aop-reg-display', 'display_name', 'نام نمایشی', { autocomplete: 'nickname', maxlength: 80, hint: 'اختیاری' }) +
            field('aop-reg-email', 'email', 'ایمیل', { type: 'email', autocomplete: 'email', maxlength: 254, dirltr: true, inputmode: 'email', hint: 'اختیاری، برای بازیابی رمز' }) +
            field('aop-reg-password', 'password', 'رمز عبور', { type: 'password', autocomplete: 'new-password', required: true, minlength: 8, maxlength: 128, hint: 'دست‌کم ۸ نویسه' }) +
            '<button type="submit" class="aop-auth-primary">ساخت حساب</button>' +
            '<div class="aop-auth-links"><button type="button" class="aop-auth-link" id="aop-skip-register">بدون حساب ادامه بده</button></div>' +
          '</form>' +
          '<form id="aop-form-reset" class="aop-auth-form" novalidate hidden>' +
            '<p class="aop-auth-note">ایمیل حسابت را وارد کن؛ لینک بازیابی فرستاده می‌شود.</p>' +
            field('aop-reset-email', 'email', 'ایمیل', { type: 'email', required: true, maxlength: 254, dirltr: true, inputmode: 'email' }) +
            '<button type="submit" class="aop-auth-primary">ارسال لینک بازیابی</button>' +
            '<div class="aop-auth-links"><button type="button" class="aop-auth-link" data-view="login">بازگشت به ورود</button></div>' +
          '</form>' +
          '<form id="aop-form-newpass" class="aop-auth-form" novalidate hidden>' +
            '<p class="aop-auth-note">رمز تازه‌ات را انتخاب کن.</p>' +
            field('aop-newpass', 'new_password', 'رمز تازه', { type: 'password', autocomplete: 'new-password', required: true, minlength: 8, maxlength: 128, hint: 'دست‌کم ۸ نویسه' }) +
            '<button type="submit" class="aop-auth-primary">ثبت رمز تازه</button>' +
          '</form>' +
          '<p class="aop-auth-mode" id="aop-auth-mode" hidden></p>' +
          '<div id="aop-auth-msg" class="aop-auth-msg" role="alert" aria-live="assertive"></div>' +
        '</div>' +
      '</div>' +
      '<button type="button" id="aop-account-chip" class="aop-account-chip" aria-label="حساب کاربری" aria-haspopup="dialog" hidden>' +
        '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="8" r="3.4"/><path d="M5 19.5c1.4-3.2 4-4.8 7-4.8s5.6 1.6 7 4.8"/></svg>' +
        '<span class="aop-account-chip-name" id="aop-chip-name"></span>' +
      '</button>' +
      '<div id="aop-account-panel" class="aop-account-panel" role="dialog" aria-modal="false" aria-labelledby="aop-panel-title" hidden>' +
        '<div class="aop-panel-head">' +
          '<h2 id="aop-panel-title">حساب کاربری</h2>' +
          '<button type="button" id="aop-panel-close" class="aop-panel-close" aria-label="بستن پنل حساب">✕</button>' +
        '</div>' +
        '<p class="aop-panel-user"><span id="aop-panel-username" dir="auto"></span> <span class="aop-panel-sync" id="aop-panel-sync" role="status" aria-live="polite"></span></p>' +
        '<div class="aop-panel-actions">' +
          '<button type="button" id="aop-sync-now" class="aop-auth-secondary">همگام‌سازی الآن</button>' +
          '<button type="button" id="aop-logout" class="aop-auth-danger">خروج از حساب</button>' +
        '</div>' +
        '<form id="aop-panel-profile" class="aop-auth-form">' +
          '<h3>پروفایل</h3>' +
          field('aop-panel-display', 'display_name', 'نام نمایشی', { maxlength: 80 }) +
          field('aop-panel-email', 'email', 'ایمیل', { type: 'email', maxlength: 254, dirltr: true, inputmode: 'email' }) +
          '<button type="submit" class="aop-auth-secondary">ذخیرهٔ پروفایل</button>' +
        '</form>' +
        '<form id="aop-panel-password" class="aop-auth-form">' +
          '<h3>تغییر رمز</h3>' +
          field('aop-panel-current', 'current_password', 'رمز فعلی', { type: 'password', autocomplete: 'current-password', required: true, maxlength: 128 }) +
          field('aop-panel-new', 'new_password', 'رمز تازه', { type: 'password', autocomplete: 'new-password', required: true, minlength: 8, maxlength: 128 }) +
          '<button type="submit" class="aop-auth-secondary">تغییر رمز</button>' +
        '</form>' +
        '<div id="aop-panel-msg" class="aop-auth-msg" role="alert" aria-live="assertive"></div>' +
      '</div>' +
      '<div id="aop-net-banner" class="aop-net-banner" role="status" aria-live="polite" hidden></div>';
    while (wrap.firstChild) doc.body.appendChild(wrap.firstChild);

    Array.prototype.forEach.call(
      doc.querySelectorAll('[id^="aop-"]'),
      function (el) { if (el.id) els[el.id] = el; }
    );
  }

  /* ───────────────────────── ابزارها ───────────────────────── */
  function msg(text, kind) {
    var el = els['aop-auth-msg'];
    if (!el) return;
    el.textContent = text || '';
    el.className = 'aop-auth-msg' + (kind ? ' is-' + kind : '');
  }
  function busy(form, on, label) {
    var btn = form.querySelector('button[type="submit"]');
    if (!btn) return;
    btn.disabled = !!on;
    if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || 'صبر کن…'; }
    else if (btn.dataset.label) { btn.textContent = btn.dataset.label; }
  }
  function formData(form) {
    var out = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (el.name) out[el.name] = el.value;
    });
    return out;
  }
  function setInert(on) {
    var main = doc.getElementById('root') || doc.getElementById('app') || doc.getElementById('aop-main');
    if (main && 'inert' in main) main.inert = !!on;
  }
  /* اورلی‌های اپ همهٔ فرزندان body را inert می‌کنند؛ دروازه باید مستثنا بماند. */
  function keepInteractive(el) {
    try { el.inert = false; } catch (_) {}
    if (el._aopInertObs) return;
    try {
      el._aopInertObs = new MutationObserver(function () {
        if (!el.hidden && el.inert) { try { el.inert = false; } catch (_) {} }
      });
      el._aopInertObs.observe(el, { attributes: true, attributeFilter: ['inert'] });
    } catch (_) {}
  }
  function trapFocus(container, e) {
    if (e.key !== 'Tab') return;
    var focusables = container.querySelectorAll('button, input, [href], [tabindex]:not([tabindex="-1"])');
    focusables = Array.prototype.filter.call(focusables, function (el) {
      return !el.disabled && el.offsetParent !== null;
    });
    if (!focusables.length) return;
    var first = focusables[0], last = focusables[focusables.length - 1];
    if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
  }
  function migrationNote() {
    var el = els['aop-auth-mode'];
    if (!el) return;
    el.hidden = false;
    el.textContent = 'دادهٔ آنبوردینگ این دستگاه پس از ورود به حساب منتقل می‌شود.';
  }

  /* ───────────────────────── دروازه ───────────────────────── */
  function showGate(view, message) {
    gateView = view || 'login';
    els['aop-auth-gate'].hidden = false;
    doc.documentElement.classList.add('aop-auth-open');
    doc.body.appendChild(els['aop-auth-gate']);
    keepInteractive(els['aop-auth-gate']);
    setInert(true);
    ['login', 'register', 'reset', 'newpass'].forEach(function (v) {
      var f = els['aop-form-' + v];
      if (f) f.hidden = v !== gateView;
    });
    var isTabbed = gateView === 'login' || gateView === 'register';
    els['aop-tab-login'].parentElement.hidden = !isTabbed;
    els['aop-tab-login'].setAttribute('aria-selected', gateView === 'login' ? 'true' : 'false');
    els['aop-tab-register'].setAttribute('aria-selected', gateView === 'register' ? 'true' : 'false');
    els['aop-auth-title'].textContent =
      gateView === 'register' ? 'ساخت حساب تازه' :
      gateView === 'reset' ? 'بازیابی رمز عبور' :
      gateView === 'newpass' ? 'رمز تازه' : 'ورود به هسته';
    msg(message || '', message ? 'error' : '');
    var first = els['aop-form-' + gateView].querySelector('input');
    if (first) setTimeout(function () { first.focus(); }, 30);
  }
  function hideGate() {
    els['aop-auth-gate'].hidden = true;
    doc.documentElement.classList.remove('aop-auth-open');
    setInert(false);
  }

  /* بعد از ورود: دادهٔ محلی آنبوردینگ (اگر حساب تازه است) یک‌بار منتقل شود. */
  async function migrateLocalOnce() {
    /* فقط وقتی سرور برای این حساب هیچ داده‌ای ندارد (importPending) و دادهٔ آنبوردینگ
       این دستگاه وجود دارد. اگر حساب روی سرور داده دارد، هرگز بازنویسی نمی‌شود. */
    var st = root.AOPSync.status();
    if (!st || !st.importPending) return;
    var already = false;
    try { already = root.localStorage.getItem(MIGRATED_KEY) === '1'; } catch (_) {}
    if (already) return;
    try {
      await root.AOPSync.importLocal();
      root.localStorage.setItem(MIGRATED_KEY, '1');
    } catch (_) {
      /* همگام‌سازی نبود یا سرور رد کرد: دادهٔ محلی دست‌نخورده می‌ماند. */
    }
  }

  async function afterAuth(user) {
    currentUser = user;
    hideGate();
    els['aop-account-chip'].hidden = false;
    try { els['aop-account-chip'].inert = false; } catch (_) {}
    els['aop-chip-name'].textContent = user.display_name || user.username;
    els['aop-panel-username'].textContent = user.display_name ? user.display_name + ' · ' + user.username : user.username;
    els['aop-panel-profile'].elements.display_name.value = user.display_name || '';
    els['aop-panel-profile'].elements.email.value = user.email || '';
    await root.AOPSync.start(user);
    root.AOPSync.configure({ backend: true, aiProxy: !!(healthCache && healthCache.ai_proxy) });
    await migrateLocalOnce();
    routeAfterHydration();
  }

  /* پس از ورود، اگر کاربر هنوز آنبوردینگ را نگذرانده، به آنبوردینگ می‌رود. */
  function routeAfterHydration() {
    if (root.AOPSync.status().importPending) return;
    var state = null;
    try { state = JSON.parse(root.localStorage.getItem(STATE_KEY) || 'null'); } catch (_) {}
    var onboarded = !!(state && ((state.settings && state.settings.onboarded) || (state.profile && state.profile.name)));
    var onEntry = /aop-entry\.html$/i.test(root.location.pathname);
    var wantsFresh = /(?:\?|&)fresh=1(?:&|$)/.test(root.location.search);
    if (!onboarded && !onEntry && !wantsFresh) root.location.replace('./aop-entry.html');
  }

  /* ───────────────────────── حالت بدون حساب ───────────────────────── */
  function enterLocalMode(message) {
    mode = 'static';
    root.AOPSync.configure({ backend: false, aiProxy: false });
    hideGate();
    els['aop-account-chip'].hidden = true;
    banner(message || '');
  }

  /* ───────────────────────── فرم‌ها ───────────────────────── */
  function wireForms() {
    els['aop-tab-login'].addEventListener('click', function () { showGate('login'); });
    els['aop-tab-register'].addEventListener('click', function () { showGate('register'); });
    Array.prototype.forEach.call(doc.querySelectorAll('.aop-auth-link[data-view]'), function (btn) {
      btn.addEventListener('click', function () { showGate(btn.dataset.view); });
    });
    ['aop-skip-login', 'aop-skip-register'].forEach(function (id) {
      var b = els[id];
      if (b) b.addEventListener('click', function () {
        enterLocalMode('بدون حساب: داده‌ها فقط روی همین دستگاه می‌مانند. برای همگام‌سازی، صفحه را دوباره بارگذاری کن.');
        routeAfterHydration();
      });
    });

    els['aop-form-login'].addEventListener('submit', async function (e) {
      e.preventDefault();
      var data = formData(this);
      if (!data.username || !data.password) { msg('نام کاربری و رمز را کامل کن.', 'error'); return; }
      busy(this, true, 'در حال ورود…');
      msg('');
      try {
        var res = await root.AOPApi.login({ username: data.username.trim(), password: data.password });
        await afterAuth(res.user);
      } catch (err) {
        msg(err.message || 'ورود ناموفق بود.', 'error');
      } finally { busy(this, false); }
    });

    els['aop-form-register'].addEventListener('submit', async function (e) {
      e.preventDefault();
      var data = formData(this);
      if (!data.username || !data.password) { msg('نام کاربری و رمز الزامی است.', 'error'); return; }
      if (data.password.length < 8) { msg('رمز باید دست‌کم ۸ نویسه باشد.', 'error'); return; }
      busy(this, true, 'در حال ساخت…');
      msg('');
      try {
        var payload = { username: data.username.trim(), password: data.password };
        if ((data.display_name || '').trim()) payload.display_name = data.display_name.trim();
        if ((data.email || '').trim()) payload.email = data.email.trim();
        var res = await root.AOPApi.register(payload);
        await afterAuth(res.user);
      } catch (err) {
        var text = err.message || 'ثبت‌نام ناموفق بود.';
        ['username', 'password', 'email'].forEach(function (k) {
          if (err.data && err.data[k]) text = Array.isArray(err.data[k]) ? err.data[k].join(' ') : String(err.data[k]);
        });
        msg(text, 'error');
      } finally { busy(this, false); }
    });

    els['aop-form-reset'].addEventListener('submit', async function (e) {
      e.preventDefault();
      var data = formData(this);
      if (!data.email) { msg('ایمیل را وارد کن.', 'error'); return; }
      busy(this, true, 'در حال ارسال…');
      try {
        var res = await root.AOPApi.requestReset(data.email.trim());
        msg(res.detail || 'اگر ایمیل ثبت شده باشد، لینک ارسال شد.', 'ok');
      } catch (err) {
        msg(err.message || 'ارسال ناموفق بود.', 'error');
      } finally { busy(this, false); }
    });

    els['aop-form-newpass'].addEventListener('submit', async function (e) {
      e.preventDefault();
      var data = formData(this);
      if (!resetPair) return;
      if (!data.new_password || data.new_password.length < 8) { msg('رمز باید دست‌کم ۸ نویسه باشد.', 'error'); return; }
      busy(this, true);
      try {
        await root.AOPApi.confirmReset({ uid: resetPair[0], token: resetPair[1], new_password: data.new_password });
        resetPair = null;
        try { root.history.replaceState(null, '', root.location.pathname); } catch (_) {}
        showGate('login', '');
        msg('رمز تازه ثبت شد؛ حالا وارد شو.', 'ok');
      } catch (err) {
        msg(err.message || 'لینک بازیابی نامعتبر است.', 'error');
      } finally { busy(this, false); }
    });

    els['aop-auth-gate'].addEventListener('keydown', function (e) { trapFocus(this, e); });
  }

  /* ───────────────────────── پنل حساب ───────────────────────── */
  function syncStatusText() {
    var s = root.AOPSync.status();
    if (!s.online) return 'آفلاین — همگام‌سازی بعداً';
    if (s.pushing) return 'در حال ذخیره…';
    if (s.dirty) return 'تغییرات ذخیره‌نشده';
    if (s.lastSaved) return 'ذخیره شد ✓';
    if (s.active) return 'همگام ✓';
    return '';
  }
  function refreshSyncStatus() {
    if (!els['aop-panel-sync']) return;
    els['aop-panel-sync'].textContent = syncStatusText();
    els['aop-account-chip'].classList.toggle('is-offline', !root.AOPApi.isOnline());
    els['aop-account-chip'].classList.toggle('is-dirty', root.AOPSync.status().dirty);
  }
  function openPanel() {
    els['aop-account-panel'].hidden = false;
    refreshSyncStatus();
    var first = els['aop-panel-display'];
    if (first) first.focus();
  }
  function closePanel() {
    els['aop-account-panel'].hidden = true;
    els['aop-account-chip'].focus();
  }
  function wirePanel() {
    els['aop-account-chip'].addEventListener('click', function () {
      if (els['aop-account-panel'].hidden) openPanel(); else closePanel();
    });
    els['aop-panel-close'].addEventListener('click', closePanel);
    doc.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !els['aop-account-panel'].hidden) closePanel();
    });
    els['aop-sync-now'].addEventListener('click', async function () {
      this.disabled = true;
      try { await root.AOPSync.push(); await root.AOPSync.checkRevision(); } catch (_) {}
      refreshSyncStatus();
      this.disabled = false;
    });
    els['aop-logout'].addEventListener('click', async function () {
      if (!root.confirm('از حساب خارج می‌شوی؟ داده‌ها روی سرور می‌مانند و با ورود بعدی برمی‌گردند.')) return;
      this.disabled = true;
      try { await root.AOPApi.logout(); } catch (_) {}
      root.AOPSync.stop({ clearLocal: true });
      currentUser = null;
      els['aop-account-panel'].hidden = true;
      els['aop-account-chip'].hidden = true;
      this.disabled = false;
      showGate('login', 'خروج انجام شد.');
    });
    els['aop-panel-profile'].addEventListener('submit', async function (e) {
      e.preventDefault();
      var data = formData(this);
      busy(this, true);
      msg('');
      try {
        var res = await root.AOPApi.updateMe({
          display_name: (data.display_name || '').trim(),
          email: (data.email || '').trim()
        });
        currentUser = res.user;
        els['aop-chip-name'].textContent = res.user.display_name || res.user.username;
        els['aop-panel-username'].textContent = res.user.display_name ? res.user.display_name + ' · ' + res.user.username : res.user.username;
        var pm = els['aop-panel-msg'];
        pm.textContent = 'پروفایل ذخیره شد.';
        pm.className = 'aop-auth-msg is-ok';
      } catch (err) {
        var text = err.message;
        if (err.data && err.data.email) text = Array.isArray(err.data.email) ? err.data.email.join(' ') : String(err.data.email);
        var pme = els['aop-panel-msg'];
        pme.textContent = text || 'ذخیره ناموفق بود.';
        pme.className = 'aop-auth-msg is-error';
      } finally { busy(this, false); }
    });
    els['aop-panel-password'].addEventListener('submit', async function (e) {
      e.preventDefault();
      var data = formData(this);
      busy(this, true);
      var pme = els['aop-panel-msg'];
      pme.textContent = '';
      try {
        await root.AOPApi.changePassword({
          current_password: data.current_password,
          new_password: data.new_password
        });
        this.reset();
        pme.textContent = 'رمز عبور تغییر کرد.';
        pme.className = 'aop-auth-msg is-ok';
      } catch (err) {
        var text = err.message;
        if (err.data && err.data.new_password) text = Array.isArray(err.data.new_password) ? err.data.new_password.join(' ') : String(err.data.new_password);
        pme.textContent = text || 'تغییر رمز ناموفق بود.';
        pme.className = 'aop-auth-msg is-error';
      } finally { busy(this, false); }
    });
  }

  /* ───────────────────────── رویدادهای شبکه/نشست ───────────────────────── */
  function banner(text) {
    els['aop-net-banner'].textContent = text || '';
    els['aop-net-banner'].hidden = !text;
  }
  function wireEvents() {
    root.AOPApi.on('auth:expired', function () {
      if (mode !== 'backend') return;
      root.AOPSync.stop({ clearLocal: false });
      els['aop-account-chip'].hidden = true;
      els['aop-account-panel'].hidden = true;
      showGate('login', 'نشست منقضی شد؛ دوباره وارد شو.');
    });
    root.AOPSync.on('auth-expired', function () {
      if (mode !== 'backend') return;
      els['aop-account-chip'].hidden = true;
      showGate('login', 'نشست منقضی شد؛ دوباره وارد شو.');
    });
    root.AOPSync.on('saved', refreshSyncStatus);
    root.AOPSync.on('saving', refreshSyncStatus);
    root.AOPSync.on('error', function (err) {
      refreshSyncStatus();
      if (err && err.status === 400 && err.code === 'state_too_large') {
        banner('حجم داده از سقف سرور بیشتر است؛ چت‌های قدیمی را پاک کن.');
      }
    });
    root.AOPApi.on('net:offline', function () {
      banner('آفلاین — تغییرات پس از اتصال همگام می‌شوند.');
      refreshSyncStatus();
    });
    root.AOPApi.on('net:online', function () {
      banner('');
      refreshSyncStatus();
    });
  }

  /* ───────────────────────── بوت ───────────────────────── */
  async function boot() {
    if (booted) return;
    booted = true;
    build();
    wireForms();
    wirePanel();
    wireEvents();

    var health = null;
    try { health = await root.AOPApi.health(4000); } catch (_) { health = null; }
    healthCache = health;

    /* بک‌اند در دسترس نیست: اپ محلی مثل قبل کار می‌کند، بدون دروازه. */
    if (!health || health.status !== 'ok') {
      mode = 'static';
      root.AOPSync.configure({ backend: false, aiProxy: false });
      return;
    }

    mode = 'backend';
    root.AOPSync.configure({ backend: true, aiProxy: false });
    doc.documentElement.classList.add('aop-backend-mode');
    migrationNote();

    /* اگر ثبت‌نام بسته باشد، تب آن پنهان می‌شود (بدون دکمهٔ مرده). */
    if (health.registration === false) {
      els['aop-tab-register'].hidden = true;
      els['aop-tab-login'].parentElement.classList.add('is-single');
    }

    try {
      var params = new URLSearchParams(root.location.search);
      var pair = params.get('reset');
      if (pair && pair.indexOf('.') > 0) {
        resetPair = pair.split('.');
        showGate('newpass');
        return;
      }
    } catch (_) {}

    var me = null;
    try { me = await root.AOPApi.me(); } catch (_) { me = null; }

    if (me && me.user) { await afterAuth(me.user); return; }
    showGate('login');
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
