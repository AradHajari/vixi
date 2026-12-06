"""The ``vixi`` model-provider plugin (vixi/plugins/model_providers/vixi) against a fake Vixi service.

Covers discovery beside upstream's bundled providers, the in-app PKCE sign-in end to end (issuer
discovery, loopback callback, S256, ``on_complete`` storing model access), credential resolution the
upstream way, grant refresh, key rotation, Vixi Cloud and the ``/api/vixi`` routes.
"""

from __future__ import annotations

import importlib
import threading
import time
import urllib.request
from typing import Any

import pytest

import providers
from tests.vixi_provider.fake_vixi import FakeVixi


@pytest.fixture
def vixi_home(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "hermes"))
    for name in ("VIXI_ACCOUNT_URL", "VIXI_MODELS_URL", "VIXI_OIDC_CLIENT_ID", "VIXI_API_KEY", "VIXI_BASE_URL"):
        monkeypatch.delenv(name, raising=False)
    return tmp_path / "hermes"


@pytest.fixture
def fake(monkeypatch, vixi_home):
    with FakeVixi() as server:
        monkeypatch.setenv("VIXI_ACCOUNT_URL", server.url)
        account()._discovery_cache.clear()
        yield server


def profile():
    prof = providers.get_provider_profile("vixi")
    assert prof is not None, "the vixi provider was not discovered"
    return prof


def plugin_module(name: str):
    """A submodule of the plugin package, as discovery imported it."""
    return importlib.import_module(f"{type(profile()).__module__}.{name}")


def account():
    return plugin_module("account")


def sign_in(fake: FakeVixi) -> dict[str, Any]:
    """Drive the Desktop path: start, open the authorize URL (as the browser would), await the loopback."""
    started = profile().start_pkce_login()
    session, on_complete = started["session"], started["on_complete"]
    result: dict[str, Any] = {}
    waiter = threading.Thread(target=lambda: result.update(tokens=session.wait_for_callback()), daemon=True)
    waiter.start()
    deadline = time.monotonic() + 5
    while not getattr(session, "_serving", False) and time.monotonic() < deadline:
        time.sleep(0.01)
    with urllib.request.urlopen(session.auth_url, timeout=5) as resp:  # 302 → the loopback callback
        assert resp.status == 200
    waiter.join(timeout=10)
    assert result.get("tokens"), "no tokens from the loopback callback"
    return dict(on_complete(result["tokens"]) or {})


# ── Discovery and declaration ─────────────────────────────────────────────────────────────────────────


def test_discovered_beside_bundled_providers(vixi_home):
    prof = profile()
    assert prof.display_name == "Vixi"
    assert prof.auth_type == "api_key"
    assert prof.base_url == "https://models.tavix.dev/v1"
    assert prof.fallback_models[:2] == ("claude-sonnet-5-5", "claude-haiku-5-5")
    assert prof.default_aux_model == "claude-haiku-5-5"
    assert "vixi" in {p.name for p in providers.bundled_profiles()}


def test_accounts_card_is_an_in_app_pkce_sign_in(vixi_home):
    from hermes_cli.web_routers.oauth import _build_oauth_catalog

    card = next(c for c in _build_oauth_catalog() if c["id"] == "vixi")
    assert card["name"] == "Vixi"
    assert card["flow"] == "pkce"
    assert card["card_extras"]["subtitle"] == "Sign in with your Vixi account: free plan included, paid plans for more models"
    assert card["status_fn"]() == {"logged_in": False}


def test_hosts_follow_env_overrides(monkeypatch, vixi_home):
    services = plugin_module("services")
    assert services.account_url() == "https://app.tavix.dev"
    assert services.models_base_url() == "https://models.tavix.dev/v1"
    monkeypatch.setenv("VIXI_ACCOUNT_URL", "https://staging-app.tavix.dev/")
    monkeypatch.setenv("VIXI_MODELS_URL", "https://staging-models.tavix.dev")
    assert services.account_url() == "https://staging-app.tavix.dev"
    assert services.models_base_url() == "https://staging-models.tavix.dev/v1"
    assert services.links()["billing"] == "https://staging-app.tavix.dev/billing"


# ── Sign-in ───────────────────────────────────────────────────────────────────────────────────────────


def test_pkce_sign_in_stores_model_access(fake):
    meta = sign_in(fake)
    assert meta == {"account_email": "ada@example.com"}

    state = account().load_state()
    assert state["api_key"] == fake.api_key
    assert state["base_url"] == f"{fake.url}/v1"
    assert state["refresh_token"].startswith("rt-")
    assert [m["id"] for m in state["models"]] == ["claude-sonnet-5-5", "claude-haiku-5-5"]
    assert state["user"]["name"] == "Ada Lovelace"
    # The model-access call carried the OIDC access token.
    assert ("POST", "/api/me/model-access", state["access_token"]) in fake.requests

    status = profile().account_status()
    assert status["logged_in"] is True
    assert status["account_email"] == "ada@example.com"
    assert status["plan"] == "pro"
    assert status["token_preview"] == f"…{fake.api_key[-4:]}"
    assert fake.api_key not in repr(status)


