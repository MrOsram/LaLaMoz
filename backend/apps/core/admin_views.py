"""ویوهای پنل مدیریت برای دکمهٔ «بروزرسانی از GitHub».

- `admin_deploy_trigger` (POST): فقط ابرکاربر؛ workflow دیپلوی را روشن
  می‌کند و به داشبورد برمی‌گردد (PRG + پیام فارسی).
- `admin_deploy_status` (GET): فقط ابرکاربر؛ JSON وضعیت آخرین اجرا برای
  نمایش زنده و خودکار در داشبورد (polling هر ۱۵ ثانیه).

هر دو CSRF-محافظت‌شده‌اند (میان‌افزار استاندارد جنگو) و هیچ ورودی
کاربر به دستور/URL تبدیل نمی‌شود.
"""
from __future__ import annotations

from django.contrib import messages
from django.http import HttpResponseForbidden, JsonResponse
from django.shortcuts import redirect
from django.urls import reverse
from django.views.decorators.http import require_GET, require_POST

from . import deploy


def _is_superuser(request) -> bool:
    user = getattr(request, "user", None)
    return bool(user and user.is_authenticated and user.is_superuser)


@require_POST
def admin_deploy_trigger(request):
    if not _is_superuser(request):
        return HttpResponseForbidden("فقط ابرکاربر می‌تواند بروزرسانی را شروع کند.")
    result = deploy.trigger_deploy()
    if result.ok:
        text = result.message
        if result.run_url:
            text += f" مشاهدهٔ پیشرفت: {result.run_url}"
        messages.success(request, text)
    else:
        messages.error(request, result.message)
    return redirect(reverse("admin:index"))


@require_GET
def admin_deploy_status(request):
    if not _is_superuser(request):
        return JsonResponse({"detail": "فقط ابرکاربر می‌تواند وضعیت را ببیند."}, status=403)
    return JsonResponse(deploy.latest_run_status())
