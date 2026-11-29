"""WhatsApp QR linking: pairing manager against a fake bridge, the edge routes, and whatsapp_config.py."""
from __future__ import annotations

import asyncio
import base64
import importlib.util
import json
import sys
from io import StringIO
from pathlib import Path

import pytest

from hermes_cloud.agent import Agent
from hermes_cloud.config import Settings
from hermes_cloud.whatsapp import WhatsAppLinker, child_env, phone_from_jid
from fakes import TOKEN, make_fake_control, send_json

ROOT = Path(__file__).resolve().parents[3]

FAKE_BRIDGE = r'''
import json, os, sys, time
from pathlib import Path
args = sys.argv[1:]
assert "--pair-only" in args and "--pair-json" in args, args
session = Path(args[args.index("--session") + 1])
mode = os.environ.get("FAKE_BRIDGE_MODE", "ok")
assert os.environ.get("WHATSAPP_MODE") == "self-chat"
assert "HERMES_INSTANCE_TOKEN" not in os.environ
def emit(**e):
    print(json.dumps({"ts": int(time.time() * 1000), **e}), flush=True)
print("some pino log line", flush=True)
emit(event="started", session=str(session))
if mode == "crash":
    print("Error: boom", flush=True); sys.exit(3)
if mode == "refused":
    emit(event="error", error="logged_out", reason=401); sys.exit(1)
emit(event="qr", qr="QR-ONE")
time.sleep(0.2)
emit(event="qr", qr="QR-TWO")
scan = session.parent / "SCAN"
for _ in range(400):
    if scan.exists():
        break
    time.sleep(0.02)
else:
    time.sleep(30)
(session / "creds.json").write_text(json.dumps({"me": {"id": "15551234567:7@s.whatsapp.net", "lid": "98765@lid", "name": "Ari"}}))
emit(event="connected", user={"id": "15551234567:7@s.whatsapp.net", "name": "Ari"})
time.sleep(0.1)
'''

RECORDER = r'''
import json, sys
from pathlib import Path
with open(sys.argv[1], "a") as f:
    f.write(json.dumps(sys.argv[2:]) + "\n")
'''


@pytest.fixture
def scripts(tmp_path):
    bridge = tmp_path / "bridge.py"
    bridge.write_text(FAKE_BRIDGE)
    rec = tmp_path / "rec.py"
    rec.write_text(RECORDER)
    return {"bridge": bridge, "rec": rec, "calls": tmp_path / "calls.jsonl"}


def calls(path: Path) -> list[list[str]]:
    return [json.loads(x) for x in path.read_text().splitlines()] if path.exists() else []


def make_linker(home: Path, s: dict, reports: list, ttl: float = 10.0, remote=None) -> WhatsAppLinker:
    async def report(state, account):
        reports.append((state, account))
        return True

    async def fetch():
        return remote

    return WhatsAppLinker(home=home, node=sys.executable, bridge_script=str(s["bridge"]),
                          config_cmd=[sys.executable, str(s["rec"]), str(s["calls"]), "config"],
                          restart_cmd=[sys.executable, str(s["rec"]), str(s["calls"]), "restart"],
                          report=report, fetch_state=fetch, ttl=ttl)


async def wait_for(pred, timeout=8.0):
    for _ in range(int(timeout / 0.02)):
        if pred():
            return
        await asyncio.sleep(0.02)
    raise AssertionError("condition not met")


def test_phone_from_jid_and_child_env(monkeypatch, tmp_path):
    assert phone_from_jid("15551234567:12@s.whatsapp.net") == "15551234567"
    assert phone_from_jid("+1 555 123") == "1555123"
    assert phone_from_jid("") is None
    monkeypatch.setenv("HERMES_INSTANCE_TOKEN", "secret")
    monkeypatch.setenv("RESTIC_PASSWORD", "secret")
    env = child_env(tmp_path, {"X": "1"})
    assert "HERMES_INSTANCE_TOKEN" not in env and "RESTIC_PASSWORD" not in env
    assert env["HERMES_HOME"] == str(tmp_path) and env["X"] == "1"


