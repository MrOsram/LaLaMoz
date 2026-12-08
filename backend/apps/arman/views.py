"""Endpointهای آرمان — نشست، پیام متنی، پیام صوتی، تأیید/لغو، تاریخچه، وضعیت، صدا.

همه مسیرها: نشست + CSRF (پیش‌فرض DRF پروژه) + throttle اختصاصی + اعتبارسنجی ورودی.
فایل صوتی با بایت واقعی (magic) سنجیده می‌شود، نه پسوند.
"""
from __future__ import annotations

import logging
import secrets
import uuid

from django.conf import settings
from django.http import HttpResponse
from django.urls import reverse
from django.utils import timezone
from rest_framework.decorators import (
    api_view,
    permission_classes,
    throttle_classes,
)
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.accounts.views import _FixedScopeThrottle

from . import brain, context, execution, speech
from .models import ArmanMessage, ArmanPendingOp, ArmanSession
from .serializers import ConfirmSerializer, MessageSerializer, SessionCreateSerializer, SpeechSerializer
from .tools import ToolError

logger = logging.getLogger(__name__)

MAGICS = (
    (b"RIFF", "audio/wav"),
    (b"\x1a\x45\xdf\xa3", "audio/webm"),
    (b"OggS", "audio/ogg"),
)
_IDEM_RE = __import__("re").compile(r"^[A-Za-z0-9._-]{8,64}$")


class _AccountScopedThrottle(_FixedScopeThrottle):
    """سقف نرخِ آرمان به‌ازای **حساب**، و برای ترافیک ناشناس به‌ازای IP.

    مسیرهای آرمان همه `IsAuthenticated` هستند، ولی کلید سهمیه تا امروز IP بود؛
    یعنی همهٔ کاربرانی که از یک خروجیِ VPN/NAT مشترک می‌آمدند یک سهمیهٔ
    ۳۰پیام‌در‌دقیقه را با هم تقسیم می‌کردند و چت برای کاربر تازه‌وارد بی‌دلیل
    «محدود» می‌شد. اکنون هر حساب سهمیهٔ خودش را دارد (هم‌قاعده با سهمیهٔ AI).
    """

    def get_cache_key(self, request, view):
        from apps.aiproxy.ratelimit import quota_identity

        return self.cache_format % {"scope": self.scope, "ident": quota_identity(request)}


class ArmanThrottle(_AccountScopedThrottle):
    scope = "arman"


class ArmanAudioThrottle(_AccountScopedThrottle):
    scope = "arman_audio"


class ArmanSpeechThrottle(_AccountScopedThrottle):
    scope = "arman_speech"


def _request_id() -> str:
    return uuid.uuid4().hex[:32]


def _sniff(data: bytes) -> str | None:
    if len(data) < 12:
        return None
    for magic, mime in MAGICS:
        if data.startswith(magic):
            return mime
    if data[4:8] == b"ftyp":  # mp4/m4a
        return "audio/mp4"
    return None


def _ensure_session(user, session_id=None) -> ArmanSession:
    if session_id:
        session = ArmanSession.objects.filter(pk=session_id, user=user).first()
        if session is None:
            raise ToolError("نشست موردنظر پیدا نشد.", "not_found", 404)
        return session
    session = (
        ArmanSession.objects.filter(user=user, is_active=True)
        .order_by("-updated_at")
        .first()
    )
    if session:
        return session
    return ArmanSession.objects.create(user=user, title="")


def _store(user, session, role: str, content: str, **kw) -> ArmanMessage:
    return ArmanMessage.objects.create(
        user=user, session=session, role=role, content=content, **kw
    )


def _touch(session):
    ArmanSession.objects.filter(pk=session.pk).update(updated_at=timezone.now())


def _error(status: int, detail: str, code: str) -> Response:
    return Response({"detail": detail, "code": code}, status=status)


def _message_payload(msg: ArmanMessage, *, extra: dict | None = None) -> dict:
    meta = dict(msg.meta or {})
    payload = {
        "reply": msg.content,
        "session_id": msg.session_id,
        "message_id": msg.pk,
        "action": meta.get("action"),
        "pending": meta.get("pending"),
        "ui_action": meta.get("ui_action"),
    }
    if msg.transcript:
        payload["transcript"] = msg.transcript
    if extra:
        payload.update(extra)
    return payload


