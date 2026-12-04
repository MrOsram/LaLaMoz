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
                "fails": fails,
                "cooldown_s": left,
                "ready": left == 0,
            })
        return {"total": len(items), "ready": sum(1 for x in items if x["ready"]), "items": items}


pool = KeyPool()


# ── مدل‌ها و زنجیرهٔ پشتیبان ─────────────────────────────────────────────────
# منبع: فهرست رسمی Coarena (GET https://coarena.ai/api/v1/models — ۳۳ مدل، ۲۰۲۶-۱۲).
# ترتیب پیش‌فرض = «قوی‌ترین/پایدارترین اول»؛ از هر خانواده یک نماینده، تا اگر کل خانواده
# یک سرویس‌دهنده قطع بود، بقیه پاسخ بدهند.
COARENA_MODELS = [
    # ترجیح کاربر
    "gpt-6-luna",
    # OpenAI
    "gpt-6-2-sol", "gpt-6-1-terra", "gpt-6-2-astra", "gpt-6-astra", "gpt-6-1-sol",
    # Anthropic
    "claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5",
    # Google
    "gemini-4-argon", "gemini-4-carbon", "gemini-3-8-flash",
    # xAI / Moonshot / Alibaba / Zhipu / DeepSeek
    "grok-4-7", "kimi-k3-1-pro", "qwen3-8-2-4t-a95b", "glm-5-3-flash", "deepseek-v4-1-flash-1017",
    # سبک و سریع (ذخیره برای آخر)
    "minimax-m3-1-flash", "mistral-large-3", "mimo-v2-6-pro",
]


def default_model_chain(preferred: str = "") -> list[str]:
    """زنجیرهٔ پیش‌فرض: مدل ترجیحی اول، بعد بقیهٔ فهرست رسمی بدون تکرار."""
    chain: list[str] = []
    for m in ([preferred] if preferred else []) + COARENA_MODELS:
        m = (m or "").strip()
        if m and m.lower() not in {x.lower() for x in chain}:
            chain.append(m)
    return chain


def is_key_failure(status: int) -> bool:
    return status in KEY_FAILURE_STATUSES or status >= SERVER_ERROR_MIN


def has_next_model(status: int) -> bool:
    # مدل ناموجود یا در دسترس نبودن مدل روی این کلید: ارزش تلاش با مدل بعدی را دارد
    return status in (400, 404, 422)
