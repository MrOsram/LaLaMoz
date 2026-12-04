/* LaLaMoz — Quick Access (≡)
 *
 * یک صفحهٔ تمام‌قاب، بدون اسکرول، ۱۰۰٪ با همان هویت بصری اپ:
 *   ۱) بنر قفل‌شده + دکمهٔ «تمام صفحه» (قابلیت آینده: فیلم/بازی)
 *   ۲) کادر اصلی: ۸ میان‌بر در ۲×۴
 *   ۳) دو کارت تصویری (مات، آمادهٔ عکس)
 *   ۴) ردیف دوم: ۴ میان‌بر مکمل
 *   ۵) نوار وضعیت کوتاه (اعلان/سینک)
 *
 * اولویت‌بندی آیکون‌ها بر اساس دفعات استفاده و مسیر روزانه انتخاب شده است:
 *   ردیف ۱: امروز (خانه) · ماموریت‌ها · اهداف · سلامت
 *   ردیف ۲: ورزش · مهارت‌ها · نقشهٔ ذهنی · هستهٔ AI
 *   ردیف دوم: پروژه‌ها · انبار · آمار · تنظیمات
 * هیچ درخواست شبکه‌ای نمی‌فرستد و به وضعیت ذخیرهٔ کاربر دست نمی‌زند.
 */
