# گفتار — P1 (STT) و P2 (TTS)

## P1 — تبدیل صدا به متن (فعال و تست‌شده)
- مدل: **faster-whisper-small CT2 int8** (CPU، ۲ thread) — در `backend/arman_speech/.cache/models/faster-whisper-small/` (sha256 تأیید شد).
- منبع مدل در sandbox: قطعات npm `@skillninja/shortmovie-telop-model-p0..p3` بازسازی و تطبیق داده شد.
- سرویس: `service.py` — صف (سقف4) + قفل هم‌زمانی=۱؛ بارگذاری تنبل؛ فقط localhost.
- fallback: pywhispercpp با مدل ggml (در صورت تنظیم `ARMAN_STT_GGML`).

## P2 — تبدیل متن به گفتار

- سرویس محلی مستقل روی VPS: `127.0.0.1:8765`؛ بدون API key و بدون ارسال متن به سرویس TTS ثالث.
- موتور اصلی روی VPS: **Piper فارسی** با صدای `fa_IR-gyro-medium.onnx`. جایگزین سبک: **espeak-ng** با دیکشنری فارسی.
- مسیر چت اصلی: صدای فارسی خود دستگاه (اگر موجود باشد) → endpoint هم‌مبدأ `POST /api/v1/ai/speech/` → Piper محلی VPS → در آخر Google TTS فقط به‌عنوان fallback شبکه‌ای.
- endpoint محلی فقط WAV برمی‌گرداند؛ ورودی حداکثر ۱۸۰۰ نویسه، CSRF اجباری، محدودیت مستقل per-IP و سقف سراسری برای محافظت از CPU VPS.
- پاسخ‌ها با `Cache-Control: private, no-store` برمی‌گردند و کلید یا متن کاربر در لاگ نوشته نمی‌شود.
- **نکتهٔ معماری:** Piper فعلاً روی CPU خود VPS اجرا می‌شود، نه CPU گوشی کاربر. صدای بومی گوشی در اولویت است؛ اگر روی گوشی صدای فارسی نباشد، Piper VPS مسیر محلیِ خودمیزبان را تأمین می‌کند.

## چرخهٔ زندهٔ اثبات‌شده روی VPS
در Deploy شمارهٔ ۱۶۲، `/info` موتور `piper` و صدای `fa_IR-gyro-medium.onnx` را گزارش کرد؛ درخواست «سلام آرمان» یک WAV با ۳۹٬۹۸۰ بایت تولید کرد و Faster-Whisper همان WAV را به «سلام آرمان» برگرداند. این تست نصب و کارکرد موتور را اثبات می‌کند؛ اتصال چت اصلی به این endpoint با تغییرات جدید انجام شده است و در Deploy بعدی دوباره به‌صورت زنده بررسی می‌شود.

## P1 — تبدیل صدا به متن
- مدل: **faster-whisper-small CT2 int8** روی CPU با ۲ thread.
- صف با سقف ۴ درخواست و فقط یک پردازش STT هم‌زمان؛ سرویس فقط به localhost گوش می‌دهد.
- ضبط مرورگر: MediaRecorder (webm/opus یا mp4) — سقف ۶۰ ثانیه/۱٫۵MB سمت کلاینت.
