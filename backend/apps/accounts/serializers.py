from django.contrib.auth import password_validation
from django.contrib.auth.tokens import default_token_generator
from django.utils.encoding import force_str
from django.utils.http import urlsafe_base64_decode
from rest_framework import serializers

from .models import User


class UserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ("username", "email", "display_name", "phone_number", "date_joined")
        read_only_fields = ("username", "date_joined")


_DIGITS = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")


def normalize_phone(value: str) -> str:
    """شمارهٔ موبایل ایران را به شکل یکدست E.164 («+98912…») برمی‌گرداند.

    ارقام فارسی/عربی، فاصله، خط تیره و پیشوندهای ۰، ۰۰، +۹۸ و ۹۸ پذیرفته می‌شوند؛
    هر چیز دیگری (کوتاه/بلند/غیرموبایل) رد می‌شود تا دو حساب با یک شماره ساخته نشود.
    """
    raw = str(value or "").translate(_DIGITS)
    digits = "".join(ch for ch in raw if ch.isdigit())
    if digits.startswith("0098"):
        digits = digits[4:]
    elif digits.startswith("98") and len(digits) == 12:
        digits = digits[2:]
    elif digits.startswith("0"):
        digits = digits[1:]
    if len(digits) != 10 or not digits.startswith("9"):
        raise serializers.ValidationError("شمارهٔ موبایل معتبر نیست؛ مثل ۰۹۱۲۳۴۵۶۷۸۹ وارد کن.")
    return "+98" + digits


class RegisterSerializer(serializers.Serializer):
    username = serializers.CharField(max_length=150)
    password = serializers.CharField(write_only=True, max_length=128)
    email = serializers.EmailField(required=False, allow_blank=True)
    display_name = serializers.CharField(required=False, allow_blank=True, max_length=80)
    # حساب‌سازی از آنبوردینگ: نام + شماره (بدون کد یک‌بارمصرف؛ تأیید شماره در دامنهٔ فعلی نیست)
    phone_number = serializers.CharField(required=False, allow_blank=True, max_length=24)

    def validate_username(self, value):
        value = value.strip()
        # اعتبارسنجی یوزرنیم جنگو (یونیکد/فارسی مجاز)
        from django.contrib.auth.validators import UnicodeUsernameValidator
        UnicodeUsernameValidator()(value)
        if User.objects.filter(username__iexact=value).exists():
            raise serializers.ValidationError("نام کاربری قبلاً گرفته شده.")
        return value

    def validate_email(self, value):
        value = (value or "").strip().lower()
        if value and User.objects.filter(email__iexact=value).exists():
            raise serializers.ValidationError("این ایمیل قبلاً ثبت شده است.")
        return value

    def validate_phone_number(self, value):
        value = (value or "").strip()
        if not value:
            return ""
        normalized = normalize_phone(value)
        if User.objects.filter(phone_number=normalized).exists():
            raise serializers.ValidationError("این شماره قبلاً حساب دارد؛ با همان شماره وارد شو.")
        return normalized

    def validate_password(self, value):
        password_validation.validate_password(value)
        return value

    def create(self, validated):
        return User.objects.create_user(
            username=validated["username"],
            password=validated["password"],
            email=validated.get("email") or None,
            display_name=validated.get("display_name", ""),
            phone_number=validated.get("phone_number", ""),
        )


class LoginSerializer(serializers.Serializer):
    username = serializers.CharField(max_length=150)
    password = serializers.CharField(max_length=128)


class LoginByPhoneSerializer(serializers.Serializer):
    """نام + شماره؛ ورودِ بدون رمز/کد (تصمیم محصول: آنبوردینگ = ثبت‌نام)."""

    display_name = serializers.CharField(max_length=80)
    phone_number = serializers.CharField(max_length=24)

    def validate_display_name(self, value):
        value = (value or "").strip()
        if not value:
            raise serializers.ValidationError("نام را وارد کن.")
        return value

    def validate_phone_number(self, value):
        return normalize_phone(value)


class PasswordChangeSerializer(serializers.Serializer):
    current_password = serializers.CharField(max_length=128)
    new_password = serializers.CharField(max_length=128)

    def validate_new_password(self, value):
        user = self.context["request"].user
        password_validation.validate_password(value, user)
        return value


class PasswordResetRequestSerializer(serializers.Serializer):
    email = serializers.EmailField()


class PasswordResetConfirmSerializer(serializers.Serializer):
    uid = serializers.CharField(max_length=64)
    token = serializers.CharField(max_length=128)
    new_password = serializers.CharField(max_length=128)

    def validate(self, attrs):
        try:
            uid = force_str(urlsafe_base64_decode(attrs["uid"]))
            user = User.objects.get(pk=uid, is_active=True)
        except (ValueError, TypeError, OverflowError, User.DoesNotExist):
            raise serializers.ValidationError({"detail": "لینک بازیابی معتبر نیست."})
        if not default_token_generator.check_token(user, attrs["token"]):
            raise serializers.ValidationError({"detail": "لینک بازیابی نامعتبر است یا منقضی شده."})
        password_validation.validate_password(attrs["new_password"], user)
        attrs["user"] = user
        return attrs
