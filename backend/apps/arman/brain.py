"""مغز آرمان — دروازهٔ هوش زبانی به Coarena (بدون وابستگی به مدل خاص).

نکات امنیتی:
- کلید فقط سمت سرور (settings از env)؛ هرگز به پاسخ/لاگ/فرانت نمی‌رود.
- خروجی مدل «دادهٔ غیرقابل اعتماد» است: فقط JSON استخراج و سمت سرور
  در برابر رجیستری ابزارها/اعتبارسنجی‌ها اعتبارسنجی می‌شود؛ هرگز مستقیم اجرا نمی‌شود.
- ۴۲۹/۵xx/کلید سرد → چرخش کلید/مدل با بودجهٔ محدود (همان الگوی aiproxy).
"""
from __future__ import annotations

import json
import logging
import threading

import httpx
from django.conf import settings

from apps.aiproxy.keys import default_model_chain, pool

logger = logging.getLogger(__name__)

_local = threading.local()


class BrainUnavailable(Exception):
    """مغز در دسترس نیست — پیام صادقانه به کاربر، بدون ادعای جعلی."""


def _keys() -> list[str]:
    return [k for k in (getattr(settings, "AI_UPSTREAM_KEYS", []) or []) if k]


def available() -> bool:
    if not getattr(settings, "ARMAN_ENABLED", True):
        return False
    if not getattr(settings, "AI_PROXY_ENABLED", False):
        return False
    return bool(_keys())


def _client() -> httpx.Client:
    client = getattr(_local, "client", None)
    if client is None:
        timeout = httpx.Timeout(float(getattr(settings, "ARMAN_LLM_TIMEOUT", 45)))
        client = httpx.Client(timeout=timeout, follow_redirects=False)
        _local.client = client
    return client


def _plan() -> list[tuple[str, str]]:
    keys = pool.order(_keys())
    if not keys:
        return []
    preferred = getattr(settings, "AI_PREFERRED_MODEL", "") or ""
    chain = []
    if preferred:
        chain.append(preferred)
    chain += default_model_chain(preferred)
    seen, models = set(), []
    for m in chain:
        if m and m.lower() not in seen:
            seen.add(m.lower())
            models.append(m)
    cap = int(getattr(settings, "ARMAN_LLM_MAX_ATTEMPTS", 6) or 6)
    plan = [(key, model) for model in models[:3] for key in keys]
    return plan[: max(cap, 1)]


def complete(system: str, messages: list[dict], *, temperature: float = 0.35) -> str:
    """یک فراخوانی ناهمگام (sync) به بالادست؛ متن خام پاسخ را برمی‌گرداند."""
    if not available():
        raise BrainUnavailable("brain_unavailable")
    base = (settings.AI_UPSTREAM_BASE or "").rstrip("/")
    url = f"{base}/chat/completions"
    body_tpl = {
        "messages": None,  # در هر تلاش پر می‌شود
        "temperature": temperature,
        "max_tokens": int(getattr(settings, "ARMAN_LLM_MAX_TOKENS", 700) or 700),
    }
    full = [{"role": "system", "content": system}] + list(messages)
    body_tpl["messages"] = full
    client = _client()
    last_status = 0
    for key, model in _plan():
        body = dict(body_tpl, model=model)
        try:
            resp = client.post(
                url,
                json=body,
                headers={"Accept": "application/json", "Authorization": f"Bearer {key}"},
            )
        except httpx.HTTPError as exc:
            logger.warning("arman brain transport error: %s", type(exc).__name__)
            continue
        last_status = resp.status_code
        if resp.status_code == 200:
            pool.reward(key)
            try:
                data = resp.json()
                content = data["choices"][0]["message"]["content"]
            except (ValueError, KeyError, IndexError, TypeError):
                continue
            if isinstance(content, str) and content.strip():
                return content
            continue
        if resp.status_code in (401, 402, 403, 429) or resp.status_code >= 500:
            pool.penalize(key, resp.status_code, cooldown=30, cap=600)
            continue
        logger.warning("arman brain unexpected status %s", resp.status_code)
    logger.warning("arman brain exhausted plan (last=%s)", last_status)
    raise BrainUnavailable("brain_unavailable")


def extract_json(text: str) -> dict:
    """استخراج اولین شیء JSON معتبر از خروجی مدل (با/بدون کد فنس)."""
    if not isinstance(text, str):
        raise ValueError("empty")
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.split("```", 2)[1] if cleaned.count("```") >= 2 else cleaned
        if cleaned.startswith("json"):
            cleaned = cleaned[4:]
    start = cleaned.find("{")
    if start < 0:
        raise ValueError("no json")
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(cleaned)):
        ch = cleaned[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                parsed = json.loads(cleaned[start : i + 1])
                if not isinstance(parsed, dict):
                    raise ValueError("not object")
                return parsed
    raise ValueError("unbalanced")
