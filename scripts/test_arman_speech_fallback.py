#!/usr/bin/env python3
"""Dependency-free checks for preferred Persian STT and its small-model fallback."""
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
        self.preferred = self.root / "faster-whisper-persian-turbo-int8"
        self.fallback = self.root / "faster-whisper-small"
        for model_dir in (self.preferred, self.fallback):
            model_dir.mkdir()
            (model_dir / "model.bin").touch()
        self.old_paths = SERVICE.STT_MODEL_DIR, SERVICE.STT_FALLBACK_MODEL_DIR, SERVICE.STT_GGML
        SERVICE.STT_MODEL_DIR = str(self.preferred)
        SERVICE.STT_FALLBACK_MODEL_DIR = str(self.fallback)
        SERVICE.STT_GGML = str(self.root / "missing-whisper.cpp-model")
        SERVICE._stt.update(engine=None, model=None, model_name=None, error=None)

    def tearDown(self):
        SERVICE.STT_MODEL_DIR, SERVICE.STT_FALLBACK_MODEL_DIR, SERVICE.STT_GGML = self.old_paths
        SERVICE._stt.update(engine=None, model=None, model_name=None, error=None)
        self.tempdir.cleanup()

    def test_prefers_persian_model_when_it_loads(self):
        class Model:
            def __init__(self, path, **_kwargs):
                self.path = path

        fake_module = types.ModuleType("faster_whisper")
        fake_module.WhisperModel = Model
        with patch.dict(sys.modules, {"faster_whisper": fake_module}):
            result = SERVICE._load_stt()
        self.assertEqual(result["model_name"], self.preferred.name)

    def test_falls_back_to_small_when_persian_model_cannot_load(self):
        class Model:
            def __init__(self, path, **_kwargs):
                if path == str(SERVICE.STT_MODEL_DIR):
                    raise MemoryError("simulated memory pressure")
                self.path = path

        fake_module = types.ModuleType("faster_whisper")
        fake_module.WhisperModel = Model
        with patch.dict(sys.modules, {"faster_whisper": fake_module}):
            with self.assertLogs("arman.speech", level="ERROR"):
                result = SERVICE._load_stt()
        self.assertEqual(result["model_name"], self.fallback.name)
        self.assertIsNone(result["error"])


if __name__ == "__main__":
    unittest.main()
