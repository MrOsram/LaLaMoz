# رابط کاربری (P7)

- `assets/js/arman.js` + `assets/css/arman.css?v=1` — RTL، موبایل‌اول (bottom-sheet زیر768px، دیالوگ میزیز)، بدون innerHTML در پنل اصلی.
- کاشی «دستیار آرمان» در دسترسی سریع (`quick-access.js?v=8`) → باز کردن پنل.
- چرخه حالت‌ها: ready → listening → transcribing → thinking → executing → confirming → speaking → error (خط نقطه وضعیت + `aria-live`).
- کنترل‌ها: میکروفون52×52px، ارسال ≥44px، ورودی ≥45px، فونت ≥12px؛ Escape با فاز capture؛ `prefers-reduced-motion`.
- کارت تأیید با خلاصه عملیات + اعتبار + دکمه‌های تأیید/لغو.
- پخش پاسخ صوتی: `POST speech/` → Blob → `<audio>` با دکمه توقف.
