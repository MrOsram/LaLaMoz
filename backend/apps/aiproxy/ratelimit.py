"""سهمیه‌های سمت سرور برای پروکسی AI — همهٔ کنترل‌ها اینجا اعمال می‌شوند.

سه لایهٔ مستقل (هیچ‌کدام به فرانت‌اند وابسته نیست):
  ۱. per-IP:   دقیقهٔ لغزان (`AI_RATE_LIMIT_PER_MINUTE`، پیش‌فرض ۲۰) و روز ثابت
               (`AI_RATE_LIMIT_PER_DAY`، پیش‌فرض ۱۰۰) — شناسه از X-Real-IP که
               nginx بازنویسی‌اش می‌کند (XFFِ کلاینت نادیده گرفته می‌شود).
  ۲. سراسری:   `AI_GLOBAL_MINUTE_LIMIT`/`AI_GLOBAL_DAILY_LIMIT` — فقط روی
               درخواست‌هایی که کلید سرور مصرف می‌کنند تا چند IP نتوانند اعتبار
               API را تخلیه کنند.
  ۳. تکراری:   هش (IP + بدنه) در کش، پنجرهٔ `AI_DUPLICATE_WINDOW` ثانیه.

شمارنده‌ها در دیتابیس‌اند (مشترک بین workerها)؛ تشخیص تکرار best-effort در
کش محلی هر worker است (در بدترین حالت یک درخواست اضافه به بالادست می‌رود).
"""
from __future__ import annotations

import hashlib
import ipaddress
import logging
import random
import time
from datetime import timedelta

from django.conf import settings
from django.core.cache import cache
from django.db import transaction
from django.http import JsonResponse
from django.utils import timezone

from .models import AiUsage

logger = logging.getLogger(__name__)

# کدهایی که فرانت‌اند (O4 در app.js) بدون retry نمایش می‌دهد
QUOTA_CODES = {"rate_limited", "daily_limit", "quota_exceeded", "duplicate_request"}

_STALE_DAYS = 2


def _ip_tag(ip: str) -> str:
    """در لاگ فقط هش کوتاه IP (بدون دادهٔ خام/شخصی)."""
    if not ip:
        return "-"
    return hashlib.sha256(("aip:" + ip).encode("utf8")).hexdigest()[:12]


def _deny(code: str, detail: str, retry_after: int, *, ip: str = "") -> JsonResponse:
    retry_after = max(1, int(retry_after))
    resp = JsonResponse(
        {"detail": detail, "code": code, "retry_after": retry_after}, status=429
    )
    resp["Retry-After"] = str(retry_after)
    resp["Cache-Control"] = "no-store"
    logger.warning(
        "AI quota denied: code=%s ip_hash=%s retry_after=%ss", code, _ip_tag(ip), retry_after
    )
    return resp


def client_ip(request) -> str:
    """شناسهٔ قابل‌اعتماد کلاینت.

    nginx هدر X-Real-IP را بازنویسی می‌کند (`proxy_set_header X-Real-IP $remote_addr`)؛
    پس مقدارش همان IP واقعی سمت nginx است. X-Forwarded-For قابل‌جعل است (کلاینت
    می‌تواند اضافه کند و nginx فقط انتهایش را می‌چسباند) و به‌عمد استفاده نمی‌شود.
    بدون X-Real-IP (دسترسی مستقیم به gunicorn که فقط localhost است) REMOTE_ADDR.
    """
    raw = (request.META.get("HTTP_X_REAL_IP") or request.META.get("REMOTE_ADDR") or "").strip()
    if "," in raw:
        raw = raw.split(",", 1)[0].strip()
    try:
        return str(ipaddress.ip_address(raw))
    except ValueError:
        # نامعتبر/خالی: یک شناسهٔ پایدار از متن خام (بستهٔ جدا، نه اشتراکی)
        return "h:" + hashlib.sha256(raw.encode("utf8", "ignore")).hexdigest()[:32]


def _maybe_cleanup() -> None:
    # پاک‌سازی احتمالی ردیف‌های کهنه؛ نیازی به cron نیست.
    if random.random() > 0.02:
        return
    cutoff = timezone.now() - timedelta(days=_STALE_DAYS)
    AiUsage.objects.filter(updated_at__lt=cutoff).delete()


