"""The ``vixi`` sign-in provider: upstream self-hosted OIDC plus the owner-only rule.

Discovery and JWKS are seeded and the token endpoint is mocked, following upstream's
``tests/plugins/dashboard_auth/test_self_hosted_provider.py``; ID tokens are real RS256 JWTs.
"""

from __future__ import annotations

import base64
import json
import logging
import time
from typing import Any
from unittest.mock import MagicMock, patch

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from hermes_cli.dashboard_auth import (
    InvalidCodeError,
    RefreshExpiredError,
    Session,
    assert_protocol_compliance,
)
from plugins.dashboard_auth.self_hosted import SelfHostedOIDCProvider

ISSUER = "https://app.tavix.dev"
CLIENT_ID = "vixi-agent"
OWNER = "usr_owner_123"
OTHER = "usr_someone_else"
REDIRECT = "https://brave-otter.agents.tavix.dev/auth/callback"

DISCOVERY = {
    "issuer": ISSUER,
    "authorization_endpoint": f"{ISSUER}/api/auth/oauth2/authorize",
    "token_endpoint": f"{ISSUER}/api/auth/oauth2/token",
    "jwks_uri": f"{ISSUER}/api/auth/jwks",
}


@pytest.fixture(scope="module")
def rsa_keypair() -> dict[str, Any]:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        encoding=serialization.Encoding.PEM, format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption()).decode()
    return {"private_pem": pem, "kid": "vixi-test-1"}


def mint(rsa_keypair, *, sub: str = OWNER, aud: str = CLIENT_ID, iss: str = ISSUER, ttl: int = 900) -> str:
    now = int(time.time())
    claims = {"iss": iss, "aud": aud, "sub": sub, "iat": now, "exp": now + ttl,
              "email": f"{sub}@example.com", "name": "Test Person"}
    return jwt.encode(claims, rsa_keypair["private_pem"], algorithm="RS256", headers={"kid": rsa_keypair["kid"]})


def make_provider(auth_mod, rsa_keypair, *, owner: str = OWNER):
    p = auth_mod.VixiOwnerOIDCProvider(issuer=ISSUER, client_id=CLIENT_ID, owner_sub=owner)
    p._discovery = dict(DISCOVERY)
    p._discovery_fetched_at = time.time()
    fake_key = MagicMock()
    fake_key.key = serialization.load_pem_private_key(rsa_keypair["private_pem"].encode(), password=None).public_key()
    client = MagicMock()
    client.get_signing_key_from_jwt.return_value = fake_key
    p._jwks_client = client
    return p


def token_response(id_token: str, refresh_token: str = "rt_1") -> MagicMock:
    body = {"access_token": "opaque", "id_token": id_token, "token_type": "Bearer", "refresh_token": refresh_token}
    resp = MagicMock(spec=httpx.Response)
    resp.status_code = 200
    resp.text = json.dumps(body)
    resp.json = MagicMock(return_value=body)
    resp.headers = {"content-type": "application/json"}
    return resp


def complete(provider, id_token: str) -> Session:
    with patch("plugins.dashboard_auth.self_hosted.httpx.post", return_value=token_response(id_token)):
        return provider.complete_login(code="c", state="s", code_verifier="v", redirect_uri=REDIRECT)


class TestShape:
    def test_protocol_compliance(self, auth_mod):
        assert_protocol_compliance(auth_mod.VixiOwnerOIDCProvider)

    def test_identity_flags(self, auth_mod):
        cls = auth_mod.VixiOwnerOIDCProvider
        assert issubclass(cls, SelfHostedOIDCProvider)
        assert cls.name == "vixi"
        assert cls.display_name == "Vixi AI"
        assert cls.single_account is True
        assert cls.supports_session is True
        assert cls.interactive_login is True

    def test_owner_required(self, auth_mod):
        with pytest.raises(ValueError, match="owner_sub"):
            auth_mod.VixiOwnerOIDCProvider(issuer=ISSUER, client_id=CLIENT_ID, owner_sub="  ")

    def test_scopes(self, auth_mod):
        p = auth_mod.VixiOwnerOIDCProvider(issuer=ISSUER, client_id=CLIENT_ID, owner_sub=OWNER)
        assert p._scopes == "openid profile email offline_access"

    def test_start_login_is_pkce_against_issuer(self, auth_mod, rsa_keypair):
        p = make_provider(auth_mod, rsa_keypair)
        start = p.start_login(redirect_uri=REDIRECT)
        assert start.redirect_url.startswith(DISCOVERY["authorization_endpoint"] + "?")
        assert "code_challenge_method=S256" in start.redirect_url
        assert f"client_id={CLIENT_ID}" in start.redirect_url


