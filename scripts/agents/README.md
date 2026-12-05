# ایجنت‌های محلی LaLaMoz (`scripts/agents/`)

یک CLI چند-ایجنتیِ **فقط-stdlib** (بدون هیچ وابستگی جدیدی) که به همان
gateway کوآرنا که فرانت‌اند استفاده می‌کند وصل می‌شود:

- پایهٔ پیش‌فرض: `https://coarena.ai/api/v1`
- مدل پیش‌فرض: `gpt-6-luna` (همان پیش‌فرض `app.js`)
- سازگار با OpenAI `chat/completions`

## نقش‌ها

| نقش | نام | کار |
|---|---|---|
| `planner` | برنامه‌ریز | وظیفه → نقشهٔ اجرایی (بدون کد) |
| `builder` | پیاده‌ساز | نقشه/وظیفه → diff کدِ مینیمال |
| `reviewer` | ریویور مستقل | diff → یافته‌های `[P0\|P1\|P2]` بر اساس DoD |
| `qa` | گزارش‌گر تست | لاگ/خروجی دستور → گزارش صادقانه |
| `docs` | مستندساز | تغییرات → متن آمادهٔ درج در مستندات |

هر system-prompt، قوانین سخت `AGENTS.md` را همراه خودش دارد؛ پس مدل upstream
هم در جریان قرارداد پروژه است.

## پیکربندی کلید (هرگز چاپ نمی‌شود)

ترتیب جست‌وجو: `AGENT_API_KEY` ← `COARENA_API_KEY` ← `AI_UPSTREAM_KEY`،
سپس فایل‌های `.env` ریشهٔ ریپو، `backend/.env`، `scripts/agents/.env`
(همه gitignored). متغیر `AGENT_ENV_FILE` یک فایل دیگر اضافه می‌کند و
`AGENT_NO_ENV_FILES=1` بارگذاری dotenv را کاملاً غیرفعال می‌کند.

> قانون `AGENTS.md`: مقدار کلید را هرگز در چت/لاگ/diff چاپ نکنید — حتی اگر
> کلید عمومی/رایگان باشد. تمام مسیرهای خطای این کلاینت ماسک می‌شوند
> (`Bearer ***`).

## دستورها

```bash
python3 scripts/agents/run.py roles               # فهرست نقش‌ها
python3 scripts/agents/run.py doctor              # شبکه + کلید، بدون چاپ کلید
python3 scripts/agents/run.py run --role planner --task "اضافه‌کردن دکمهٔ X"
python3 scripts/agents/run.py run --role reviewer --include AGENTS.md --file change.diff
git diff | python3 scripts/agents/run.py run --role reviewer --stdin
python3 scripts/agents/test_agents.py -v          # تست‌ها (mock محلی، آفلاین)
```

پرچم‌های `run`:

- `--dry-run` — چاپ درخواست JSON با `Authorization` ماسک‌شده؛ بدون فراخوانی.
- `--mock` — پاسخِ برچسب‌خوردهٔ `[MOCK]` بدون شبکه (تست لولهٔ انتقال).
- `--json` — خروجی ساختاریافته برای زنجیره‌کردن اسکریپت‌ها.
- `--include FILE` — پیوستِ زمینه (تکرارپذیر، سقف ۱۲۰هزار کاراکتر برای هر فایل).
- `--model` / `--base-url` / `--max-tokens` / `--timeout`.

کدهای خروج: `0` موفق · `2` مصرف نادرست · `3` کلید نیست · `4` شبکه · `5` خطا/پاسخ upstream.

## محدودیت شبکهٔ سندباکس (صادقانه)

سندباکسِ Agent Mode فقط به `github.com` / `api.github.com` / `registry.npmjs.org`
/ `pypi.org` / `files.pythonhosted.org` دسترسی خروجی دارد؛ `coarena.ai` و
هر host دیگری block است. پس:

- **اینجا** فقط تستِ واقعیِ لولهٔ انتقال ممکن است (mock + `--dry-run`).
- **اجرا با مدل واقعی** روی VPS یا ماشین خودتان، با همان `AI_UPSTREAM_KEY`
  که پروژه از قبل دارد: `python3 scripts/agents/run.py doctor` اول صادقانه
  می‌گوید آیا آماده است.

## قرارداد مسئولیت

خروجی مدلِ upstream فقط **مشورتی** است؛ ایجنتِ سیشن مسئول هر ادعایی است:
تست واقعی باید خودش اجرا شود (`ux.py check`، باطری QA، hash فایل‌های
محافظت‌شده) و چیزی که اجرا نشده «بررسی‌نشده» گزارش می‌شود. حالت `--mock`
هرگز به‌عنوان پاسخ واقعی مدل ارائه نمی‌شود.