def test_sign_in_resolves_runtime_credentials_the_upstream_way(fake):
    from hermes_cli.auth import resolve_api_key_provider_credentials

    sign_in(fake)
    creds = resolve_api_key_provider_credentials("vixi")
    assert creds["api_key"] == fake.api_key
    assert creds["base_url"] == f"{fake.url}/v1"
    assert creds["source"] == "vixi_account"


def test_sign_in_without_model_access_saves_nothing(fake):
    fake.model_access_status = 402
    with pytest.raises(Exception) as excinfo:
        sign_in(fake)
    assert getattr(excinfo.value, "code", "") == "plan_required"
    assert account().load_state() is None


def test_hand_set_key_works_without_an_account(monkeypatch, vixi_home):
    from hermes_cli.auth import resolve_api_key_provider_credentials

    monkeypatch.setenv("VIXI_API_KEY", "sk-vixi-by-hand")
    creds = resolve_api_key_provider_credentials("vixi")
    assert creds["api_key"] == "sk-vixi-by-hand"
    assert creds["base_url"] == "https://models.tavix.dev/v1"


def test_pool_seeds_the_account_key(fake):
    sign_in(fake)
    rows = profile().seed_pool_credentials(suppressed_sources=frozenset(), explicitly_configured=True)
    assert rows == [{"source": "vixi_account", "access_token": fake.api_key, "base_url": f"{fake.url}/v1",
                     "label": "ada@example.com"}]
    assert profile().seed_pool_credentials(suppressed_sources=frozenset({"vixi_account"}),
                                           explicitly_configured=True) == []


# ── Grant refresh, account refresh, rotation ──────────────────────────────────────────────────────────


def test_expired_access_token_is_refreshed_and_rotation_persisted(fake):
    acc = account()
    sign_in(fake)
    before = acc.load_state()
    acc._write_state({**before, "expires_at_ms": int(time.time() * 1000) - 1})

    token = acc.access_token()
    after = acc.load_state()
    assert token == after["access_token"] != before["access_token"]
    assert after["refresh_token"] != before["refresh_token"]
    assert before["refresh_token"] not in fake.refresh_tokens  # single-use token spent once


def test_revoked_grant_reads_as_signed_out(fake):
    acc = account()
    sign_in(fake)
    fake.refresh_tokens.clear()
    acc._write_state({**acc.load_state(), "expires_at_ms": 0})
    with pytest.raises(acc.SignedOut):
        acc.access_token()


def test_refresh_account_rereads_plan_and_models(fake):
    acc = account()
    sign_in(fake)
    state = acc.refresh_account()
    assert state["allowance"] == {"used": 12.5, "limit": 50, "unit": "usd", "period": "month"}


def test_rotate_stores_the_new_key(fake):
    acc = account()
    sign_in(fake)
    old = acc.load_state()["api_key"]
    acc.rotate_key()
    assert acc.load_state()["api_key"] == fake.api_key != old


def test_unauthorized_runtime_rereads_model_access(fake):
    sign_in(fake)
    fake.key_version += 1  # rotated from another device
    api_key, base_url = profile().refresh_runtime_credentials(reason="unauthorized")
    assert api_key == fake.api_key
    assert base_url == f"{fake.url}/v1"


def test_models_fall_back_to_stored_then_defaults(fake, monkeypatch):
    prof = profile()
    monkeypatch.setattr(type(prof).__mro__[1], "fetch_models", lambda self, **kw: None)
    assert prof.fetch_models() == ["claude-sonnet-5-5", "claude-haiku-5-5"]
    sign_in(fake)
    acc = account()
    acc._write_state({**acc.load_state(), "models": [{"id": "vixi-only", "label": "Only", "tier": ""}]})
    assert prof.fetch_models() == ["vixi-only"]


# ── Vixi Cloud ────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("status", ["running", "sleeping", "provisioning"])
def test_agent_states(fake, status):
    sign_in(fake)
    fake.agent = {"url": "https://ada.agents.tavix.dev/", "status": status, "plan": "pro"}
    assert account().get_agent() == {"url": "https://ada.agents.tavix.dev", "status": status, "plan": "pro"}


def test_no_agent_has_no_url(fake):
    sign_in(fake)
    fake.agent = {"url": None, "status": "none", "plan": "free"}
    assert account().get_agent() == {"url": None, "status": "none", "plan": "free"}


