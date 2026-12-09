"""Guard: the dashboard's sign-in pages say Vixi (no Hermes, no Nous wordmark).

A cloud agent's visitor lands on ``/login`` when a session expires or a sign-in round trip fails, and on
upstream's notice pages (hermes_cli/dashboard_auth/login_page.py) in other cases. vixi/backend/dashboard_copy.py
brands them where they leave the server. Driven through the real FastAPI app, with the vixi sign-in provider
registered the way a cloud agent registers it, and against every notice page upstream renders.
"""

from __future__ import annotations

import re

import pytest
from fastapi.testclient import TestClient

from hermes_cli.dashboard_auth import login_page
from hermes_cli.web_server import app
from vixi.backend.dashboard_copy import auth_page

BRAND = re.compile(r"\bHermes\b|\bNous\b")


def _visible(html: str) -> str:
    """Text a person sees: the title and the body's text, without tags, styles or attribute values."""
    html = re.sub(r"(?s)<style.*?</style>|<script.*?</script>", "", html)
    return re.sub(r"<[^>]+>", " ", html)


@pytest.fixture
def oidc_provider():
    """One OIDC sign-in provider, as a cloud agent has (vixi-cloud's subclasses upstream's self-hosted one)."""
    from hermes_cli.dashboard_auth import registry
    from plugins.dashboard_auth.self_hosted import SelfHostedOIDCProvider

    provider = SelfHostedOIDCProvider(issuer="https://app.vixi.test/api/auth", client_id="vixi-agent")
    registry.register_global_provider(provider)
    yield provider
    registry.unregister_global_provider(provider.name, provider)


def test_login_page_says_vixi(oidc_provider):
    res = TestClient(app).get("/login?next=/")
    assert res.status_code == 200 and res.headers["content-type"].startswith("text/html")
    text = _visible(res.text)
    assert not BRAND.search(text), BRAND.findall(text)
    assert "Vixi" in text
    assert int(res.headers["content-length"]) == len(res.content)


@pytest.mark.parametrize("page", ["_EMPTY_HTML", "_TOKEN_MODE_HTML", "_PRIVATE_LAUNCH_HTML", "_NATIVE_SIGN_IN_DONE_HTML"])
def test_notice_pages_say_vixi(page):
    text = _visible(auth_page(getattr(login_page, page)))
    assert not BRAND.search(text), BRAND.findall(text)
