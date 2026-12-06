"""پروکسی同源 هوش مصنوعی — کلید سرویس فقط سمت سرور می‌ماند.

فقط دو مسیر مجاز است (جلوگیری از SSRF): chat/completions و models.
اگر کاربر کلید شخصی خودش را فرستاده باشد همان فوروارد می‌شود؛
وگرنه کلید سرور (env) اضافه می‌شود. پاسخ جریانی (SSE) نیز عبور داده می‌شود.
"""
import json
import logging
import threading
import time

import httpx
from django.conf import settings
from django.http import HttpResponse, JsonResponse, StreamingHttpResponse
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import ParseError
from rest_framework.permissions import AllowAny
from . import cache as ai_cache
from . import ratelimit
from .keys import has_next_model, is_key_failure, pool

logger = logging.getLogger(__name__)

# چند مدلِ اول زنجیره در یک درخواست امتحان شود (پیش‌فرض بودجه: کلیدها × این عدد).
_DEFAULT_MODEL_TRIES = 2

# ── کلاینت ماندگار httpx (اتصال TCP/TLS دوباره استفاده می‌شود) ──
# ساخت Client تازه در هر درخواست یعنی handshake تازه در هر پیام؛ با کلاینت
# ماندگارِ هر thread، اتصال گرم می‌ماند و زمان انتظار اول (TTFT) خیلی کمتر
# می‌شود. thread-local تا هیچ اتصالی بین threadها شریک نشود.
_local = threading.local()


def _client_for(timeout: httpx.Timeout) -> httpx.Client:
    clients = getattr(_local, "clients", None)
    if clients is None:
        clients = {}
        _local.clients = clients
    key = f"{timeout.connect}/{timeout.read}/{timeout.write}/{timeout.pool}"
    client = clients.get(key)
    if client is None:
        client = httpx.Client(
            timeout=timeout,
            follow_redirects=False,
            limits=httpx.Limits(max_keepalive_connections=20, max_connections=50),
        )
        clients[key] = client
    return client


def _is_chat(payload) -> bool:
    """گفت‌وگوی آزاد = بدون ابزار. این مسیر باید سریع بمیرد/سریع جواب بگیرد."""
    return isinstance(payload, dict) and not payload.get("tools")


def _disabled_response():
    return JsonResponse(
        {"detail": "پروکسی هوش مصنوعی روی سرور فعال نیست.", "code": "ai_proxy_disabled"},
        status=503,
    )


def _client_key(request):
    """کلید شخصی کاربر (اگر فرستاده باشد) — همیشه بر استخر سرور مقدم است."""
    header = request.headers.get("Authorization", "")
    if header.startswith("Bearer ") and 8 < len(header) < 500:
        return header[len("Bearer "):].strip()
    return ""


def _server_keys():
    """کلیدهای سرور — منبع واحد حقیقت برای پروکسی و /health.

    استخر (`AI_UPSTREAM_KEYS`/`_FILE`) در settings ساخته می‌شود و تک‌کلید قدیمی
    (`AI_UPSTREAM_KEY`) هم همان‌جا و با حذف تکرار به آن اضافه می‌شود؛ اینجا فقط خوانده
    می‌شود تا هیچ‌وقت کلید تکراری/ناشناخته به استخر اضافه نشود.
    """
    return [k for k in (getattr(settings, "AI_UPSTREAM_KEYS", []) or []) if k]


