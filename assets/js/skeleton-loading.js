/* Skeleton loading (شبیه‌سازی محتوای در حال بارگذاری) برای کارت‌های صفحه‌های اصلی
   و دکمه‌های هدر. فقط کلاس روی <html> می‌گذارد؛ هیچ داده یا منطقی تغییر نمی‌کند.
   - بارگذاری اولیه: کلاس aop-skel-on تا وقتی اپ نصب شد + حداقل مدت کوتاه.
   - جابه‌جایی صفحه از منوی ناوبری: کلاس aop-skel-cards برای مدت کوتاه (فقط کارت‌ها).
   این فایل عمداً همزمان (sync) در <head> است تا پیش از نقاشی اول، حالت اسکلت فعال باشد. */
(function () {
  "use strict";
  var root = document.documentElement;
  var MIN_MS = 650;      // کمترین مدت نمایش اسکلت اولیه
  var MAX_MS = 9000;     // سقف ایمنی: اگر اپ دیر بالا آمد، اسکلت برداشته شود
  var PULSE_MS = 600;    // مدت اسکلت کارت‌ها بعد از جابه‌جایی صفحه
  var started = Date.now();
  var booted = false;
  var pulseTimer = 0;

  function add(cls) { root.classList.add(cls); }
  function remove(cls) { root.classList.remove(cls); }

  function appMounted() {
    var r = document.getElementById("root");
    return !!(r && !r.querySelector(".aop-boot") && r.querySelector("header, section.frame"));
  }

  function finishBoot() {
    if (booted) return;
    booted = true;
    var wait = Math.max(0, MIN_MS - (Date.now() - started));
    setTimeout(function () { remove("aop-skel-on"); }, wait);
  }

  function pulseCards() {
    add("aop-skel-cards");
    clearTimeout(pulseTimer);
    pulseTimer = setTimeout(function () { remove("aop-skel-cards"); }, PULSE_MS);
  }

  add("aop-skel-on");
  setTimeout(function () { remove("aop-skel-on"); remove("aop-skel-cards"); }, MAX_MS);

  function watch() {
    var root2 = document.getElementById("root");
    if (!root2) return;
    if (appMounted()) { finishBoot(); return; }
    var mo = new MutationObserver(function () {
      if (appMounted()) { mo.disconnect(); finishBoot(); }
    });
    mo.observe(root2, { childList: true, subtree: true });
  }

  document.addEventListener("click", function (event) {
    if (!booted) return;
    var target = event.target && event.target.closest ? event.target : null;
    if (!target) return;
    // فقط جابه‌جایی صفحه از منوی ناوبری؛ دکمه‌های دیگر (گفتگو، فرمان صوتی) کارت‌ها را دوباره نمی‌سازند
    if (target.closest("nav button, nav a")) pulseCards();
  }, true);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", watch, { once: true });
  } else {
    watch();
  }
})();
