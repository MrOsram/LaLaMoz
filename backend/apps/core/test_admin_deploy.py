"""تست دکمهٔ «بروزرسانی از GitHub» در پنل مدیریت.

قاعده‌های امنیتی که این تست‌ها قفل می‌کنند:
- فقط ابرکاربر می‌تواند تریگر کند (کاربر staff معمولی: 403).
- بدون توکن/مخزن، هیچ درخواستی به GitHub نمی‌رود.
- توکن هرگز در پاسخ/لاگ/URL نمی‌آید و ref/repo فقط از تنظیمات سرور می‌آید.
- داشبورد بدون رگرسیون همان «فقط تعداد حساب‌ها» می‌ماند و app_list خالی است.
"""
from unittest import mock

import httpx
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.urls import reverse

from apps.core import deploy

ADMIN_DEPLOY_SETTINGS = dict(
    DEPLOY_MODE="dispatch",   # این کلاس حالت GitHub Actions را می‌سنجد
    DEPLOY_GITHUB_REPO="MrOsram/LaLaMoz",
    DEPLOY_GITHUB_WORKFLOW="deploy-vps.yml",
    DEPLOY_GITHUB_REF="main",
    DEPLOY_GITHUB_TOKEN="ghp_test_token_do_not_leak",
    DEPLOY_GITHUB_API="https://api.github.com",
)


class _Resp:
    def __init__(self, status_code: int, payload=None):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        return self._payload


