from django.contrib.auth import get_user_model
from django.contrib.auth.hashers import make_password
from django.test import TestCase, override_settings


@override_settings(
    ADMIN_QUESTION_1_ANSWER_HASH=make_password("private answer one which is long"),
)
class AdminQuestionLoginTests(TestCase):
    def setUp(self):
        from django.core.cache import cache
        cache.clear()
        self.user = get_user_model().objects.create_superuser(
            username="admin-question-test", email="admin@example.invalid", password="Strong-admin-Password-88"
        )

    def _login_data(self, *, q1="private answer one which is long"):
        return {
            "username": self.user.username,
            "password": "Strong-admin-Password-88",
            "question_1": q1,
            "next": "/admin/",
        }

    def test_login_form_displays_requested_fields_and_single_security_question(self):
        response = self.client.get("/admin/login/")
        self.assertEqual(response.status_code, 200)
        self.assertContains(response, "نام کاربری (اختیاری)")
        self.assertContains(response, "گذرواژه")
        self.assertContains(response, "اسمت چیه؟")
        self.assertNotContains(response, "موز اسم سگت چیه؟")
        self.assertNotContains(response, "موز رمز؟ موز ویژه")

    def test_valid_staff_password_and_all_answers_allow_admin_login(self):
        response = self.client.post("/admin/login/", self._login_data())
        self.assertEqual(response.status_code, 302)
        self.assertIn("_auth_user_id", self.client.session)

    def test_username_is_optional_when_exactly_one_staff_account_exists(self):
        data = self._login_data()
        data.pop("username")
        response = self.client.post("/admin/login/", data)
        self.assertEqual(response.status_code, 302)
        self.assertIn("_auth_user_id", self.client.session)

    def test_username_is_required_when_multiple_staff_accounts_exist(self):
        get_user_model().objects.create_superuser(
            username="second-admin-question-test", email="admin2@example.invalid", password="Other-Strong-Password-88"
        )
        data = self._login_data()
        data.pop("username")
        response = self.client.post("/admin/login/", data)
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("_auth_user_id", self.client.session)

    def test_wrong_answer_denies_login_even_with_valid_password(self):
        response = self.client.post("/admin/login/", self._login_data(q1="wrong secret answer"))
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("_auth_user_id", self.client.session)

    @override_settings(ADMIN_QUESTION_1_ANSWER_HASH="")
    def test_missing_hashes_fail_closed(self):
        response = self.client.post("/admin/login/", self._login_data())
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("_auth_user_id", self.client.session)

    def test_repeated_wrong_answers_lock_account_for_session_window(self):
        for _ in range(5):
            response = self.client.post("/admin/login/", self._login_data(q1="wrong secret answer"))
            self.assertEqual(response.status_code, 200)
        valid = self.client.post("/admin/login/", self._login_data())
        self.assertEqual(valid.status_code, 200)
        self.assertNotIn("_auth_user_id", self.client.session)
