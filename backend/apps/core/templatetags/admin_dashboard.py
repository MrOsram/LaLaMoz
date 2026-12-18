from django import template
from django.contrib.auth import get_user_model

register = template.Library()


@register.simple_tag
def registered_account_count():
    """Number of distinct, non-empty phone numbers linked to user profiles."""
    return (
        get_user_model()._default_manager.exclude(phone_number="")
        .values("phone_number")
        .distinct()
        .count()
    )
