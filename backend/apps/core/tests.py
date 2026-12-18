"""Health-check و سرو امن فرانت‌اند در حالت توسعه."""
import tempfile
from pathlib import Path

from django.test import TestCase, override_settings


class HealthTests(TestCase):
    def test_health_ok_without_auth(self):
        resp = self.client.get("/api/v1/health/")
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["status"], "ok")
        self.assertTrue(body["db"])
        self.assertEqual(body["auth"], "required")
        self.assertIn("ai_proxy", body)
        self.assertTrue(body["registration"])  # دروازهٔ ورود تب ثبت‌نام را نشان می‌دهد


@override_settings(ROOT_URLCONF="apps.core.test_urls", SERVE_FRONTEND=True)
class FrontendServeTests(TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        (root / "index.html").write_text("<html>ok</html>", encoding="utf-8")
        (root / "assets" / "js").mkdir(parents=True)
        (root / "assets" / "js" / "app.js").write_text("console.log(1)", encoding="utf-8")
        (root / "secret.md").write_text("private", encoding="utf-8")
        (root / "backend").mkdir()
        (root / "backend" / ".env").write_text("SECRET=1", encoding="utf-8")
        self.settings_ctx = override_settings(FRONTEND_ROOT=str(root))
        self.settings_ctx.enable()

    def tearDown(self):
        self.settings_ctx.disable()
        self.tmp.cleanup()

    def test_root_serves_index(self):
        resp = self.client.get("/")
        self.assertEqual(resp.status_code, 200)
        self.assertIn(b"ok", resp.content)
        self.assertEqual(resp["Cache-Control"], "no-cache")

    def test_asset_served(self):
        resp = self.client.get("/assets/js/app.js")
        self.assertEqual(resp.status_code, 200)
        self.assertIn("javascript", resp["Content-Type"])

    def test_water_video_served(self):
        (Path(self.tmp.name) / "WATER.mp4").write_bytes(b"\x00\x00\x00\x18ftypmp42")
        resp = self.client.get("/WATER.mp4")
        self.assertEqual(resp.status_code, 200)
        self.assertIn("video/mp4", resp["Content-Type"])

    def test_quick_access_music_served(self):
        (Path(self.tmp.name) / "S.opus").write_bytes(b"OggS")
        resp = self.client.get("/S.opus")
        self.assertEqual(resp.status_code, 200)
        self.assertIn("audio/ogg", resp["Content-Type"])

    def test_embedded_game_and_assets_served(self):
        game = Path(self.tmp.name) / "game"
        (game / "assets").mkdir(parents=True)
        (game / "index.html").write_text("<html>game</html>", encoding="utf-8")
        (game / "assets" / "bundle.js").write_text("window.game = true", encoding="utf-8")
        root = self.client.get("/game/")
        page = self.client.get("/game/index.html")
        asset = self.client.get("/game/assets/bundle.js")
        self.assertEqual(root.status_code, 200, "the standalone game's manifest start_url must resolve")
        self.assertIn(b"game", root.content)
        self.assertEqual(page.status_code, 200)
        self.assertIn(b"game", page.content)
        self.assertEqual(asset.status_code, 200)
        self.assertIn("javascript", asset["Content-Type"])

    def test_sensitive_paths_blocked(self):
        for path in ("/secret.md", "/backend/.env", "/backend/config/settings/base.py",
                     "/assets/../secret.md", "/game/../secret.md", "/game/.env",
                     "/.git/config", "/docs/backend/api.md"):
            resp = self.client.get(path)
            self.assertIn(resp.status_code, (403, 404), path)
