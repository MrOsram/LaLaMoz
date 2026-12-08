/* AOP — نصب برنامه (PWA) · v3
 * ----------------------------------------------------------------
 * هدف: کاربر همان کاری را که با «۳ نقطه ⋮ → Install and create shortcut» انجام
 * می‌دهد، از داخل خودِ برنامه و با یک دکمه انجام دهد. مرورگر اجازهٔ باز کردن آن
 * منو را نمی‌دهد؛ تنها راهِ قابل‌اتکا `beforeinstallprompt` است و این فایل همان را
 * در لحظهٔ **کلیک واقعی کاربر** به مرورگر می‌دهد (بدون دور زدن رضایت مرورگر).
 *
 * زمان‌بندی (خواستهٔ محصول):
 *   ۱) ۳۰ ثانیهٔ مفید پس از پایان ثبت‌نام (نام + شماره) → مودال نصب.
 *      منبع زمان، خودِ ثبت‌نام است: `aop:auth-signed-in` یا زمانِ ذخیرهٔ نشست؛
 *      نه «مدتی پس از باز شدن صفحه». تایمر فقط وقتی صفحه دیده می‌شود می‌شمارد.
 *   ۲) اگر پیشنهاد بومی مرورگر هنوز نرسیده باشد، مودال باز می‌ماند و به‌محض
 *      رسیدن (سیگنال آمادگی نصب) دکمه فعال می‌شود؛ اگر مرورگر پشتیبانی نکند،
 *      همان مودال راهنمای دقیق همان مرورگر (کروم/سافاری/فایرفاکس/مرورگر داخلی) را
 *      نشان می‌دهد.
 *   ۳) مسیرهای دستی: `AOPInstall.open()`، دکمهٔ «نصب برنامه» در دسترسی سریع (≡)،
 *      و رخداد `aop:install-open` (برای فرمان صوتی/میان‌برها).
 *
 * اصول:
 *   - رضایت و انتخاب با مرورگر است: هیچ‌جا نصب بی‌اجازه انجام نمی‌شود و انتخاب
 *     «رد کردن» در پنجرهٔ مرورگر به‌عنوان «فعلاً نه» ذخیره می‌شود.
 *   - اگر نصب قبلاً انجام شده باشد (standalone) هیچ مودالی نمی‌آید.
 *   - هیچ دادهٔ کاربر، شماره یا نامی خوانده/ذخیره/چاپ نمی‌شود؛ فقط زمان‌ها.
 *   - مودال بومی <dialog> است (لایهٔ بالا، حبس فوکوس، Escape) و بدون جاوااسکریپت
 *     اصلاً ساخته نمی‌شود.
 */
