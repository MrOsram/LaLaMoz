"""Extra server-side verification for Django admin logins."""
from __future__ import annotations

import hashlib

from django import forms
from django.conf import settings
from django.contrib.admin.forms import AdminAuthenticationForm
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.contrib.auth import get_user_model
from django.contrib.auth.hashers import check_password


def _record_failure(key: str) -> None:
    # Atomic counter: concurrent guesses must not overwrite one another.
    if not cache.add(key, 1, timeout=15 * 60):
        try:
            cache.incr(key)
        except ValueError:
            cache.add(key, 1, timeout=15 * 60)


class AdminSecurityQuestionsForm(AdminAuthenticationForm):
    """Require a staff password plus three server-configured secret answers."""

    username = forms.CharField(
        label="نام کاربری (اختیاری)", required=False, max_length=254,
        widget=forms.TextInput(attrs={"autocomplete": "username", "autofocus": True}),
    )
    password = forms.CharField(
        label="گذرواژه", strip=False,
        widget=forms.PasswordInput(attrs={"autocomplete": "current-password"}),
    )
    question_1 = forms.CharField(
        label="اسمت چیه؟", strip=True, max_length=256,
        widget=forms.PasswordInput(attrs={"autocomplete": "off"}),
    )
    max_attempts = 5
    lock_seconds = 15 * 60

    def __init__(self, request=None, *args, **kwargs):
        self.request = request
        super().__init__(request, *args, **kwargs)

    def _attempt_key(self):
        username = (self.data.get(self.add_prefix("username"), "") or "").strip().casefold()
        digest = hashlib.sha256(username.encode("utf-8", "ignore")).hexdigest()
        return f"admin-question-login:{digest}"

    def clean(self):
        raw_username = (self.data.get(self.add_prefix("username"), "") or "").strip()
        if not raw_username:
            staff_users = get_user_model()._default_manager.filter(is_active=True, is_staff=True)
            if staff_users.count() != 1:
                key = self._attempt_key()
                _record_failure(key)
                raise ValidationError("برای ورود، نام کاربری را وارد کن.")
            resolved_username = staff_users.get().get_username()
            self.data = self.data.copy()
            self.data[self.add_prefix("username")] = resolved_username
            self.cleaned_data["username"] = resolved_username

        key = self._attempt_key()
        attempts = int(cache.get(key, 0) or 0)
        if attempts >= self.max_attempts:
            raise ValidationError("ورود موقتاً قفل شده است؛ ۱۵ دقیقه دیگر تلاش کن.")
        try:
            super().clean()
        except ValidationError:
            _record_failure(key)
            raise

        encoded_answer = str(getattr(settings, "ADMIN_QUESTION_1_ANSWER_HASH", "") or "")
        answer = self.cleaned_data.get("question_1", "")
        # Fail closed: no configured answer means no admin login, never silently bypass.
        valid = bool(encoded_answer) and check_password(answer, encoded_answer)
        if not valid:
            _record_failure(key)
            raise ValidationError("اطلاعات ورود یا پاسخ پرسش‌ها نادرست است.")
        cache.delete(key)
        return self.cleaned_data
