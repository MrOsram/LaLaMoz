# multi-agent — تیم مهندسی چندایجنتی محلی LaLaMoz

محیط مستقل، بدون build و بدون وابستگی جدید (فقط Python 3.11 stdlib + Node برای تست‌ها).
از پلتفرم جدا است: هیچ فایلی از `assets/` یا `backend/` برای اجرای این محیط لازم نیست،
و خروجی‌های اجرا در `multi-agent/.run/` (gitignored) می‌مانند.

## چه چیزی واقعاً ساخته شده

| جزء | مسیر | واقعیت اجرایی |
|---|---|---|
| AI Gateway | `ai_gateway/gateway.py` | چند Provider، retry/backoff، timeout، rate-limit، redaction اسرار، شمارش مصرف |
| پل مغز واقعی | `ai_gateway/verifier.py` | ارسال وظیفه به workflow موجود پروژه (GitHub Actions) وقتی سندباکس به Provider دسترسی ندارد |
| Task Board + پیام‌رسانی | `shared/bus.py` | SQLite با وضعیت‌ها، وابستگی‌ها، صندوق پیام، آرتیفکت‌ها، رویدادها |
| Workspace ایزوله | `agents/workspace.py` | Git worktree + branch `ma/<agent>`، قفل ادغام، گارد مسیرهای ممنوع |
| فرایند ایجنت | `agents/agent.py` | پروسهٔ مستقل، Context اختصاصی، اعمال پچ، تست واقعی، گزارش |
| بازبین مستقل | `agents/reviewer.py` | گیت قطعی (تست/مسیر) + مغز واقعی، حکم APPROVE/REJECT |
| Orchestrator | `orchestrator/scheduler.py` | اجرای هم‌زمان واقعی (subprocess)، مدیریت شکست، ادغام پس از review |
| CLI | `scripts/cli.py` | `doctor` · `plan` · `run` · `status` · `inbox` · `report` |

## اجرا

```bash
python3 multi-agent/scripts/cli.py doctor          # محیط + Providerها + تست واقعی کم‌هزینه
python3 multi-agent/scripts/cli.py plan            # ثبت طرح وظایف (config/task-plan.json)
python3 multi-agent/scripts/cli.py run             # Orchestrator با مغز واقعی
python3 multi-agent/scripts/cli.py status          # وضعیت Task Board
python3 multi-agent/scripts/cli.py inbox security  # صندوق پیام یک ایجنت
python3 multi-agent/scripts/cli.py report          # گزارش آخرین اجرا
```

## مغز ایجنت‌ها از کجا می‌آید

1. **Provider مستقیم (اگر شبکه اجازه دهد):** هر کدام از این‌ها که در محیط ست شده باشد
   فعال می‌شود — `COARENA_API_KEY` (یا `AGENT_API_KEY` / `AI_UPSTREAM_KEY` / `AI_UPSTREAM_KEYS`)،
   `OPENAI_API_KEY`، `ANTHROPIC_API_KEY`، `GEMINI_API_KEY`، `DEEPSEEK_API_KEY`، `OPENROUTER_API_KEY`.
   آدرس/مدل با `*_BASE_URL` و `*_MODEL` قابل تغییر است. مقدار کلید هرگز چاپ یا ذخیره نمی‌شود
   (فقط اثر انگشت sha256 کوتاه در `doctor`).
2. **پل GitHub Actions (وقتی سندباکس Provider را بلاک می‌کند):** `config/verifier.json` با
   `enabled: true` وظیفه را به workflow موجود `dev-agents.yml` می‌فرستد. آن workflow کلید را از
   GitHub Secrets روی refهای مورداعتماد خودش تزریق می‌کند؛ این پل هیچ‌وقت Secret را نمی‌بیند،
   هیچ فایل workflow/secret را تغییر نمی‌دهد و فقط خروجی منتشرشده در issue را می‌خواند.
   اگر `gh` در دسترس نباشد یا مجوز نباشد، ایجنت **Blocked** می‌شود — هرگز Mock جای مغز نیست.

`--mock` فقط برای تست زیرساخت است و در آرتیفکت/گزارش صریحاً `mock` برچسب می‌خورد.

## قواعد ایمنی که در کد اعمال می‌شوند

- گارد مسیر: `deploy/`، `.github/workflows/`، `index-25-1.html`، فایل‌های ویدیویی،
  `package*.json` و خودِ `multi-agent/` توسط ایجنت‌ها قابل تغییر نیستند؛ پچ ممنوع rollback می‌شود.
- `apply=0` یعنی خروجی فقط پیشنهاد است (آرتیفکت)، هیچ فایلی لمس نمی‌شود.
- ادغام فقط پس از review APPROVE + تست سبز، با `cherry-pick --no-commit` روی برنچ session؛
  اگر تست پس از ادغام شکست بخورد، ادغام برمی‌گردد (`reset --hard HEAD~1`).
- `main` هرگز لمس نمی‌شود؛ شاخهٔ هر ایجنت `ma/<key>` است.
- هر تستی که اجرا نشده باشد «NOT TESTED/BLOCKED» ثبت می‌شود، نه PASS.
