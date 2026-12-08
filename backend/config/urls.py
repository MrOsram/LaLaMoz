from django.conf import settings
from django.contrib import admin
from django.urls import include, path, re_path

from .admin_forms import AdminSecurityQuestionsForm

# Django's existing admin login stays staff/password protected and gains 3 extra checks.
admin.site.login_form = AdminSecurityQuestionsForm
admin.site.login_template = "admin/login_questions.html"

urlpatterns = [
    path(getattr(settings, "ADMIN_URL", "admin/"), admin.site.urls),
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
