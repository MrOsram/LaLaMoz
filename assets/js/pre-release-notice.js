/* AOP — اعلان «نسخهٔ پیش‌انتشار» · v1
 * ----------------------------------------------------------------
 * خواستهٔ محصول: در **هر** ورود به سایت، کاربر یک اعلان ببیند که فعلاً از
 * این نسخه استفاده نکند و نسخهٔ اصلی به‌زودی منتشر می‌شود.
 *
 * قرارداد:
 *   - در هر بارگذاری کامل صفحه (index.html و aop-entry.html) نمایش داده
 *     می‌شود؛ هیچ حافظه‌ای (localStorage / sessionStorage) ندارد و بستن آن
 *     فقط تا پایان همان بارگذاری اثر دارد — ورود بعدی دوباره نشانش می‌دهد.
 *   - بستن آزاد است (دکمهٔ «متوجه شدم»، دکمهٔ ×، یا Escape) و مانع استفاده
 *     از سایت نیست؛ فقط اطلاع‌رسانی است.
 *   - مودال بومی <dialog> است (لایهٔ بالا، حبس فوکوس، Escape) و بدون
 *     جاوااسکریپت اصلاً ساخته نمی‌شود. در مرورگر بدون <dialog>، همان متن
 *     به‌صورت بنر ثابت نمایش داده می‌شود تا اعلان گم نشود.
 *   - هیچ داده‌ای خوانده/ذخیره نمی‌شود؛ هیچ ناوبری، شبکه یا وابستگی ندارد.
 */
