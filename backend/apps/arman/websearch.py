"""جست‌وجوی وبِ سمت سرور با Tavily؛ کلید هرگز به کلاینت یا لاگ نمی‌رسد."""
from __future__ import annotations

import logging
from urllib.parse import urlsplit

import httpx
from django.conf import settings

from .tools import ToolError

logger = logging.getLogger(__name__)
TAVILY_SEARCH_URL = "https://api.tavily.com/search"


def configured() -> bool:
    return bool(str(getattr(settings, "TAVILY_API_KEY", "") or "").strip())


def _safe_url(value) -> str:
    url = str(value or "").strip()
    try:
        parsed = urlsplit(url)
        if parsed.scheme.lower() != "https" or not parsed.hostname or parsed.username or parsed.password:
            return ""
    except ValueError:
        return ""
    return url[:2000]


def search(query: str, *, topic: str = "general", time_range: str = "") -> dict:
    """۸ منبع HTTPS را می‌گیرد؛ متن منبع فقط شاهد غیرقابل‌اعتماد برای مدل است."""
    api_key = str(getattr(settings, "TAVILY_API_KEY", "") or "").strip()
    if not api_key:
        raise ToolError("جست‌وجوی وب هنوز روی سرور فعال نشده است.", "web_search_unavailable", 503)

    query = str(query or "").strip()
    if not query or len(query) > 300:
        raise ToolError("عبارت جست‌وجو باید بین ۱ تا ۳۰۰ نویسه باشد.", "bad_argument")
    topic = topic if topic in {"general", "news"} else "general"
    time_range = time_range if time_range in {"day", "week", "month", "year"} else ""
    payload = {
        "api_key": api_key,
        "query": query,
        "search_depth": "advanced",
        "topic": topic,
        "max_results": 8,
        "include_answer": False,
        "include_raw_content": False,
        "include_images": False,
    }
    if time_range:
        payload["time_range"] = time_range
    timeout = max(3.0, min(float(getattr(settings, "TAVILY_SEARCH_TIMEOUT", 12) or 12), 20.0))
    try:
        response = httpx.post(
            TAVILY_SEARCH_URL,
            json=payload,
            headers={"Accept": "application/json", "Content-Type": "application/json"},
            timeout=httpx.Timeout(timeout, connect=min(timeout, 5.0)),
            follow_redirects=False,
        )
        if response.status_code == 429:
            raise ToolError("سهمیهٔ جست‌وجوی وب موقتاً تمام شده؛ کمی بعد دوباره امتحان کن.", "web_search_rate_limited", 429)
        response.raise_for_status()
        data = response.json()
    except ToolError:
        raise
    except (httpx.HTTPError, ValueError, TypeError):
        logger.warning("web search provider request failed")
        raise ToolError("جست‌وجوی وب موقتاً پاسخ نداد؛ دوباره تلاش کن.", "web_search_failed", 502) from None

    rows = data.get("results") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        raise ToolError("پاسخ سرویس جست‌وجو معتبر نبود.", "web_search_failed", 502)
    results = []
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        url = _safe_url(row.get("url"))
        if not url or url in seen:
            continue
        seen.add(url)
        title = str(row.get("title") or "منبع وب").strip()[:240]
        snippet = str(row.get("content") or "").strip()[:1800]
        if not snippet:
            continue
        score = row.get("score")
        try:
            score = round(float(score), 3) if score is not None else None
        except (TypeError, ValueError):
            score = None
        results.append({
            "title": title,
            "url": url,
            "snippet": snippet,
            "published_date": str(row.get("published_date") or "")[:40],
            "score": score,
        })
        if len(results) >= 8:
            break
    return {"query": query, "topic": topic, "time_range": time_range or None, "results": results}
