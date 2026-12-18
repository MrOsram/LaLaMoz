/* Continue with existing data without an interrupting or destructive choice.
   ?fresh=1 → لینک «شروع دوبارهٔ هسته» در پیام بوت: ریدایرکت را رد می‌کند،
   ولی فقط با تأیید صریح خودِ کاربر. بدون این پارامتر رفتار قبلی دست‌نخورده می‌ماند. */
(function () {
  try {
    /* اگر همین چند لحظه پیش (≤۱۵ ثانیه) به خاطر تغییر epoch آنبوردینگ از
       index.html به اینجا آمدیم و تب دیگر/app.js حین خروج دوباره aop.state.v1
       را نوشت، همان را پاک کن و کاربر را در آنبوردینگ نگه دار تا حلقه نشود. */
    var redirectAt = 0;
    try {
      redirectAt = parseInt(sessionStorage.getItem('aop.onboarding.redirecting.v1') || '0', 10) || 0;
      if (redirectAt) sessionStorage.removeItem('aop.onboarding.redirecting.v1');
    } catch (e) { redirectAt = 0; }
    if (redirectAt && Date.now() - redirectAt < 15000 && Date.now() >= redirectAt - 5000) {
      try { localStorage.removeItem('aop.state.v1'); } catch (e) {}
      return;
    }
    var state = JSON.parse(localStorage.getItem('aop.state.v1') || 'null');
    var onboarded = !!(state && ((state.settings && state.settings.onboarded) || (state.profile && state.profile.name)));
    if (!onboarded) return;
    var hash = /^#\/?[A-Za-z0-9_-]/.test(location.hash) ? location.hash : '';
    var backTo = new URL('./index.html', location.href).href.split('#')[0] + hash;
    var wantsFresh = /(?:\?|&)fresh=1(?:&|$)/.test(location.search);
    if (wantsFresh) {
      var ok = window.confirm('می‌خوای از اول شروع کنی؟ داده‌های فعلی پاک نمی‌شن؛ هر وقت بخوای برمی‌گردی.');
      if (ok) return;          /* ورود صریح به آنبوردینگ؛ ریدایرکت انجام نمی‌شود. */
      location.replace(backTo); /* انصراف → برگشت به همان‌جا که بودی. */
      return;
    }
    location.replace(backTo);
  } catch (error) { /* Preserve unreadable data; do not reset it. */ }
})();
