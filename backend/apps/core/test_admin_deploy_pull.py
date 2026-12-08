"""تست حالت «pull» — بروزرسانی بدون توکن.

قاعده‌ها:
- دکمه هیچ تماس شبکه‌ای نمی‌زند؛ فقط یک فایل نشانه (نام ثابت) می‌سازد.
- هیچ ورودی کاربر در نام/محتوای فایل درخواست نمی‌نشیند.
- وضعیت از فایل وضعیتِ نوشته‌شده توسط اسکریپت سرور خوانده می‌شود.
- اجرای بی‌پاسخ (stale) درست تشخیص داده می‌شود.
"""
import json
import tempfile
from pathlib import Path
from unittest import mock

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.urls import reverse

from apps.core import deploy


class PullModeTests(TestCase):
    def setUp(self):
        cache.clear()
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.req_dir = self.root / "requests"
        self.status = self.root / "update-status.json"
        self.settings_ctx = override_settings(
            DEPLOY_MODE="pull",
            DEPLOY_ENABLED=True,
            DEPLOY_AUTO_PULL=True,
            DEPLOY_REQUEST_DIR=str(self.req_dir),
            DEPLOY_STATUS_FILE=str(self.status),
        )
        self.settings_ctx.enable()
        self.admin = get_user_model().objects.create_superuser(
            username="pull-admin", email="pull@example.invalid", password="Strong-admin-Password-88"
        )
        self.client.force_login(self.admin)

    def tearDown(self):
        self.settings_ctx.disable()
        self.tmp.cleanup()
        cache.clear()

    # ── فعال بودن ───────────────────────────────────────────────────────
    def test_configured_without_token(self):
        self.assertTrue(deploy.is_configured())
        self.assertEqual(deploy.deploy_mode(), "pull")

    @override_settings(DEPLOY_ENABLED=False)
    def test_disabled_flag_blocks(self):
        self.assertFalse(deploy.is_configured())

    # ── ثبت درخواست ─────────────────────────────────────────────────────
    def test_button_creates_request_file_without_network(self):
        with mock.patch("apps.core.deploy.httpx.post") as post, \
                mock.patch("apps.core.deploy.httpx.get") as get:
            resp = self.client.post(reverse("admin-deploy-trigger"), follow=True)
        post.assert_not_called()
        get.assert_not_called()
        self.assertEqual(resp.status_code, 200)
        self.assertContains(resp, "در صف اجرا")
        request = self.req_dir / "update.request"
        self.assertTrue(request.exists())
        # محتوا فقط زمان است — هیچ ورودی کاربر
        self.assertNotIn("<", request.read_text(encoding="utf-8"))

    def test_request_name_is_fixed_regardless_of_payload(self):
        with mock.patch("apps.core.deploy.httpx.post"):
            self.client.post(reverse("admin-deploy-trigger"),
                             {"repo": "../../etc/passwd", "branch": "; rm -rf /"})
        files = [p.name for p in self.req_dir.iterdir()]
        self.assertEqual(files, ["update.request"])

    def test_second_request_while_pending_is_rejected(self):
        self.client.post(reverse("admin-deploy-trigger"))
        resp = self.client.post(reverse("admin-deploy-trigger"), follow=True)
        self.assertContains(resp, "در صف اجرا است")

    # ── جلوگیری از اجرای هم‌زمان ────────────────────────────────────────
    def test_running_deploy_blocks_new_request(self):
        from datetime import datetime, timezone
        self.status.write_text(json.dumps({
            "state": "running", "message": "در حال نصب…", "finished": False,
            "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }), encoding="utf-8")
        resp = self.client.post(reverse("admin-deploy-trigger"), follow=True)
        self.assertContains(resp, "در جریان است")
        self.assertFalse((self.req_dir / "update.request").exists())

    # ── خواندن وضعیت ────────────────────────────────────────────────────
    def test_status_done_from_file(self):
        self.status.write_text(json.dumps({
            "state": "done", "message": "بروزرسانی با موفقیت انجام شد.",
            "sha": "30d6498bdf5b427dc911e0276f9156251334b16c",
            "repo": "MrOsram/LaLaMoz", "branch": "main",
            "started_at": "2026-12-08T10:00:00Z", "updated_at": "2026-12-08T10:04:00Z",
            "finished": True, "log": "/opt/aop/shared/update.log",
        }), encoding="utf-8")
        body = self.client.get(reverse("admin-deploy-status")).json()
        self.assertEqual(body["status"], "completed")
        self.assertEqual(body["conclusion"], "success")
        self.assertTrue(body["head_sha"].startswith("30d6498b"))
        self.assertEqual(body["mode"], "pull")

    def test_status_failure_from_file(self):
        self.status.write_text(json.dumps({
            "state": "failed", "message": "بروزرسانی ناموفق بود؛ نسخهٔ قبلی بازگردانده شد.",
            "finished": True, "updated_at": "2026-12-08T10:04:00Z",
        }), encoding="utf-8")
        body = self.client.get(reverse("admin-deploy-status")).json()
        self.assertEqual(body["conclusion"], "failure")

    def test_status_no_runs_when_no_file(self):
        body = self.client.get(reverse("admin-deploy-status")).json()
        self.assertEqual(body["status"], "no_runs")

    def test_pending_request_shows_queued(self):
        (self.req_dir).mkdir(parents=True, exist_ok=True)
        (self.req_dir / "update.request").write_text("requested_at=1\n", encoding="utf-8")
        body = self.client.get(reverse("admin-deploy-status")).json()
        self.assertEqual(body["status"], "queued")

    def test_pending_request_overrides_previous_success(self):
        # اجرای قبلی موفق بوده؛ درخواست تازه هنوز شروع نشده → باید «در صف» دیده شود
        self.status.write_text(json.dumps({
            "state": "done", "message": "قبلی موفق", "finished": True,
            "updated_at": "2026-12-08T10:00:00Z",
        }), encoding="utf-8")
        self.req_dir.mkdir(parents=True, exist_ok=True)
        (self.req_dir / "update.request").write_text("requested_at=1\n", encoding="utf-8")
        body = self.client.get(reverse("admin-deploy-status")).json()
        self.assertEqual(body["status"], "queued")
        self.assertIsNone(body["conclusion"])

    @override_settings(DEPLOY_STALE_SECONDS=60)
    def test_stale_running_is_detected(self):
        self.status.write_text(json.dumps({
            "state": "running", "message": "در حال نصب…", "finished": False,
            "updated_at": "2020-01-01T00:00:00Z",   # بسیار قدیمی
        }), encoding="utf-8")
        body = self.client.get(reverse("admin-deploy-status")).json()
        self.assertEqual(body["status"], "stale")

    def test_corrupt_status_file_is_handled(self):
        self.status.write_text("not json{{", encoding="utf-8")
        body = self.client.get(reverse("admin-deploy-status")).json()
        self.assertEqual(body["status"], "unknown")

    # ── دسترسی ──────────────────────────────────────────────────────────
    def test_plain_staff_cannot_trigger_in_pull_mode(self):
        staff = get_user_model().objects.create_user(
            username="pull-staff", email="pullstaff@example.invalid",
            password="Strong-staff-Password-88", is_staff=True,
        )
        self.client.force_login(staff)
        resp = self.client.post(reverse("admin-deploy-trigger"))
        self.assertEqual(resp.status_code, 403)
        self.assertFalse((self.req_dir / "update.request").exists())

    def test_write_failure_gives_actionable_message(self):
        # پوشه‌ای که نمی‌توان در آن نوشت
        blocker = self.root / "blocked"
        blocker.write_text("x", encoding="utf-8")
        with override_settings(DEPLOY_REQUEST_DIR=str(blocker / "requests")):
            resp = self.client.post(reverse("admin-deploy-trigger"), follow=True)
        self.assertContains(resp, "setup-auto-pull.sh")
