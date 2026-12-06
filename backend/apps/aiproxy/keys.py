"""استخر کلیدهای بالادست AI — «همه از هم حمایت می‌کنند».

چرا: چند کلید داریم (Coarena). اگر یکی سهمیه‌اش تمام شود (429/402)، باطل شود (401/403)
یا بالادست خطای ۵xx بدهد، باید *بی‌صدا* کلید بعدی امتحان شود؛ کاربر نباید چیزی ببیند.

قواعد:
  - چرخش نوبتی (round-robin) تا بار پخش شود.
  - کلید خطادار برای مدتی «سرد» می‌شود (cooldown نمایی تا سقف) و از چرخه بیرون می‌رود.
  - کلید سالم با اولین پاسخ موفق دوباره گرم می‌شود (fails صفر).
  - هیچ‌جا کلید کامل لاگ/برگردانده نمی‌شود؛ فقط «index» و ۴ کاراکتر آخر.
  - وضعیت در حافظهٔ پروسه است (هر worker جداگانه) — سبک، بدون وابستگی و بدون دیتابیس.
"""
from __future__ import annotations

import threading
import time

# وضعیت‌هایی که یعنی «این کلید الان به کار نمی‌آید» (نباید به کاربر نشان داده شوند)
KEY_FAILURE_STATUSES = {401, 402, 403, 429}
SERVER_ERROR_MIN = 500


class KeyPool:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._fails: dict[str, int] = {}
        self._until: dict[str, float] = {}
        self._cursor = 0

    # ── وضعیت ──
    def _cooldown(self, fails: int, cooldown: int, cap: int) -> int:
        # 2^n با سقف: ۳۰s، ۶۰s، ۱۲۰s… تا ۱۰ دقیقه
        return min(cap, cooldown * (2 ** max(0, fails - 1)))

    def penalize(self, key: str, status: int, *, cooldown: int, cap: int) -> None:
        with self._lock:
            fails = self._fails.get(key, 0) + 1
            self._fails[key] = fails
            self._until[key] = time.time() + self._cooldown(fails, cooldown, cap)

    def reward(self, key: str) -> None:
        with self._lock:
            self._fails.pop(key, None)
            self._until.pop(key, None)

    def available(self, keys: list[str]) -> list[str]:
        now = time.time()
        with self._lock:
            warm = [k for k in keys if self._until.get(k, 0) <= now]
        return warm

    def order(self, keys: list[str]) -> list[str]:
        """کلیدهای گرم به ترتیب نوبتی؛ اگر همه سرد بودند، اولی‌ها (به‌عنوان آخرین تلاش)."""
        keys = [k for k in keys if k]
        if not keys:
            return []
        warm = self.available(keys)
        if not warm:
            warm = keys[:]
        with self._lock:
            start = self._cursor % len(warm)
            self._cursor = (self._cursor + 1) % max(1, len(warm))
        return warm[start:] + warm[:start]

    def snapshot(self, keys: list[str]) -> dict:
        """برای /health — بدون افشای مقدار."""
        now = time.time()
        items = []
        for i, key in enumerate([k for k in keys if k]):
            with self._lock:
                fails = self._fails.get(key, 0)
                left = max(0, int(self._until.get(key, 0) - now))
            items.append({
                "index": i,
                "last4": key[-4:],
                # ناشناس‌سازی: json.dumps کاراکترهای کنترلی را \u00XX می‌کند و
                # در لاگ به‌شکل عجیب دیده می‌شود؛ برای گزارش فقط حروف/ارقام می‌ماند.
                "masked": "".join(c if c.isalnum() else "*" for c in key[-4:]),
                "fails": fails,
                "cooldown_s": left,
                "ready": left == 0,
            })
        # «ready» صریحاً با == True تا خروجی همیشه 0/1 باشد (نه True/False)؛
        # parsers لاگ (sed) با true/false گیج می‌شوند.
        ready = sum(1 for x in items if x["ready"] is True)
        return {"total": len(items), "ready": ready, "items": items}


pool = KeyPool()


# ── مدل‌ها و زنجیرهٔ اولویت ─────────────────────────────────────────────────
# تصمیم صاحب محصول (دسامبر ۲۰۲۶):
#   اولویت ۱ = gemini-3-8-flash  (ترجیحِ هم پلتفرم و هم ایجنت‌ها)
#   اولویت ۲ = فهرست کامل زیر، به همین ترتیب (۳۲ مدل رسمی Coarena) — gpt-6-luna
#              که پیش‌تر اولویت ۱ بود، حالا اولین پشتیبان است.
# منبع فهرست: GET https://coarena.ai/api/v1/models — دسامبر ۲۰۲۶.
PREFERRED_MODEL = "gemini-3-8-flash"

SECOND_PRIORITY_MODELS = [
    "gpt-6-luna",
    "claude-fable-5",
    "claude-fable-5-1",
    "claude-fable-5-2",
    "claude-haiku-5-5",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "deepseek-v4-1-flash-1017",
    "ergo-1-0",
    "gemini-4-argon",
    "gemini-4-carbon",
    "glm-5-3-flash",
    "gpt-6-1-sol",
    "gpt-6-1-terra",
    "gpt-6-2-astra",
    "gpt-6-2-sol",
    "gpt-6-astra",
    "grok-4-7",
    "hy4",
    "kimi-k2-5",
    "kimi-k3",
    "kimi-k3-1-pro",
    "mimo-v2-6-pro",
    "minimax-m3-1-flash",
    "ministral-3-14b",
    "ministral-3-3b",
    "ministral-3-8b",
    "mistral-large-3",
    "nova-2-lite",
    "nova-lite",
    "nova-pro",
    "qwen3-8-2-4t-a95b",
]

# سازگاری با نسخهٔ قبل (نام قدیمی همین فهرست)
COARENA_MODELS = SECOND_PRIORITY_MODELS


def default_model_chain(preferred: str = "") -> list[str]:
    """اولویت ۱ (gemini-3-8-flash) و بعد اولویت ۲ با همان ترتیب ثبت‌شده.

    اگر `preferred` چیز دیگری باشد، اول می‌آید و سپس همان زنجیره.
    """
    chain: list[str] = []
    for m in ([preferred or PREFERRED_MODEL] + SECOND_PRIORITY_MODELS):
        m = (m or "").strip()
        if m and m.lower() not in {x.lower() for x in chain}:
            chain.append(m)
    return chain


def is_key_failure(status: int) -> bool:
    """خطاهایی که یعنی «این کلید الان به کار نمی‌آید» → کلید بعدی."""
    return status in KEY_FAILURE_STATUSES or status >= SERVER_ERROR_MIN


def has_next_model(status: int) -> bool:
    """خطاهایی که با مدل بعدی شانس دارد (مدل ناموجود/غیرمجاز)."""
    return status in (400, 404, 422)
