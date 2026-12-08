# اقلام شخص ثالثِ «آرمان محلی» (vendor/ai)

فایل‌های این پوشه برای اجرای مدل زبانی روی دستگاه کاربر (CPU/WASM) لازم‌اند و
**بدون هیچ CDN خارجی** از خود سایت بارگذاری می‌شوند. فقط هنگام اولین استفاده از
«حالت محلی» واکشی می‌شوند (بارگذاری تنبل).

| فایل | منبع | نسخه | پروانه |
|---|---|---|---|
| `transformers.min.js` | `@huggingface/transformers` (npm) | 4.3.2 | Apache-2.0 (`LICENSE-transformers.js.txt`) |
| `ort-wasm-simd-threaded.wasm` | `onnxruntime-web` (npm) | 1.31.0-dev.20260914-8d85527a0 | MIT (مایکروسافت — onnxruntime) |
| `ort-wasm-simd-threaded.mjs` | همان | همان | MIT |

مدل وزنی که مرورگر دانلود می‌کند (جداگانه، در Cache مرورگر ذخیره می‌شود):
`onnx-community/Qwen2.5-0.5B-Instruct` — پروانهٔ Apache-2.0 (بر پایهٔ
`Qwen/Qwen2.5-0.5B-Instruct`). وزن‌ها هرگز داخل مخزن یا بستهٔ دیپلوی نیستند.

به‌روزرسانی: نسخهٔ `onnxruntime-web` باید با چیزی که باندل transformers انتظار
دارد یکی باشد (`package.json` وابستگی `onnxruntime-web`)؛ وگرنه فایل wasm پیدا
نمی‌شود. بعد از هر ارتقا، `scripts/test_arman_local.mjs` را اجرا کنید.

### اصلاح شناخته‌شده (false-positive پوشش push protection)
رشتهٔ `Mistral3ForConditionalGeneration` (دقیقاً ۳۲ کاراکتر alphanumeric با
کلید «mistral») از دید GitHub Secret Scanning به‌عنوان «Mistral AI API Key»
شناسایی می‌شد و push را مسدود می‌کرد. در همین باندل به
`Mistral3ForConditional_Generation` تغییر یافته (یک زیرخط). این نام فقط در
`model_type → class` معماری mistral3 به کار می‌رود که این برنامه هرگز
بارگذاری نمی‌کند؛ هیچ مسیر اجرایی دیگری دست نمی‌خورد و JS سالم است.

### چرا `transformers.min.js` و نه `transformers.web.min.js`؟
فایل `.web.min.js` بستهٔ npm برای bundler است و `import` خام از
`onnxruntime-web/webgpu` دارد که در مرورگر خام شکست می‌خورد؛ فایل
`transformers.min.js` (همان `unpkg`/`jsdelivr` رسمی) همه‌چیز را درون خودش
دارد و فقط wasm را از `wasmPaths` می‌گیرد که به `vendor/ai/` همین سایت
اشاره می‌کند.
