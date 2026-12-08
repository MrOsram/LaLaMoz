/* =============================================================================
   appearance.js — APPEARANCE / ظاهر سیستم
   User-selectable color themes for LaLaLaMoz.

   - Applies a [data-theme] attribute on <html> as early as possible (this file
     is loaded synchronously in <head>) so the chosen theme paints with no flash.
   - Persists the choice in localStorage under a NEW ui-pref key (it does NOT
     touch the aop.state.v1 schema or any app business logic).
   - Injects an "APPEARANCE / ظاهر سیستم" section into the Settings dialog, and
     keeps it alive across React re-renders via a MutationObserver.

   Presentation only. The bundled React app (app.js) is never modified.
   ========================================================================== */
(function () {
  "use strict";

  var KEY = "aop.appearance.v1";
  var SECTION_CLASS = "aop-appearance-section";

  /* The three preset samples. `swatches` are the exact palette chips shown on
     each card (theme 1 + 2 use the colors the owner supplied; theme 3 is the
     research-backed "deep focus" indigo/violet palette). */
  var THEMES = [
    {
      id: "sage",
      name: "نعناعی آرام",
      desc: "سبز نعناعی ملایم، الهام‌گرفته از طبیعت؛ برای آرامش و تمرکز روزانه.",
      swatches: ["#A8B5A0", "#C7D3C1", "#F2F5EF", "#FAFAF7"]
    },
    {
      id: "navy",
      name: "شبِ ناو و ماسه",
      desc: "پس‌زمینهٔ سرمه‌ای تیره با تأکید شنیِ گرم؛ کنتراست بالا برای کار شبانه.",
      swatches: ["#24344D", "#FCF3B2", "#2C3F5E", "#F4F1E4"]
    },
    {
      id: "focus",
      name: "تمرکز بنفش",
      desc: "بنفشِ تیرهٔ تمرکز؛ طبق روان‌شناسی رنگ برای عمق‌کار، خلاقیت و کاهش فشار ذهنی.",
      swatches: ["#15122B", "#221E3D", "#B8A6F5", "#ECEAFF"]
    }
  ];

  function byId(id) {
    for (var i = 0; i < THEMES.length; i++) if (THEMES[i].id === id) return THEMES[i];
    return null;
  }
  function isValid(id) { return !!byId(id); }

  function getSaved() {
    try { return localStorage.getItem(KEY) || ""; } catch (e) { return ""; }
  }
  function save(id) {
    try {
      if (!id || id === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, id);
    } catch (e) {}
  }
  function currentId() {
    var v = getSaved();
    return isValid(v) ? v : "";
  }

  function applyTheme(id) {
    var html = document.documentElement;
    if (!id || id === "system") html.removeAttribute("data-theme");
    else html.setAttribute("data-theme", id);
    /* keep the mobile browser chrome in sync with the page background */
    try {
      var meta = document.querySelector('meta[name="theme-color"]');
      var t = byId(id);
      if (meta && t) meta.setAttribute("content", t.swatches[0]);
    } catch (e) {}
  }

  /* Apply immediately — runs in <head> before first paint. */
  applyTheme(getSaved());

  function buildSection() {
    var sec = document.createElement("section");
    sec.className = "frame anim-rise " + SECTION_CLASS;
    sec.setAttribute("aria-labelledby", "aop-appearance-title");

    var head = document.createElement("div");
    head.className = "aop-appearance-head";
    var titles = document.createElement("div");
    titles.className = "aop-appearance-titles";
    var eyebrow = document.createElement("span");
    eyebrow.className = "aop-appearance-eyebrow";
    eyebrow.textContent = "APPEARANCE · ظاهر سیستم";
    var h2 = document.createElement("h2");
    h2.id = "aop-appearance-title";
    h2.className = "aop-appearance-title";
    h2.textContent = "ظاهر سیستم";
    titles.appendChild(eyebrow);
    titles.appendChild(h2);
    head.appendChild(titles);
    sec.appendChild(head);

    var desc = document.createElement("p");
    desc.className = "aop-appearance-desc";
    desc.textContent = "یک تم رنگی برای سایت انتخاب کن؛ انتخابت روی این دستگاه ذخیره می‌شود.";
    sec.appendChild(desc);

    var grid = document.createElement("div");
    grid.className = "aop-appearance-grid";
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", "نمونهٔ تم‌های رنگی");

    var active = currentId();
    THEMES.forEach(function (t) {
      var card = document.createElement("button");
      card.type = "button";
      card.className = "aop-appearance-card" + (t.id === active ? " is-selected" : "");
      card.setAttribute("data-theme-id", t.id);
      card.setAttribute("aria-pressed", t.id === active ? "true" : "false");

      var check = document.createElement("span");
      check.className = "aop-appearance-check";
      check.setAttribute("aria-hidden", "true");
      check.textContent = "✓";

      var sw = document.createElement("span");
      sw.className = "aop-appearance-swatches";
      t.swatches.forEach(function (c) {
        var dot = document.createElement("span");
        dot.className = "aop-appearance-swatch";
        dot.style.background = c;
        sw.appendChild(dot);
      });

      var name = document.createElement("span");
      name.className = "aop-appearance-card-name";
      name.textContent = t.name;

      var cd = document.createElement("span");
      cd.className = "aop-appearance-card-desc";
      cd.textContent = t.desc;

      card.appendChild(check);
      card.appendChild(sw);
      card.appendChild(name);
      card.appendChild(cd);
      card.addEventListener("click", function () { selectTheme(t.id); });
      grid.appendChild(card);
    });
    sec.appendChild(grid);

    var reset = document.createElement("button");
    reset.type = "button";
    reset.className = "aop-appearance-reset";
    reset.textContent = "بازگشت به پیش‌فرض سیستم";
    reset.addEventListener("click", function () { selectTheme("system"); });
    sec.appendChild(reset);

    return sec;
  }

  function selectTheme(id) {
    if (id !== "system" && !isValid(id)) return;
    applyTheme(id);
    save(id);
    syncSelection();
  }

  function syncSelection() {
    var sec = document.querySelector("." + SECTION_CLASS);
    if (!sec) return;
    var active = currentId();
    var cards = sec.querySelectorAll(".aop-appearance-card");
    for (var i = 0; i < cards.length; i++) {
      var on = cards[i].getAttribute("data-theme-id") === active;
      cards[i].classList.toggle("is-selected", on);
      cards[i].setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  var rafPending = false;
  function scheduleInject() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(function () {
      rafPending = false;
      ensureInjected();
    });
  }

  /* The settings dialog is owned by React, which removes any DOM node it does
     not manage. A trailing node (LAST child of the dialog) is the React-safe
     spot; a watchdog then keeps re-asserting the section while Settings is open
     so it survives every re-render. */
  var watchdog = null;
  function startWatchdog() {
    if (watchdog) return;
    watchdog = setInterval(ensureInjected, 350);
  }
  function stopWatchdog() {
    if (watchdog) { clearInterval(watchdog); watchdog = null; }
  }

  function ensureInjected() {
    var headEl = document.querySelector(".aop-settings-head");
    if (!headEl) { stopWatchdog(); return; } /* settings dialog not open */
    var dialog = headEl.closest('[role="dialog"]');
    if (!dialog) { stopWatchdog(); return; }
    startWatchdog();
    if (dialog.querySelector("." + SECTION_CLASS)) { syncSelection(); return; }
    /* Insert right after the settings header so it is visible without scrolling.
       A trailing/leading alien can be pulled mid-reconcile by React, but the
       watchdog (below) re-asserts the section on every Settings re-render. */
    headEl.after(buildSection());
  }

  /* React owns the settings dialog; re-inject on mount/re-render.
     The observer is created after <body> exists (this file runs in <head>). */
  var watching = false;
  function startWatching() {
    if (!watching && typeof MutationObserver !== "undefined" && document.body) {
      watching = true;
      new MutationObserver(scheduleInject).observe(document.body, { childList: true, subtree: true });
    }
    scheduleInject();
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startWatching, { once: true });
  } else {
    startWatching();
  }

  /* Public API (handy for quick-access / future hooks). */
  window.AopAppearance = {
    apply: function (id) { applyTheme(id); save(id); syncSelection(); },
    get: currentId,
    list: THEMES,
    refresh: ensureInjected
  };
})();