async def test_pairs_applies_self_chat_and_reports(tmp_path, scripts, monkeypatch):
    monkeypatch.setenv("HERMES_INSTANCE_TOKEN", "must-not-leak")
    reports: list = []
    wa = make_linker(tmp_path, scripts, reports)
    assert wa.view() == {"status": "idle"}
    first = await wa.start()
    assert first["status"] == "starting"
    await wait_for(lambda: wa.view().get("qr") == "QR-TWO")
    v = wa.view()
    assert v["status"] == "qr" and 0 < v["expiresIn"] <= 10
    again = await wa.start()  # idempotent while pairing
    assert again["status"] == "qr"
    (wa.session_dir.parent / "SCAN").touch()
    await wa.idle()
    assert wa.view() == {"status": "connected", "account": "+15551234567"}
    assert calls(scripts["calls"]) == [["config", "enable", "--allowed", "15551234567,98765"], ["restart"]]
    assert reports == [("connected", "+15551234567")]
    st = json.loads(wa.state_file.read_text())
    assert st["reported"] is True and st["phone"] == "15551234567"
    # start on a linked instance doesn't pair again
    assert (await wa.start())["status"] == "connected"
    await wa.idle()
    assert len(calls(scripts["calls"])) == 2


async def test_unlink_disables_and_wipes(tmp_path, scripts):
    reports: list = []
    wa = make_linker(tmp_path, scripts, reports)
    await wa.start()
    await wait_for(lambda: wa.status == "qr")
    (wa.session_dir.parent / "SCAN").touch()
    await wa.idle()
    v = await wa.unlink()
    await wa.idle()
    assert v == {"status": "idle"}
    assert not wa.session_dir.exists() and not wa.state_file.exists()
    assert calls(scripts["calls"])[-2:] == [["config", "disable"], ["restart"]]
    assert reports[-1] == ("not_connected", None)


async def test_cancel_while_waiting_for_scan(tmp_path, scripts):
    reports: list = []
    wa = make_linker(tmp_path, scripts, reports)
    await wa.start()
    await wait_for(lambda: wa.status == "qr")
    proc = wa._proc
    v = await wa.unlink()
    await wa.idle()
    assert v == {"status": "idle"} and proc.returncode is not None
    assert calls(scripts["calls"]) == []  # never linked: no config change, no restart
    assert not wa.session_dir.exists()


@pytest.mark.parametrize("mode,needle", [("crash", "boom"), ("refused", "refused")])
async def test_bridge_failures_surface_as_error(tmp_path, scripts, monkeypatch, mode, needle):
    monkeypatch.setenv("FAKE_BRIDGE_MODE", mode)
    wa = make_linker(tmp_path, scripts, [])
    await wa.start()
    await wa.idle()
    v = wa.view()
    assert v["status"] == "error" and needle in v["error"]
    assert calls(scripts["calls"]) == []
    # retry starts a fresh attempt
    monkeypatch.setenv("FAKE_BRIDGE_MODE", "ok")
    assert (await wa.start())["status"] == "starting"
    await wa.close()


async def test_qr_expires(tmp_path, scripts):
    wa = make_linker(tmp_path, scripts, [], ttl=0.6)
    await wa.start()
    await wa.idle()
    assert wa.view() == {"status": "error", "error": "The QR code expired. Try again."}
    assert not wa.session_dir.exists()


async def test_missing_bridge(tmp_path, scripts):
    wa = make_linker(tmp_path, scripts, [])
    wa.bridge_script = str(tmp_path / "nope.js")
    v = await wa.start()
    assert v["status"] == "error" and "not installed" in v["error"]


async def test_reconcile(tmp_path, scripts):
    reports: list = []
    wa = make_linker(tmp_path, scripts, reports, remote={"state": "connected"})
    wa.session_dir.mkdir(parents=True)
    (wa.session_dir / "creds.json").write_text("{}")
    wa._write_state({"phone": "1555", "account": "+1555", "reported": False})
    await wa.reconcile()
    assert reports == [("connected", "+1555")] and wa._read_state()["reported"] is True
    await wa.reconcile()  # reported + control agrees: nothing
    assert len(reports) == 1 and wa.linked()
    wa.fetch_state = None
    async def gone():
        return {"state": "not_connected"}
    wa.fetch_state = gone
    await wa.reconcile()  # user disconnected in Settings while the instance slept
    await wa.idle()
    assert not wa.linked() and reports[-1] == ("not_connected", None)
    assert ["config", "disable"] in calls(scripts["calls"])


