# سنجه‌های اندازه‌گیری‌شده و ادعاهای مدل

اعداد زیر مربوط به faster-whisper-small در sandbox هستند و به مدل فارسی جدید تعمیم داده نمی‌شوند. VPS پس از نصب مدل تازه باید جداگانه اندازه‌گیری شود.

| سنجه | مقدار |
|------|-------|
| مدل baseline | faster-whisper-small CT2 — `model.bin` 248,203,797 B + سه فایل json |
| بارگذاری baseline (داغ) | 0.5s (log سرویس) |
| STT baseline | صدای 5.46s → متن در 5.40s (~1.0x realtime، 2 thread) |
| TTS espeak-ng | WAV 240,930 B در 0.03s |
| RSS baseline | 568,408 KB (~555MB) — سقف systemd فعلی 1200M |
| صف | سقف 4، هم‌زمانی 1 |

مدل پیشنهادی تازه: `MohammadBeigi/faster-whisper-large-v3-turbo-persian-int8`، وزن 814,054,531 بایت، pinned revision `a965a9c36c1d65eedc5d51e14dac7bc14042e02e`. کارت مدل گزارش می‌کند روی 60 قطعهٔ held-out از FLEURS fa_ir به WER 8.8% و CER 3.3% رسیده (CPU int8، beam 5، نرمال‌سازی فاصله/ZWNJ مشخص‌شده در کارت). این نتیجه محدود و خوداظهاری است، نه benchmark مستقل یا تضمین دقت روی گفتار دستوری واقعی. مجوز اعلام‌شده CC-BY-4.0. installer وزن را با SHA-256 ثابت اعتبارسنجی می‌کند؛ اندازه‌گیری latency/RSS در VPS هنوز باید پس از deploy انجام شود.

**منابع:** [کارت مدل و روش سنجش](https://huggingface.co/MohammadBeigi/faster-whisper-large-v3-turbo-persian-int8) · [مدل پایه فارسی givia](https://huggingface.co/givia/whisper-large-v3-turbo-persian)