(function () {
  'use strict';

  var DELAY_MS = 30000;              /* ۳۰ ثانیه پس از ثبت‌نام */
  var SESSION_SHOWN = 'aop.install.shown.v1';        /* یک پیشنهاد در هر نشست */
  var NEVER_KEY = 'aop.install.never.v1';            /* «دیگر نشانم نده» */
  var DEFERRED_KEY = 'aop.install.deferred.v1';      /* نصب قبلاً انجام شده */
  var DISMISSED_KEY = 'aop.install.dismissed.v1';    /* پنجرهٔ مرورگر رد شد */
  var INVITE_KEY = 'aop.install.invited-at.v1';       /* لحظهٔ ثبت‌نام */
  var INVITE_SESSION_KEY = 'aop.install.invited.v1';   /* پلِ نشست برای میزبان استاتیک */
  var SEEN_ELAPSED = 'aop.install.seen.v1';          /* جلسه‌های بی‌ثبت‌نام (مهمان) */
  var GUEST_FALLBACK_MS = 180000;                    /* مهمان: ۳ دقیقه استفاده */
  var SETTLE_MS = 5000;                              /* دست‌کم ۵ ثانیه بعد از باز شدن صفحه */

  function read(key, store) {
    try { return (store || window.sessionStorage).getItem(key); } catch (e) { return null; }
  }
  function write(key, value, store) {
    try { (store || window.sessionStorage).setItem(key, String(value)); } catch (e) { /* حبس/خصوصی */ }
  }
  function remove(key) {
    try { window.sessionStorage.removeItem(key); } catch (e) { /* ignore */ }
    try { window.localStorage.removeItem(key); } catch (e) { /* ignore */ }
  }
  function readLocal(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function writeLocal(key, value) {
    try { window.localStorage.setItem(key, String(value)); } catch (e) { /* ignore */ }
  }

  function standalone() {
    try {
      return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
        window.navigator.standalone === true;
    } catch (e) { return false; }
  }
  function isIos() {
    var ua = window.navigator.userAgent || '';
    return /iPad|iPhone|iPod/.test(ua) ||
      (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
  }
  function browser() {
    var ua = window.navigator.userAgent || '';
    if (isIos()) return /CriOS|FxiOS|EdgiOS/.test(ua) ? 'ios-other' : 'ios-safari';
    if (/SamsungBrowser/.test(ua)) return 'samsung';
    if (/Edg\//.test(ua)) return 'edge';
    if (/OPR\/|Opera/.test(ua)) return 'opera';
    if (/Firefox\//.test(ua)) return 'firefox';
    if (/Chrome\//.test(ua) && !/Chromium\//.test(ua)) return 'chrome';
    if (/Chromium\//.test(ua)) return 'chromium';
    return 'other';
  }

  /* ── حالت ── */
  var deferred = null;            /* رویداد beforeinstallprompt (فقط با کلیک مصرف می‌شود) */
  var standaloneNow = standalone();
  var dialog = null;
  var trigger = null;
  var busy = false;
  var timer = 0;                  /* شمارندهٔ تایمر ۳۰ ثانیه */
  var lastTick = document.hidden ? null : Date.now();
  var manualMode = false;         /* ورودی دستی: «دیگر نشانم نده» لازم نیست */
  var started = false;            /* اولین تیک فقط لنگر زمان است */
  var readyAt = 0;                /* لحظهٔ آماده شدن صفحه (پرهیز از پرش ناگهانی) */

  function installed() {
    return standaloneNow || readLocal(DEFERRED_KEY) === '1';
  }
  function optedOut() {
    var value = readLocal(NEVER_KEY);
    return !!value && value !== '0';
  }

  /* ── متن‌ها ── */
  function guidance() {
    var b = browser();
    if (b === 'ios-safari') {
      return 'در سافاری دکمهٔ اشتراک‌گذاری (مربع با فلش رو به بالا) را بزن، «Add to Home Screen» را انتخاب کن و Add را بزن. اگر گزینهٔ «Open as Web App» آمد، روشن بگذار.';
    }
    if (b === 'ios-other') {
      return 'این صفحه در مرورگر داخلی باز شده. برای نصب، آدرس را در Safari باز کن، دکمهٔ اشتراک‌گذاری را بزن و «Add to Home Screen» را انتخاب کن.';
    }
    if (b === 'firefox') {
      return 'در فایرفاکس منوی ⋮ را باز کن و «Add to Home screen» یا «Install» را انتخاب کن. اگر نبود، سایت را در کروم باز کن تا پنجرهٔ نصب مستقیم بیاید.';
    }
    if (b === 'samsung') {
      return 'در مرورگر سامسونگ منوی ≡ را باز کن و «Add page to» → «Home screen» را بزن.';
    }
    return 'منوی ⋮ مرورگر (بالا سمت راست) را باز کن و «Install and create shortcut» یا «Install app» را انتخاب کن. اگر نبود، «Create shortcut» یا «Add to Home screen» را ببین؛ در مرورگر داخلی اپ‌ها (اینستاگرام، تلگرام، …) اول سایت را در Chrome باز کن.';
  }

  function render() {
    if (!dialog) return;
    var canInstall = !!deferred;
    var button = dialog.querySelector('[data-install]');
    var help = dialog.querySelector('[data-help]');
    var message = dialog.querySelector('[data-message]');
    button.disabled = busy || !canInstall;
    button.textContent = busy ? 'در حال باز کردن…' : (canInstall ? 'نصب برنامه' : 'نصب در این مرورگر نیست');
    dialog.querySelector('[data-later]').textContent = canInstall ? 'فعلاً نه' : 'باشه، خودم انجام می‌دهم';
    var never = dialog.querySelector('[data-never]');
    if (never) never.hidden = manualMode || !releaseName();
    message.textContent = canInstall
      ? 'با یک تأیید کوچک، LaLaMoz مثل یک برنامه روی دستگاهت نصب می‌شود؛ از صفحهٔ اصلی بازش کن، بدون نوار آدرس و سریع‌تر از همیشه.'
      : 'مرورگرت پنجرهٔ نصب خودکار را برای این صفحه نمی‌دهد. راه دقیق نصب در همین مرورگر را پایین گذاشتم — ۱۰ ثانیه بیشتر طول نمی‌کشد.';
    help.hidden = canInstall;
    if (!canInstall) help.textContent = guidance();
    dialog.setAttribute('data-ready', canInstall ? '1' : '0');
  }

  function close(remember) {
    if (remember) write(SESSION_SHOWN, 1);
    if (!dialog) return;
    if (dialog.open) dialog.close();
  }

  function build() {
    if (dialog) return;
    if (typeof HTMLDialogElement === 'undefined') return;
    var el = document.createElement('dialog');
    el.className = 'aop-install-dialog';
    el.dir = 'rtl';
    el.setAttribute('aria-labelledby', 'aop-install-title');
    el.setAttribute('aria-describedby', 'aop-install-message');
    el.tabIndex = -1;
    el.innerHTML =
      '<div class="aop-install-head">' +
        '<span class="aop-install-mark" lang="en">INSTALL · LaLaMoz</span>' +
        '<button type="button" data-close aria-label="بستن پیشنهاد نصب">بستن</button>' +
      '</div>' +
      '<h2 id="aop-install-title">LaLaMoz را روی دستگاهت نصب کن</h2>' +
      '<p id="aop-install-message" data-message></p>' +
      '<div class="aop-install-actions">' +
        '<button type="button" data-install>نصب برنامه</button>' +
        '<button type="button" data-later>فعلاً نه</button>' +
      '</div>' +
      '<p data-help class="aop-install-help" hidden></p>' +
      '<p class="aop-install-revoke" data-revoke hidden>LaLaMoz همین حالا نصب‌شده اجرا می‌شود؛ برای برداشتن، آیکون برنامه را از صفحهٔ اصلی/فهرست برنامه‌ها حذف کن.</p>' +
      '<button type="button" data-never class="aop-install-never" hidden>دیگر نشانم نده</button>' +
      '<p class="aop-install-note">همان چیزی است که با «Install and create shortcut» در منوی مرورگر می‌شود؛ تأیید نهایی همیشه با خودت است.</p>';
    el.querySelector('[data-close]').onclick = function () { close(true); };
    el.querySelector('[data-later]').onclick = function () { close(true); };
    el.querySelector('[data-install]').onclick = onInstallClick;
    el.querySelector('[data-never]').onclick = dismissForever;
    el.addEventListener('close', function () {
      var isCurrent = dialog === el;
      el.remove();
      if (isCurrent) dialog = null;
      if (trigger && trigger.isConnected) {
        try { trigger.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      }
    });
    el.addEventListener('cancel', function (event) {
      /* Escape فقط بسته می‌شود، ولی «دیگر نشانم نده» نمی‌شود. */
      event.preventDefault();
      close(true);
    });
    document.body.appendChild(el);
    dialog = el;
    render();
  }

  /* مرحلهٔ نصب: همین‌جا، داخل هندلر کلیک کاربر اجرا می‌شود تا «فعال‌سازی کاربر»
     برای مرورگر حفظ شود. */
  function onInstallClick() {
    if (busy) return;
    if (!deferred) { render(); return; }
    var event = deferred;
    deferred = null;
    busy = true;
    render();
    var button = dialog && dialog.querySelector('[data-install]');
    var finish = function (outcome) {
      busy = false;
      if (!dialog) return;
      if (outcome === 'accepted') {
        standaloneNow = true;
        writeLocal(DEFERRED_KEY, '1');
        close(false);
        return;
      }
      /* «رد» در پنجرهٔ مرورگر: در همین نشست دوباره نمی‌پرسیم و دفعهٔ بعد هم فقط
         یک یادآوری کوتاه (بدون مودال) نشان می‌دهیم؛ مزاحمت ممنوع. */
      writeLocal(DISMISSED_KEY, Date.now());
      close(true);
    };
    try {
      var prompted = event.prompt();
      Promise.resolve(prompted)
        .then(function () { return event.userChoice; })
        .then(function (choice) {
          finish(choice && choice.outcome === 'accepted' ? 'accepted' : 'dismissed');
        })
        .catch(function () {
          /* پنجرهٔ مرورگر باز نشد (مسدود/فعال‌سازی از دست رفته): راهنمای دستی. */
          busy = false;
          if (!dialog) return;
          render();
          var help = dialog.querySelector('[data-help]');
          help.hidden = false;
          help.textContent = 'پنجرهٔ نصب باز نشد. ' + guidance();
        })
        .then(function () {
          if (button) button.disabled = false;
        });
    } catch (e) {
      busy = false;
      render();
    }
  }

  /* ── مسیرهای باز کردن ── */
  function present(options) {
    manualMode = !!(options && options.manual);
    if (standaloneNow) standaloneNow = standalone();
    /* نصب‌شده اجرا می‌شود: هیچ پیشنهاد نصبی معنا ندارد، حتی از ورودی دستی. */
    if (standaloneNow) return false;
    if (installed() && !(options && options.force)) return false;
    build();
    if (!dialog) return false;
    if (!dialog.open) {
      var active = document.activeElement;
      trigger = active && active !== document.body && typeof active.focus === 'function' ? active : null;
      dialog.showModal();
    }
    var revoke = dialog.querySelector('[data-revoke]');
    /* اگر همین مرورگر/دستگاه پیش‌تر نصب شده باشد، همان را توضیح می‌دهیم. */
    if (revoke) revoke.hidden = !installed();
    render();
    /* فوکوس روی اولین اقدامِ ممکن: دکمهٔ نصب اگر مرورگر آماده است، وگرنه «باشه». */
    var first = dialog.getAttribute('data-ready') === '1' ? '[data-install]' : '[data-later]';
    try { dialog.querySelector(first).focus({ preventScroll: true }); } catch (e) {
      try { dialog.focus(); } catch (e2) { /* ignore */ }
    }
    return true;
  }

  function openAutomatic() {
    return present({ manual: false });
  }

  /* نامِ یکتای نسخه: برای «دیگر نشانم نده» استفاده می‌شود. */
  function releaseName() {
    try {
      var meta = document.querySelector('meta[name="aop-release"]');
      var value = meta && meta.getAttribute('content');
      return value && value !== 'development' ? value : '';
    } catch (e) { return ''; }
  }

  /* پیشنهاد خودکار فقط در پوستهٔ اصلی: آنبوردینگ/ویدئوی پایانی و صفحهٔ ثبت‌نام
     جای شلوغ‌کردن ندارند (کاربر همان‌جاست که ثبت‌نام کرد و مسیرش ادامه دارد).
     در آنبوردینگ فقط ورودی دستی «نصب LaLaMoz» کار می‌کند. */
  function onMainShell() {
    var shell = document.body && document.body.getAttribute('data-aop-shell');
    return shell === 'main';
  }

  function dismissForever() {
    writeLocal(NEVER_KEY, releaseName() || '1');
    close(true);
  }

  /* ── زمان‌بندی: ۳۰ ثانیهٔ مفید پس از ثبت‌نام ── */
  function invitedAt() {
    return Number(readLocal(INVITE_KEY) || 0) || 0;
  }

  function eligible() {
    if (installed() || optedOut()) return false;
    if (readLocal(DISMISSED_KEY)) return false;
    if (!onMainShell()) return false;
    if (read(SESSION_SHOWN) === '1') return false;
    if (!document.body) return false;
    if (document.querySelector('#aop-boot,.aop-site-tour,.vc-consent-layer:not([hidden])')) return false;
    if (document.querySelector('.aop-fullscreen-required, #aop-fullscreen-gate:not([hidden])')) return false;
    return true;
  }

  function tick() {
    var now = Date.now();
    if (!started) { started = true; lastTick = document.hidden ? null : now; return; }
    if (!document.hidden && lastTick !== null) {
      var delta = Math.max(0, Math.min(2000, now - lastTick));
      if (!invitedAt()) {
        var seen = Number(read(SEEN_ELAPSED) || 0);
        write(SEEN_ELAPSED, Math.min(GUEST_FALLBACK_MS, seen + delta));
      }
    }
    lastTick = document.hidden ? null : now;
    if (!eligible()) return;
    /* ملاک اصلی: ۳۰ ثانیه از ثبت‌نام. مهمان (هنوز ثبت‌نام‌نکرده): ۳ دقیقهٔ استفاده. */
    var start = invitedAt();
    /* اگر ۳۰ ثانیه در صفحهٔ ثبت‌نام گذشته و کاربر تازه به داشبورد رسیده، مودال
       وسط بارگذاری نمی‌پرد؛ چند ثانیه جا می‌افتد تا صفحه آرام بگیرد. */
    if (now - readyAt < SETTLE_MS) return;
    var due = start ? Date.now() - start >= DELAY_MS : Number(read(SEEN_ELAPSED) || 0) >= GUEST_FALLBACK_MS;
    if (due && !dialog && openAutomatic()) write(SESSION_SHOWN, 1);
  }

  function startClock() {
    if (timer) return;
    timer = window.setInterval(tick, 1000);
  }

  /* ── سیگنال‌ها ── */
  window.addEventListener('beforeinstallprompt', function (event) {
    /* بدون preventDefault، کروم نوار کوچک خودش را نشان می‌دهد؛ ما می‌خواهیم
       همان درخواست را بعداً از دکمهٔ خودمان بدهیم. رضایت مرورگر دست‌نخورده است. */
    event.preventDefault();
    deferred = event;
    render();
    announce();
  });

  window.addEventListener('appinstalled', function () {
    standaloneNow = true;
    deferred = null;
    writeLocal(DEFERRED_KEY, '1');
    if (dialog) close(false);
    announce();
  });

  /* ثبت‌نام (نام + شماره) در هر دو مسیر: آنبوردینگ و کارت ورود. */
  function signedIn() {
    if (installed()) return;
    if (!readLocal(INVITE_KEY)) writeLocal(INVITE_KEY, Date.now());
    write(INVITE_SESSION_KEY, Date.now());
    if (!optedOut() && read(SESSION_SHOWN) !== '1') startClock();
  }
  window.addEventListener('aop:auth-signed-in', signedIn);
  document.addEventListener('aop:auth-signed-in', signedIn);

  /* ثبت‌نام در صفحهٔ آنبوردینگ ممکن است پیش از همین فایل رخ بدهد؛ زمانِ ذخیره‌شده
     در نشست همان ثبت‌نام است و در اولین بارگذاری خوانده می‌شود. */
  function adoptPendingSignup() {
    if (readLocal(INVITE_KEY)) return;
    var stamp = Number(read(INVITE_SESSION_KEY) || 0);
    if (stamp > 0) writeLocal(INVITE_KEY, stamp);
  }

  window.addEventListener('aop:install-open', function () {
    startClock();
    present({ manual: true, force: true });
  });

  /* ورودی دستی (دسترسی سریع / میان‌بر): همیشه باز می‌کند، حتی اگر پیشنهاد خودکار
     قبلاً در همین نشست نشان داده شده باشد. */
  function openManual() {
    return present({ manual: true, force: true });
  }

  /* آماده شدن/نشدن قابلیت نصب: پنل‌هایی که ورودی نصب دارند خودشان را تازه کنند. */
  function announce() {
    try { document.dispatchEvent(new Event('aop:install-state')); } catch (e) { /* ignore */ }
  }

  document.addEventListener('click', function (event) {
    var target = event.target && event.target.closest ? event.target.closest('[data-aop-install]') : null;
    if (!target) return;
    event.preventDefault();
    openManual();
  }, true);

  document.addEventListener('visibilitychange', tick);
  window.addEventListener('pagehide', tick);

  function boot() {
    if (!document.body) return;
    adoptPendingSignup();
    if (readLocal(DEFERRED_KEY) === '1' && !standalone()) remove(DEFERRED_KEY);
    /* اگر همین حالا نصب‌شده باز شده است، پیشنهاد نمی‌دهیم و ردِ قبلی هم پاک می‌شود:
       یعنی کاربر بعد از «رد کردن» بالاخره نصب کرده است. */
    if (standaloneNow) { writeLocal(DEFERRED_KEY, '1'); remove(DISMISSED_KEY); }
    /* «دیگر نشانم نده» برای یک نسخه است، نه برای همیشه: با هر نسخهٔ تازه یک‌بار
       دوباره پیشنهاد می‌شود (و کاربر بازهم می‌تواند رد کند). */
    var release = releaseName();
    var never = readLocal(NEVER_KEY);
    if (never && (never === '1' || (release && never !== release))) remove(NEVER_KEY);
    readyAt = Date.now();
    startClock();
    tick();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

  window.AOPInstall = {
    open: openManual,
    close: function () { close(true); },
    dismissForever: dismissForever,
    state: function () {
      return {
        installed: installed(),
        canPrompt: !!deferred,
        deferred: !!deferred,
        optedOut: optedOut(),
        shownInSession: read(SESSION_SHOWN) === '1',
        invitedAt: invitedAt() || null,
        browser: browser(),
        standalone: standalone(),
      };
    },
    /* فقط برای تست/دیباگ: عدم وجود این تابع رفتاری را عوض نمی‌کند. */
    delayMs: function () { return DELAY_MS; },
  };
})();
