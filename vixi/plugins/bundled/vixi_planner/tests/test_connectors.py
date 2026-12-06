"""The credential chain: Vixi connectors first, then the user's own sign-in, then typed secrets."""

from __future__ import annotations

import pytest

from conftest import StaticSource, mod


@pytest.fixture
def connectors_mod(plugin):
    return mod("connectors")


def test_hosted_connector_token_is_used_and_cached(connectors_mod, http, monkeypatch):
    monkeypatch.setenv("VIXI_API_URL", "https://app.tavix.dev")
    monkeypatch.setenv("VIXI_INSTANCE_TOKEN", "inst-secret")
    http.on("GET", r"/api/internal/connectors/google-calendar/token",
            {"access_token": "ya29.hosted", "expires_at": 4102444800, "account": "me@gmail.com"})
    http.on("GET", r"/calendar/v3/users/me/calendarList", {"items": []})
    c = connectors_mod.Connectors(transport=http)
    conn = c.require("google-calendar")
    assert conn.source == "vixi" and conn.credential.account == "me@gmail.com"
    conn.json("GET", "https://www.googleapis.com/calendar/v3/users/me/calendarList")
    token_call = http.find("GET", "/connectors/")[0]
    assert token_call.headers["Authorization"] == "Bearer inst-secret"
    assert http.find("GET", "calendarList")[0].headers["Authorization"] == "Bearer ya29.hosted"
    c.require("google-calendar")
    assert len(http.find("GET", "/connectors/")) == 1  # cached until shortly before it expires


def test_hosted_404_falls_back_to_local_sign_in_then_secrets(connectors_mod, http, monkeypatch):
    monkeypatch.setenv("VIXI_API_URL", "https://app.tavix.dev")
    monkeypatch.setenv("VIXI_INSTANCE_TOKEN", "inst-secret")
    http.on("GET", r"/api/internal/connectors/", (404, {"error": "not_connected"}))
    c = connectors_mod.Connectors(transport=http)
    assert c.get("google-calendar") is None
    monkeypatch.setenv("VIXI_GOOGLE_CLIENT_ID", "client.apps.googleusercontent.com")
    c = connectors_mod.Connectors(transport=http)
    cred = c.credential("google-calendar")
    assert cred.kind == "plugin-oauth" and cred.oauth_id == "google" and cred.source == "local"
    assert c.credential("gmail").oauth_id == "google-mail"
    monkeypatch.setenv("VIXI_CALDAV_URL", "https://caldav.icloud.com")
    monkeypatch.setenv("VIXI_CALDAV_USERNAME", "me@icloud.com")
    monkeypatch.setenv("VIXI_CALDAV_PASSWORD", "app-pw")
    dav = c.credential("caldav")
    assert dav.kind == "basic" and dav.base_url == "https://caldav.icloud.com" and "app-pw" not in repr(dav)
    monkeypatch.setenv("TODOIST_API_TOKEN", "td")
    assert c.credential("todoist").token == "td"


def test_without_vixi_api_hosted_is_skipped(connectors_mod, http):
    c = connectors_mod.Connectors(transport=http)
    assert c.get("microsoft-calendar") is None and http.calls == []
    with pytest.raises(connectors_mod.NotConnected) as err:
        c.require("microsoft-calendar")
    assert "vixi auth add vixi-planner:microsoft" in str(err.value)


def test_registered_source_goes_first(connectors_mod, http, monkeypatch):
    monkeypatch.setenv("VIXI_GOOGLE_CLIENT_ID", "x")
    remove = connectors_mod.register_source(StaticSource("google-calendar"))
    try:
        assert connectors_mod.Connectors(transport=http).credential("google-calendar").source == "test"
    finally:
        remove()
    assert connectors_mod.Connectors(transport=http).credential("google-calendar").source == "local"


def test_plugin_oauth_requests_go_through_hermes(connectors_mod, monkeypatch):
    """A local sign-in never hands the token to the plugin: Hermes makes the request."""
    import hermes_cli.plugin_provider_requests as ppr

    seen = {}

    def fake_request(provider, method, url, *, json=None, headers=None, timeout=30.0):
        seen.update(provider=provider, method=method, url=url, json=json, headers=headers)
        return ppr.ProviderResponse(200, {}, b'{"items": []}')

    monkeypatch.setattr(ppr, "credentialed_provider_request", fake_request)
    cred = connectors_mod.Credential(service="google-calendar", kind="plugin-oauth", source="local", oauth_id="google")
    conn = connectors_mod.Connection(cred, transport=lambda *a, **k: pytest.fail("no direct HTTP"))
    assert conn.json("PATCH", "https://www.googleapis.com/calendar/v3/x", json={"a": 1}) == {"items": []}
    assert seen["provider"] == "google" and seen["json"] == {"a": 1} and seen["method"] == "PATCH"

    def not_signed_in(*a, **k):
        raise ppr.ProviderNotSignedIn("run `vixi auth add vixi-planner:google`")
    monkeypatch.setattr(ppr, "credentialed_provider_request", not_signed_in)
    with pytest.raises(connectors_mod.NotConnected):
        conn.json("GET", "https://www.googleapis.com/calendar/v3/x")


def test_manifest_oauth_entries_pass_admission(plugin):
    """The plugin.yaml oauth: block is valid for Hermes' own admission checks."""
    import hermes_yaml as yaml
    from hermes_cli.plugin_oauth import oauth_admission_problems, parse_oauth_clients

    from conftest import PLUGIN_DIR
    manifest = yaml.safe_load((PLUGIN_DIR / "plugin.yaml").read_text())
    clients, problems = parse_oauth_clients(manifest)
    assert not problems and {c.id for c in clients} == {"google", "google-mail", "microsoft", "microsoft-mail"}
    assert oauth_admission_problems(manifest, PLUGIN_DIR) == []
