"""پشتیبان محلی مغز آرمان — Qwen2.5-0.5B روی همین سرور (llama.cpp).

قرارداد: مدل محلی فقط بعد از شکست بالادست صدا زده می‌شود؛ شکست آن هرگز
پاسخ جعلی نمی‌سازد و همان BrainUnavailable قبلی را می‌دهد. در تنظیمات تست
به‌صورت پیش‌فرض خاموش است (config.settings.test) و این تست‌ها خودش روشن می‌کنند.
"""
from unittest import mock

import httpx
from django.test import TestCase, override_settings

from apps.arman import brain

_OVERRIDES = dict(
    ARMAN_ENABLED=True,
    AI_PROXY_ENABLED=True,
    AI_UPSTREAM_BASE="https://example.invalid/v1",
    AI_UPSTREAM_KEYS=["server-key-1111"],
    AI_UPSTREAM_KEY="",
    AI_PREFERRED_MODEL="working-model",
    AI_MODEL_FALLBACKS=[],
    AI_MODEL_STRICT=False,
    ARMAN_LLM_MAX_ATTEMPTS=4,
    LOCAL_LLM_ENABLED=True,
    LOCAL_LLM_URL="http://llm.test/v1",
    LOCAL_LLM_TIMEOUT=2.0,
    LOCAL_LLM_MAX_TOKENS=64,
    LOCAL_LLM_MODEL="qwen2.5-0.5b-instruct",
)


def _ok_client(content: str) -> mock.Mock:
    client = mock.Mock()
    client.post.return_value = mock.Mock(
        status_code=200,
        json=lambda: {"choices": [{"message": {"content": content}}]},
    )
    return client


class LocalLlmFallbackTests(TestCase):
    @override_settings(**_OVERRIDES)
    @mock.patch("apps.arman.brain.pool.reward")
    @mock.patch("apps.arman.brain.pool.order", return_value=["server-key-1111"])
    @mock.patch("apps.arman.brain._client")
    @mock.patch("apps.arman.brain._local_http")
    def test_upstream_exhausted_falls_back_to_local(
        self, local_factory, client_factory, _order, _reward
    ):
        upstream = mock.Mock()
        upstream.post.return_value = mock.Mock(status_code=503)
        client_factory.return_value = upstream
        local_factory.return_value = _ok_client("پاسخ محلی")

        result = brain.complete("system", [{"role": "user", "content": "سلام"}])

        self.assertEqual(result, "پاسخ محلی")
        local_factory.assert_called_once()
        local_client = local_factory.return_value
        self.assertTrue(
            local_client.post.call_args.args[0].startswith("http://llm.test/v1/")
        )
        body = local_client.post.call_args.kwargs["json"]
        self.assertEqual(body["model"], "qwen2.5-0.5b-instruct")
        self.assertEqual(body["max_tokens"], 64)
        self.assertFalse(body["stream"])

    @override_settings(**_OVERRIDES)
    @mock.patch("apps.arman.brain.pool.reward")
    @mock.patch("apps.arman.brain.pool.order", return_value=["server-key-1111"])
    @mock.patch("apps.arman.brain._client")
    @mock.patch("apps.arman.brain._local_http")
    def test_upstream_success_never_touches_local(
        self, local_factory, client_factory, _order, _reward
    ):
        upstream = mock.Mock()
        upstream.post.return_value = mock.Mock(
            status_code=200,
            json=lambda: {"choices": [{"message": {"content": "پاسخ بالادست"}}]},
        )
        client_factory.return_value = upstream

        result = brain.complete("system", [{"role": "user", "content": "سلام"}])

        self.assertEqual(result, "پاسخ بالادست")
        local_factory.assert_not_called()

    @override_settings(**_OVERRIDES)
    @mock.patch("apps.arman.brain.pool.order", return_value=["server-key-1111"])
    @mock.patch("apps.arman.brain._client")
    @mock.patch("apps.arman.brain._local_http")
    def test_local_failure_keeps_honest_brain_unavailable(
        self, local_factory, client_factory, _order
    ):
        upstream = mock.Mock()
        upstream.post.return_value = mock.Mock(status_code=503)
        client_factory.return_value = upstream
        local_factory.return_value = _ok_client("")
        local_factory.return_value.post.side_effect = httpx.ConnectError("refused")

        with self.assertRaises(brain.BrainUnavailable):
            brain.complete("system", [{"role": "user", "content": "سلام"}])

    @override_settings(**{**_OVERRIDES, "LOCAL_LLM_ENABLED": False})
    @mock.patch("apps.arman.brain.pool.order", return_value=["server-key-1111"])
    @mock.patch("apps.arman.brain._client")
    @mock.patch("apps.arman.brain._local_http")
    def test_local_disabled_raises_without_any_local_call(
        self, local_factory, client_factory, _order
    ):
        upstream = mock.Mock()
        upstream.post.return_value = mock.Mock(status_code=429)
        client_factory.return_value = upstream

        with self.assertRaises(brain.BrainUnavailable):
            brain.complete("system", [{"role": "user", "content": "سلام"}])
        local_factory.assert_not_called()

    @override_settings(**_OVERRIDES)
    @mock.patch("apps.arman.brain.pool.order", return_value=["server-key-1111"])
    @mock.patch("apps.arman.brain._client")
    @mock.patch("apps.arman.brain._local_http")
    def test_local_invalid_payload_is_not_a_fake_success(
        self, local_factory, client_factory, _order
    ):
        upstream = mock.Mock()
        upstream.post.return_value = mock.Mock(status_code=503)
        client_factory.return_value = upstream
        local = mock.Mock()
        local.post.return_value = mock.Mock(status_code=200, json=lambda: {"nope": 1})
        local_factory.return_value = local

        with self.assertRaises(brain.BrainUnavailable):
            brain.complete("system", [{"role": "user", "content": "سلام"}])
