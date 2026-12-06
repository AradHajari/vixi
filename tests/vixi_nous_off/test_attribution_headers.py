"""Attribution headers name Vixi, not upstream: ``HTTP-Referer: https://tavix.dev`` and ``X-Title: Vixi``.

Header names are upstream's. The User-Agent product token stays ``HermesAgent/<version>``: Kimi Coding admits
only the coding agents it recognises by User-Agent (agent/client_lifecycle.py, "User-Agent-sentinel
providers"), so renaming it would lock Vixi users out of their plan.
"""

from __future__ import annotations

import pytest

VIXI = {"HTTP-Referer": "https://tavix.dev", "X-Title": "Vixi"}


def _attribution(headers) -> dict[str, str]:
    return {k: dict(headers)[k] for k in VIXI}


def test_openrouter_and_ai_gateway():
    from agent.auxiliary_client import _ai_gateway_headers, build_or_headers

    assert _attribution(build_or_headers({})) == VIXI
    assert _attribution(_ai_gateway_headers()) == VIXI


def test_anthropic_wire_paths():
    from agent.anthropic_adapter import _attribution_headers

    assert _attribution(_attribution_headers()) == VIXI


@pytest.mark.parametrize("name", ["fireworks", "kimi-coding", "opencode-zen", "ai-gateway"])
def test_provider_profiles(name):
    import providers

    assert _attribution(providers.get_provider_profile(name).default_headers) == VIXI


def test_media_and_search_tools():
    from plugins.image_gen.openrouter import _ATTRIBUTION_HEADERS
    from plugins.video_gen.openrouter import OpenRouterVideoGenProvider
    from plugins.web.perplexity.provider import _headers

    assert _attribution(_ATTRIBUTION_HEADERS) == VIXI
    assert _attribution(OpenRouterVideoGenProvider._headers(None, "key")) == VIXI
    assert _attribution(_headers()) == VIXI


def test_kimi_keeps_the_user_agent_it_admits():
    import providers

    user_agent = dict(providers.get_provider_profile("kimi-coding").default_headers)["User-Agent"]
    assert user_agent.startswith("HermesAgent/")


def test_no_user_agent_links_to_upstream():
    from gateway.relay import media

    assert "NousResearch" not in media._MEDIA_USER_AGENT and "tavix.dev" in media._MEDIA_USER_AGENT