def _auth_headers_with(key):
    headers = {"Accept": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    return headers


def _model_candidates(payload):
    """زنجیرهٔ مدل برای تلاش‌ها.

    - مدل خواستهٔ کلاینت اول (اگر فرستاده باشد).
    - سپس `AI_MODEL_FALLBACKS` اگر دستی ست شده باشد؛ وگرنه زنجیرهٔ پیش‌فرض فهرست رسمی
      Coarena از فایل `keys.py` (۳۳ مدل، خانواده‌های مختلف).
    - `AI_MODEL_STRICT=1` یعنی مدل کلاینت را هرگز عوض نکن (فقط همان مدل).
    """
    from .keys import default_model_chain

    wanted = ""
    if isinstance(payload, dict):
        raw = payload.get("model")
        if isinstance(raw, str) and raw.strip():
            wanted = raw.strip()

    if getattr(settings, "AI_MODEL_STRICT", False):
        return [wanted] if wanted else []

    preferred = getattr(settings, "AI_PREFERRED_MODEL", "") or ""
    explicit = list(getattr(settings, "AI_MODEL_FALLBACKS", []) or [])

    models = []
    if wanted:
        models.append(wanted)
    if explicit:
        models += explicit                       # زنجیرهٔ دستی کاربر
        if preferred and preferred.lower() not in {m.lower() for m in models}:
            models.append(preferred)
    else:
        models += default_model_chain(preferred)  # زنجیرهٔ کامل رسمی

    seen, out = set(), []
    for m in models:
        if m and m.lower() not in seen:
            seen.add(m.lower())
            out.append(m)
    return out


def _cap_chain(chain, keys_len):
    """سقف تلاش برای «مدل ذخیره».

    صاحب محصول خواسته کل زنجیرهٔ ۳۲ مدلی امتحان شود، پس پیش‌فرض ۰ = بدون سقف.
    اگر کسی خواست پاسخ سریع‌تر بمیرد، `AI_MAX_MODEL_TRIES=3` بگذارد.
    """
    limit = int(getattr(settings, "AI_MAX_MODEL_TRIES", 0) or 0)
    return chain[:limit] if limit > 0 else chain


def _with_model(body: bytes, model: str) -> bytes:
    try:
        parsed = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return body
    if not isinstance(parsed, dict):
        return body
    parsed["model"] = model
    return json.dumps(parsed, ensure_ascii=False).encode()


def _send_once(client, method, url, body, headers):
    """یک تلاش به بالادست. پاسخ کامل (نه جریانی) برمی‌گرداند تا بتوان روی کد خطا تصمیم گرفت."""
    req = client.build_request(method, url, content=body, headers=headers)
    upstream = client.send(req, stream=True)
    try:
        # برای SSE باید جریان زنده بماند؛ فوراً body را نمی‌خوانیم.
        if "text/event-stream" in upstream.headers.get("content-type", ""):
            return upstream, None
        return upstream, upstream.read()
    except Exception:
        upstream.close()
        raise


def _attempt_plan(payload, keys, client_key):
    """(کلید، مدل) به ترتیب: اول همهٔ کلیدها با مدل ترجیحی، بعد مدل بعدی.

    منطق: اگر کلید ۱ سهمیه‌اش تمام شده، *همان مدل* باید با کلید ۲ امتحان شود؛ مدل عوض
    کردن زودتر فقط کیفیت را پایین می‌آورد.

    استثنا (کلید خود کاربر): failsafeِ کلیدی معنا ندارد، ولی *زنجیرهٔ مدل* باید طی
    شود — چون مدل را رابط کاربری انتخاب کرده (پیش‌فرض gemini-3-8-flash)، نه خودش، و
    403 بالادست برای یک مدلِ غیرمجاز نباید کل چت را با پیام گمراه‌کنندهٔ «کلید نامعتبر»
    بکشد. بودجه پیش‌فرض: ۴ مدل (قابل تنظیم با AI_MAX_ATTEMPTS).
    """
    models = _model_candidates(payload) if payload else []
    if not models:
        models = [None]                  # مدل خواستهٔ کلاینت دست‌نخورده می‌ماند
    if client_key:
        cap = int(getattr(settings, "AI_MAX_ATTEMPTS", 0) or 4)
        return [(client_key, m) for m in models[: max(cap, 1)]]
    ordered = pool.order(keys)
    models = _cap_chain(models, len(ordered))
    plan = [(key, model) for model in models for key in ordered]
    # بودجهٔ تلاش پیش‌فرض = «یک دور کامل کلیدها × ۲ مدل»، نه کل زنجیره.
    # با ۹ کلید و ۳۳ مدل، بودجهٔ قبلی (طول کامل plan) در بدترین حالت ۲۹۷ درخواست
    # به بالادست می‌زد؛ با timeout ۱۲۰ ثانیه‌ای سقف نظری یک پیام کاربر ~۱۰ ساعت بود.
    explicit = int(getattr(settings, "AI_MAX_ATTEMPTS", 0) or 0)
    limit = explicit or (len(ordered) * _DEFAULT_MODEL_TRIES)
    # گفت‌وگوی آزاد (بدون ابزار) نباید زنجیرهٔ کامل را بچرخد: حداکثر یک دور کامل
    # کلیدها (با حداقل ۴ تلاش برای fallback مدل) کافی است تا کاربر سریع جواب بگیرد
    # یا خطای صادقانه ببیند، نه دقیقه‌ها صبر کند. سقف صریح اپراتور همیشه می‌برد.
    if _is_chat(payload) and not explicit:
        limit = min(limit, max(len(ordered), int(getattr(settings, "AI_CHAT_MAX_ATTEMPTS", 4) or 4)))
    return plan[: max(limit, 1)]


def _proxy(request, path: str, method: str):
    if not settings.AI_PROXY_ENABLED:
        return _disabled_response()

    # ── لایهٔ اول: سقف per-IP (دقیقه لغزان + روز) — قبل از هر پردازشی ──
    denied = ratelimit.check_ip(request)
    if denied:
        return denied

    base = settings.AI_UPSTREAM_BASE.rstrip("/")
    url = f"{base}/{path}"
    body = None
    payload = None
    cache_token = ""      # توکن کش (فقط درخواست‌هایی که cache_key دارند)
    cache_label = ""      # برچسب کوتاه برای ردیف کش (بدون دادهٔ حساس)
    if method == "POST":
        # اندازهٔ اعلام‌شده قبل از هر پردازشی؛ بعد از پارس، بایت واقعی دوباره سنجیده می‌شود.
        try:
            declared = int(request.META.get("CONTENT_LENGTH") or 0)
        except (TypeError, ValueError):
            declared = 0
        if declared > settings.AI_PROXY_MAX_BODY:
            return JsonResponse(
                {"detail": "بدنهٔ درخواست بیش از حد بزرگ است.", "code": "body_too_large"},
                status=413,
            )
        if "json" not in (request.content_type or ""):
            return JsonResponse(
                {"detail": "بدنهٔ درخواست JSON معتبر نیست.", "code": "bad_json"}, status=400
            )
        # پارس با DRF (کش‌شده): برخلاف request.body، بعد از خواندنِ stream توسط
        # بررسی CSRF هم سالم کار می‌کند (وگرنه در production هر POST ناشناس 500 می‌شد).
        try:
            payload = request.data
        except ParseError:
            return JsonResponse(
                {"detail": "بدنهٔ درخواست JSON معتبر نیست.", "code": "bad_json"}, status=400
            )
        if not isinstance(payload, dict):
            return JsonResponse(
                {"detail": "بدنهٔ درخواست JSON معتبر نیست.", "code": "bad_json"}, status=400
            )
        body = json.dumps(payload, ensure_ascii=False).encode("utf8")
        if len(body) > settings.AI_PROXY_MAX_BODY:
            return JsonResponse(
                {"detail": "بدنهٔ درخواست بیش از حد بزرگ است.", "code": "body_too_large"},
                status=413,
            )
        messages = payload.get("messages")
        if messages is not None and not isinstance(messages, list):
            return JsonResponse(
                {"detail": "فیلد messages باید لیستی از پیام‌ها باشد.", "code": "bad_payload"},
                status=400,
            )
        # ── کش پاسخ (لایهٔ «دفعات بعد از دادهٔ ذخیره‌شده») ──
        # cache_key فقط سمت کلاینت (مثلاً بازی) می‌آید؛ به بالادست فرستاده نمی‌شود.
        # توکن شامل بدنه هم هست ⇒ تغییر پیام‌ها = کلید جدید (پاسخ هیچ‌وقت کهنه نمی‌شود).
        raw_ck = payload.pop("cache_key", None)
        if isinstance(raw_ck, str) and raw_ck.strip() and not payload.get("stream"):
            cache_label = raw_ck.strip()[:80]
            body = json.dumps(payload, ensure_ascii=False).encode("utf8")
            if len(body) > settings.AI_PROXY_MAX_BODY:
                return JsonResponse(
                    {"detail": "بدنهٔ درخواست بیش از حد بزرگ است.", "code": "body_too_large"},
                    status=413,
                )
            cache_token = ai_cache.make_token(cache_label, path, body)

    keys = _server_keys()
    client_key = _client_key(request)
    # ── لایهٔ دوم: سقف سراسری سرور — فقط وقتی کلید سرور مصرف می‌شود ──
    denied = ratelimit.check_global(uses_server_key=not client_key)
    if denied:
        return denied
    if not client_key and not keys and method == "POST":
        return JsonResponse(
            {"detail": "هیچ کلید بالادستی روی سرور تنظیم نشده است.", "code": "ai_no_keys"},
            status=503,
        )
    if not keys and method == "GET":
        return JsonResponse(
            {"detail": "هیچ کلید بالادستی روی سرور تنظیم نشده است.", "code": "ai_no_keys"},
            status=503,
        )

    # ── لایهٔ کش: پاسخ ذخیره‌شده — قبل از بررسی «درخواست تکراری» تا درخواستِ
    # یکسانِ پیاپی (مثلاً retry بازی) به‌جای 429 همان پاسخ تازه را بگیرد ──
    if cache_token:
        cached_payload = ai_cache.get(cache_token)
        if cached_payload is not None:
            resp = HttpResponse(cached_payload, status=200, content_type="application/json")
            resp["X-AI-Cache"] = "HIT"
            return resp

    # ── لایهٔ سوم: درخواست تکراری (هش IP+بدنه، پنجرهٔ کوتاه) ──
    # عمداً بعد از همهٔ ردشدن‌های قطعی (پارس/پیام/سهمیه/کلید) گذاشته می‌شود:
    # نشان تکرار فقط باید پاسخ‌هایی را پوشش دهد که واقعاً به بالادست رفته‌اند؛
    # وگرنه شکستِ همان درخواست، تلاش مجددِ مشروعِ فرانت را 429 می‌کرد.
    denied = ratelimit.check_duplicate(request, body)
    if denied:
        return denied

    # گفت‌وگوی آزاد مهلت کوتاه‌تری دارد تا اگر بالادست کند بود، سریع به کلید
    # بعدی برویم؛ مسیر ابزار (تولید بلند) مهلت کامل را نگه می‌دارد.
    if method == "POST" and _is_chat(payload):
        total = min(float(settings.AI_PROXY_TIMEOUT),
                    float(getattr(settings, "AI_CHAT_TIMEOUT", 30.0) or 30.0))
    else:
        total = float(settings.AI_PROXY_TIMEOUT)
    timeout = httpx.Timeout(total, connect=15.0)
    plan = _attempt_plan(payload, keys, client_key) if method == "POST" else [(k, None) for k in pool.order(keys)]
    # کلاینت ماندگار: اتصال گرم می‌ماند و handshake در هر پیام تکرار نمی‌شود.
    # بستن آن در finally ممنوع است (اتصال برای درخواست بعدی لازم است).
    client = _client_for(timeout)
    tried: list[dict] = []
    last_response = None
    last_kind = ""      # "timeout" | "connect" | ""
    started_at = time.monotonic()
    try:
        for key, model in plan:
            if (not client_key and tried and key not in pool.available(keys)
                    and pool.available(keys)):
                continue      # این کلید تازه سرد شد؛ با کلید گرم ادامه بده
            headers = _auth_headers_with(key)
            send_body = body
            if method == "POST":
                headers["Content-Type"] = "application/json"
                if model:
                    send_body = _with_model(body, model)
            label = f"key…{key[-4:]}" if key else "no-key"
            try:
                upstream, content = _send_once(client, method, url, send_body, headers)
            except httpx.TimeoutException:
                last_kind = "timeout"
                tried.append({"key": label, "model": model, "status": 504})
                if key and not client_key:
                    pool.penalize(key, 504, cooldown=settings.AI_KEY_COOLDOWN,
                                  cap=settings.AI_KEY_COOLDOWN_MAX)
                continue
            except httpx.HTTPError:
                logger.warning("AI upstream connection error", exc_info=True)
                last_kind = "connect"
                tried.append({"key": label, "code": "connect"})
                if key and not client_key:
                    pool.penalize(key, 502, cooldown=settings.AI_KEY_COOLDOWN,
                                  cap=settings.AI_KEY_COOLDOWN_MAX)
                continue

            status = upstream.status_code

            # ── پاسخ موفق: کلید گرم می‌شود و پاسخ (جریانی یا کامل) به کاربر می‌رود ──
            if status < 400:
                if key and not client_key:
                    pool.reward(key)
                ctype = upstream.headers.get("content-type", "application/json")
                if content is None:  # SSE
                    def stream():
                        try:
                            yield from upstream.iter_bytes(chunk_size=4096)
                        finally:
                            upstream.close()
                    resp = StreamingHttpResponse(stream(), status=status, content_type=ctype)
                    resp["Cache-Control"] = "no-cache"
                    resp["X-Accel-Buffering"] = "no"
                    return resp
                upstream.close()
                resp = HttpResponse(content, status=status, content_type=ctype)
                resp["X-AI-Key"] = ("key-" + key[-4:]) if key else "no-key"
                resp["X-AI-Attempts"] = str(len(tried) + 1)
                resp["X-AI-Time-Ms"] = str(int((time.monotonic() - started_at) * 1000))
                if model:
                    resp["X-AI-Model"] = model
                # ── ذخیره در کش برای دفعات بعد (فقط پاسخ کامل و کوچک) ──
                if cache_token and content and ai_cache.store(cache_token, content, label=cache_label):
                    resp["X-AI-Cache"] = "STORE"
                return resp

            # ── خطا: تصمیم بگیر تلاش بعدی؟ ──
            error_body = content if content is not None else upstream.read()
            upstream.close()
            last_response = (status, error_body, upstream.headers.get("content-type", "application/json"))
            tried.append({"key": label, "model": model, "status": status})
            if client_key:
                # کلید کاربر: فقط خطاهای «مدل» (400/403/404/422) به مدل بعدیِ زنجیره
                # می‌روند؛ 401/402/429/5xx یعنی خودِ کلید یا سرویس → همان پاسخ مستقیم.
                if status in (400, 403, 404, 422):
                    continue
                break
            if is_key_failure(status):
                pool.penalize(key, status, cooldown=settings.AI_KEY_COOLDOWN,
                              cap=settings.AI_KEY_COOLDOWN_MAX)
                continue                                # کلید بعدی (همان مدل)
            if has_next_model(status):
                continue                                # همان کلید، مدل بعدی
            break                                       # خطای دیگر (مثلاً ۴۱۳/۵۰۰ بدنه): بازگردان
    finally:
        # کلاینت ماندگار است و عمداً بسته نمی‌شود؛ اتصال برای درخواست بعدی می‌ماند.
        pass

    if last_response is None:
        # نشان تکرار پاک می‌شود: هیچ پاسخ موفقی نگرفتیم، تلاش مجدد همان بدنه مجاز است.
        ratelimit.clear_duplicate(request, body)
        logger.warning("AI proxy: every key/model attempt failed: %s", tried)
        if last_kind == "timeout":
            return JsonResponse({"detail": "سرویس هوش مصنوعی پاسخ نداد؛ دوباره تلاش کن.",
                                 "code": "ai_timeout"}, status=504)
        if last_kind == "connect":
            return JsonResponse({"detail": "اتصال به سرویس هوش مصنوعی برقرار نشد.",
                                 "code": "ai_upstream_error"}, status=502)
        return JsonResponse(
            {"detail": "هیچ‌کدام از کلیدهای هوش مصنوعی پاسخ ندادند؛ چند لحظه بعد دوباره تلاش کن.",
             "code": "ai_all_keys_failed"},
            status=503,
        )
    status, error_body, ctype = last_response
    logger.info("AI proxy final error: %s", tried)
    # پاسخ بالادست خطا بود → نشان تکرار را نگه نداریم تا retry سمت فرانت کار کند.
    ratelimit.clear_duplicate(request, body)
    # فقط وقتی «همهٔ کلیدها» واقعاً امتحان شده‌اند این پیام را می‌دهیم؛ با یک کلید،
    # پاسخ بالادست (۴۲۹/۴۰۱) دست‌نخورده برمی‌گردد تا رفتار قبلی حفظ شود.
    if (not client_key and is_key_failure(status) and len(keys) > 1
            and len({t.get("key") for t in tried}) >= len(keys)):
        # همهٔ کلیدهای استخر جواب ندادند: پیام قابل‌اقدام، نه ۴۲۹ خام از یک کلید
        return JsonResponse(
            {"detail": "همهٔ کلیدهای هوش مصنوعی در حال استراحت‌اند؛ چند لحظه بعد دوباره تلاش کن.",
             "code": "ai_all_keys_failed", "attempts": len(tried)},
            status=503,
        )
    resp = HttpResponse(error_body, status=status, content_type=ctype)
    resp["X-AI-Attempts"] = str(len(tried))
    return resp


# بازدیدکنندهٔ بدون نشست می‌تواند استفاده کند؛ حفاظت = CSRF اجباری
# (CsrfSessionAuthentication روی درخواست‌های ناامن) + سهمیه‌های سمت سرور.
@api_view(["POST"])
@permission_classes([AllowAny])
def chat_completions(request):
    return _proxy(request, "chat/completions", "POST")


@api_view(["GET"])
@permission_classes([AllowAny])
def models(request):
    return _proxy(request, "models", "GET")
