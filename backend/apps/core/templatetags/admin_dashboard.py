from django import template
from django.contrib.auth import get_user_model

register = template.Library()


@register.simple_tag
def registered_account_count():
    """Number of all accounts currently stored in the user table."""
    return get_user_model()._default_manager.count()


@register.simple_tag
def registered_account_names():
    """Display names of all registered accounts (falls back to username)."""
    User = get_user_model()
    names = []
    for u in User._default_manager.only("display_name", "username").all():
        n = (u.display_name or "").strip() or u.username
        if n:
            names.append(n)
    return names
