# ابزارها و مجوزها

- سطوح مجوز: READ / ANALYZE / SUGGEST / DRAFT / EXECUTE / CONFIRM — در `apps/arman/models.py` + `services.py`.
- ابزارها فقط به سرویس‌های **واقعی** موجود وصل‌اند (quests/goals/health/mind/commitments/appstate)؛ بدون mock در production.
- عملیات EXECUTE فقط با توکن تأیید: توکن منقضی‌شونده (دقایق)، تک‌مصرفی، متصل به دقیق همان operation؛ کلید idempotency برای ارسال‌های تکراری.
- پاسخ `pending` = `{token, summary, expires_at}`؛ دکمه‌های UI «تأیید می‌کنم/لغو» → `confirm/` یا `cancel/`.
- میانبر صوتی «موز قرمز را بردم»: بدون فراخوانی مغز، مستقیم `ui_action:"commitment-open"` + audit نوع `shortcut`.
- `web.search` با سطح READ: جست‌وجوی زندهٔ چندمنبعی Tavily (advanced، حداکثر ۸ نتیجه)؛ فقط وقتی `TAVILY_API_KEY` روی سرور تنظیم شده باشد در prompt نمایش داده می‌شود. عبارت جست‌وجو حداکثر ۳۰۰ نویسه، موضوع `general/news` و بازهٔ اختیاری `day/week/month/year` است.
- پاسخ وب با درخواست دوم از مدل ترکیب می‌شود؛ ادعاهای کلیدی به نشانگرهای شماره‌دار ارجاع می‌گیرند و فهرست منابع از URLهای HTTPS برگشتی ساخته می‌شود. دادهٔ وب به‌عنوان ورودی نامطمئن در نظر گرفته می‌شود و دستورهای داخل آن اجرا نمی‌شوند. اگر Tavily در دسترس نباشد یا منبعی برنگرداند، دستیار نباید وانمود کند جست‌وجو کرده است.
- برای فعال‌سازی در production، `TAVILY_API_KEY` و در صورت نیاز `TAVILY_SEARCH_TIMEOUT` را فقط در env سرور بگذارید؛ کلید در کد/مرورگر/لاگ ذخیره نمی‌شود.
