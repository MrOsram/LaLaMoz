"""جست‌وجوی واقعی وب برای آرمان و هستهٔ AI — با fallback صادقانه.

نکته‌های امنیتی:
- فقط میزبان‌های ثابت جست‌وجو فراخوانی می‌شوند؛ هیچ URL ساخته‌شده از متن کاربر
  واکشی نمی‌شود (ضد SSRF).
- کلید (Tavily) فقط سمت سرور می‌ماند و هرگز لاگ نمی‌شود.
- اگر هیچ سرویسی در دسترس نبود، WebSearchUnavailable برمی‌گردد؛ هیچ نتیجهٔ
  ساختگی ساخته نمی‌شود.

ترتیب ارائه‌دهنده‌ها: Tavily (در صورت وجود کلید) → DuckDuckGo Lite →
پاسخ آنی DuckDuckGo + ویکی‌پدیا (فارسی/انگلیسی).
"""
from __future__ import annotations

import html
import json
import logging
import re
import urllib.parse
import urllib.request

from django.conf import settings

logger = logging.getLogger(__name__)

_UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)
_MAX_BODY = 700_000


class WebSearchUnavailable(Exception):
    """هیچ سرویس جست‌وجویی جواب نداد — صادقانه، بدون نتیجهٔ جعلی."""


def _fetch(url: str, *, data: bytes | None = None, headers: dict | None = None, timeout: float = 8.0) -> bytes:
    req = urllib.request.Request(
        url,
        data=data,
        headers={"User-Agent": _UA, "Accept-Language": "fa,en;q=0.8", **(headers or {})},
        method="POST" if data else "GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310 — میزبان ثابت
        return resp.read(_MAX_BODY)


def _clean(text: str, cap: int) -> str:
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html.unescape(str(text or "")))).strip()[:cap]


def _tavily(query: str, limit: int):
    key = str(getattr(settings, "TAVILY_API_KEY", "") or "").strip()
    if not key:
        return None
    body = json.dumps(
        {"api_key": key, "query": query, "max_results": limit, "search_depth": "basic"}
    ).encode()
    raw = _fetch(
        "https://api.tavily.com/search",
        data=body,
        headers={"Content-Type": "application/json"},
        timeout=12.0,
    )
    data = json.loads(raw)
    out = []
    for row in data.get("results", [])[:limit]:
        out.append(
            {
                "title": _clean(row.get("title"), 200),
                "url": str(row.get("url") or ""),
                "snippet": _clean(row.get("content"), 400),
            }
        )
    return out or None


def _ddg_lite(query: str, limit: int):
    page = _fetch("https://lite.duckduckgo.com/lite/?q=" + urllib.parse.quote(query)).decode("utf-8", "replace")
    links = re.findall(r'<a[^>]+class="result-link"[^>]*href="([^"]+)"[^>]*>(.*?)</a>', page, re.S)
    if not links:
        links = re.findall(r'<a[^>]+rel="nofollow"[^>]*href="([^"]+)"[^>]*>(.*?)</a>', page, re.S)
    snippets = re.findall(r'<td[^>]*class="result-snippet"[^>]*>(.*?)</td>', page, re.S)
    out = []
    for i, (href, title) in enumerate(links):
        if len(out) >= limit:
            break
        href = html.unescape(href)
        if href.startswith("//duckduckgo.com/l/"):
            query_params = urllib.parse.parse_qs(urllib.parse.urlparse("https:" + href).query)
            href = (query_params.get("uddg") or [href])[0]
        if not href.startswith("http"):
            continue
        snippet = snippets[i] if i < len(snippets) else ""
        out.append({"title": _clean(title, 200), "url": href, "snippet": _clean(snippet, 400)})
    return out or None


def _ddg_instant(query: str, limit: int):
    raw = _fetch(
        "https://api.duckduckgo.com/?q="
        + urllib.parse.quote(query)
        + "&format=json&no_html=1&skip_disambig=1"
    )
    data = json.loads(raw)
    out = []
    abstract = _clean(data.get("AbstractText"), 400)
    if abstract:
        out.append(
            {
                "title": _clean(data.get("Heading"), 200) or query,
                "url": str(data.get("AbstractURL") or "https://duckduckgo.com/?q=" + urllib.parse.quote(query)),
                "snippet": abstract,
            }
        )
    for topic in data.get("RelatedTopics", []):
        if len(out) >= limit:
            break
        if isinstance(topic, dict) and topic.get("FirstURL"):
            out.append(
                {
                    "title": _clean((topic.get("Text") or "").split(" - ")[0], 200),
                    "url": str(topic.get("FirstURL")),
                    "snippet": _clean(topic.get("Text"), 400),
                }
            )
    return out or None


def _wikipedia(query: str, limit: int):
    out = []
    for host in ("fa.wikipedia.org", "en.wikipedia.org"):
        if len(out) >= limit:
            break
        try:
            raw = _fetch(
                f"https://{host}/w/api.php?action=opensearch&search="
                + urllib.parse.quote(query)
                + f"&limit={limit}&namespace=0&format=json"
            )
            data = json.loads(raw)
            titles, descs, urls = data[1], data[2], data[3]
        except Exception:  # noqa: BLE001 — هر میزبان مستقل شکست می‌خورد
            continue
        for title, desc, url in zip(titles, descs, urls):
            if len(out) >= limit:
                break
            out.append({"title": _clean(title, 200), "url": str(url), "snippet": _clean(desc, 400)})
    return out or None


def _instant_and_wiki(query: str, limit: int):
    """آخرین پله: پاسخ آنی + ویکی‌پدیا با هم، تا حد نتیجه پر شود."""
    out = []
    for fn in (_ddg_instant, _wikipedia):
        try:
            rows = fn(query, limit)
        except Exception:  # noqa: BLE001
            rows = None
        for row in rows or []:
            if all(r["url"] != row["url"] for r in out):
                out.append(row)
            if len(out) >= limit:
                return out
    return out or None


def search_web(query: str, limit: int = 5) -> dict:
    """جست‌وجوی واقعی وب. خروجی: {query, provider, results:[{title,url,snippet}]}.

    شکست همهٔ سرویس‌ها → WebSearchUnavailable (بدون نتیجهٔ ساختگی).
    """
    query = str(query or "").strip()
    if not query:
        raise WebSearchUnavailable("عبارت جست‌وجو خالی است.")
    if len(query) > 200:
        query = query[:200]
    try:
        limit = max(1, min(int(limit or 5), 8))
    except (TypeError, ValueError):
        limit = 5
    for name, provider in (
        ("tavily", _tavily),
        ("duckduckgo", _ddg_lite),
        ("instant+wikipedia", _instant_and_wiki),
    ):
        try:
            results = provider(query, limit)
        except Exception as exc:  # noqa: BLE001 — خطا یک ارائه‌دهنده نباید بقیه را بسوزاند
            logger.warning("web search provider %s failed: %s", name, type(exc).__name__)
            continue
        if results:
            return {"query": query, "provider": name, "results": results[:limit]}
    raise WebSearchUnavailable("جست‌وجوی وب الان در دسترس نیست؛ کمی بعد دوباره امتحان کن.")
