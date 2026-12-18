"""Creation and lookup helpers for passwordless phone-linked profiles."""
from __future__ import annotations

from hashlib import sha256
from uuid import uuid4

from django.db import connection, transaction

from .models import User

# Internal server-side cap. It is deliberately not returned in API responses or UI copy.
_MAX_PROFILES_PER_PHONE = 10


class PhoneProfileLimitReached(Exception):
    """The phone already has the maximum number of linked profiles."""


class PhoneProfileSignupClosed(Exception):
    """No matching profile exists and account creation is disabled."""


class PhoneProfileInactive(Exception):
    """The requested phone/name identity exists but has been deactivated."""


def _lock_phone(phone: str) -> None:
    """Serialize profile creation for the same phone across PostgreSQL workers."""
    if connection.vendor != "postgresql":
        return
    lock_key = int.from_bytes(sha256(phone.encode("utf-8")).digest()[:8], "big", signed=True)
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(%s)", [lock_key])


def _next_onboarding_username(phone: str) -> str:
    base = "u" + phone.lstrip("+")
    if not User.objects.filter(username__iexact=base).exists():
        return base
    while True:
        candidate = f"{base}_{uuid4().hex[:10]}"
        if not User.objects.filter(username__iexact=candidate).exists():
            return candidate


def get_or_create_phone_profile(phone: str, display_name: str, *, allow_create: bool = True) -> tuple[User, bool]:
    """Reuse the exact phone/name identity or create another profile for that phone."""
    with transaction.atomic():
        _lock_phone(phone)
        existing = User.objects.filter(phone_number=phone, display_name=display_name).order_by("pk").first()
        if existing is not None:
            if not existing.is_active:
                raise PhoneProfileInactive
            return existing, False

        if not allow_create:
            raise PhoneProfileSignupClosed
        if User.objects.filter(phone_number=phone).count() >= _MAX_PROFILES_PER_PHONE:
            raise PhoneProfileLimitReached

        user = User.objects.create_user(
            username=_next_onboarding_username(phone),
            display_name=display_name,
            phone_number=phone,
        )
        return user, True


def create_registered_profile(validated: dict) -> User:
    """Create a standard registration, sharing the same per-phone ceiling."""
    phone = validated.get("phone_number") or ""
    if not phone:
        return User.objects.create_user(**validated)

    with transaction.atomic():
        _lock_phone(phone)
        if User.objects.filter(phone_number=phone).count() >= _MAX_PROFILES_PER_PHONE:
            raise PhoneProfileLimitReached
        return User.objects.create_user(**validated)
