/**
 * مشخصات جدید ویدئوی پایانی آنبوردینگ (نسخهٔ ۲ — مشخصات صاحب محصول):
 *  - صفحهٔ کاملاً سیاه، ویدئو در مرکزِ صفحه، بدون هیچ متن/دکمه‌ای حین پخش.
 *  - اگر خطا باشد یا پخش شروع نشود → ورود خودکارِ حداکثر ۵ ثانیه بعد.
 *  - اگر بدون خطا پخش شود → تا انتها ادامه دارد، بعد از «پایان» با سایهٔ ریز fade می‌شود و ورود خودکار.
 *  - سایهٔ ریز در شروع پخش و در پایان (opacity روی خود ویدئو).
 *  - خطای ذخیره → تنها در آن لحظه دکمهٔ پشتیبان دیده می‌شود.
 * (نسخهٔ قبلی دقیقاً برعکس این‌ها را الزام می‌کرد؛ این فایل جایگزین همان شده است.)
 */
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

const source = readFileSync("aop-entry.html", "utf8");

test("صفحهٔ ویدئو: سیاه، تمام‌صفحه، بدون هیچ سر/فریم/دکمه/متنی", () => {
  // هیچ سرصفحه، تیتر دیده‌شده، فریم تزئینی، دکمهٔ retry یا وضعیت دیده‌شده نباید وجود داشته باشد
  assert.doesNotMatch(source, /id="btnRetryDoneVideo"/);
  assert.doesNotMatch(source, /done-video-frame/);
  assert.doesNotMatch(source, /class="done-head"/);
  assert.doesNotMatch(source, /done-kicker/);
  assert.doesNotMatch(source, /done-video-actions/);
  assert.doesNotMatch(source, /پخش خودکار شروع نشد/);
  assert.doesNotMatch(source, /تلاش دوباره برای پخش/);
  // وضعیت فقط برای صفحه‌خوان
  assert.match(source, /<p class="sr-only" id="doneVideoStatus" role="status" aria-live="polite">/);
  // h1 فقط sr-only می‌ماند
  assert.match(source, /<h1 id="doneTitle" class="sr-only">/);
  assert.doesNotMatch(source, /<header class="done-head">/);
  // فریم واقعی: ویدئوی mp4 با کنترل‌های بومی (توقف WCAG 2.2.2)، بدون کنترل اضافه
  assert.match(source, /id="onboardingVideo"[^>]*controls[^>]*>/);
  assert.match(source, /src="\.\/VID_20261201_113305_613\.mp4"/);
  assert.match(source, /playsinline/);
  // پنل پشتیبان فقط برای خطای ذخیره (hidden تا خطا)
  assert.match(source, /id="doneFallback" hidden/);
  assert.match(source, /id="btnContinueAfterVideo"/);
});

test("CSS: صفحهٔ مشکی تمام‌صفحه + ویدئوی متمرکز با fade شروع/پایان", () => {
  assert.match(
    source,
    /section\.screen\[data-screen="done"\]\{position:fixed;inset:0;[^}]*background:#000/
  );
  assert.match(
    source,
    /\.done-wrap\{[^}]*display:flex;align-items:center;justify-content:center[^}]*background:#000/
  );
  // سایهٔ ریز: opacity صفر → ۱ هنگام شروع و ۱ → ۰ هنگام پایان
  assert.match(source, /\.done-video\{[^}]*opacity:0;transition:opacity \.9s ease/);
  assert.match(source, /\.done-video\.is-visible\{opacity:1\}/);
  assert.match(source, /\.done-video\.is-leaving\{opacity:0;transition:opacity \.7s ease\}/);
  // احترام به prefers-reduced-motion (rule سراسری)
  assert.match(
    source,
    /@media\(prefers-reduced-motion:reduce\)\{\*,\*::before,\*::after\{[^}]*transition-duration:\.01ms!important/
  );
  // ویدئو لبه‌به‌لبهٔ مشکی، بدون گردی/حاشیه
  assert.match(source, /\.done-video\{[^}]*object-fit:contain;background:#000/);
});

test("JS: ورود خودکار ۵ ثانیه فقط برای خطا/نارسایی پخش", () => {
  // تایمر ۵ ثانیه‌ای در لحظهٔ ورود/تلاش پخش
  assert.match(source, /function armDoneAutoEnter\(\) \{[\s\S]*?setTimeout\(\(\) => \{ if \(current === "done"\) doneEnter\(\); \}, 5000\)/);
  assert.match(source, /function startDoneVideo\(\) \{\s*armDoneAutoEnter\(\);/);
  // شروع واقعی پخش → لغو ورود خودکار
  assert.match(
    source,
    /doneVideo\.addEventListener\("playing", \(\) => \{[\s\S]{0,200}?clearTimeout\(doneEnterTimer\)/
  );
  // خطا → دوبارهٔ ۵ ثانیه
  assert.match(
    source,
    /doneVideo\.addEventListener\("error", \(\) => \{[\s\S]{0,300}?armDoneAutoEnter\(\);/
  );
  // پایان پخش → سایهٔ ریز + ورود خودکار بدون هیچ دکمه‌ای
  assert.match(
    source,
    /doneVideo\.addEventListener\("ended", \(\) => \{[\s\S]{0,300}?classList\.add\("is-leaving"\)[\s\S]{0,300}?doneEnter\(\); \}, 700\)/
  );
  // ورود خودکار فقط از همین دو مسیرِ تایمر (نه setTimeout مستقیم روی enterApp در جای دیگر)
  assert.equal(
    (source.match(/setTimeout\(\(\) => \{ if \(current === "done"\) doneEnter\(\); \}, 5000\)/g) || []).length,
    1,
    "دقیقاً یک تایمر ۵ثانیه‌ایِ ورود خودکار باید وجود داشته باشد"
  );
  // راه فرار صفحه‌کلید بدون دکمهٔ دیده‌شده
  assert.match(
    source,
    /document\.addEventListener\("keydown", \(ev\) => \{\s*if \(ev\.key === "Escape" && current === "done"\)/
  );
  // سایهٔ ریز شروع روی همان رویداد playing
  assert.match(source, /requestAnimationFrame\(\(\) => doneVideo\.classList\.add\("is-visible"\)\)/);
  // hook و مقصد ورود دست‌نخورده
  assert.match(source, /enterHooks\.done = enterDoneScreen;/);
  assert.match(source, /function finishOnboarding\(\) \{[\s\S]{0,120}?go\("done"\);/);
});

test("ورود: خطای ذخیره → تنها آن‌وقت پنل پشتیبان دیده می‌شود", () => {
  // doneEnter از enterApp استفاده می‌کند و فقط در شکست، پنل را نمایان می‌کند
  assert.match(
    source,
    /function doneEnter\(\) \{[\s\S]{0,200}?if \(enterApp\(\$\("#doneSaveError"\)\)\) return;[\s\S]{0,200}?classList\.add\("is-shown"\)/
  );
  // نمایش بدون display:none (opacity/visibility)
  assert.match(source, /\.done-fallback\{[^}]*opacity:0;visibility:hidden/);
  assert.match(source, /\.done-fallback\.is-shown\{opacity:1;visibility:visible\}/);
  // ورود به برنامه فقط از enterApp با KEY دست‌نخورده
  assert.match(source, /const KEY = "aop_onboarding_v1";/);
  assert.match(source, /function enterApp\(errorTarget = \$\("#entrySaveError"\)\)/);
});