class AdminDeployButtonTests(TestCase):
    def setUp(self):
        cache.clear()
        User = get_user_model()
        self.superuser = User.objects.create_superuser(
            username="deploy-admin", email="deploy@example.invalid", password="Strong-admin-Password-88"
        )
        self.staff = User.objects.create_user(
            username="plain-staff", email="staff@example.invalid",
            password="Strong-staff-Password-88", is_staff=True,
        )
        self.url = reverse("admin-deploy-trigger")
        self.status_url = reverse("admin-deploy-status")

    def tearDown(self):
        cache.clear()

    # ── دسترسی ──────────────────────────────────────────────────────────
    def test_anonymous_cannot_trigger(self):
        resp = self.client.post(self.url)
        self.assertIn(resp.status_code, (302, 403))
        if resp.status_code == 302:
            self.assertIn("/login", resp["Location"])

    def test_staff_without_superuser_cannot_trigger(self):
        self.client.force_login(self.staff)
        with mock.patch("apps.core.deploy.httpx.post") as post:
            resp = self.client.post(self.url)
        self.assertEqual(resp.status_code, 403)
        post.assert_not_called()

    def test_staff_without_superuser_cannot_read_status(self):
        self.client.force_login(self.staff)
        self.assertEqual(self.client.get(self.status_url).status_code, 403)

    def test_get_is_not_allowed_on_trigger(self):
        self.client.force_login(self.superuser)
        self.assertEqual(self.client.get(self.url).status_code, 405)

    def test_post_requires_csrf(self):
        # کلاینت تست به‌طور پیش‌فرض CSRF را چک نمی‌کند؛ اینجا اجباری می‌شود.
        self.client.force_login(self.superuser)
        client = self.client_class(enforce_csrf_checks=True)
        client.force_login(self.superuser)
        resp = client.post(self.url)
        self.assertEqual(resp.status_code, 403)

    # ── رفتار بدون تنظیمات ───────────────────────────────────────────────
    @override_settings(DEPLOY_MODE="dispatch", DEPLOY_ENABLED=True, DEPLOY_GITHUB_TOKEN="", DEPLOY_GITHUB_REPO="")
    def test_unconfigured_makes_no_network_call(self):
        self.client.force_login(self.superuser)
        with mock.patch("apps.core.deploy.httpx.post") as post, \
                mock.patch("apps.core.deploy.httpx.get") as get:
            resp = self.client.post(self.url, follow=True)
        self.assertEqual(resp.status_code, 200)
        post.assert_not_called()
        get.assert_not_called()
        self.assertContains(resp, "تنظیم نشده")

    @override_settings(**{**ADMIN_DEPLOY_SETTINGS, "DEPLOY_ENABLED": False})
    def test_disabled_flag_blocks_trigger(self):
        self.assertFalse(deploy.is_configured())
        self.client.force_login(self.superuser)
        with mock.patch("apps.core.deploy.httpx.post") as post:
            resp = self.client.post(self.url, follow=True)
        post.assert_not_called()
        self.assertContains(resp, "تنظیم نشده")

    # ── مسیر موفق ────────────────────────────────────────────────────────
    @override_settings(**ADMIN_DEPLOY_SETTINGS)
    def test_superuser_triggers_workflow_dispatch(self):
        self.client.force_login(self.superuser)
        get_resp = _Resp(200, {"workflow_runs": [{
            "status": "completed", "conclusion": "success", "head_branch": "main",
            "html_url": "https://github.com/MrOsram/LaLaMoz/actions/runs/1",
        }]})
        with mock.patch("apps.core.deploy.httpx.get", return_value=get_resp) as get, \
                mock.patch("apps.core.deploy.httpx.post", return_value=_Resp(204)) as post:
            resp = self.client.post(self.url, follow=True)

        self.assertEqual(resp.status_code, 200)
        self.assertContains(resp, "بروزرسانی شروع شد")
        post.assert_called_once()
        args, kwargs = post.call_args
        self.assertTrue(args[0].endswith("/repos/MrOsram/LaLaMoz/actions/workflows/deploy-vps.yml/dispatches"))
        self.assertEqual(kwargs["json"], {"ref": "main"})  # ref فقط از تنظیمات
        # توکن در هدر می‌رود، نه در بدنه/URL
        self.assertIn("Authorization", kwargs["headers"])
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer ghp_test_token_do_not_leak")
        self.assertNotIn("ghp_test_token_do_not_leak", args[0])
        self.assertNotIn("ghp_test_token_do_not_leak", str(resp.content))
        get.assert_called()  # بررسی اجرای در جریان

    @override_settings(**ADMIN_DEPLOY_SETTINGS)
    def test_running_workflow_is_not_duplicated(self):
        self.client.force_login(self.superuser)
        get_resp = _Resp(200, {"workflow_runs": [{
            "status": "in_progress", "conclusion": None, "head_branch": "main",
            "html_url": "https://github.com/MrOsram/LaLaMoz/actions/runs/2",
        }]})
        with mock.patch("apps.core.deploy.httpx.get", return_value=get_resp), \
                mock.patch("apps.core.deploy.httpx.post", return_value=_Resp(204)) as post:
            resp = self.client.post(self.url, follow=True)
        post.assert_not_called()
        self.assertContains(resp, "در جریان است")

    @override_settings(**ADMIN_DEPLOY_SETTINGS)
    def test_double_click_is_rate_limited(self):
        self.client.force_login(self.superuser)
        get_resp = _Resp(200, {"workflow_runs": []})
        post_resp = _Resp(204)
        with mock.patch("apps.core.deploy.httpx.get", return_value=get_resp), \
                mock.patch("apps.core.deploy.httpx.post", return_value=post_resp) as post:
            first = self.client.post(self.url, follow=True)
            # قفل بعد از اتمام درخواست آزاد می‌شود؛ برای سنجش ضدکلیکِ هم‌زمان
            # قفل را دستی می‌گذاریم تا حالت «در حال ثبت» شبیه‌سازی شود.
            cache.set("deploy-trigger-lock", "1", timeout=60)
            second = self.client.post(self.url, follow=True)
        self.assertContains(first, "بروزرسانی شروع شد")
        self.assertContains(second, "چند لحظه پیش ثبت شده")
        self.assertEqual(post.call_count, 1)

    # ── خطاهای GitHub ────────────────────────────────────────────────────
    @override_settings(**ADMIN_DEPLOY_SETTINGS)
    def test_bad_token_reports_persian_error_without_leaking(self):
        self.client.force_login(self.superuser)
        with mock.patch("apps.core.deploy.httpx.get", return_value=_Resp(200, {"workflow_runs": []})), \
                mock.patch("apps.core.deploy.httpx.post", return_value=_Resp(401)):
            resp = self.client.post(self.url, follow=True)
        self.assertContains(resp, "GitHub درخواست را رد کرد")
        self.assertNotIn("ghp_test_token_do_not_leak", str(resp.content))

    @override_settings(**ADMIN_DEPLOY_SETTINGS)
    def test_network_error_is_handled(self):
        self.client.force_login(self.superuser)
        with mock.patch("apps.core.deploy.httpx.get", side_effect=httpx.ConnectError("boom")), \
                mock.patch("apps.core.deploy.httpx.post", side_effect=httpx.ConnectError("boom")):
            resp = self.client.post(self.url, follow=True)
        self.assertEqual(resp.status_code, 200)
        self.assertContains(resp, "ارتباط با GitHub برقرار نشد")

    # ── وضعیت ────────────────────────────────────────────────────────────
    @override_settings(**ADMIN_DEPLOY_SETTINGS)
    def test_status_endpoint_returns_run_summary(self):
        self.client.force_login(self.superuser)
        get_resp = _Resp(200, {"workflow_runs": [{
            "status": "completed", "conclusion": "success", "head_branch": "main",
            "head_sha": "0c7ab0dacad5fb02727f614a722ead2271112907",
            "html_url": "https://github.com/MrOsram/LaLaMoz/actions/runs/3",
            "event": "workflow_dispatch", "created_at": "2026-12-08T10:00:00Z",
        }]})
        with mock.patch("apps.core.deploy.httpx.get", return_value=get_resp):
            resp = self.client.get(self.status_url)
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["status"], "completed")
        self.assertEqual(body["conclusion"], "success")
        self.assertEqual(body["head_sha"], "0c7ab0da")
        self.assertNotIn("ghp_test_token_do_not_leak", resp.content.decode())

    @override_settings(DEPLOY_MODE="dispatch", DEPLOY_ENABLED=True, DEPLOY_GITHUB_TOKEN="", DEPLOY_GITHUB_REPO="")
    def test_status_endpoint_when_unconfigured(self):
        self.client.force_login(self.superuser)
        body = self.client.get(self.status_url).json()
        self.assertEqual(body, {"configured": False})


