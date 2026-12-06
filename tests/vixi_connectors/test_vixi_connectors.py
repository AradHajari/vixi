"""App connections in Vixi: upstream's connector client, tool gate and Connectors page reads, against
Vixi's broker with Vixi's credential (vixi/backend/connectors.py).

The cloud agent authenticates with its instance token (VIXI_INSTANCE_TOKEN at VIXI_API_URL); the
desktop with the Vixi account sign-in (the ``vixi`` provider's stored grant, at the account host).
"""

from __future__ import annotations

import importlib
import time

import pytest

import providers
from tests.vixi_connectors.fake_broker import FakeBroker

INSTANCE_TOKEN = "vxi_test_instance_token"
DESKTOP_TOKEN = "vixi-desktop-access-token"


@pytest.fixture
def home(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "hermes"))
    for name in ("VIXI_ACCOUNT_URL", "VIXI_API_URL", "VIXI_INSTANCE_TOKEN", "CONNECTOR_GATEWAY_URL"):
        monkeypatch.delenv(name, raising=False)
    return tmp_path / "hermes"


@pytest.fixture
def cloud(monkeypatch, home):
    """A cloud agent: the instance token and the API URL from its container environment."""
    with FakeBroker(INSTANCE_TOKEN) as broker:
        monkeypatch.setenv("VIXI_API_URL", broker.url)
        monkeypatch.setenv("VIXI_INSTANCE_TOKEN", INSTANCE_TOKEN)
        yield broker


@pytest.fixture
def desktop(monkeypatch, home):
    """A desktop agent: the account host is the broker; the Vixi sign-in is in auth.json."""
    with FakeBroker(DESKTOP_TOKEN) as broker:
        monkeypatch.setenv("VIXI_ACCOUNT_URL", broker.url)
        yield broker


def account_module():
    return importlib.import_module(f"{type(providers.get_provider_profile('vixi')).__module__}.account")


def sign_in_to_vixi() -> None:
    account_module()._write_state({"access_token": DESKTOP_TOKEN, "refresh_token": "rt",
                                   "expires_at_ms": int(time.time() * 1000) + 3_600_000})


def client():
    from tools.connectors.gateway.client import ConnectorClient

    return ConnectorClient()


def portal():
    from tools.connectors.portal.client import PortalConnectorClient

    return PortalConnectorClient()


# ── mode ──────────────────────────────────────────────────────────────────────────────────────────


def test_a_vixi_build_runs_connectors_on_vixi():
    from vixi.backend import connectors
    from vixi.backend.switches import SWITCHES

    assert SWITCHES["nousConnectors"] is False
    assert connectors.vixi_mode() is True


# ── cloud agent ───────────────────────────────────────────────────────────────────────────────────


def test_cloud_agent_uses_the_broker_and_its_instance_token(cloud):
    from tools.connectors import connectors_available, ensure_guest_identity, guest_identity_pending
    from tools.managed_gateway_auth import connector_gateway_origin

    assert connector_gateway_origin() == cloud.url
    assert connectors_available() is True
    assert guest_identity_pending() is False
    assert ensure_guest_identity() is None

    rows = client().list_connectors()
    assert rows == [{"connector": "gmail", "enabled": True, "connected": False, "connectionStatus": None,
                     "statusReason": None, "disabledTools": []}]
    assert {auth for _, _, auth in cloud.requests} == {f"Bearer {INSTANCE_TOKEN}"}


def test_connect_watch_and_execute_round_trip(cloud):
    from tools.connectors.gateway.merge import PlannedCall

    c = client()
    started = c.connections(["gmail", "nope"], return_to="hermes-desktop", op="op-1")
    gmail, nope = started["results"]
    assert gmail["status"] == "initiated" and gmail["connect_url"].startswith(f"{cloud.url}/api/connectors/oauth/start?state=")
    assert nope["status"] == "failed"
    assert started["summary"] == {"total": 2, "active": 0, "initiated": 1, "failed": 1}

    pending = c.account_status(gmail["connection_id"])
    assert pending["status"] == "pending" and pending["connectionId"] == gmail["connection_id"]
    assert c.account_status("00000000-0000-0000-0000-000000000000") is None

    plan = PlannedCall(position=0, name="connectors__gmail__search_emails", connector="gmail",
                       tool="GMAIL_SEARCH_EMAILS", arguments={"query": "from:bob"})
    [needs_link] = c.execute([plan])
    assert needs_link["data"] is None
    assert needs_link["error"]["code"] == "CONNECTION_REQUIRED"

    cloud.accounts[gmail["connection_id"]]["status"] = "active"  # the user finished at Google
    assert c.account_status(gmail["connection_id"])["status"] == "active"
    [done] = c.execute([plan])
    assert done["error"] is None
    assert done["data"] == {"messages": [{"id": "m1", "subject": "Hello"}]}


