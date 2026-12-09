/* Skeleton loading (شبیه‌سازی محتوای در حال بارگذاری) برای کارت‌های صفحه‌های اصلی
   و دکمه‌های هدر. فقط کلاس روی <html> می‌گذارد؛ هیچ داده یا منطقی تغییر نمی‌کند.
   - بارگذاری اولیه: کلاس aop-skel-on تا وقتی اپ نصب شد + حداقل مدت کوتاه.
   - جابه‌جایی صفحه از منوی ناوبری: کلاس aop-skel-cards برای مدت کوتاه (فقط کارت‌ها).
   این فایل عمداً همزمان (sync) در <head> است تا پیش از نقاشی اول، حالت اسکلت فعال باشد. */
(function () {
  "use strict";
  var root = document.documentElement;
  var MIN_MS = 0;       // بدون حداقل زمان ساختگی: به محض آماده شدن اپ، محتوا نشان داده می‌شود
  var MAX_MS = 9000;     // سقف ایمنی: اگر اپ دیر بالا آمد، اسکلت برداشته شود
  var PULSE_MS = 450;    // مدت اسکلت کارت‌ها بعد از جابه‌جایی صفحه
  var FADE_MS = 180;     // مدت محو شدن لایهٔ اسکلت هنگام نمایش محتوا
  var started = Date.now();
  var booted = false;
  var pulseTimer = 0;

  function add(cls) { root.classList.add(cls); }
  function remove(cls) { root.classList.remove(cls); }

  /* پایان: اول اسکلت (فقط لایهٔ شیمر) محو می‌شود، بعد کلاس‌ها برداشته می‌شوند */
  function fadeOut(cls) {
    if (!root.classList.contains(cls)) return;
    remove(cls);
    add("aop-skel-exit");
    setTimeout(function () {
      if (!root.classList.contains("aop-skel-on") && !root.classList.contains("aop-skel-cards")) {
        remove("aop-skel-exit");
        root.removeAttribute("aria-busy");
      }
    }, FADE_MS + 20);
  }

  function appMounted() {
    var r = document.getElementById("root");
    return !!(r && !r.querySelector(".aop-boot") && r.querySelector("header, section.frame"));
  }

  function finishBoot() {
    if (booted) return;
    booted = true;
    var wait = Math.max(0, MIN_MS - (Date.now() - started));
    setTimeout(function () { fadeOut("aop-skel-on"); }, wait);
  }

  function pulseCards() {
    add("aop-skel-cards");
    clearTimeout(pulseTimer);
    pulseTimer = setTimeout(function () { fadeOut("aop-skel-cards"); }, PULSE_MS);
  }

  add("aop-skel-on");
  root.setAttribute("aria-busy", "true");   // بیان وضعیت «در حال بارگذاری» برای فناوری‌های کمکی
  setTimeout(function () { remove("aop-skel-on"); remove("aop-skel-cards"); root.removeAttribute("aria-busy"); }, MAX_MS);

  function watch() {
    var root2 = document.getElementById("root");
    if (!root2) return;
    if (appMounted()) { finishBoot(); return; }
    var mo = new MutationObserver(function () {
      if (appMounted()) { mo.disconnect(); finishBoot(); }
    });
    mo.observe(root2, { childList: true, subtree: true });
  }

  /* هر صفحه فقط در اولین بازدید (در همین بارگذاری) اسکلت کارت‌ها را نشان می‌دهد.
     خانه با بارگذاری اولیه «دیده‌شده» می‌شود؛ برگشت به آن انیمیشن ندارد. */
  var visited = Object.create(null);
  visited["خانه"] = true;

  /* کلید صفحه از متن برچسب منو: بخش فارسی پیش از هر حرف لاتین (مثل «اهداف و نقشه») */
  function pageKey(el) {
    var text = (el.textContent || "").trim();
    return text.split(/[A-Za-z]/)[0].replace(/\s+/g, " ").trim();
  }

  document.addEventListener("click", function (event) {
    if (!booted) return;
    var target = event.target && event.target.closest ? event.target : null;
    if (!target) return;
    // فقط جابه‌جایی صفحه از منوی ناوبری؛ دکمه‌های دیگر (گفتگو، فرمان صوتی) کارت‌ها را دوباره نمی‌سازند
    var nav = target.closest("nav button, nav a");
    if (!nav) return;
    var key = pageKey(nav);
    if (!key || visited[key]) return;
    visited[key] = true;
    pulseCards();
  }, true);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", watch, { once: true });
  } else {
    watch();
  }
})();