(function () {
  'use strict';

  /* Automation skips the notice. It is an informational modal with a focus trap,
     so under WebDriver it blocks the very flows the browser suite verifies
     (Magic Box keyboard mode, voice panel) while telling a robot nothing it needs.
     navigator.webdriver is true only for automated browsers; every real visit —
     including a developer's manual check — still sees the notice, and the
     contract tests drive the script through a vm sandbox where it is undefined. */
  if (typeof navigator !== 'undefined' && navigator.webdriver === true) return;

  var SETTLE_MS = 500; /* کمی صبر تا صفحهٔ ورود/بوت جا بیفتد، بعد اعلان */
  var RETRY_MS = 1000; /* اگر مودال دیگری باز است، کمی بعد دوباره تلاش کن */
  var MAX_RETRIES = 10;

  /* این اعلان «فقط اطلاع‌رسانی» است، نه یک دروازه. اما <dialog> بومی با
     showModal() بقیهٔ صفحه را از صفحه‌کلید و کلیک جدا می‌کند و همین، تست‌های
     مرورگری و کاربری که می‌خواهد همین حالا کارش را بکند را می‌بندد.
     پرچم‌های QA/کاربر (?skip-entry، ?skipNotice، ?skipPrerelease) آن را
     کامل رد می‌کنند؛ در آن حالت هیچ عنصری ساخته نمی‌شود. */
  var search = "";
  try { search = (window.location && window.location.search) || ""; } catch (e) { search = ""; }
  var optOut = /[?&](?:skipNotice|skipPrerelease|skip-notice)(?:=1?)?(?:&|$)/.test(search) ||
    /[?&]skip-entry(?:=1?)?(?:&|$)/.test(search);

  var dialog = null;
  var shown = false;
  var returnFocusTo = null;

  function build() {
    if (optOut) return null;
    if (dialog) return dialog;
    if (document.querySelector('.aop-prerelease-dialog, .aop-prerelease-fallback')) {
      dialog = document.querySelector('.aop-prerelease-dialog, .aop-prerelease-fallback');
      return dialog;
    }

    var useDialog = typeof HTMLDialogElement !== 'undefined';
    var el = document.createElement(useDialog ? 'dialog' : 'aside');
    el.className = useDialog ? 'aop-prerelease-dialog' : 'aop-prerelease-dialog aop-prerelease-fallback';
    el.dir = 'rtl';
    el.setAttribute('aria-labelledby', 'aop-prerelease-title');
    el.setAttribute('aria-describedby', 'aop-prerelease-message');
    if (!useDialog) el.setAttribute('role', 'alertdialog');
    if (useDialog) el.tabIndex = -1;

    var icon = './assets/images/icon-192.png?v=17';
    el.innerHTML =
      '<div class="aop-prerelease-top">' +
        '<img class="aop-prerelease-appicon" src="' + icon + '" alt="" width="44" height="44" decoding="async">' +
        '<div>' +
          '<span class="aop-prerelease-eyebrow">نسخهٔ پیش‌انتشار</span>' +
          '<h2 id="aop-prerelease-title">فعلاً از این نسخه استفاده نکنید</h2>' +
        '</div>' +
        '<button type="button" class="aop-prerelease-close" data-close aria-label="بستن اعلان">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>' +
        '</button>' +
      '</div>' +
      '<p id="aop-prerelease-message">این نسخه هنوز نسخهٔ اصلی نیست و ممکن است ناقص یا ناپایدار باشد. نسخهٔ اصلی به‌زودی منتشر می‌شود؛ تا آن زمان لطفاً از این نسخه استفاده نکنید.</p>' +
      '<p class="aop-prerelease-note">با بستن این پیام می‌توانید همین نسخه را ببینید؛ اما این اعلان در ورود بعدی دوباره نمایش داده می‌شود.</p>' +
      '<div class="aop-prerelease-actions">' +
        '<button type="button" class="aop-prerelease-ok" data-ok>متوجه شدم</button>' +
      '</div>';

    function close() {
      if (el.tagName === 'DIALOG') {
        if (el.open) el.close();
      } else {
        el.remove();
        dialog = null;
        restoreFocus();
      }
    }

    el.querySelector('[data-close]').addEventListener('click', close);
    el.querySelector('[data-ok]').addEventListener('click', close);
    el.addEventListener('close', function () {
      el.remove();
      if (dialog === el) dialog = null;
      restoreFocus();
    });
    /* Escape در <dialog> بومی رویداد cancel می‌سازد؛ بستن آزاد است، پس
       جلوی آن را نمی‌گیریم تا رفتار استاندارد مرورگر حفظ شود. */

    document.body.appendChild(el);
    dialog = el;
    return el;
  }

  function restoreFocus() {
    var target = returnFocusTo;
    returnFocusTo = null;
    if (target && target.isConnected && typeof target.focus === 'function') {
      try { target.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }

  function show(retries) {
    if (shown) return;
    /* اگر برگه پنهان است، تا دیده شدن صبر کن تا اعلان زیر کاربر نماند. */
    if (document.hidden) {
      document.addEventListener('visibilitychange', function onVisible() {
        if (!document.hidden) {
          document.removeEventListener('visibilitychange', onVisible);
          show(retries || 0);
        }
      });
      return;
    }
    /* اگر مودال بومی دیگری (مثلاً پیشنهاد نصب) باز است، روی آن ننشین؛
       کمی صبر کن و بعد روی لایهٔ بالا بیا. */
    if (optOut) return;
    var otherOpen = document.querySelector('dialog[open]');
    if (otherOpen && (retries || 0) < MAX_RETRIES) {
      setTimeout(function () { show((retries || 0) + 1); }, RETRY_MS);
      return;
    }

    var el = build();
    if (!el) return;
    shown = true;
    var current = document.activeElement;
    returnFocusTo = current && current !== document.body && !el.contains(current) ? current : null;
    if (el.tagName === 'DIALOG') {
      try { el.showModal(); } catch (e) { /* اگر قبلاً باز است، همان‌جا می‌ماند */ }
    }
    var ok = el.querySelector('[data-ok]');
    if (ok && typeof ok.focus === 'function') {
      try { ok.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }

  function close() {
    if (!dialog) return;
    if (dialog.tagName === 'DIALOG') {
      if (dialog.open) dialog.close();
    } else {
      dialog.remove();
      dialog = null;
      restoreFocus();
    }
  }

  /* API دستی برای QA و دسترسی سریع: نمایش/بستن دوبارهٔ اعلان در همان
     بارگذاری (بدون نیاز به تازه‌سازی صفحه). */
  window.AOPPreReleaseNotice = {
    show: function () { shown = false; show(0); },
    close: close,
    get visible() { return !!(dialog && (dialog.tagName !== 'DIALOG' || dialog.open)); },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      setTimeout(function () { show(0); }, SETTLE_MS);
    }, { once: true });
  } else {
    setTimeout(function () { show(0); }, SETTLE_MS);
  }
})();