def _admin_chat_flow(request, user, session, text: str, *, kind: str, transcript: str,
                     idem_key: str, request_id: str):
    """Staff-only, short-lived chat shortcut; never sends protocol text to an LLM."""
    first_phrase = "موز ویژه روشن"
    second_phrase = "آرمان یه موز برام بیار"
    code = str(getattr(settings, "ARMAN_ADMIN_UNLOCK_CODE", "") or "")
    normalized = context.normalize_fa(text)
    state_key = "arman_admin_unlock"
    state = request.session.get(state_key, {})
    now = int(timezone.now().timestamp())
    if not isinstance(state, dict) or int(state.get("expires", 0) or 0) < now:
        state = {}
        request.session.pop(state_key, None)

    is_protocol = normalized in (first_phrase, second_phrase) or bool(state)
    if not is_protocol:
        return None

    is_secret_attempt = state.get("stage") == "code" and normalized not in (first_phrase, second_phrase)
    _store(user, session, "user", "[مقدار محرمانه حذف شد]" if is_secret_attempt else text,
           kind=kind, transcript="" if is_secret_attempt else transcript,
           meta={"request_id": request_id, "sensitive_flow": "admin_unlock"})
    reply, ui_action = "این قابلیت فقط برای مدیران مجاز است.", None

    # Do not disclose whether an account is staff or whether the feature is configured.
    if user.is_active and user.is_staff and code and len(code) >= 5:
        if normalized == first_phrase:
            request.session[state_key] = {"stage": "armed", "expires": now + 90, "attempts": 0}
            request.session.modified = True
            reply = "باشه."
        elif normalized == second_phrase and state.get("stage") == "armed":
            request.session[state_key] = {"stage": "code", "expires": now + 90, "attempts": 0}
            request.session.modified = True
            reply = "رمز؟"
        elif state.get("stage") == "code":
            attempts = int(state.get("attempts", 0)) + 1
            request.session.pop(state_key, None)
            request.session.modified = True
            if attempts <= 3 and secrets.compare_digest(text.strip(), code):
                reply = "دسترسی مدیریت تأیید شد."
                ui_action = "admin-open"
            elif attempts < 3:
                reply = "رمز نادرست است."
                request.session[state_key] = {"stage": "code", "expires": now + 90, "attempts": attempts}
                request.session.modified = True

    assistant = _store(user, session, "assistant", reply,
        meta={"request_id": request_id, "ui_action": ui_action, "sensitive_flow": "admin_unlock"},
        idem_key=idem_key)
    execution.audit(user, "admin_unlock_attempt", session=session,
                    detail={"accepted": ui_action == "admin-open"}, request_id=request_id)
    _touch(session)
    extra = {"admin_url": reverse("admin:index")} if ui_action == "admin-open" else None
    return Response(_message_payload(assistant, extra=extra))


# ── پاسخ کوتاه‌رویداد بدون مغز (عبارت‌های allow-list صوتی) ────────────

COMMITMENT_REPLY = (
    "پنجرهٔ تعهد روزانه را باز می‌کنم؛ اگر تعهد فعالی داشته باشی گزارش امروز را می‌بینی."
)


def _try_shortcut(user, session, text: str, *, kind: str, transcript: str, idem_key: str, request_id: str):
    normalized = context.normalize_fa(text)
    ui_action = context.SHORTCUT_PHRASES.get(normalized)
    if not ui_action:
        return None
    _store(user, session, "user", text, kind=kind, transcript=transcript)
    assistant = _store(
        user,
        session,
        "assistant",
        COMMITMENT_REPLY,
        meta={"ui_action": ui_action, "request_id": request_id, "idem_key": idem_key} if idem_key
        else {"ui_action": ui_action, "request_id": request_id},
        idem_key=idem_key,
    )
    execution.audit(
        user,
        "shortcut",
        session=session,
        detail={"ui_action": ui_action},
        request_id=request_id,
    )
    _touch(session)
    extra = {"shortcut": True}
    if transcript:
        extra["transcript"] = transcript
    return _message_payload(assistant, extra=extra)


def _bad_output(user, session, request_id: str) -> Response:
    execution.audit(user, "error", session=session, detail={"code": "bad_model_output"}, request_id=request_id)
    _store(
        user,
        session,
        "assistant",
        "پاسخی از مدل دریافت نشد که بتوانم مطمئن باشم. لطفاً دوباره بپرس.",
        is_error=True,
        meta={"error_code": "bad_model_output", "request_id": request_id},
    )
    _touch(session)
    return _error(502, "پاسخ نامعتبر از مدل؛ دوباره تلاش کن.", "bad_model_output")


# ── هستهٔ پیام (مشترک متن/صوت) ──────────────────────────────────────