def test_search_and_schemas_parse(cloud):
    c = client()
    found = c.search([{"useCase": "send an email to bob"}])
    assert "GMAIL_SEND_EMAIL" in found["results"][0]["tools"]
    assert "GMAIL_SEND_EMAIL" in found["schemas"]
    got = c.schemas(["GMAIL_SEND_EMAIL", "GMAIL_NOPE"])
    assert set(got["schemas"]) == {"GMAIL_SEND_EMAIL"}
    assert got["not_found"] == ["GMAIL_NOPE"]


def test_connectors_page_reads_and_writes(cloud):
    p = portal()
    assert [row.slug for row in p.catalog().connectors] == ["gmail"]
    assert [row.slug for row in p.public_catalog().connectors] == ["gmail"]
    listing = p.tools("gmail")
    assert {t.slug for t in listing.tools} == {"GMAIL_SEND_EMAIL", "GMAIL_SEARCH_EMAILS"}

    connection_id = client().connections(["gmail"])["results"][0]["connection_id"]
    assert [a["connectionId"] for a in p.list_accounts()] == [connection_id]
    assert p.rename_account(connection_id, "work")["alias"] == "work"

    policy = p.policy()
    assert policy.effective.mode == "unrestricted"
    written = p.set_policy({"scope": "member", "tools": {"gmail": ["GMAIL_SEND_EMAIL"]},
                            "expectedRevision": policy.layers[0].revision})
    assert written.revision != policy.layers[0].revision

    assert p.delete_account(connection_id)["status"] == "removed"
    assert p.list_accounts() == []
    assert all(path.startswith(("/v1/connectors", "/api/v1/connectors")) for _, path, _ in cloud.requests)


def test_an_insecure_api_url_gets_no_credential(monkeypatch, home):
    from tools.connectors.gateway.errors import ToolGatewayError
    from tools.managed_gateway_auth import connector_gateway_origin

    monkeypatch.setenv("VIXI_API_URL", "http://broker.example.test")
    monkeypatch.setenv("VIXI_INSTANCE_TOKEN", INSTANCE_TOKEN)
    assert connector_gateway_origin() == ""
    with pytest.raises(ToolGatewayError):
        client().list_connectors()


# ── desktop ───────────────────────────────────────────────────────────────────────────────────────


def test_desktop_signed_out_hides_connectors_and_asks_for_sign_in(desktop):
    from tools.connectors import connectors_available
    from tools.connectors.gateway.errors import GatewayAuthError
    from vixi.backend.connectors import connector_token

    assert connectors_available() is False
    assert connector_token() is None
    with pytest.raises(GatewayAuthError) as excinfo:
        client().list_connectors()
    assert excinfo.value.code == "NO_TOKEN"
    assert desktop.requests == []
    # The public catalog needs no sign-in.
    assert [row.slug for row in portal().public_catalog().connectors] == ["gmail"]


def test_desktop_signed_in_uses_the_vixi_account(desktop):
    from tools.connectors import connectors_available
    from tools.managed_gateway_auth import connector_gateway_origin
    from vixi.backend.connectors import connector_token

    sign_in_to_vixi()
    assert connectors_available() is True
    assert connector_token() == DESKTOP_TOKEN
    assert connector_gateway_origin() == desktop.url
    assert client().list_connectors()[0]["connector"] == "gmail"
    assert [row.slug for row in portal().catalog().connectors] == ["gmail"]
    assert {auth for _, _, auth in desktop.requests} == {f"Bearer {DESKTOP_TOKEN}"}


def test_connectors_config_switch_still_turns_them_off(desktop, monkeypatch):
    from tools.connectors.gateway import config

    sign_in_to_vixi()
    assert config.connectors_available(config_loader=lambda: config.ConnectorConfig(enabled=False)) is False


# ── credentials never cross ───────────────────────────────────────────────────────────────────────


def test_vixi_credential_never_goes_to_a_nous_origin(cloud):
    from tools.managed_gateway_auth import is_managed_nous_gateway_url, managed_gateway_auth_headers
    from tools.managed_tool_gateway import build_vendor_gateway_url

    assert is_managed_nous_gateway_url(f"{cloud.url}/v1/connectors") is True
    assert managed_gateway_auth_headers(f"{cloud.url}/v1/connectors")["Authorization"] == f"Bearer {INSTANCE_TOKEN}"
    for label in ("tool", "connector"):
        headers = managed_gateway_auth_headers(f"{build_vendor_gateway_url(label)}/v1/connectors")
        assert INSTANCE_TOKEN not in repr(headers)
    assert managed_gateway_auth_headers("https://evil.example.test/v1/connectors") == {}
