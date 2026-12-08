from django import template
from django.contrib.auth import get_user_model

register = template.Library()


@register.simple_tag
def registered_account_count():
    """Number of all accounts currently stored in the user table."""
    return get_user_model()._default_manager.count()
