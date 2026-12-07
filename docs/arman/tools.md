# ابزارها و مجوزها

- سطوح مجوز: READ / ANALYZE / SUGGEST / DRAFT / EXECUTE / CONFIRM — در `apps/arman/models.py` + `services.py`.
- ابزارها فقط به سرویس‌های **واقعی** موجود وصل‌اند (quests/goals/health/mind/commitments/appstate)؛ بدون mock در production.
- عملیات EXECUTE فقط با توکن تأیید: توکن منقضی‌شونده (دقایق)، تک‌مصرفی، متصل به دقیق همان operation؛ کلید idempotency برای ارسال‌های تکراری.
- پاسخ `pending` = `{token, summary, expires_at}`؛ دکمه‌های UI «تأیید می‌کنم/لغو» → `confirm/` یا `cancel/`.
- میانبر صوتی «موز قرمز را بردم»: بدون فراخوانی مغز، مستقیم `ui_action:"commitment-open"` + audit نوع `shortcut`.
