from django import template
from django.conf import settings
from django.contrib.auth import get_user_model

from apps.core import deploy

register = template.Library()


@register.simple_tag
def registered_account_count():
    """Number of all accounts currently stored in the user table."""
    return get_user_model()._default_manager.count()


@register.simple_tag
def deploy_configured():
    """آیا دکمهٔ «بروزرسانی از GitHub» روی این سرور تنظیم شده است؟"""
    return deploy.is_configured()


@register.simple_tag
def deploy_repo():
    return str(getattr(settings, "DEPLOY_GITHUB_REPO", "") or "")


@register.simple_tag
def deploy_ref():
    return str(getattr(settings, "DEPLOY_GITHUB_REF", "") or "main")