def test_agent_outside_vixi_cloud_is_refused(fake):
    acc = account()
    sign_in(fake)
    fake.agent = {"url": "https://evil.example", "status": "running"}
    with pytest.raises(acc.VixiAccountError) as excinfo:
        acc.get_agent()
    assert excinfo.value.code == "agent_url_rejected"


def test_wake_reports_progress_then_the_agent(fake):
    acc = account()
    sign_in(fake)
    fake.wake_answer = (202, {}, {"Retry-After": "7"})
    assert acc.wake_agent() == {"url": None, "status": "provisioning", "plan": None, "retry_after": 7}
    fake.wake_answer = None
    fake.agent = {**fake.agent, "status": "sleeping"}
    assert acc.wake_agent()["status"] == "running"


# ── Sign-out ──────────────────────────────────────────────────────────────────────────────────────────


def test_disconnect_revokes_the_grant_and_clears_the_profile(fake):
    sign_in(fake)
    refresh = account().load_state()["refresh_token"]
    outcome = profile().disconnect_account(mode="disconnect")
    assert outcome["removed_subs"] == ["user_ada"] and outcome["revoked"] is True
    assert fake.revoked == [refresh]
    assert account().load_state() is None
    assert profile().account_status() == {"logged_in": False}


def test_sign_out_without_an_account_removes_nothing(vixi_home):
    from hermes_cli.auth_plugin_providers import disconnect_refusal

    outcome = profile().disconnect_account(mode="sign_out")
    assert disconnect_refusal(outcome, "Vixi")[0] == "nothing_removed"


def test_insecure_account_url_is_refused(monkeypatch, vixi_home):
    acc = account()
    monkeypatch.setenv("VIXI_ACCOUNT_URL", "http://accounts.example.com")
    acc._discovery_cache.clear()
    with pytest.raises(acc.VixiAccountError) as excinfo:
        acc.discover()
    assert excinfo.value.code == "insecure_endpoint"


# ── /api/vixi ─────────────────────────────────────────────────────────────────────────────────────────


@pytest.fixture
def client():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(profile().web_router())
    return TestClient(app)


def test_routes_signed_out(fake, client):
    body = client.get("/api/vixi/account").json()
    assert body["ok"] is True and body["signed_in"] is False
    assert body["links"]["billing"] == f"{fake.url}/billing"
    # A Vixi refusal is a 200 with an error: the desktop reads 401 as "this window lost the gateway".
    agent = client.get("/api/vixi/agent")
    assert agent.status_code == 200
    assert agent.json() == {"ok": False, "error": {"code": "signed_out", "message": "Sign in to your Vixi account.",
                                                   "retry_after": None}}


def test_routes_signed_in(fake, client):
    sign_in(fake)
    body = client.get("/api/vixi/account").json()
    assert body["signed_in"] is True
    assert body["user"] == {"id": "user_ada", "email": "ada@example.com", "name": "Ada Lovelace"}
    assert body["plan"] == "pro"
    assert body["key_preview"] == f"…{fake.api_key[-4:]}"
    assert fake.api_key not in str(body) and "access_token" not in str(body)

    assert client.post("/api/vixi/account/refresh").json()["allowance"]["limit"] == 50
    assert client.get("/api/vixi/agent").json()["agent"]["status"] == "running"
    assert client.post("/api/vixi/agent/wake").json()["agent"]["url"] == "https://ada.agents.tavix.dev"
    rotated = client.post("/api/vixi/model-access/rotate").json()
    assert rotated["key_preview"] == f"…{fake.api_key[-4:]}"


def test_web_server_mounts_the_routes():
    from hermes_cli import web_server

    paths = {getattr(route, "path", "") for route in web_server.app.routes}
    assert {"/api/vixi/account", "/api/vixi/agent", "/api/vixi/agent/wake", "/api/vixi/phone-approvals"} <= paths


