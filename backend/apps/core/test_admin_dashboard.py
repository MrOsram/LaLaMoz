from django.contrib import admin
from django.contrib.auth import get_user_model
from django.test import TestCase
from django.urls import reverse


class AdminDashboardTests(TestCase):
    def setUp(self):
        self.staff = get_user_model().objects.create_superuser(
            username="dashboard-admin", email="dashboard@example.invalid", password="Strong-admin-Password-88"
        )
        self.client.force_login(self.staff)

    def test_dashboard_displays_only_registered_account_total(self):
        get_user_model().objects.create_user(
            username="regular-account", email="regular@example.invalid", password="Strong-user-Password-88"
        )
        response = self.client.get(reverse("admin:index"))
        self.assertEqual(response.status_code, 200)
        self.assertContains(response, "تعداد حساب‌های ساخته‌شده")
        self.assertContains(response, "2")
        self.assertNotContains(response, "کاربران")
        self.assertEqual(response.context["app_list"], [])

    def test_no_models_are_exposed_in_admin_registry(self):
        self.assertEqual(admin.site._registry, {})
