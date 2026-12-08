/* حساب کاربری: ورود / ساخت حساب — فقط از کلاینت API موجود (AOPApi) استفاده می‌کند.
   نشست از طریق کوکی HttpOnly است؛ هیچ توکن یا رمزی در JS ذخیره یا چاپ نمی‌شود.
   چرا اینجا؟ آرمان پشت IsAuthenticated است و محصول تا امروز هیچ دری ورودی نداشت
   (گزارش کاربر: «اتصال به آرمان برقرار نشد» ← 401 بدون ورود). */
(function () {
  'use strict';

  /* API را هنگام استفاده می‌خوانیم؛ api-client.js پیش از این اسکریپت بارگذاری می‌شود. */
  var gate = null;
  var card = null;
  var errBox = null;
  var userInput = null;
  var passInput = null;
  var nameInput = null;
  var submitBtn = null;
  var tabLogin = null;
  var tabRegister = null;
  var mode = 'login';
  var busy = false;
  var retry = null;
  var healthChecked = false;

  var TEXT = {
    title: 'حساب کاربری',
    login: 'ورود',
    register: 'ساخت حساب',
    user: 'نام کاربری',
    pass: 'گذرواژه',
    name: 'نام نمایشی (اختیاری)',
    note: 'با ورود، گفتگوها و برنامهٔ شخصی‌ات به حسابت متصل می‌شود.',
    loginBtn: 'ورود',
    registerBtn: 'ساخت حساب و ورود',
    busy: 'لطفاً صبر کنید…',
    fail: 'ورود ناموفق؛ دوباره تلاش کنید.',
    close: 'بستن'
  };

  function extractErr(err) {
    if (!err) return TEXT.fail;
    var data = err.data || {};
    if (typeof data.detail === 'string' && data.detail) return data.detail;
    var keys = Object.keys(data);
    for (var i = 0; i < keys.length; i++) {
      var v = data[keys[i]];
      if (typeof v === 'string' && v) return v;
      if (Object.prototype.toString.call(v) === '[object Array]' && v.length && typeof v[0] === 'string') return v[0];
    }
    if (typeof err.message === 'string' && err.message && err.message !== 'net') return TEXT.fail;
    return TEXT.fail;
  }

  function showErr(msg) {
    if (!errBox) return;
    errBox.textContent = msg || '';
    errBox.hidden = !msg;
  }

  function setMode(next) {
    mode = next === 'register' ? 'register' : 'login';
    if (!card) return;
    tabLogin.setAttribute('aria-selected', mode === 'login' ? 'true' : 'false');
    tabRegister.setAttribute('aria-selected', mode === 'register' ? 'true' : 'false');
    if (nameInput) nameInput.hidden = mode !== 'register';
    submitBtn.textContent = mode === 'register' ? TEXT.registerBtn : TEXT.loginBtn;
    if (passInput) passInput.setAttribute('autocomplete', mode === 'register' ? 'new-password' : 'current-password');
    showErr('');
  }

  function build() {
    if (gate) return;
    gate = document.createElement('div');
    gate.className = 'aop-auth-gate';
    gate.hidden = true;

    card = document.createElement('section');
    card.className = 'aop-dialog aop-auth-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'aop-auth-title');

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aop-auth-close';
    closeBtn.setAttribute('aria-label', TEXT.close);
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', function () { close(); });

    var title = document.createElement('h2');
    title.id = 'aop-auth-title';
    title.className = 'aop-auth-title';
    title.textContent = TEXT.title;

    var tabs = document.createElement('div');
    tabs.className = 'aop-auth-tabs';
    tabs.setAttribute('role', 'tablist');
    tabLogin = document.createElement('button');
    tabLogin.type = 'button';
    tabLogin.className = 'aop-auth-tab';
    tabLogin.setAttribute('role', 'tab');
    tabLogin.textContent = TEXT.login;
    tabLogin.addEventListener('click', function () { setMode('login'); userInput.focus(); });
    tabRegister = document.createElement('button');
    tabRegister.type = 'button';
    tabRegister.className = 'aop-auth-tab';
    tabRegister.setAttribute('role', 'tab');
    tabRegister.textContent = TEXT.register;
    tabRegister.addEventListener('click', function () { setMode('register'); userInput.focus(); });
    tabs.appendChild(tabLogin);
    tabs.appendChild(tabRegister);

    var form = document.createElement('form');
    form.className = 'aop-auth-form';
    form.setAttribute('novalidate', '');

    function field(labelText, type, autocomplete, id) {
      var wrap = document.createElement('div');
      wrap.className = 'aop-auth-field';
      var label = document.createElement('label');
      label.setAttribute('for', id);
      label.textContent = labelText;
      var input = document.createElement('input');
      input.type = type;
      input.id = id;
      input.name = id;
      input.autocomplete = autocomplete;
      input.required = true;
      input.minLength = type === 'password' ? 8 : 1;
      wrap.appendChild(label);
      wrap.appendChild(input);
      form.appendChild(wrap);
      return input;
    }

    userInput = field(TEXT.user, 'text', 'username', 'aop-auth-user');
    passInput = field(TEXT.pass, 'password', 'current-password', 'aop-auth-pass');
    nameInput = field(TEXT.name, 'text', 'nickname', 'aop-auth-name');
    nameInput.required = false;
    nameInput.hidden = true;

    errBox = document.createElement('p');
    errBox.className = 'aop-auth-err';
    errBox.setAttribute('role', 'alert');
    errBox.hidden = true;
    form.appendChild(errBox);

    submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'aop-auth-submit';
    form.appendChild(submitBtn);

    var note = document.createElement('p');
    note.className = 'aop-auth-note';
    note.textContent = TEXT.note;

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      submit();
    });

    card.appendChild(closeBtn);
    card.appendChild(title);
    card.appendChild(tabs);
    card.appendChild(form);
    card.appendChild(note);
    gate.appendChild(card);
    document.body.appendChild(gate);

    gate.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { ev.stopPropagation(); close(); }
    });

    setMode('login');
  }

  function submit() {
    if (busy) return;
    build();
    var username = (userInput.value || '').trim();
    var password = passInput.value || '';
    if (!username || !password) { showErr('نام کاربری و گذرواژه را کامل وارد کنید.'); return; }
    if (password.length < 8) { showErr('گذرواژه باید دست‌کم ۸ نویسه باشد.'); return; }

    busy = true;
    submitBtn.disabled = true;
    submitBtn.textContent = TEXT.busy;
    showErr('');

    var payload = { username: username, password: password };
    if (mode === 'register') payload.display_name = (nameInput.value || '').trim();
    var api = window.AOPApi;
    if (!api || typeof api.login !== 'function') {
      busy = false; submitBtn.disabled = false; setMode(mode);
      showErr('دروازهٔ حساب در دسترس نیست؛ صفحه را تازه کنید و دوباره تلاش کنید.');
      return;
    }
    var call = mode === 'register' ? api.register(payload) : api.login(payload);
    call.then(function () {
      busy = false;
      var done = retry;
      retry = null;
      close();
      if (typeof done === 'function') {
        window.setTimeout(function () { try { done(); } catch (e) { /* noop */ } }, 150);
      }
    }, function (err) {
      busy = false;
      submitBtn.disabled = false;
      setMode(mode); /* بازنویسی متن دکمه */
      showErr(extractErr(err));
    });
  }

  function hideRegisterTab() {
    var api = window.AOPApi;
    if (!healthChecked && api && api.health) {
      healthChecked = true;
      api.health(3000).then(function (h) {
        if (h && h.registration === false && tabRegister) {
          tabRegister.hidden = true;
          if (mode === 'register') setMode('login');
        }
      }, function () { /* بی‌خطر: تب می‌ماند؛ خطای ثبت‌نام از سرور می‌آید */ });
    }
  }

  function open(retryFn) {
    build();
    retry = typeof retryFn === 'function' ? retryFn : null;
    showErr('');
    gate.hidden = false;
    hideRegisterTab();
    window.setTimeout(function () { try { userInput.focus({ preventScroll: true }); } catch (e) { userInput.focus(); } }, 40);
  }

  function close() {
    if (!gate) return;
    gate.hidden = true;
    retry = null;
    busy = false;
    /* رمز هرگز در DOM نمی‌ماند. */
    if (passInput) passInput.value = '';
    if (submitBtn) { submitBtn.disabled = false; setMode(mode); }
  }

  function isOpen() { return !!gate && !gate.hidden; }

  window.AOPAuthUI = { open: open, close: close, isOpen: isOpen };
})();
