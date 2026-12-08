"""Extra server-side verification for Django admin logins."""
from __future__ import annotations

import hashlib

from django import forms
from django.conf import settings
from django.contrib.admin.forms import AdminAuthenticationForm
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.contrib.auth.hashers import check_password


def _record_failure(key: str) -> None:
    # Atomic counter: concurrent guesses must not overwrite one another.
    if not cache.add(key, 1, timeout=15 * 60):
        try:
            cache.incr(key)
        except ValueError:
            cache.add(key, 1, timeout=15 * 60)


class AdminSecurityQuestionsForm(AdminAuthenticationForm):
    """Require staff password plus three server-configured secret answers."""

    question_1 = forms.CharField(
        label="اسمت چیه؟", strip=True, max_length=256,
        widget=forms.PasswordInput(attrs={"autocomplete": "off"}),
    )
    question_2 = forms.CharField(
        label="موز اسم سگت چیه؟", strip=True, max_length=256,
        widget=forms.PasswordInput(attrs={"autocomplete": "off"}),
    )
    question_3 = forms.CharField(
        label="موز رمز؟ موز ویژه", strip=True, max_length=256,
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
        key = self._attempt_key()
        attempts = int(cache.get(key, 0) or 0)
        if attempts >= self.max_attempts:
            raise ValidationError("ورود موقتاً قفل شده است؛ ۱۵ دقیقه دیگر تلاش کن.")
        try:
            super().clean()
        except ValidationError:
            _record_failure(key)
            raise

        hashes = [
            str(getattr(settings, f"ADMIN_QUESTION_{i}_ANSWER_HASH", "") or "")
            for i in range(1, 4)
        ]
        answers = [self.cleaned_data.get(f"question_{i}", "") for i in range(1, 4)]
        # Fail closed: no configured answer means no admin login, never silently bypass.
        valid = all(hashes) and all(check_password(answer, encoded) for answer, encoded in zip(answers, hashes))
        if not valid:
            _record_failure(key)
            raise ValidationError("اطلاعات ورود یا پاسخ پرسش‌ها نادرست است.")
        cache.delete(key)
        return self.cleaned_data