def _handle_text(
    request,
    user,
    text: str,
    *,
    kind: str = "text",
    transcript: str = "",
    session_id: int | None = None,
    idem_key: str = "",
    request_id: str | None = None,
) -> Response:
    request_id = request_id or _request_id()
    text = (text or "").strip()
    if not text:
        return _error(400, "پیام خالی است.", "empty_text")
    if len(text) > int(getattr(settings, "ARMAN_MAX_TEXT", 2000) or 2000):
        return _error(400, "پیام خیلی طولانیه.", "text_too_long")

    try:
        session = _ensure_session(user, session_id)
    except ToolError as exc:
        return _error(exc.status, exc.message, exc.code)

    # idempotency: پاسخ ذخیره‌شده با همان کلید، بدون اجرای دوباره
    if idem_key:
        prior = (
            ArmanMessage.objects.filter(user=user, role="assistant", idem_key=idem_key)
            .order_by("-created_at")
            .first()
        )
        if prior is not None:
            return Response(_message_payload(prior, extra={"duplicate": True}))

    admin_flow = _admin_chat_flow(
        request, user, session, text, kind=kind, transcript=transcript,
        idem_key=idem_key, request_id=request_id,
    )
    if admin_flow is not None:
        return admin_flow

    shortcut = _try_shortcut(
        user, session, text, kind=kind, transcript=transcript, idem_key=idem_key, request_id=request_id
    )
    if shortcut is not None:
        return Response(shortcut)

    if not brain.available():
        return _error(503, "الان آرمان در دسترس نیست؛ کمی بعد دوباره امتحان کن.", "brain_unavailable")

    _store(
        user,
        session,
        "user",
        text,
        kind=kind,
        transcript=transcript,
        meta={"request_id": request_id},
    )

    messages = context.build_messages(session, user)
    try:
        raw_text = brain.complete(context.system_prompt(), messages)
    except brain.BrainUnavailable:
        # پیام کاربر قبلاً ذخیره شده است؛ پاسخ خطا را هم در تاریخچه نگه دار،
        # اما برایش idem_key نگذار تا تلاش دوباره با همان درخواست مسدود نشود.
        failure_reply = "الان نتونستم به آرمان وصل بشم؛ کمی بعد دوباره امتحان کن."
        _store(
            user,
            session,
            "assistant",
            failure_reply,
            is_error=True,
            meta={"error_code": "brain_unavailable", "request_id": request_id},
        )
        _touch(session)
        execution.audit(
            user,
            "error",
            session=session,
            detail={"code": "brain_unavailable"},
            request_id=request_id,
        )
        return _error(503, failure_reply, "brain_unavailable")
    try:
        parsed = context.validate_model_output(brain.extract_json(raw_text))
    except (ValueError, KeyError, TypeError) as exc:
        plain = raw_text.strip() if isinstance(raw_text, str) else ""
        if not plain or plain.startswith(("{", "```")):
            logger.warning("arman bad model output: %s", type(exc).__name__)
            return _bad_output(user, session, request_id)
        # گفت‌وگوی ساده: متن بدون JSON = پاسخ بدون هیچ اقدامی. ابزاری اجرا نمی‌شود.
        parsed = {"reply": plain[:4000], "action": None, "ui_action": None}

    reply = parsed["reply"]
    action = parsed["action"]
    ui_action = parsed["ui_action"]
    pending = None
    outcome_status = None

    if action:
        try:
            dispatched = execution.dispatch(
                user, session, action["name"], action["args"], request_id=request_id
            )
        except ToolError as exc:
            outcome_status = "failed"
            reply = f"عملیات انجام نشد: {exc.message}"
            execution.audit(
                user,
                "error",
                session=session,
                tool=str(action.get("name", ""))[:64],
                detail={"code": exc.code},
                request_id=request_id,
            )
        else:
            outcome_status = dispatched["status"]
            if dispatched["status"] == "needs_confirm":
                pending = dispatched["pending"]
                reply = (
                    f"{reply}\n\nبرای اجرای «{pending['summary']}» باید صریحاً تأیید بدهی. "
                    f"تا {pending['expires_at'][:16].replace('T', ' ')} معتبر است."
                )
            elif dispatched["status"] == "executed":
                # نتیجه از سرور و پس از اجرای واقعی می‌آید؛ تماس دوم با مدل لازم نیست.
                summary = execution.summarize(action["name"], action["args"])
                reply = f"{reply}\n\nانجام شد: {summary}."

    assistant = _store(
        user,
        session,
        "assistant",
        reply,
        is_error=outcome_status == "failed" and bool(action),
        meta={
            "request_id": request_id,
            "action": ({"name": action["name"], "status": outcome_status} if action else None),
            "pending": pending,
            "ui_action": ui_action,
            **({"idem_key": idem_key} if idem_key else {}),
        },
        **({"idem_key": idem_key} if idem_key else {}),
    )
    _touch(session)
    execution.audit(
        user,
        "message",
        session=session,
        detail={"kind": kind, "had_action": bool(action), "outcome": outcome_status},
        request_id=request_id,
    )
    payload = _message_payload(assistant)
    if transcript:
        payload["transcript"] = transcript
    return Response(payload)