class DeployStatusAuthErrorTests(TestCase):
    def setUp(self):
        self.admin = get_user_model().objects.create_superuser(
            username="status-admin", email="status@example.invalid", password="Strong-admin-Password-88"
        )
        self.client.force_login(self.admin)

    @override_settings(**ADMIN_DEPLOY_SETTINGS)
    def test_bad_token_is_reported_in_status(self):
        with mock.patch("apps.core.deploy.httpx.get", return_value=_Resp(401)):
            body = self.client.get(reverse("admin-deploy-status")).json()
        self.assertEqual(body["status"], "auth_error")
        self.assertIn("DEPLOY_GITHUB_TOKEN", body["message"])
        self.assertNotIn("ghp_test_token_do_not_leak", str(body))


class DeployApiBaseTests(TestCase):
    """آدرس API فقط https و از تنظیمات؛ هرگز از ورودی کاربر."""

    def _base(self, value):
        from django.test import override_settings
        with override_settings(DEPLOY_GITHUB_API=value):
            return deploy._api_base()

    def test_default_is_github(self):
        self.assertEqual(self._base(""), "https://api.github.com")

    def test_https_proxy_is_allowed(self):
        self.assertEqual(self._base("https://gh-proxy.example.com/"), "https://gh-proxy.example.com")

    def test_plain_http_is_rejected(self):
        self.assertEqual(self._base("http://evil.example.com"), "https://api.github.com")

    def test_ref_and_repo_from_settings_only(self):
        from django.test import override_settings
        # مقدار مخرب در تنظیمات، غیرفعال می‌شود (اعتبارسنجی الگو)
        with override_settings(DEPLOY_MODE="dispatch", DEPLOY_GITHUB_TOKEN="t", DEPLOY_GITHUB_REPO="owner/repo; rm -rf /"):
            self.assertFalse(deploy.is_configured())
        with override_settings(DEPLOY_MODE="dispatch", DEPLOY_GITHUB_TOKEN="t", DEPLOY_GITHUB_REPO="owner/repo",
                               DEPLOY_GITHUB_REF="../../etc/passwd"):
            self.assertFalse(deploy.is_configured())


class AdminDashboardUnchangedTests(TestCase):
    """داشبورد همچنان «فقط تعداد حساب‌ها» است؛ دکمه آن را شلوغ/باز نمی‌کند."""

    def setUp(self):
        User = get_user_model()
        self.admin = User.objects.create_superuser(
            username="dash-admin", email="dash@example.invalid", password="Strong-admin-Password-88"
        )
        self.client.force_login(self.admin)

    @override_settings(**ADMIN_DEPLOY_SETTINGS)
    def test_dashboard_shows_button_only_for_superuser(self):
        resp = self.client.get(reverse("admin:index"))
        self.assertEqual(resp.status_code, 200)
        self.assertContains(resp, "بروزرسانی از GitHub")
        self.assertContains(resp, "بروزرسانی VPS با آخرین تغییرات GitHub")  # دکمه واقعی
        self.assertContains(resp, "MrOsram/LaLaMoz")                     # مخزن از تنظیمات
        self.assertNotContains(resp, "ghp_test_token_do_not_leak")        # توکن هرگز در HTML
        self.assertContains(resp, reverse("admin-deploy-trigger"))
        self.assertEqual(resp.context["app_list"], [])

    @override_settings(DEPLOY_MODE="dispatch", DEPLOY_ENABLED=True, DEPLOY_GITHUB_TOKEN="", DEPLOY_GITHUB_REPO="")
    def test_dashboard_explains_setup_when_unconfigured(self):
        resp = self.client.get(reverse("admin:index"))
        self.assertContains(resp, "دکمهٔ بروزرسانی روی این سرور فعال نیست")
        self.assertNotContains(resp, "بروزرسانی VPS با آخرین تغییرات GitHub")

    @override_settings(**ADMIN_DEPLOY_SETTINGS)
    def test_plain_staff_does_not_see_button(self):
        User = get_user_model()
        staff = User.objects.create_user(
            username="plain-staff-2", email="s2@example.invalid",
            password="Strong-staff-Password-88", is_staff=True,
        )
        self.client.force_login(staff)
        resp = self.client.get(reverse("admin:index"))
        self.assertEqual(resp.status_code, 200)
        self.assertNotContains(resp, "بروزرسانی از GitHub")
