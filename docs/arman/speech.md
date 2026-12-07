# گفتار — P1 (STT) و P2 (TTS)

## P1 — تبدیل صدا به متن (فعال و تست‌شده)
- مدل: **faster-whisper-small CT2 int8** (CPU، ۲ thread) — در `backend/arman_speech/.cache/models/faster-whisper-small/` (sha256 تأیید شد).
- منبع مدل در sandbox: قطعات npm `@skillninja/shortmovie-telop-model-p0..p3` بازسازی و تطبیق داده شد.
- سرویس: `service.py` — صف (سقف4) + قفل هم‌زمانی=۱؛ بارگذاری تنبل؛ فقط localhost.
- fallback: pywhispercpp با مدل ggml (در صورت تنظیم `ARMAN_STT_GGML`).

## P2 — تبدیل متن به گفتار (فعال با گزارش صادقانه)
- نردبان: **piper فارسی** (اگر `ARMAN_TTS_VOICE`/اسکن `.cache/models/fa_*.onnx` موجود باشد — روی VPS با اسکریپت نصب از HuggingFace) → **espeak-ng یکپارچه با دیکشنری fa** (فعال در sandbox) → غیرفعال.
- **هرگز** جایگزین انگلیسی برای فارسی نمی‌شود؛ موتور واقعی در `/info` و UI گزارش می‌شود.
- ضبط مرورگر: MediaRecorder (webm/opus یا mp4) — سقف60 ثانیه/1.5MB سمت کلاینت.

## چرخه کامل اثبات‌شده (selftest.py)
متن فارسی → espeak-ng WAV (240,930 B، 0.03s) → faster-whisper → متن فارسی (همپوشانی6/13) → `RESULT: PASS`.