def test_phone_approvals_toggle_installs_and_enables_the_plugin(vixi_home, client, monkeypatch):
    """The desktop's "approve from your phone" switch: vixi-cloud copied into this profile's plugins and
    listed in plugins.enabled (general plugins are opt-in), then delisted when turned off."""
    from hermes_cli.config import load_config, save_config
    from hermes_cli.plugins_discovery import _get_enabled_plugins

    def admit(enabled, disabled, **_kwargs):
        # The selection commit without building a PM environment (as tests/hermes_cli/test_plugins_cmd_activation_keys.py).
        cfg = load_config()
        cfg["plugins"] = {"enabled": sorted(enabled), "disabled": sorted(disabled)}
        save_config(cfg)

    monkeypatch.setattr("hermes_cli.plugins_admission.admit_plugin_set_change", admit)

    from hermes_cli.plugins import has_hook

    # Signed out: nothing is turned on by default.
    assert client.get("/api/vixi/phone-approvals").json()["phone_approvals"] == {
        "enabled": False, "choice": "unset", "installed": False, "available": True}
    on = client.post("/api/vixi/phone-approvals", json={"enabled": True}).json()
    assert on["ok"] is True and on["phone_approvals"]["enabled"] is True
    installed = vixi_home / "plugins" / "vixi-cloud"
    assert (installed / "approvals.py").is_file() and not (installed / "tests").exists()
    assert "vixi-cloud" in (_get_enabled_plugins() or set())
    # Applied without a restart: this backend loaded the plugin and its hooks are live.
    assert on["phone_approvals"]["applied"] == "now"
    assert has_hook("on_human_input_request") and has_hook("on_human_input_resolved")
    off = client.post("/api/vixi/phone-approvals", json={"enabled": False}).json()
    assert off["phone_approvals"]["enabled"] is False and off["phone_approvals"]["choice"] == "off"
    assert "vixi-cloud" not in (_get_enabled_plugins() or set())
    assert not has_hook("on_human_input_request")


def test_phone_approvals_are_on_by_default_once_signed_in(fake, client, monkeypatch):
    """A signed-in account that never chose gets phone approvals; a choice to turn them off sticks."""
    from hermes_cli.config import load_config, save_config

    def admit(enabled, disabled, **_kwargs):
        cfg = load_config()
        cfg["plugins"] = {"enabled": sorted(enabled), "disabled": sorted(disabled)}
        save_config(cfg)

    monkeypatch.setattr("hermes_cli.plugins_admission.admit_plugin_set_change", admit)
    sign_in(fake)  # sign-in applies the default
    assert client.get("/api/vixi/phone-approvals").json()["phone_approvals"]["choice"] == "on"
    client.post("/api/vixi/phone-approvals", json={"enabled": False})
    assert client.get("/api/vixi/phone-approvals").json()["phone_approvals"]["choice"] == "off"


def test_the_nous_free_tier_is_off_by_default():
    """Vixi ships no Nous free tier: with no config, no guest is minted and no trial is claimed."""
    from hermes_cli.anon_auth import guest_allowed

    assert guest_allowed() is False


# ── /api/vixi/relay (sharing this computer with the cloud agent, vixi/docs/computer-relay.md) ─────────


@pytest.fixture
def relay(monkeypatch):
    """The desktop relay with its outbound client recorded instead of dialled (the dial itself is covered
    end to end by vixi/relay/tests/test_relay_e2e.py)."""
    from vixi.relay import desktop

    started: list[dict[str, Any]] = []

    class Recorder:
        def __init__(self, **kwargs: Any) -> None:
            self.kwargs, self.state = kwargs, "starting"
            started.append(kwargs)

        def start(self) -> Recorder:
            return self

        def stop(self, reason: str = "") -> None:
            self.state = "stopped"

        def status(self) -> dict[str, Any]:
            return {"state": self.state, "agent_url": self.kwargs["agent_url"]}

    monkeypatch.delenv("VIXI_OWNER_SUB", raising=False)
    monkeypatch.setattr(desktop, "RelayClient", Recorder)
    monkeypatch.setattr(desktop, "RELAY", desktop.DesktopRelay())
    return started


def test_relay_needs_a_vixi_sign_in(fake, client, relay):
    assert client.get("/api/vixi/relay").json() == {"ok": True, "relay": {"state": "off"}}
    body = client.post("/api/vixi/relay/start", json={"computer": True, "dry_run": True}).json()
    assert body["ok"] is False and body["error"]["code"] == "signed_out"
    assert relay == []


def test_relay_shares_with_the_accounts_agent_using_a_fresh_token(fake, client, relay):
    sign_in(fake)
    assert client.post("/api/vixi/relay/start", json={}).json()["error"]["code"] == "nothing_shared"

    body = client.post("/api/vixi/relay/start", json={"computer": True, "dry_run": True}).json()
    assert body["ok"] is True and body["relay"]["agent_url"] == "https://ada.agents.tavix.dev"
    (kwargs,) = relay
    assert kwargs["share_computer"] is True and kwargs["share_browser"] is False
    assert kwargs["computer_mode"] == "dry_run"
    assert kwargs["token"]() == account().load_state()["access_token"]

    assert client.post("/api/vixi/relay/stop").json()["relay"]["state"] == "stopped"


def test_relay_never_starts_inside_a_cloud_agent(fake, client, relay, monkeypatch):
    sign_in(fake)
    monkeypatch.setenv("VIXI_OWNER_SUB", "user_ada")
    body = client.post("/api/vixi/relay/start", json={"computer": True, "dry_run": True}).json()
    assert body["error"]["code"] == "not_here"
    assert relay == []
