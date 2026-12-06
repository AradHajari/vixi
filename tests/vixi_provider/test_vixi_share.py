"""Public share links from the agent side (vixi/plugins/model_providers/vixi/share.py and routes.py).

A chat is read from the profile's real session store, reduced to what a reader may see, redacted,
and uploaded to a fake Vixi accounts service, as a signed-in local agent (account access token) and
as a cloud agent (instance token).
"""

from __future__ import annotations

import base64
import json

import pytest

from persistence.conversation.messages import NewMessage
from persistence_assembly import open_persistence, profile_scope
from tests.fixtures.storage_seed import seed_session
from tests.vixi_provider.fake_vixi import FakeVixi
from tests.vixi_provider.test_vixi_provider import account, plugin_module, profile, sign_in

SECRET_KEY = "sk-ant-api03-" + "A1b2C3d4E5f6G7h8I9j0" * 4
VAULT_VALUE = "correct-horse-battery-staple-91"


@pytest.fixture
def vixi_home(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "hermes"))
    for name in ("VIXI_ACCOUNT_URL", "VIXI_MODELS_URL", "VIXI_OIDC_CLIENT_ID", "VIXI_API_KEY", "VIXI_BASE_URL",
                 "VIXI_API_URL", "VIXI_INSTANCE_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    return tmp_path / "hermes"


@pytest.fixture
def fake(monkeypatch, vixi_home):
    with FakeVixi() as server:
        monkeypatch.setenv("VIXI_ACCOUNT_URL", server.url)
        account()._discovery_cache.clear()
        yield server


@pytest.fixture
def client():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    app.include_router(profile().web_router())
    return TestClient(app)


def share():
    return plugin_module("share")


ROWS = [
    {"role": "system", "content": "You are Vixi. Internal instructions."},
    {"role": "user", "content": f"Here is my key {SECRET_KEY}, plan a trip"},
    {"role": "assistant", "content": "", "tool_calls": [
        {"id": "c1", "type": "function", "function": {"name": "web_search", "arguments": json.dumps({"q": "Lisbon"})}}]},
    {"role": "tool", "tool_call_id": "c1", "content": "SEARCH RESULT with internal token ghp_" + "x" * 36},
    {"role": "assistant", "content": [{"type": "text", "text": f"Lisbon it is. Vault said {VAULT_VALUE}."}],
     "timestamp": 1764979200.0},
]


def seed_chat(session_id: str = "trip-1") -> None:
    db = open_persistence(profile_scope())
    try:
        seed_session(db, session_id, "cli")
        db.messages.append_batch(session_id, [NewMessage.from_live(dict(row)) for row in ROWS])
    finally:
        db.close()


def register_vault_value() -> None:
    from agent.redact_vault_values import register_vault_redaction_value

    register_vault_redaction_value(VAULT_VALUE)


def test_snapshot_keeps_only_visible_text_and_redacts_secrets(vixi_home):
    register_vault_value()
    snap = share().snapshot_from_rows({"title": "Trip", "model": "claude-sonnet-5-5", "started_at": 1764979000.0}, ROWS)

    assert snap["v"] == 1 and snap["title"] == "Trip" and snap["model"] == "claude-sonnet-5-5"
    assert [m["role"] for m in snap["messages"]] == ["user", "assistant"]
    reply = snap["messages"][1]
    assert reply["tools"] == ["web_search"] and reply["at"] == "2025-12-06T00:00:00Z"
    text = json.dumps(snap)
    for leaked in (SECRET_KEY, VAULT_VALUE, "SEARCH RESULT", "Lisbon\"}", "Internal instructions", "ghp_"):
        assert leaked not in text
    assert "Lisbon it is." in reply["text"]


def test_an_empty_chat_cannot_be_shared(vixi_home):
    with pytest.raises(share().account.VixiAccountError) as err:
        share().snapshot_from_rows({}, [{"role": "tool", "content": "x"}])
    assert err.value.code == "empty_chat"


def test_signed_in_desktop_shares_a_chat_lists_and_revokes(fake, client):
    sign_in(fake)
    seed_chat()
    register_vault_value()

    res = client.post("/api/vixi/shares/chat", json={"session_id": "trip-1", "expires_in_days": 7}).json()
    assert res["ok"] is True
    assert res["share"]["kind"] == "chat" and res["share"]["source"] == "desktop"
    assert res["share"]["url"].startswith(f"{fake.url}/s/")

    upload = fake.uploads[-1]
    assert upload["kind"] == "chat" and upload["sessionId"] == "trip-1" and upload["expiresInDays"] == 7
    assert [m["role"] for m in upload["chat"]["messages"]] == ["user", "assistant"]
    assert SECRET_KEY not in json.dumps(upload) and VAULT_VALUE not in json.dumps(upload)
    bearer = [r for r in fake.requests if r[1] == "/api/shares"][-1][2]
    assert bearer in fake.access_tokens

    listed = client.get("/api/vixi/shares", params={"session_id": "trip-1"}).json()
    assert [s["id"] for s in listed["shares"]] == [res["share"]["id"]]
    assert listed["manage_url"] == f"{fake.url}/links"
    revoked = client.delete(f"/api/vixi/shares/{res['share']['id']}").json()
    assert revoked == {"ok": True, "revoked": res["share"]["id"]}
    assert fake.shares[0]["state"] == "revoked"


def test_cloud_agent_shares_with_its_instance_token(fake, client, monkeypatch):
    monkeypatch.setenv("VIXI_API_URL", fake.url)
    monkeypatch.setenv("VIXI_INSTANCE_TOKEN", fake.instance_token)
    seed_chat("cloud-1")

    res = client.post("/api/vixi/shares/chat", json={"session_id": "cloud-1", "title": "My trip"}).json()
    assert res["ok"] is True and res["share"]["source"] == "cloud"
    assert fake.uploads[-1]["chat"]["title"] == "My trip" and fake.uploads[-1]["expiresInDays"] is None
    assert [r[2] for r in fake.requests if r[1] == "/api/shares"] == [fake.instance_token]


def test_files_are_shared_with_text_redacted_and_bytes_untouched(fake, client):
    sign_in(fake)
    text_url = "data:text/markdown;base64," + base64.b64encode(f"# Notes\nkey={SECRET_KEY}\n".encode()).decode()
    png = b"\x89PNG\r\n\x1a\n" + bytes(range(64))
    png_url = "data:image/png;base64," + base64.b64encode(png).decode()

    md = client.post("/api/vixi/shares/file", json={"name": "/Users/me/notes.md", "data_url": text_url}).json()
    assert md["ok"] is True
    sent = fake.uploads[-1]["file"]
    assert sent["name"] == "notes.md" and sent["mime"] == "text/markdown"
    assert SECRET_KEY not in base64.b64decode(sent["data"]).decode()

    client.post("/api/vixi/shares/file", json={"name": "chart.png", "data_url": png_url, "expires_in_days": 1})
    assert base64.b64decode(fake.uploads[-1]["file"]["data"]) == png

    bad = client.post("/api/vixi/shares/file", json={"name": "x", "data_url": "not a data url"}).json()
    assert bad["ok"] is False and bad["error"]["code"] == "invalid_file"


def test_signed_out_and_unknown_chats_are_reported_not_raised(fake, client):
    seed_chat()
    out = client.post("/api/vixi/shares/chat", json={"session_id": "trip-1"}).json()
    assert out == {"ok": False, "error": {"code": "signed_out", "message": "Sign in to your Vixi account.",
                                          "retry_after": None}}
    sign_in(fake)
    missing = client.post("/api/vixi/shares/chat", json={"session_id": "nope"}).json()
    assert missing["ok"] is False and missing["error"]["code"] == "not_found"
    assert client.post("/api/vixi/shares/chat", json={"session_id": "trip-1", "expires_in_days": 3}).status_code == 422
    assert fake.uploads == []


def test_web_server_mounts_the_share_routes():
    from hermes_cli import web_server

    paths = {getattr(route, "path", "") for route in web_server.app.routes}
    assert {"/api/vixi/shares", "/api/vixi/shares/chat", "/api/vixi/shares/file", "/api/vixi/shares/{share_id}"} <= paths