def _minute_check(
    key: str,
    limit: int,
    ip: str = "",
    code: str = "rate_limited",
    detail: str = "تعداد درخواست‌های مجاز در این بازه تمام شده است؛ چند لحظهٔ دیگر دوباره تلاش کن.",
) -> JsonResponse | None:
    """پنجرهٔ لغزان ۶۰ثانیهای؛ `limit<=0` یعنی خاموش."""
    if limit <= 0:
        return None
    now = time.time()
    cutoff = now - 60.0
    with transaction.atomic():
        row, _ = AiUsage.objects.select_for_update().get_or_create(key=key)
        hits = [h for h in (row.hits or []) if isinstance(h, (int, float)) and h > cutoff]
        if len(hits) >= limit:
            oldest = min(hits)
            retry = max(1, int(round(60.0 - (now - oldest))))
            row.hits = hits
            row.save(update_fields=["hits", "updated_at"])
            return _deny(code, detail, retry, ip=ip)
        hits.append(now)
        row.hits = hits
        row.save(update_fields=["hits", "updated_at"])
    return None


def _day_check(
    key: str,
    limit: int,
    ip: str = "",
    code: str = "daily_limit",
    detail: str = "سهمیهٔ روزانهٔ این آدرس اینترنتی به پایان رسیده؛ تا فردا دوباره تلاش کن.",
) -> JsonResponse | None:
    """پنجرهٔ ثابت روزانهٔ UTC؛ `limit<=0` یعنی خاموش."""
    if limit <= 0:
        return None
    now = timezone.now()
    day_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    with transaction.atomic():
        row, _ = AiUsage.objects.select_for_update().get_or_create(key=key)
        if row.window_start and row.window_start >= day_start:
            if row.count >= limit:
                retry = int(((day_start + timedelta(days=1)) - now).total_seconds()) + 1
                return _deny(code, detail, retry, ip=ip)
            row.count += 1
        else:
            row.window_start = day_start
            row.count = 1
        row.save(update_fields=["count", "window_start", "updated_at"])
    return None


def check_ip(request) -> JsonResponse | None:
    """سقف‌های per-IP (دقیقه لغزان + روز ثابت)."""
    _maybe_cleanup()
    ip = client_ip(request)
    resp = _minute_check(f"min:{ip}", int(getattr(settings, "AI_RATE_LIMIT_PER_MINUTE", 20)), ip)
    if resp:
        return resp
    return _day_check(f"day:{ip}", int(getattr(settings, "AI_RATE_LIMIT_PER_DAY", 100)), ip)


def check_tts_ip(request) -> JsonResponse | None:
    """سهمیهٔ مستقل گفتار محلی؛ هم به‌ازای IP و هم در سطح کل VPS."""
    _maybe_cleanup()
    ip = client_ip(request)
    resp = _minute_check(
        f"tts:min:{ip}",
        int(getattr(settings, "AI_TTS_RATE_LIMIT_PER_MINUTE", 10)),
        ip,
        code="speech_rate_limited",
        detail="درخواست‌های صوتی این آدرس در این دقیقه تمام شده؛ کمی بعد دوباره تلاش کن.",
    )
    if resp:
        return resp
    resp = _day_check(
        f"tts:day:{ip}",
        int(getattr(settings, "AI_TTS_RATE_LIMIT_PER_DAY", 100)),
        ip,
        code="speech_daily_limit",
        detail="سهمیهٔ روزانهٔ صدای این آدرس تمام شده است.",
    )
    if resp:
        return resp
    # سقف جدا برای CPU مشترک VPS تا چند IP نتوانند موتور محلی را اشباع کنند.
    resp = _minute_check(
        "tts:gmin",
        int(getattr(settings, "AI_TTS_GLOBAL_MINUTE_LIMIT", 60)),
        ip="tts-global",
        code="speech_capacity",
        detail="ظرفیت صدای محلی موقتاً پر است؛ چند لحظه بعد دوباره تلاش کن.",
    )
    if resp:
        return resp
    return _day_check(
        "tts:gday",
        int(getattr(settings, "AI_TTS_GLOBAL_DAILY_LIMIT", 300)),
        ip="tts-global",
        code="speech_capacity",
        detail="سهمیهٔ روزانهٔ موتور صدای محلی VPS تمام شده است.",
    )



