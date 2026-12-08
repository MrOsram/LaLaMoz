"""Health-check و (فقط در توسعه) سرو فایل‌های فرانت‌اند."""
import json
import mimetypes
import os
import re
import secrets
from pathlib import Path

from django.conf import settings
from django.contrib.auth.decorators import login_required
from django.db import connection
from django.http import FileResponse, Http404, HttpResponse, JsonResponse
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.decorators.http import require_GET, require_POST

SERVICE_VERSION = "1.0.0"

# شناسهٔ بازدیدکنندهٔ ناشناس — سهمیهٔ رایگان را از IP جدا می‌کند.
# چرا کوکی و نه IP: بیشتر کاربران ایرانی از فیلترشکن می‌آیند و یک IP خروجی
# بین صدها نفر مشترک است؛ با سهمیهٔ per-IP، سهمیهٔ بقیه، بازدیدکنندهٔ تازه را
# قفل می‌کرد. این کوکی نمی‌تواند هویت کاربر را افشا کند (۱۶ بایت تصادفی،
# بدون هیچ دادهٔ شخصی) و فقط «همین مرورگر» را از بقیه جدا می‌کند.
VISITOR_COOKIE = "aop_vid"
_VISITOR_COOKIE_RE = re.compile(r"^[a-f0-9]{32}$")


def ensure_visitor_cookie(request, response):
    """اگر مرورگر شناسهٔ بازدیدکننده ندارد، یکی بده (یک‌ساله، HttpOnly)."""
    if _VISITOR_COOKIE_RE.match(str(request.COOKIES.get(VISITOR_COOKIE, ""))):
        return response
    response.set_cookie(
        VISITOR_COOKIE,
        secrets.token_hex(16),
        max_age=60 * 60 * 24 * 365,
        httponly=True,
        samesite="Lax",
        secure=bool(getattr(settings, "SESSION_COOKIE_SECURE", False)),
        path="/",
    )
    return response


# فقط این مسیرها از ریشهٔ ریپو قابل سرو شدن‌اند؛ بک‌اند/اسکریپت‌ها/داک‌ها هرگز.
_FRONTEND_FILES = {
    "", "index.html", "aop-entry.html", "manifest.webmanifest", "robots.txt",
    "favicon.ico", "WATER.mp4",
}
_FRONTEND_PREFIXES = ("assets/",)
_FRONTEND_PATTERNS = (re.compile(r"^VID_[A-Za-z0-9_]+\.mp4$"),)
_BLOCKED = re.compile(r"(^|/)\.|^backend/|^deploy/|^docs/|^scripts/|^\.git")


def _ai_key_health():
    """خلاصهٔ استخر کلید برای /health — بدون افشای مقدار کلید."""
    try:
        from apps.aiproxy.keys import pool
        from apps.aiproxy.views import _server_keys

        # همیشه همان تعریف واحد استخر (بدون تکرار منطق).
        keys = _server_keys()
        if not keys:
            return {"total": 0, "ready": 0, "items": []}
        snap = pool.snapshot(keys)
        # «نوبتِ بعدی» = کدام کلید در این لحظه اول صف است (چرخش پیوسته و مشترک بین workerها)
        try:
            snap["next_index"] = keys.index(pool.order(keys)[0])
        except Exception:  # noqa: BLE001
            snap["next_index"] = None
        return snap
    except Exception:  # noqa: BLE001  (health هرگز نباید ۵۰۰ بدهد)
        return {"total": 0, "ready": 0, "items": []}


def _ai_model_chain():
    """مدل ترجیحی + زنجیرهٔ پشتیبان (حداکثر ۶ مورد برای خوانایی)."""
    try:
        from apps.aiproxy.keys import default_model_chain

        preferred = (
            getattr(settings, "AI_MODEL", "")
            or getattr(settings, "AI_PREFERRED_MODEL", "")
            or ""
        )
        explicit = list(getattr(settings, "AI_MODEL_FALLBACKS", []) or [])
        chain = ([preferred] if preferred else []) + (explicit or [])
        if not explicit:
            chain = default_model_chain(preferred)
        return {
            "preferred": preferred,
            "strict": bool(getattr(settings, "AI_MODEL_STRICT", False)),
            "chain": chain[:6],
            "chain_total": len(default_model_chain(preferred)) if not explicit else len(chain),
        }
    except Exception:  # noqa: BLE001
        return {"preferred": "", "strict": False, "chain": [], "chain_total": 0}