(function () {
  'use strict';
  var root = typeof window !== 'undefined' ? window : globalThis;
  var doc = root.document;
  if (!doc) return;

  /* مسیر بخش‌ها همان ماشین‌حساب app.js است؛ اگر نبود، خاموش می‌مانیم. */
  function target(id) {
    if (root.AOPNavigate && typeof root.AOPNavigate === 'function') {
      try { root.AOPNavigate(id); return true; } catch (_) {}
    }
    try {
      var ev = new CustomEvent('aop:goto', { detail: { id: id }, cancelable: true });
      return !doc.dispatchEvent(ev);
    } catch (_) { return false; }
  }

  var ICONS = {
    home: 'M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z',
    quests: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20m0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16m.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z',
    goals: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20m0 18a8 8 0 1 1 0-16 8 8 0 0 1 0 16m0-13a5 5 0 1 0 0 10 5 5 0 0 0 0-10m0 8a3 3 0 1 1 0-6 3 3 0 0 1 0 6',
    health: 'M12 21s-8-4.9-8-10.5A4.5 4.5 0 0 1 12 7a4.5 4.5 0 0 1 8 3.5C20 16.1 12 21 12 21',
    workout: 'M20.6 6.4 17.6 3.4 15.5 5.5l1 1-1.4 1.4-1-1L12 8.6l1 1-1.4 1.4-1-1L8.4 12l1 1-1.4 1.4-1-1L4.9 15.5l1 1-2.1 2.1-3-3L20.6 6.4',
    skills: 'M12 2 9.5 8.5 2 9l5.5 5-1.6 7L12 17.8 18.1 21l-1.6-7L22 9l-7.5-.5z',
    mind: 'M12 3a4 4 0 0 0-4 4 4 4 0 0 0-1 7.9V17a3 3 0 0 0 5 2.2A3 3 0 0 0 17 17v-2.1A4 4 0 0 0 16 7a4 4 0 0 0-4-4m0 2a2 2 0 0 1 2 2v1h1a2 2 0 0 1 0 4h-1v3a1 1 0 0 1-1 1 1 1 0 0 1-1-1v-2h-2v2a1 1 0 0 1-2 0v-3H9a2 2 0 0 1 0-4h1v-1a2 2 0 0 1 2-2',
    ai: 'm12 2 2.2 5.3L19.5 9l-5.3 2.2L12 16l-2.2-4.8L4.5 9l5.3-1.7M19 15l-1.2 2.8L15 19l2.8 1.2L19 23l1.2-2.8L23 19l-2.8-1.2',
    dungeons: 'M4 3h16v4H4zm0 6h16v12h-6v-5h-4v5H4z',
    inventory: 'M12 2 3 7v10l9 5 9-5V7zm0 2.3 6.3 3.5L12 11.3 5.7 7.8zM5 9.6l6 3.3v7L5 16.6zm14 0v7L13 20v-7z',
    stats: 'M5 21V9h3v12zm5.5 0V3h3v18zM16 21v-8h3v8z',
    settings: 'M19.4 13a7.8 7.8 0 0 0 0-2l2.1-1.6a.5.5 0 0 0 .1-.6l-2-3.4a.5.5 0 0 0-.6-.2l-2.5 1a7.6 7.6 0 0 0-1.7-1l-.4-2.6a.5.5 0 0 0-.5-.4h-4a.5.5 0 0 0-.5.4l-.4 2.6a7.6 7.6 0 0 0-1.7 1l-2.5-1a.5.5 0 0 0-.6.2l-2 3.4a.5.5 0 0 0 .1.6L4.6 11a7.8 7.8 0 0 0 0 2l-2.1 1.6a.5.5 0 0 0-.1.6l2 3.4a.5.5 0 0 0 .6.2l2.5-1a7.6 7.6 0 0 0 1.7 1l.4 2.6a.5.5 0 0 0 .5.4h4a.5.5 0 0 0 .5-.4l.4-2.6a7.6 7.6 0 0 0 1.7-1l2.5 1a.5.5 0 0 0 .6-.2l2-3.4a.5.5 0 0 0-.1-.6zM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7',
    lock: 'M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5m0 2a3 3 0 0 1 3 3v3H9V7a3 3 0 0 1 3-3m0 10a2 2 0 0 1 1 3.7V20h-2v-2.3A2 2 0 0 1 12 14',
    expand: 'M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z',
    close: 'M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7 2.9 18.3 9.2 12 2.9 5.7l1.4-1.4L10.6 10.6l6.3-6.3z'
  };

  function svg(name, size) {
    var d = ICONS[name] || ICONS.spark || ICONS.stats;
    return '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" width="' + (size || 22) + '" height="' + (size || 22) + '"><path d="' + d + '"/></svg>';
  }

  var MAIN = [
    { id: 'home', label: 'امروز', icon: 'home' },
    { id: 'quests', label: 'ماموریت‌ها', icon: 'quests', badge: 'quests' },
    { id: 'goals', label: 'اهداف', icon: 'goals' },
    { id: 'health', label: 'سلامت', icon: 'health' },
    { id: 'workout', label: 'ورزش', icon: 'workout' },
    { id: 'skills', label: 'مهارت‌ها', icon: 'skills' },
    { id: 'mind', label: 'نقشهٔ ذهن', icon: 'mind' },
    { id: 'ai', label: 'هستهٔ AI', icon: 'ai' }
  ];
  var EXTRA = [
    { id: 'dungeons', label: 'پروژه‌ها', icon: 'dungeons' },
    { id: 'inventory', label: 'انبار', icon: 'inventory' },
    { id: 'stats', label: 'آمار', icon: 'stats' },
    { id: 'settings', label: 'تنظیمات', icon: 'settings' }
  ];
  var CARDS = [
    { id: 'magicbox', label: 'جعبهٔ جادویی', hint: 'آمادهٔ تصویر' },
    { id: 'player', label: 'کارنامهٔ من', hint: 'آمادهٔ تصویر' }
  ];

  var el = null, lastFocus = null, built = false;

  function build() {
    el = doc.createElement('div');
    el.className = 'aop-qa';
    el.id = 'aopQuickAccess';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'دسترسی سریع');

    var tiles = MAIN.map(function (m) {
      return '<button type="button" class="aop-qa-tile" data-goto="' + m.id + '">' +
        '<span class="aop-qa-ico">' + svg(m.icon) + '</span>' +
        '<span class="aop-qa-lbl">' + m.label + '</span>' +
        (m.badge ? '<span class="aop-qa-dot" data-badge="' + m.badge + '" hidden></span>' : '') +
        '</button>';
    }).join('');

    var extra = EXTRA.map(function (m) {
      return '<button type="button" class="aop-qa-mini" data-goto="' + m.id + '">' +
        '<span class="aop-qa-mini-ico">' + svg(m.icon, 18) + '</span>' +
        '<span>' + m.label + '</span></button>';
    }).join('');

    var cards = CARDS.map(function (c) {
      return '<button type="button" class="aop-qa-card" data-goto="' + c.id + '">' +
        '<span class="aop-qa-card-veil"></span>' +
        '<span class="aop-qa-card-txt"><b>' + c.label + '</b><small>' + c.hint + '</small></span>' +
        '</button>';
    }).join('');

    el.innerHTML =
      '<div class="aop-qa-panel">' +
        '<header class="aop-qa-head">' +
          '<span class="aop-qa-title">دسترسی سریع</span>' +
          '<button type="button" class="aop-qa-close" aria-label="بستن">' + svg('close', 20) + '</button>' +
        '</header>' +
        '<section class="aop-qa-locked" aria-label="قابلیت ویژهٔ در راه">' +
          '<div class="aop-qa-banner">' +
            '<span class="aop-qa-lock">' + svg('lock', 26) + '</span>' +
            '<span class="aop-qa-banner-txt"><b>سالن تجربه</b><small>فیلم و بازی — به‌زودی فعال می‌شود</small></span>' +
            '<span class="aop-qa-soon">در راه</span>' +
          '</div>' +
          '<button type="button" class="aop-qa-fs" disabled aria-disabled="true">' +
            svg('expand', 16) + '<span>تمام صفحه</span></button>' +
        '</section>' +
        '<div class="aop-qa-sep" aria-hidden="true"></div>' +
        '<section class="aop-qa-grid" aria-label="بخش‌های اصلی">' + tiles + '</section>' +
        '<section class="aop-qa-cards" aria-label="میان‌برهای تصویری">' + cards + '</section>' +
        '<div class="aop-qa-sep" aria-hidden="true"></div>' +
        '<section class="aop-qa-row" aria-label="میان‌برهای بیشتر">' + extra + '</section>' +
        '<footer class="aop-qa-foot">' +
          '<span class="aop-qa-chip" data-qa="sync">همگام‌سازی: محلی</span>' +
          '<span class="aop-qa-chip" data-qa="ai">هوش مصنوعی: —</span>' +
        '</footer>' +
      '</div>';

    doc.body.appendChild(el);
    built = true;

    el.addEventListener('click', function (ev) {
      var t = ev.target;
      if (t === el) { close(); return; }
      if (t.closest('.aop-qa-close')) { close(); return; }
      var go = t.closest('[data-goto]');
      if (go) {
        var id = go.getAttribute('data-goto');
        close();
        target(id);
      }
    });
  }

  /* وضعیت کوتاه: از همان منبع‌هایی که بقیهٔ اپ استفاده می‌کند، بدون درخواست. */
  function paintStatus() {
    if (!el) return;
    var sync = el.querySelector('[data-qa="sync"]');
    var ai = el.querySelector('[data-qa="ai"]');
    if (sync) {
      var st = root.AOPSync && root.AOPSync.status ? root.AOPSync.status() : null;
      var text = 'همگام‌سازی: محلی';
      if (st && st.backend) text = st.lastError ? 'همگام‌سازی: تلاش دوباره' : 'همگام‌سازی: ابری';
      else if (st && st.pending) text = 'همگام‌سازی: در صف';
      sync.textContent = text;
      sync.dataset.state = st && st.backend ? 'on' : 'off';
    }
    if (ai) {
      var ready = root.AOPSync && root.AOPSync.status && root.AOPSync.status() && root.AOPSync.status().aiProxy;
      ai.textContent = ready ? 'هوش مصنوعی: آماده' : 'هوش مصنوعی: مستقیم';
      ai.dataset.state = ready ? 'on' : 'off';
    }
  }

  function paintBadges() {
    if (!el) return;
    var counts = {};
    try {
      var raw = root.localStorage && root.localStorage.getItem('aop.state.v1');
      var state = raw ? JSON.parse(raw) : null;
      if (state && state.quests) {
        counts.quests = state.quests.filter(function (q) { return q && q.status !== 'done'; }).length;
      }
    } catch (_) {}
    var dot = el.querySelector('[data-badge="quests"]');
    if (dot && counts.quests) { dot.hidden = false; dot.textContent = counts.quests > 9 ? '9+' : String(counts.quests); }
  }

  function onKey(ev) {
    if (ev.key === 'Escape') { ev.preventDefault(); close(); return; }
    if (ev.key !== 'Tab') { return; }
    var f = el.querySelectorAll('button:not([disabled])');
    if (!f.length) return;
    var first = f[0], last = f[f.length - 1];
    if (ev.shiftKey && doc.activeElement === first) { ev.preventDefault(); last.focus(); }
    else if (!ev.shiftKey && doc.activeElement === last) { ev.preventDefault(); first.focus(); }
  }

  function open() {
    if (!built) build();
    lastFocus = doc.activeElement;
    paintStatus(); paintBadges();
    el.hidden = false;
    doc.documentElement.classList.add('aop-qa-open');   /* اسکرول صفحهٔ پشت قفل می‌شود */
    doc.addEventListener('keydown', onKey);
    var first = el.querySelector('button:not([disabled])');
    if (first) first.focus();
    if (root.AOPQuickAccess) root.AOPQuickAccess.isOpen = true;
  }

  function close() {
    if (!el || el.hidden) return;
    el.hidden = true;
    doc.documentElement.classList.remove('aop-qa-open');
    doc.removeEventListener('keydown', onKey);
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (_) {} }
    if (root.AOPQuickAccess) root.AOPQuickAccess.isOpen = false;
  }

  root.AOPQuickAccess = { open: open, close: close, toggle: function () { (el && !el.hidden) ? close() : open(); }, isOpen: false };

  /* ≡ هر اپ را بگیر: هر دکمه‌ای با aria-label/عنوان «منو/دسترسی سریع» */
  doc.addEventListener('click', function (ev) {
    var t = ev.target.closest && ev.target.closest('button,a,[role="button"]');
    if (!t || (el && el.contains(t))) return;
    var label = (t.getAttribute('aria-label') || '') + ' ' + (t.getAttribute('title') || '') + ' ' + (t.className || '');
    if (/دسترسی سریع|quick.?access|aop-menu|aop-nav-toggle/i.test(label)) {
      ev.preventDefault();
      root.AOPQuickAccess.toggle();
    }
  }, true);
})();