def check_stt_ip(request) -> JsonResponse | None:
    """سهمیهٔ مستقل STT خودمیزبان؛ برای محافظت از CPU و صف Whisper."""
    _maybe_cleanup()
    ip = client_ip(request)
    resp = _minute_check(
        f"stt:min:{ip}",
        int(getattr(settings, "AI_STT_RATE_LIMIT_PER_MINUTE", 12)),
        ip,
        code="stt_rate_limited",
        detail="درخواست‌های تشخیص گفتار این آدرس در این دقیقه تمام شده است.",
    )
    if resp:
        return resp
    resp = _day_check(
        f"stt:day:{ip}",
        int(getattr(settings, "AI_STT_RATE_LIMIT_PER_DAY", 100)),
        ip,
        code="stt_daily_limit",
        detail="سهمیهٔ روزانهٔ تشخیص گفتار این آدرس تمام شده است.",
    )
    if resp:
        return resp
    resp = _minute_check(
        "stt:gmin",
        int(getattr(settings, "AI_STT_GLOBAL_MINUTE_LIMIT", 30)),
        ip="stt-global",
        code="stt_capacity",
        detail="ظرفیت پردازش Whisper محلی پر است؛ کمی بعد دوباره تلاش کن.",
    )
    if resp:
        return resp
    return _day_check(
        "stt:gday",
        int(getattr(settings, "AI_STT_GLOBAL_DAILY_LIMIT", 250)),
        ip="stt-global",
        code="stt_capacity",
        detail="سهمیهٔ روزانهٔ Whisper محلی VPS تمام شده است.",
    )


def check_global(*, uses_server_key: bool) -> JsonResponse | None:
    """سقف سراسری سرور — مستقل از IP، فقط برای مصرف‌کنندهٔ کلید سرور."""
    if not uses_server_key:
        return None
    resp = _minute_check(
        "gmin",
        int(getattr(settings, "AI_GLOBAL_MINUTE_LIMIT", 120)),
        ip="global",
        code="quota_exceeded",
        detail="ظرفیت پاسخ‌گویی سراسری سرویس پر است؛ چند لحظه دیگر دوباره تلاش کن.",
    )
    if resp:
        return resp
    return _day_check(
        "gday",
        int(getattr(settings, "AI_GLOBAL_DAILY_LIMIT", 1000)),
        ip="global",
        code="quota_exceeded",
        detail="سهمیهٔ سراسری سرویس امروز به پایان رسیده؛ فردا دوباره تلاش کن.",
    )


def clear_duplicate(request, body: bytes) -> None:
    """حذف نشان تکرار وقتی درخواستِ ثبت‌شده شکست خورده است.

    نشان تکرار لحظهٔ ورود گذاشته می‌شود؛ اگر همان درخواست به بالادست نرسید یا
    بالادست جواب نداد، کاربر حق دارد همان بدنه را دوباره بفرستد. بدون این، تلاش
    مجددِ سمت فرانت (مثلاً بعد از 502/504) با 429 duplicate_request می‌خورد و
    کاربر پیام اشتباه «درخواست تکراری» می‌گرفت در حالی که اصلاً پاسخی نگرفته بود.
    فقط پاسخ‌های موفق نشان را نگه می‌دارند (رفتار قبلی برای ارسال دوبارهٔ واقعی).
    """
    window = float(getattr(settings, "AI_DUPLICATE_WINDOW", 5) or 0)
    if window <= 0 or not body:
        return
    ip = client_ip(request)
    digest = hashlib.sha256(ip.encode("utf8") + b"\x00" + body).hexdigest()
    try:
        cache.delete("ai:dup:" + digest)
    except Exception:  # noqa: BLE001
        logger.warning("AI duplicate-cache unavailable", exc_info=True)


def check_duplicate(request, body: bytes) -> JsonResponse | None:
    """درخواست کاملاً یکسان از یک IP در پنجرهٔ کوتاه → کنترل (بدون مصرف بالادست)."""
    window = float(getattr(settings, "AI_DUPLICATE_WINDOW", 5) or 0)
    if window <= 0 or not body:
        return None
    ip = client_ip(request)
    digest = hashlib.sha256(ip.encode("utf8") + b"\x00" + body).hexdigest()
    cache_key = "ai:dup:" + digest
    try:
        if cache.get(cache_key):
            return _deny(
                "duplicate_request",
                "این درخواست را به‌تازگی فرستاده‌ای؛ چند لحظه صبر کن و سپس دوباره تلاش کن.",
                int(window),
                ip=ip,
            )
        cache.set(cache_key, 1, int(window) + 1)
    except Exception:  # noqa: BLE001 — کش در دسترس نباشد: از کنترل تکرار صرف‌نظر می‌کنیم
        logger.warning("AI duplicate-cache unavailable", exc_info=True)
    return None
