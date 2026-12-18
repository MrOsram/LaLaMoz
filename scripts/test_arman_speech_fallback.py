#!/usr/bin/env python3
"""Dependency-free checks for Persian GGML priority and faster-whisper fallback."""
import importlib.util
import pathlib
import sys
import tempfile
import types
import unittest
from unittest.mock import patch


SERVICE_PATH = pathlib.Path(__file__).resolve().parents[1] / "backend/arman_speech/service.py"
SPEC = importlib.util.spec_from_file_location("arman_speech_fallback_test", SERVICE_PATH)
SERVICE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(SERVICE)


class PersianSTTFallbackTests(unittest.TestCase):
    def setUp(self):
        self.tempdir = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tempdir.name)
        self.ggml = self.root / "ggml-base-persian-q8_0.bin"
        self.ggml.touch()
        self.small = self.root / "faster-whisper-small"
        self.small.mkdir()
        (self.small / "model.bin").touch()
        self.old_paths = SERVICE.STT_MODEL_DIR, SERVICE.STT_FALLBACK_MODEL_DIR, SERVICE.STT_GGML
        SERVICE.STT_MODEL_DIR = str(self.small)
        SERVICE.STT_FALLBACK_MODEL_DIR = str(self.small)
        SERVICE.STT_GGML = str(self.ggml)
        SERVICE._stt.update(engine=None, model=None, model_name=None, error=None, fallback_reason=None)

    def tearDown(self):
        SERVICE.STT_MODEL_DIR, SERVICE.STT_FALLBACK_MODEL_DIR, SERVICE.STT_GGML = self.old_paths
        SERVICE._stt.update(engine=None, model=None, model_name=None, error=None, fallback_reason=None)
        self.tempdir.cleanup()

    @staticmethod
    def fake_cpp_module(model_class):
        package = types.ModuleType("pywhispercpp")
        package.__path__ = []
        model_module = types.ModuleType("pywhispercpp.model")
        model_module.Model = model_class
        return {"pywhispercpp": package, "pywhispercpp.model": model_module}

    def test_prefers_persian_q8_ggml(self):
        class Model:
            def __init__(self, path, **kwargs):
                self.path, self.kwargs = path, kwargs

        with patch.dict(sys.modules, self.fake_cpp_module(Model)):
            result = SERVICE._load_stt()
        self.assertEqual(result["engine"], "whisper.cpp")
        self.assertEqual(result["model_name"], "whisper-base-persian-q8_0")
        self.assertEqual(result["model"].kwargs["language"], "fa")
        self.assertEqual(result["model"].kwargs["n_threads"], 2)
        self.assertEqual(result["model"].kwargs["beam_search"], {"beam_size": 5, "patience": -1.0})

    def test_falls_back_to_small_when_ggml_cannot_load(self):
        class BrokenCppModel:
            def __init__(self, *_args, **_kwargs):
                raise RuntimeError("simulated GGML load failure")

        class FasterWhisperModel:
            def __init__(self, path, **_kwargs):
                self.path = path

        fw = types.ModuleType("faster_whisper")
        fw.WhisperModel = FasterWhisperModel
        with patch.dict(sys.modules, {**self.fake_cpp_module(BrokenCppModel), "faster_whisper": fw}):
            with self.assertLogs("arman.speech", level="ERROR"):
                result = SERVICE._load_stt()
        self.assertEqual(result["engine"], "faster-whisper")
        self.assertEqual(result["model_name"], self.small.name)
        self.assertIsNone(result["error"])
        self.assertIn("simulated GGML load failure", result["fallback_reason"])

    def test_uses_small_if_persian_model_file_is_absent(self):
        self.ggml.unlink()

        class Model:
            def __init__(self, path, **_kwargs):
                self.path = path

        fw = types.ModuleType("faster_whisper")
        fw.WhisperModel = Model
        with patch.dict(sys.modules, {"faster_whisper": fw}):
            result = SERVICE._load_stt()
        self.assertEqual(result["engine"], "faster-whisper")
        self.assertEqual(result["model_name"], self.small.name)

    def test_streaming_requires_same_origin_and_csrf_cookie_secret(self):
        class Connection:
            request_headers = {
                "Origin": "https://app.example.test",
                "Host": "app.example.test",
                "X-Forwarded-Proto": "https",
                "Cookie": "csrftoken=secret-token",
            }

        conn = Connection()
        self.assertTrue(SERVICE._ws_auth_valid(conn, "secret-token"))
        self.assertFalse(SERVICE._ws_auth_valid(conn, "wrong-token"))
        conn.request_headers["Origin"] = "https://attacker.example"
        self.assertFalse(SERVICE._ws_auth_valid(conn, "secret-token"))

    def test_streaming_rate_limiter_allows_twenty_per_minute(self):
        SERVICE._ws_rate_buckets.clear()
        self.assertTrue(all(SERVICE._ws_rate_allowed("192.0.2.1") for _ in range(20)))
        self.assertFalse(SERVICE._ws_rate_allowed("192.0.2.1"))


if __name__ == "__main__":
    unittest.main()