@never_cache
@require_GET
def health(request):
    db_ok = True
    try:
        with connection.cursor() as cur:
            cur.execute("SELECT 1")
            cur.fetchone()
    except Exception:  # noqa: BLE001
        db_ok = False
    payload = {
        "status": "ok" if db_ok else "degraded",
        "db": db_ok,
        "version": SERVICE_VERSION,
        "auth": "required",
        "ai_proxy": bool(
            settings.AI_PROXY_ENABLED
            and (
                getattr(settings, "AI_API_KEY", "")
                or getattr(settings, "AI_UPSTREAM_KEYS", [])
                or settings.AI_UPSTREAM_KEY
            )
        ),
        # تعداد کلیدهای استخر و چندتا «گرم» هستند (فقط عدد و ۴ کاراکتر آخر، هرگز کلید کامل)
        "ai_keys": _ai_key_health(),
        "ai_provider": {
            "configured": bool(
                getattr(settings, "AI_API_KEY", "")
                and getattr(settings, "AI_BASE_URL", "")
                and getattr(settings, "AI_MODEL", "")
            ),
            "base_url": getattr(settings, "AI_BASE_URL", ""),
            "model": getattr(settings, "AI_MODEL", ""),
            "auth_scheme": getattr(settings, "AI_AUTH_SCHEME", "bearer"),
        },
        # زنجیرهٔ مدل‌هایی که به‌ترتیب امتحان می‌شوند (برای بازبینی و پشتیبانی)
        "ai_models": _ai_model_chain(),
        # دروازهٔ ورود روی این مقدار تصمیم می‌گیرد (تب «ساخت حساب» وقتی بسته است پنهان شود)
        "registration": bool(getattr(settings, "ALLOW_SIGNUP", True)),
        # برای بازبینی سریع: curl /api/v1/health/ → session_days باید 3650 باشد اگر «ابد» فعال است
        "session_days": round(int(getattr(settings, "SESSION_COOKIE_AGE", 0)) / 86400),
    }
    # /health/ اولین درخواستِ هر بازدید است؛ همان‌جا شناسهٔ بازدیدکننده را
    # می‌نشانیم تا سهمیهٔ AI/صدا از «IP مشترک» جدا شود.
    return ensure_visitor_cookie(
        request, JsonResponse(payload, status=200 if db_ok else 503)
    )


@require_GET
def serve_frontend(request, path: str = ""):
    if not settings.SERVE_FRONTEND:
        raise Http404()
    path = path.lstrip("/")
    if path in ("", "index.html"):
        path = "index.html"
    allowed = (
        path in _FRONTEND_FILES
        or path.startswith(_FRONTEND_PREFIXES)
        or any(p.match(path) for p in _FRONTEND_PATTERNS)
    )
    if not allowed or _BLOCKED.search(path):
        raise Http404()
    root = Path(settings.FRONTEND_ROOT).resolve()
    target = (root / path).resolve()
    if not str(target).startswith(str(root) + "/") and target != root:
        raise Http404()
    if not target.is_file():
        raise Http404()
    ctype, _ = mimetypes.guess_type(str(target))
    ctype = ctype or "application/octet-stream"
    if ctype.startswith("text/") or ctype in ("application/javascript", "application/json", "application/manifest+json"):
        ctype += "; charset=utf-8"
    if target.stat().st_size > 2_000_000:
        resp = FileResponse(target.open("rb"), content_type=ctype)
    else:
        resp = HttpResponse(target.read_bytes(), content_type=ctype)
    if path.endswith(".html"):
        resp["Cache-Control"] = "no-cache"
    else:
        resp["Cache-Control"] = "public, max-age=3600"
    resp["X-Content-Type-Options"] = "nosniff"
    return resp


# ─────────────────────────────────────────────────────────────────────────────
# بروزرسانی خودکار VPS از GitHub (pull-based، بدون توکن)
# دکمهٔ پنل و وب‌هوک فقط فایل درخواست را لمس می‌کنند؛ اجرای واقعی با root
# توسط deploy/pull-latest.sh انجام می‌شود (بکاپ → migrate → restart → health → rollback).
# ─────────────────────────────────────────────────────────────────────────────
AOP_BASE = Path(os.environ.get("AOP_BASE", "/opt/aop"))


@login_required
@require_POST
def deploy_trigger(request):
    """ثبت درخواست بروزرسانی از GitHub (توسط دکمهٔ پنل). اجرا با root انجام می‌شود."""
    if not request.user.is_staff:
        return JsonResponse({"ok": False, "error": "forbidden"}, status=403)
    req_file = AOP_BASE / "shared" / "requests" / "update.request"
    try:
        req_file.parent.mkdir(parents=True, exist_ok=True)
        req_file.touch()
        os.chmod(req_file, 0o644)
    except Exception as exc:  # noqa: BLE001 - report the failure to the caller
        return JsonResponse({"ok": False, "error": str(exc)}, status=500)
    return JsonResponse({"ok": True, "message": "درخواست بروزرسانی ثبت شد."})


@login_required
@ensure_csrf_cookie
@require_GET
def deploy_status(request):
    """خواندن وضعیت آخرین اجرا (بدون تماس با شبکه)."""
    if not request.user.is_staff:
        return JsonResponse({"state": "forbidden"}, status=403)
    status_file = AOP_BASE / "shared" / "update-status.json"
    data = {"state": "unknown"}
    if status_file.exists():
        try:
            data = json.loads(status_file.read_text(encoding="utf-8"))
        except Exception:
            pass
    return JsonResponse(data)
