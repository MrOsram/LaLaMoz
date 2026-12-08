"""احراز هویت Session-based: ثبت‌نام، ورود، خروج، پروفایل، رمز."""
import logging

from django.conf import settings
from django.contrib.auth import authenticate, login, logout, update_session_auth_hash
from django.contrib.auth.tokens import default_token_generator
from django.core.mail import send_mail
from django.middleware.csrf import get_token
from django.template.loader import render_to_string
from django.utils.encoding import force_bytes
from django.utils.http import urlsafe_base64_encode
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes, throttle_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle

from .models import User
from .serializers import (
    LoginByPhoneSerializer,
    LoginSerializer,
    PasswordChangeSerializer,
    PasswordResetConfirmSerializer,
    PasswordResetRequestSerializer,
    RegisterSerializer,
    UserSerializer,
)

logger = logging.getLogger(__name__)


class _FixedScopeThrottle(SimpleRateThrottle):
    """محدودیت نرخ با scope ثابت (مستقل از ویژگی‌های view)."""

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}


class LoginThrottle(_FixedScopeThrottle):
    scope = "login"


class RegisterThrottle(_FixedScopeThrottle):
    scope = "register"


class ResetThrottle(_FixedScopeThrottle):
    scope = "password_reset"


@api_view(["GET"])
@permission_classes([AllowAny])
@ensure_csrf_cookie
def csrf(request):
    """توکن CSRF را در کوکی می‌نشاند و در بدن هم برمی‌گرداند."""
    return Response({"csrf": get_token(request)})


@api_view(["POST"])
@permission_classes([AllowAny])
@throttle_classes([RegisterThrottle])
def register(request):
    if not settings.ALLOW_SIGNUP:  # تنظیم سرور؛ دروازهٔ ورود هم تب ثبت‌نام را پنهان می‌کند
        return Response(
            {"detail": "ثبت‌نام روی این سرور بسته است. با مدیر تماس بگیرید."},
            status=status.HTTP_403_FORBIDDEN,
        )
    ser = RegisterSerializer(data=request.data)
    ser.is_valid(raise_exception=True)
    user = ser.save()
    login(request, user)  # چرخش کلید نشست
    return Response({"user": UserSerializer(user).data}, status=status.HTTP_201_CREATED)


@api_view(["POST"])
@permission_classes([AllowAny])
@throttle_classes([LoginThrottle])
def login_view(request):
    ser = LoginSerializer(data=request.data)
    ser.is_valid(raise_exception=True)
    user = authenticate(
        request,
        username=ser.validated_data["username"],
        password=ser.validated_data["password"],
    )
    if user is None:
        return Response(
            {"detail": "نام کاربری یا رمز عبور نادرست است.", "code": "bad_credentials"},
            status=status.HTTP_400_BAD_REQUEST,
        )
    login(request, user)
    return Response({"user": UserSerializer(user).data})


@api_view(["POST"])
@permission_classes([AllowAny])
@throttle_classes([LoginThrottle])
def login_by_phone(request):
    """ورود/ساخت حساب با «نام + شمارهٔ موبایل» — بدون رمز و بدون کد یک‌بارمصرف.

    سیاست محصول: ورود به سایت فقط با حساب است و ساختن حساب همان آنبوردینگ.
    اگر شمارهٔ عادی‌شده حساب داشته باشد و نام هم همان باشد → همان نشست قبلی.
    اگر شماره حساب نداشته باشد → حساب ساخته می‌شود (ثبت‌نام بسته نباشد).
    همیشه با throttle «login» و الزام CSRF (احراز هویت نشست‌محور) اجرا می‌شود.
    """
    ser = LoginByPhoneSerializer(data=request.data)
    ser.is_valid(raise_exception=True)
    phone = ser.validated_data["phone_number"]
    name = ser.validated_data["display_name"]

    user = User.objects.filter(phone_number=phone, is_active=True).first()
    if user is not None:
        if (user.display_name or "").strip() != name:
            return Response(
                {
                    "detail": "نام با این شماره نمی‌خواند. همان نامی را وارد کن که با این شماره ثبت شد.",
                    "code": "name_mismatch",
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        login(request, user)
        return Response({"user": UserSerializer(user).data, "created": False})

    if not settings.ALLOW_SIGNUP:
        return Response(
            {"detail": "ساخت حساب روی این سرور بسته است. با مدیر تماس بگیرید.", "code": "signup_closed"},
            status=status.HTTP_403_FORBIDDEN,
        )
    user = User.objects.create_user(
        username="u" + phone.lstrip("+"),
        display_name=name,
        phone_number=phone,
    )
    user.set_unusable_password()  # ورود با رمز برای این حساب معنا ندارد
    user.save(update_fields=["password"])
    login(request, user)
    return Response({"user": UserSerializer(user).data, "created": True}, status=status.HTTP_201_CREATED)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def logout_view(request):
    logout(request)
    return Response({"detail": "خارج شدی."})


@api_view(["GET", "PATCH"])
@permission_classes([IsAuthenticated])
def me(request):
    if request.method == "PATCH":
        ser = UserSerializer(request.user, data=request.data, partial=True)
        ser.is_valid(raise_exception=True)
        ser.save()
    return Response({"user": UserSerializer(request.user).data})


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def password_change(request):
    ser = PasswordChangeSerializer(data=request.data, context={"request": request})
    ser.is_valid(raise_exception=True)
    user = request.user
    if not user.check_password(ser.validated_data["current_password"]):
        return Response(
            {"detail": "رمز فعلیت درست نیست.", "code": "bad_current_password"},
            status=status.HTTP_400_BAD_REQUEST,
        )
    user.set_password(ser.validated_data["new_password"])
    user.save(update_fields=["password"])
    update_session_auth_hash(request, user)  # نشست فعلی حفظ می‌شود
    return Response({"detail": "رمز عوض شد."})


@api_view(["POST"])
@permission_classes([AllowAny])
@throttle_classes([ResetThrottle])
def password_reset(request):
    ser = PasswordResetRequestSerializer(data=request.data)
    ser.is_valid(raise_exception=True)
    email = ser.validated_data["email"].strip().lower()
    user = User.objects.filter(email__iexact=email, is_active=True).first()
    if user:
        uid = urlsafe_base64_encode(force_bytes(user.pk))
        token = default_token_generator.make_token(user)
        base = (request.build_absolute_uri("/index.html")).rsplit("/", 1)[0]
        link = f"{base}/index.html?reset={uid}.{token}"
        body = render_to_string("emails/password_reset_fa.txt", {
            "username": user.username, "link": link, "hours": 2,
        })
        try:
            send_mail("بازیابی رمز", body, settings.DEFAULT_FROM_EMAIL, [user.email])
        except Exception:  # noqa: BLE001
            logger.exception("password reset email failed")
    # پاسخ یکسان — بدون افشای وجود ایمیل
    return Response({"detail": "اگر این ایمیل ثبت شده باشد، لینک بازیابی ارسال می‌شود."})


@api_view(["POST"])
@permission_classes([AllowAny])
@throttle_classes([ResetThrottle])
def password_reset_confirm(request):
    ser = PasswordResetConfirmSerializer(data=request.data)
    ser.is_valid(raise_exception=True)
    user = ser.validated_data["user"]
    user.set_password(ser.validated_data["new_password"])
    user.save(update_fields=["password"])
    # توکن پس از تغییر رمز خودبه‌خود نامعتبر می‌شود (توکن‌ساز جنگو)
    return Response({"detail": "رمز عبور بازنشانی شد؛ حالا وارد شو."})