# ── Endpointها ───────────────────────────────────────────────────────

@api_view(["POST"])
@permission_classes([IsAuthenticated])
def session_create(request):
    ser = SessionCreateSerializer(data=request.data)
    ser.is_valid(raise_exception=True)
    session = ArmanSession.objects.create(
        user=request.user, title=(ser.validated_data.get("title") or "")[:120]
    )
    return Response({"session_id": session.pk, "created_at": session.created_at.isoformat()}, status=201)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
@throttle_classes([ArmanThrottle])
def message(request):
    ser = MessageSerializer(data=request.data)
    ser.is_valid(raise_exception=True)
    idem_key = request.headers.get("Idempotency-Key", "") or ""
    if idem_key and not _IDEM_RE.match(idem_key):
        idem_key = ""
    return _handle_text(
        request,
        request.user,
        ser.validated_data["text"],
        session_id=ser.validated_data.get("session_id"),
        idem_key=idem_key,
    )


@api_view(["POST"])
@permission_classes([IsAuthenticated])
@throttle_classes([ArmanAudioThrottle])
def audio(request):
    upload = request.FILES.get("audio")
    if upload is None:
        return _error(400, "فایل صوتی ارسال نشده.", "audio_required")
    max_bytes = int(getattr(settings, "ARMAN_MAX_AUDIO_BYTES", 2_000_000) or 2_000_000)
    declared = int(request.META.get("CONTENT_LENGTH") or 0)
    if declared and declared > max_bytes + 64_000:
        return _error(413, "فایل صوتی بزرگ‌تر از حد مجاز است.", "audio_too_large")
    data = upload.read(max_bytes + 1)
    if len(data) > max_bytes:
        return _error(413, "فایل صوتی بزرگ‌تر از حد مجاز است.", "audio_too_large")
    mime = _sniff(data)
    if mime is None:
        return _error(400, "فرمت فایل صوتی پشتیبانی نمی‌شود.", "bad_audio_format")

    try:
        transcript = speech.transcribe(data, mime)
    except speech.SpeechBusy:
        return _error(429, "سرویس گفتار مشغول است؛ چند لحظه بعد دوباره ضبط کن.", "speech_busy")
    except speech.SpeechUnavailable:
        return _error(503, "سرویس تشخیص گفتار در دسترس نیست.", "stt_unavailable")
    except speech.SpeechError:
        return _error(502, "تشخیص گفتار شکست خورد؛ فایل را دوباره ضبط کن.", "stt_failed")

    transcript = transcript.strip()[:2000]
    if not transcript:
        return _error(422, "هیچ صدایی تشخیص داده نشد؛ دوباره صحبت کن.", "empty_transcript")

    session_id = None
    raw_sid = request.POST.get("session_id")
    if raw_sid:
        try:
            session_id = int(raw_sid)
        except (TypeError, ValueError):
            session_id = None
    idem_key = request.headers.get("Idempotency-Key", "") or ""
    if idem_key and not _IDEM_RE.match(idem_key):
        idem_key = ""
    return _handle_text(
        request,
        request.user,
        transcript,
        kind="audio",
        transcript=transcript,
        session_id=session_id,
        idem_key=idem_key,
    )


@api_view(["POST"])
@permission_classes([IsAuthenticated])
@throttle_classes([ArmanThrottle])
def confirm(request):
    ser = ConfirmSerializer(data=request.data)
    ser.is_valid(raise_exception=True)
    try:
        outcome = execution.confirm_op(request.user, ser.validated_data["token"])
    except ToolError as exc:
        return _error(exc.status, exc.message, exc.code)
    if outcome["status"] == "already_done":
        reply = f"این عملیات قبلاً اجرا شده بود: {outcome.get('summary') or outcome['tool']}"
    else:
        reply = f"انجام شد: {outcome.get('summary') or outcome['tool']}"
    session = (
        ArmanSession.objects.filter(user=request.user, is_active=True)
        .order_by("-updated_at")
        .first()
    )
    if session:
        _store(
            request.user,
            session,
            "assistant",
            reply,
            meta={"confirm": outcome["status"], "tool": outcome["tool"]},
        )
        _touch(session)
    return Response(
        {
            "status": outcome["status"],
            "tool": outcome["tool"],
            "result": outcome.get("result"),
            "summary": outcome.get("summary"),
            "reply": reply,
        }
    )