class TestOwnerCheck:
    def test_owner_signs_in(self, auth_mod, rsa_keypair):
        session = complete(make_provider(auth_mod, rsa_keypair), mint(rsa_keypair))
        assert session.user_id == OWNER
        assert session.provider == "vixi"
        assert session.refresh_token == "rt_1"
        assert session.issuer == ISSUER

    def test_other_account_rejected_at_sign_in(self, auth_mod, rsa_keypair, caplog):
        p = make_provider(auth_mod, rsa_keypair)
        token = mint(rsa_keypair, sub=OTHER)
        with caplog.at_level(logging.WARNING), pytest.raises(InvalidCodeError) as err:
            complete(p, token)
        assert "belongs to a different Vixi AI account" in str(err.value)
        assert ISSUER in str(err.value)
        assert OTHER in caplog.text
        assert token not in caplog.text  # never log a token

    def test_owner_prefix_is_not_enough(self, auth_mod, rsa_keypair):
        with pytest.raises(InvalidCodeError):
            complete(make_provider(auth_mod, rsa_keypair), mint(rsa_keypair, sub=OWNER + "x"))

    def test_verify_session_owner(self, auth_mod, rsa_keypair):
        session = make_provider(auth_mod, rsa_keypair).verify_session(access_token=mint(rsa_keypair))
        assert session is not None and session.user_id == OWNER

    def test_verify_session_other_account_is_none(self, auth_mod, rsa_keypair):
        p = make_provider(auth_mod, rsa_keypair)
        assert p.verify_session(access_token=mint(rsa_keypair, sub=OTHER)) is None

    def test_verify_session_wrong_audience_is_none(self, auth_mod, rsa_keypair):
        p = make_provider(auth_mod, rsa_keypair)
        assert p.verify_session(access_token=mint(rsa_keypair, aud="another-client")) is None

    def test_verify_session_wrong_issuer_is_none(self, auth_mod, rsa_keypair):
        p = make_provider(auth_mod, rsa_keypair)
        assert p.verify_session(access_token=mint(rsa_keypair, iss="https://evil.example")) is None

    def test_refresh_owner(self, auth_mod, rsa_keypair):
        p = make_provider(auth_mod, rsa_keypair)
        with patch("plugins.dashboard_auth.self_hosted.httpx.post",
                   return_value=token_response(mint(rsa_keypair), refresh_token="rt_2")):
            session = p.refresh_session(refresh_token="rt_1")
        assert session.user_id == OWNER and session.refresh_token == "rt_2"

    def test_refresh_other_account_expires(self, auth_mod, rsa_keypair):
        p = make_provider(auth_mod, rsa_keypair)
        with patch("plugins.dashboard_auth.self_hosted.httpx.post",
                   return_value=token_response(mint(rsa_keypair, sub=OTHER))):
            with pytest.raises(RefreshExpiredError, match="different Vixi AI account"):
                p.refresh_session(refresh_token="rt_1")


class TestSettings:
    def test_missing_env_skips_with_reason(self, auth_mod, plugin):
        ctx = MagicMock()
        plugin.register(ctx)
        ctx.register_dashboard_auth_provider.assert_not_called()
        for name in ("VIXI_OIDC_ISSUER", "VIXI_OIDC_CLIENT_ID", "VIXI_OWNER_SUB"):
            assert name in plugin.LAST_SKIP_REASON

    def test_partial_env_names_only_missing(self, plugin, monkeypatch):
        monkeypatch.setenv("VIXI_OIDC_ISSUER", ISSUER)
        monkeypatch.setenv("VIXI_OIDC_CLIENT_ID", CLIENT_ID)
        plugin.register(MagicMock())
        assert "VIXI_OWNER_SUB" in plugin.LAST_SKIP_REASON
        assert "VIXI_OIDC_ISSUER" not in plugin.LAST_SKIP_REASON

    def test_full_env_registers_provider(self, auth_mod, plugin, monkeypatch):
        monkeypatch.setenv("VIXI_OIDC_ISSUER", ISSUER + "/")
        monkeypatch.setenv("VIXI_OIDC_CLIENT_ID", CLIENT_ID)
        monkeypatch.setenv("VIXI_OWNER_SUB", OWNER)
        ctx = MagicMock()
        plugin.register(ctx)
        assert plugin.LAST_SKIP_REASON == ""
        (provider,), _ = ctx.register_dashboard_auth_provider.call_args
        assert isinstance(provider, auth_mod.VixiOwnerOIDCProvider)
        assert provider.owner_sub == OWNER
        assert provider._issuer == ISSUER  # trailing slash normalised by upstream

    def test_insecure_issuer_is_refused(self, plugin, monkeypatch):
        monkeypatch.setenv("VIXI_OIDC_ISSUER", "http://app.tavix.dev")
        monkeypatch.setenv("VIXI_OIDC_CLIENT_ID", CLIENT_ID)
        monkeypatch.setenv("VIXI_OWNER_SUB", OWNER)
        ctx = MagicMock()
        plugin.register(ctx)
        ctx.register_dashboard_auth_provider.assert_not_called()
        assert "https" in plugin.LAST_SKIP_REASON


def test_jwt_helper_is_rs256(rsa_keypair):
    header = json.loads(base64.urlsafe_b64decode(mint(rsa_keypair).split(".")[0] + "=="))
    assert header["alg"] == "RS256"
