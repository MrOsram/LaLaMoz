from django.conf import settings
from django.contrib import admin
from django.urls import include, path, re_path

from .admin_forms import AdminPasswordLoginForm

# Keep Django's staff/password authentication; the login form exposes only password.
admin.site.login_form = AdminPasswordLoginForm
admin.site.login_template = "admin/login_questions.html"
admin.site.index_template = "admin/index.html"
# This panel is intentionally read-only and limited to the account count.
admin.site._registry.clear()

# دکمهٔ «بروزرسانی از GitHub» — زیر همان پیشوند ادمین، فقط ابرکاربر (apps.core.admin_views).
from apps.core.admin_views import admin_deploy_status, admin_deploy_trigger

_admin_prefix = getattr(settings, "ADMIN_URL", "admin/").rstrip("/") + "/"

urlpatterns = [
    # مسیرهای دکمهٔ بروزرسانی باید پیش از admin.site.urls بیایند؛ وگرنه
    # catch_all ادمین آن‌ها را می‌بلعد و 404 می‌دهد.
    path(f"{_admin_prefix}deploy/trigger/", admin_deploy_trigger, name="admin-deploy-trigger"),
    path(f"{_admin_prefix}deploy/status/", admin_deploy_status, name="admin-deploy-status"),
    path(_admin_prefix, admin.site.urls),
    path("api/v1/", include("apps.core.urls")),
    path("api/v1/auth/", include("apps.accounts.urls")),
    path("api/v1/", include("apps.appstate.urls")),
    path("api/v1/ai/", include("apps.aiproxy.urls")),
    path("api/v1/commitments/", include("apps.commitments.urls")),
    path("api/v1/arman/", include("apps.arman.urls")),
]

if settings.SERVE_FRONTEND:
    # فقط توسعه/پیش‌نمایش: در production این کار با Nginx انجام می‌شود.
    from apps.core.views import serve_frontend
    urlpatterns += [re_path(r"^(?P<path>.*)$", serve_frontend, name="frontend")]