@api_view(["POST"])
@permission_classes([IsAuthenticated])
@throttle_classes([ArmanThrottle])
def cancel(request):
    ser = ConfirmSerializer(data=request.data)
    ser.is_valid(raise_exception=True)
    try:
        outcome = execution.cancel_op(request.user, ser.validated_data["token"])
    except ToolError as exc:
        return _error(exc.status, exc.message, exc.code)
    return Response(
        {
            "status": outcome["status"],
            "tool": outcome["tool"],
            "reply": "درخواست لغو شد؛ هیچ تغییری اعمال نشد.",
        }
    )


@api_view(["GET", "DELETE"])
@permission_classes([IsAuthenticated])
def history(request):
    if request.method == "DELETE":
        raw = request.data.get("session_id") if hasattr(request.data, "get") else None
        try:
            sid_val = int(raw)
        except (TypeError, ValueError):
            return _error(400, "شناسهٔ نشست نامعتبر است.", "bad_session")
        deleted, _ = ArmanSession.objects.filter(pk=sid_val, user=request.user).delete()
        if not deleted:
            return _error(404, "نشست موردنظر پیدا نشد.", "not_found")
        execution.audit(request.user, "history.delete", detail={"session": sid_val})
        return Response(status=204)
    sid = request.query_params.get("session_id")
    session = None
    if sid:
        try:
            session = ArmanSession.objects.filter(pk=int(sid), user=request.user).first()
        except (TypeError, ValueError):
            session = None
        if session is None:
            return _error(404, "نشست موردنظر پیدا نشد.", "not_found")
    else:
        session = (
            ArmanSession.objects.filter(user=request.user)
            .order_by("-updated_at")
            .first()
        )
    sessions = [
        {
            "id": s.pk,
            "title": s.title,
            "updated_at": s.updated_at.isoformat(),
            "is_active": s.is_active,
        }
        for s in ArmanSession.objects.filter(user=request.user).order_by("-updated_at")[:20]
    ]
    messages = []
    if session:
        recent = list(ArmanMessage.objects.filter(session=session).order_by("-created_at", "-pk")[:200])
        for m in reversed(recent):
            messages.append(
                {
                    "id": m.pk,
                    "role": m.role,
                    "content": m.content,
                    "kind": m.kind,
                    "transcript": m.transcript,
                    "is_error": m.is_error,
                    "created_at": m.created_at.isoformat(),
                    "pending": (m.meta or {}).get("pending"),
                    "ui_action": (m.meta or {}).get("ui_action"),
                }
            )
    return Response(
        {
            "session_id": session.pk if session else None,
            "sessions": sessions,
            "messages": messages,
        }
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def service_status(request):
    from . import permissions as perms

    info = speech.speech_info()
    return Response(
        {
            "enabled": bool(getattr(settings, "ARMAN_ENABLED", True)),
            "brain": {"available": brain.available()},
            "speech": info,
            "auto_level": perms.auto_max(),
            "pending_count": ArmanPendingOp.objects.filter(
                user=request.user, status="pending"
            ).count(),
        }
    )


@api_view(["POST"])
@permission_classes([IsAuthenticated])
@throttle_classes([ArmanSpeechThrottle])
def speech_view(request):
    ser = SpeechSerializer(data=request.data)
    ser.is_valid(raise_exception=True)
    msg = ArmanMessage.objects.filter(
        pk=ser.validated_data["message_id"], user=request.user, role="assistant"
    ).first()
    if msg is None:
        return _error(404, "پیام موردنظر پیدا نشد.", "not_found")
    try:
        wav = speech.synthesize(msg.content)
    except speech.SpeechBusy:
        return _error(429, "سرویس گفتار مشغول است؛ کمی بعد دوباره تلاش کن.", "speech_busy")
    except speech.SpeechUnavailable:
        return _error(503, "سرویس تبدیل متن به گفتار در دسترس نیست.", "tts_unavailable")
    except speech.SpeechError:
        return _error(502, "ساخت صدا انجام نشد.", "tts_failed")
    resp = HttpResponse(wav, content_type="audio/wav")
    resp["Cache-Control"] = "private, no-store"
    return resp