async def test_sync_remote_unlinks_and_deletes_inbox(tmp_path, scripts):
    reports: list = []
    wa = make_linker(tmp_path, scripts, reports)
    wa.session_dir.mkdir(parents=True)
    (wa.session_dir / "creds.json").write_text("{}")
    for suffix in ("", "-wal", "-shm"):
        wa.inbox_file.with_name(wa.inbox_file.name + suffix).write_text("x")
    wa._write_state({"phone": "1555", "account": "+1555", "reported": False})
    await wa.sync_remote({"id": "whatsapp", "state": "not_connected"})  # not reported yet: a link in flight, keep it
    assert wa.linked()
    wa._write_state({"phone": "1555", "account": "+1555", "reported": True})
    await wa.sync_remote({"id": "whatsapp", "state": "connected"})
    assert wa.linked()
    await wa.sync_remote({"id": "whatsapp", "state": "not_connected"})
    await wa.idle()
    assert not wa.linked() and reports[-1] == ("not_connected", None)
    assert not list(wa.inbox_file.parent.glob("inbox.sqlite*"))


async def test_a_parked_gateway_adapter_shows_needs_attention(tmp_path, scripts):
    """Item 110: the gateway parked whatsapp (pm runtime missing) while the link said connected."""
    reports: list = []
    wa = make_linker(tmp_path, scripts, reports)
    wa.session_dir.mkdir(parents=True)
    (wa.session_dir / "creds.json").write_text("{}")
    wa._write_state({"phone": "1555", "account": "+1555", "reported": True})
    gw = tmp_path / "gateway_state.json"
    gw.write_text(json.dumps({"gateway_state": "degraded", "platforms": {"whatsapp": {
        "state": "fatal", "error_code": "adapter_unavailable", "needs_attention": True}}}))
    v = wa.view()
    assert v["status"] == "needs_attention" and "could not start" in v["error"]
    await wa.sync_remote({"id": "whatsapp", "state": "connected"})
    assert reports == [("needs_attention", "+1555")] and wa.linked()
    gw.write_text(json.dumps({"platforms": {"whatsapp": {"state": "connected"}}}))
    assert wa.view()["status"] == "connected"
    await wa.sync_remote({"id": "whatsapp", "state": "needs_attention"})
    assert reports[-1] == ("connected", "+1555")
    await wa.sync_remote({"id": "whatsapp", "state": "connected"})
    assert len(reports) == 2


async def test_stale_gateway_state_is_not_a_problem(tmp_path, scripts):
    """A restarted gateway keeps the previous process's platform entries until the adapter writes its own, and
    upstream leaves needs_attention=True through "connecting": neither is a parked adapter."""
    reports: list = []
    wa = make_linker(tmp_path, scripts, reports)
    wa.session_dir.mkdir(parents=True)
    (wa.session_dir / "creds.json").write_text("{}")
    wa._write_state({"phone": "1555", "account": "+1555", "reported": True})
    gw = tmp_path / "gateway_state.json"
    gw.write_text(json.dumps({"pid": 200, "platforms": {"whatsapp": {"state": "fatal", "writer_pid": 100}}}))
    assert wa.view()["status"] == "connected"
    gw.write_text(json.dumps({"pid": 200, "platforms": {"whatsapp": {
        "state": "connecting", "needs_attention": True, "writer_pid": 200}}}))
    assert wa.view()["status"] == "connected"
    await wa.sync_remote({"id": "whatsapp", "state": "connected"})
    assert reports == []
    gw.write_text(json.dumps({"pid": 200, "platforms": {"whatsapp": {"state": "fatal", "writer_pid": 200}}}))
    assert wa.view()["status"] == "needs_attention"


