"""Guard: with ``nousConnectors`` on (as upstream's own tests run, tests/conftest.py
``_upstream_nous_defaults``), every Vixi hook defers to upstream: Nous origins, the Nous token, the
guest identity. Vixi credentials in the environment change nothing.
"""

from __future__ import annotations

import pytest


@pytest.fixture(autouse=True)
def nous_mode(monkeypatch, tmp_path):
    from vixi.backend import switches

    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "hermes"))
    monkeypatch.setitem(switches.SWITCHES, "nousConnectors", True)
    # A Vixi cloud agent's environment must not leak into Nous mode.
    monkeypatch.setenv("VIXI_API_URL", "https://app.vixi.test")
    monkeypatch.setenv("VIXI_INSTANCE_TOKEN", "vxi_should_not_be_used")


def test_mode_is_nous():
    from vixi.backend.connectors import vixi_mode

    assert vixi_mode() is False


def test_gateway_origin_and_auth_are_upstreams(monkeypatch):
    import tools.managed_gateway_auth as auth
    from tools.managed_tool_gateway import build_vendor_gateway_url

    assert auth.connector_gateway_origin() == build_vendor_gateway_url("connector")
    assert auth.is_managed_nous_gateway_url("https://app.vixi.test/v1/connectors") is False
    monkeypatch.setattr(auth, "read_nous_access_token", lambda: "nous-token")
    headers = auth.managed_gateway_auth_headers(f"{build_vendor_gateway_url('connector')}/v1/connectors")
    assert headers.get("Authorization") == "Bearer nous-token"
    assert auth.managed_gateway_auth_headers("https://app.vixi.test/v1/connectors") == {}


def test_portal_resolves_nous():
    import tools.connectors.portal.client as portal
    from hermes_cli.nous_account import resolve_nous_portal_base_url

    assert portal.resolve_nous_portal_base_url() == resolve_nous_portal_base_url()
    assert portal.read_nous_access_token() == portal.read_nous_access_token.__wrapped__()


def test_tui_token_check_reads_the_nous_token_at_call_time(monkeypatch):
    from vixi.backend.connectors import connector_token

    monkeypatch.setattr("tools.managed_tool_gateway.read_nous_access_token", lambda: "patched-nous-token")
    assert connector_token() == "patched-nous-token"


def test_availability_and_guest_identity_are_upstreams():
    from tools.connectors.gateway import config

    for name in ("connectors_available", "guest_identity_pending", "ensure_guest_identity"):
        assert getattr(getattr(config, name), "__wrapped__", None) is not None, name
    assert config.guest_identity_pending() == config.guest_identity_pending.__wrapped__()
    assert config.connectors_available(entitlement_check=lambda: True) is True
    assert config.connectors_available(entitlement_check=lambda: False) is False