# --------------------------------------------------------------------------- agent routes over the tunnel
async def test_agent_routes_and_control_report(tmp_path, scripts):
    control = make_fake_control()
    seen: list = []

    async def state(req, w):
        assert req.headers.get("authorization") == f"Instance {TOKEN}"
        seen.append(req.json())
        await send_json(w, 200, {"ok": True})

    control.route("POST", "/internal/instance/connections/whatsapp/state", state)
    await control.start()
    s = Settings(api_url=control.base, instance_token=TOKEN, hermes_home=tmp_path, node_bin=sys.executable,
                 whatsapp_bridge=str(scripts["bridge"]),
                 whatsapp_config_cmd=[sys.executable, str(scripts["rec"]), str(scripts["calls"]), "config"],
                 gateway_restart_cmd=[sys.executable, str(scripts["rec"]), str(scripts["calls"]), "restart"])
    agent = Agent(s, proc=tmp_path / "noproc")
    try:
        async def call(method):
            st, hdrs, body = await agent.handle_tunnel_local(method, "/hermes-cloud/whatsapp/link", {}, b"")
            return st, json.loads(body)

        assert await call("GET") == (200, {"status": "idle"})
        st, v = await call("POST")
        assert st == 200 and v["status"] == "starting"
        await wait_for(lambda: agent.whatsapp.status == "qr")
        assert (await call("GET"))[1]["qr"] in ("QR-ONE", "QR-TWO")
        (agent.whatsapp.session_dir.parent / "SCAN").touch()
        await agent.whatsapp.idle()
        assert (await call("GET"))[1] == {"status": "connected", "account": "+15551234567"}
        assert seen == [{"state": "connected", "account": "+15551234567"}]
        assert (await call("DELETE"))[1] == {"status": "idle"}
        await agent.whatsapp.idle()
        assert seen[-1] == {"state": "not_connected", "account": None}
        assert (await call("PUT"))[0] == 405
    finally:
        await agent.whatsapp.close()
        await agent.http.aclose()
        await control.stop()


# --------------------------------------------------------------------------- whatsapp_config.py
class JsonYaml:
    """JSON is YAML: stands in for hermes_yaml's round-trip loader in tests."""
    def load(self, text):
        return json.loads(text)

    def dump(self, data, stream: StringIO):
        stream.write(json.dumps(data, indent=1))


def load_config_script():
    path = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/whatsapp_config.py"
    spec = importlib.util.spec_from_file_location("whatsapp_config", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_whatsapp_config_enable_disable(tmp_path, monkeypatch):
    mod = load_config_script()
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    (tmp_path / ".env").write_text("API_SERVER_KEY=k\nexport WHATSAPP_MODE=bot\nWHATSAPP_MODE=bot\n# keep\n")
    (tmp_path / "config.yaml").write_text(json.dumps({"plugins": {"enabled": ["hermes-cloud"], "disabled": ["telegram-platform", "whatsapp-platform"]},
                                                      "platforms": {"api_server": {"enabled": True}}}))
    assert mod.main(["enable"], yaml=JsonYaml()) == 2  # owner's number is required
    assert mod.main(["enable", "--allowed", "+1 555 1234567,98765"], yaml=JsonYaml()) == 0
    env = (tmp_path / ".env").read_text()
    assert env == ("API_SERVER_KEY=k\nWHATSAPP_MODE=self-chat\n# keep\nWHATSAPP_ENABLED=true\n"
                   "WHATSAPP_DM_POLICY=allowlist\nWHATSAPP_GROUP_POLICY=disabled\nWHATSAPP_ALLOWED_USERS=15551234567,98765\n")
    cfg = json.loads((tmp_path / "config.yaml").read_text())
    assert cfg["plugins"] == {"enabled": ["hermes-cloud", "whatsapp-platform"], "disabled": ["telegram-platform"]}
    assert cfg["platforms"]["whatsapp"] == {"enabled": True, "extra": {"bridge_script": "/opt/hermes-cloud/whatsapp-bridge/bridge.js"}}
    assert cfg["platforms"]["api_server"] == {"enabled": True}
    assert mod.main(["disable"], yaml=JsonYaml()) == 0
    cfg = json.loads((tmp_path / "config.yaml").read_text())
    assert cfg["plugins"] == {"enabled": ["hermes-cloud"], "disabled": ["telegram-platform", "whatsapp-platform"]}
    assert cfg["platforms"]["whatsapp"]["enabled"] is False
    assert "WHATSAPP_ENABLED=false\n" in (tmp_path / ".env").read_text()
