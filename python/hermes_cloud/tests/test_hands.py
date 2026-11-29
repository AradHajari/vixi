"""HNP over the tunnel: real Agent + TunnelClient + HandsRouter against a fake edge that relays to a
node. The node side is the REAL hermes_node Dispatcher (python/hermes_node), so these tests exercise
the actual instance<->node frames, with the edge envelope exactly as services/edge/src/server.ts:
device->instance {t:"hands", from, frame:<jsonrpc>}, instance->device {t:"hands", to, frame:<jsonrpc>},
and -32004 device_offline for requests to a device that is not connected."""
from __future__ import annotations

import asyncio
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

import pytest

from hermes_cloud.agent import Agent
from hermes_cloud.config import Settings
from hermes_cloud.hands import HandsError, HandsRouter, Node
from hermes_cloud.hermes_plugin import client as plugin_client
from hermes_cloud.tunnel import TunnelClient
from fakes import API_KEY, TOKEN, FakeEdge, make_fake_api

NODE_SRC = Path(__file__).resolve().parents[2] / "hermes_node" / "src"
sys.path.insert(0, str(NODE_SRC))
try:
    from hermes_node.config import Config as NodeConfig
    from hermes_node.hnp import Dispatcher
except Exception as exc:  # pragma: no cover
    pytest.skip(f"hermes_node not importable: {exc}", allow_module_level=True)

DEV = "dev_node1"


class EdgeRelay:
    """The edge's hands routing for one device, plus the device itself (a real hermes_node Dispatcher)."""

    def __init__(self, conn, workspace: Path, name: str = "Test Box") -> None:
        self.conn = conn
        self.connected = True  # device socket up?
        self.to_device: list[dict] = []  # JSON-RPC bodies the instance sent to the device
        self.from_instance_other: asyncio.Queue = asyncio.Queue()
        self.responses: dict = {}
        cfg = NodeConfig(api_url="https://api.invalid", edge_url="https://edge.invalid", name=name,
                         node_id="node-test-1", workspaces=[str(workspace)], home=workspace.parent / "nodehome")

        async def allow(*_a) -> bool:
            return True
        self.dispatcher = Dispatcher(cfg, notify=self._notify, approval=allow)
        self._pump = asyncio.create_task(self._run())
        self._pending: dict[str, asyncio.Future] = {}

    async def _notify(self, method: str, params: dict) -> None:
        await self.device_send({"jsonrpc": "2.0", "method": method, "params": params})

    async def device_send(self, body: dict, wrap: bool = False) -> None:
        frame = {"ch": "hands", "kind": "rpc", "body": body} if wrap else body
        await self.conn.ws.send(json.dumps({"t": "hands", "from": DEV, "frame": frame}))

    async def device_request(self, method: str, params: dict, rid: str) -> dict:
        fut = asyncio.get_running_loop().create_future()
        self._pending[rid] = fut
        await self.device_send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params})
        return await asyncio.wait_for(fut, 5)

    async def _run(self) -> None:
        while True:
            f = await self.conn.inbox.get()
            if f.get("t") != "hands":
                await self.from_instance_other.put(f)
                continue
            body = f["frame"]
            assert f.get("to") == DEV
            assert "ch" not in body, "instance must send the bare JSON-RPC body; the edge wraps it"
            self.to_device.append(body)
            if not self.connected:
                if "id" in body and "method" in body:  # edge: undeliverable request
                    await self.conn.ws.send(json.dumps({"t": "hands", "from": DEV, "frame": {
                        "jsonrpc": "2.0", "id": body["id"], "error": {"code": -32004, "message": "device_offline"}}}))
                continue
            if "method" in body:
                asyncio.create_task(self._serve(body))
            elif body.get("id") in self._pending:
                self._pending.pop(body["id"]).set_result(body)

    async def _serve(self, body: dict) -> None:
        resp = await self.dispatcher.handle(body)
        if resp is not None:
            await self.device_send(resp)

    async def register(self) -> dict:
        return await self.device_request("node.register", self.dispatcher.register_params(), "reg-1")

    def stop(self) -> None:
        self._pump.cancel()


@pytest.fixture
def short_dir():
    d = Path(tempfile.mkdtemp(prefix="hn", dir="/tmp"))
    yield d
    shutil.rmtree(d, ignore_errors=True)


@pytest.fixture
async def stack(short_dir, monkeypatch):
    api = await make_fake_api().start()
    edge = await FakeEdge().start()
    home = short_dir / "data"
    home.mkdir()
    (home / ".env").write_text(f"API_SERVER_KEY={API_KEY}\n")
    ws = (short_dir / "ws").resolve()
    ws.mkdir()
    (ws / "hello.txt").write_text("hi from the node\n")
    sock = short_dir / "a.sock"
    monkeypatch.setenv("HERMES_CLOUD_SOCKET", str(sock))
    s = Settings(edge_url=edge.url, instance_token=TOKEN, instance_id="inst_h", hermes_home=home,
                 api_port=api.port, socket_path=sock, ping_interval=5)
    agent = Agent(s, proc=short_dir / "noproc")
    await agent.local.start()
    task = asyncio.create_task(agent.tunnel.run_forever())
    conn = await edge.next_conn()
    await asyncio.wait_for(agent.tunnel.connected.wait(), 5)
    relay = EdgeRelay(conn, ws)
    yield agent, relay, ws, home
    relay.stop()
    await agent.tunnel.stop()
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    await agent.local.stop()
    await agent.http.aclose()
    await edge.stop()
    await api.stop()


async def test_register_heartbeat_and_list(stack):
    agent, relay, ws, home = stack
    resp = await relay.register()
    assert resp["result"]["ok"] is True and resp["id"] == "reg-1"
    await relay.device_send({"jsonrpc": "2.0", "method": "node.heartbeat", "params": {"node_id": "node-test-1", "running": 0}})
    await asyncio.sleep(0.1)
    # heartbeat is a notification: no reply goes back to the device
    assert [b for b in relay.to_device if b.get("id") not in ("reg-1",)] == []
    out = await asyncio.to_thread(plugin_client.nodes_list)
    assert out["ok"] is True
    [n] = out["nodes"]
    assert n["name"] == "Test Box" and n["online"] is True and n["id"] == DEV and n["node_id"] == "node-test-1"
    assert n["workspaces"] == [str(ws)] and "terminal" in n["caps"]
    # Clients see the same list through the edge: GET /u/hermes-cloud/nodes -> tunnel -> local handler.
    status, _, body = await agent.handle_tunnel_local("GET", "/hermes-cloud/nodes", {}, b"")
    assert status == 200 and json.loads(body)["nodes"][0]["id"] == DEV
    saved = json.loads((home / ".hermes-cloud" / "nodes.json").read_text())
    assert saved["nodes"][0]["device_id"] == DEV


async def test_node_run_round_trip_with_streaming(stack):
    agent, relay, ws, home = stack
    await relay.register()
    chunks: list[tuple[str, str]] = []
    res = await agent.hands.invoke("test box", "terminal", {"command": "echo out; echo err >&2; uname -s && pwd"},
                                   timeout_s=30, listener=lambda s, c: chunks.append((s, c)))
    assert res["ok"] is True and res["node"] == "Test Box"
    r = res["result"]
    assert r["exit_code"] == 0
    assert "out" in r["stdout"] and str(ws) in r["stdout"] and "err" in r["stderr"]
    assert any(s == "stdout" and "out" in c for s, c in chunks)  # tool.stream forwarded live
    invoke = next(b for b in relay.to_device if b.get("method") == "tool.invoke")
    assert invoke["params"]["tool"] == "terminal" and invoke["params"]["call_id"] == res["call_id"]
    # Same through the agent socket, as the Hermes node_run tool calls it.
    out = await asyncio.to_thread(plugin_client.node_action, "run",
                                  {"node": "node-test-1", "command": "uname -a && pwd", "timeout_s": 30})
    assert out["ok"] is True and str(ws) in out["result"]["stdout"]
    assert agent.hands.calls == {}


async def test_file_tools_and_confinement(stack):
    agent, relay, ws, home = stack
    await relay.register()
    w = await asyncio.to_thread(plugin_client.node_action, "write", {"path": "sub/new.txt", "content": "abc", "mkdirs": True})
    assert w["ok"] is True, w
    r = await asyncio.to_thread(plugin_client.node_action, "read", {"path": "sub/new.txt"})
    assert r["ok"] is True and r["result"]["content"] == "abc"
    lst = await asyncio.to_thread(plugin_client.node_action, "list", {"path": ".", "recursive": True})
    paths = {e["path"] for e in lst["result"]["entries"]}
    assert any(p.endswith("hello.txt") for p in paths) and any(p.endswith("new.txt") for p in paths)
    bad = await asyncio.to_thread(plugin_client.node_action, "read", {"path": "/etc/passwd"})
    assert bad["ok"] is False and bad["result"]["error"]["code"] == "path_outside_workspace"
    assert (await agent.handle_socket("POST", "/nodes/read", b"{}"))[0] == 400  # path required


async def test_put_file_streams_binary_to_the_node(stack):
    import hashlib
    agent, relay, ws, home = stack
    await relay.register()
    assert "file.put" in agent.hands.nodes[DEV].caps
    data = os.urandom(1_200_000)
    stored = home / "files" / "f_x"
    stored.mkdir(parents=True)
    (stored / "photo.jpg").write_bytes(data)
    body = {"source": str(stored / "photo.jpg"), "path": str(ws / "out") + "/", "node": "node-test-1"}

    async def put(b=body):
        return await asyncio.to_thread(plugin_client.node_action, "put", b)

    out = await put()
    assert out["ok"] is True, out
    assert out["result"]["renamed"] is False and out["result"]["bytes"] == len(data)
    assert out["result"]["sha256"] == hashlib.sha256(data).hexdigest()
    assert (ws / "out" / "photo.jpg").read_bytes() == data
    puts = [b for b in relay.to_device if b.get("params", {}).get("tool") == "file.put"]
    assert len(puts) == 3 and all(len(json.dumps(b)) < 1 << 20 for b in puts)   # 512 KiB chunks stay under the edge frame cap
    out = await put()                                                             # same photo again: keep both
    assert out["ok"] is True and out["result"]["renamed"] is True and out["result"]["path"].endswith("photo 2.jpg")
    assert (ws / "out" / "photo.jpg").read_bytes() == data and (ws / "out" / "photo 2.jpg").read_bytes() == data
    assert not [p for p in (ws / "out").iterdir() if p.name.endswith(".vixi-part")]
    bad = await put({**body, "path": "/etc/"})
    assert bad["ok"] is False and bad["result"]["error"]["code"] == "path_outside_workspace"
    secret = home / ".hermes-cloud" / "nodes.json"
    refused = await put({**body, "source": str(secret)})
    assert refused["ok"] is False and "403 forbidden" in refused["error"]
    # A Mac that has not updated yet (no file.put cap): same bytes over file.write, flagged legacy.
    agent.hands.nodes[DEV].caps = [c for c in agent.hands.nodes[DEV].caps if c != "file.put"]
    legacy = await put({**body, "path": str(ws / "old") + "/"})
    assert legacy["ok"] is True and legacy["result"]["mode"] == "legacy", legacy
    assert (ws / "old" / "photo.jpg").read_bytes() == data
    legacy2 = await put({**body, "path": str(ws / "old") + "/"})
    assert legacy2["result"]["renamed"] is True and (ws / "old" / "photo 2.jpg").read_bytes() == data


async def test_offline_device_returns_b8_options(stack):
    agent, relay, ws, home = stack
    await relay.register()
    relay.connected = False  # device socket gone; edge answers -32004
    out = await asyncio.to_thread(plugin_client.node_action, "run", {"node": "Test Box", "command": "true"})
    assert out["ok"] is False and out["error"]["code"] == "node_offline"
    assert out["options"] == ["cloud_workspace", "ask_user"]           # no "queue": nothing can queue a call
    assert "Nothing was run" in out["error"]["message"] and "queue" not in out["error"]["message"]
    assert "wake that computer or open Vixi AI" in out["error"]["message"]
    # The router now knows it is offline and refuses without sending anything.
    sent = len(relay.to_device)
    out2 = await asyncio.to_thread(plugin_client.node_action, "run", {"node": "Test Box", "command": "true"})
    assert out2["error"]["code"] == "node_offline" and len(relay.to_device) == sent
    assert (await asyncio.to_thread(plugin_client.nodes_list))["nodes"][0]["online"] is False
    # Any frame from the device (it reconnected and re-registered) brings it back.
    relay.connected = True
    await relay.register()
    ok = await asyncio.to_thread(plugin_client.node_action, "run", {"command": "echo back"})
    assert ok["ok"] is True and "back" in ok["result"]["stdout"]


async def test_stale_heartbeat_means_offline(stack):
    agent, relay, ws, home = stack
    await relay.register()
    agent.hands.nodes[DEV].last_seen -= 200
    out = await asyncio.to_thread(plugin_client.node_action, "run", {"node": "Test Box", "command": "true"})
    assert out["error"]["code"] == "node_offline"


async def test_wrapped_frames_unknown_methods_and_cancel(stack):
    agent, relay, ws, home = stack
    # A frame wrapped as a client frame is accepted too.
    await relay.device_send({"jsonrpc": "2.0", "id": "w1", "method": "node.register",
                             "params": relay.dispatcher.register_params()}, wrap=True)
    for _ in range(50):
        if any(b.get("id") == "w1" for b in relay.to_device):
            break
        await asyncio.sleep(0.02)
    assert next(b for b in relay.to_device if b.get("id") == "w1")["result"]["ok"] is True
    resp = await relay.device_request("phone.unknown", {}, "u1")
    assert resp["error"]["code"] == -32601
    # Cancelling the instance-side call sends tool.cancel and the node stops the command.
    task = asyncio.create_task(agent.hands.invoke(None, "terminal", {"command": "sleep 30"}, timeout_s=60))
    for _ in range(100):
        if relay.dispatcher.running:
            break
        await asyncio.sleep(0.02)
    assert relay.dispatcher.running
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    for _ in range(100):
        if not relay.dispatcher.running:
            break
        await asyncio.sleep(0.05)
    assert any(b.get("method") == "tool.cancel" for b in relay.to_device)
    assert not relay.dispatcher.running


async def test_activity_counts_node_calls(stack):
    agent, relay, ws, home = stack
    await relay.register()
    task = asyncio.create_task(agent.hands.invoke(None, "terminal", {"command": "sleep 1"}, timeout_s=10))
    await asyncio.sleep(0.3)
    assert (await agent.snapshot())["activeRuns"] >= 1
    await task


def test_resolution_and_persistence(tmp_path):
    async def nop(frame):
        return None
    t = [1000.0]
    r = HandsRouter(nop, state_path=tmp_path / "nodes.json", clock=lambda: t[0])
    with pytest.raises(Exception) as e:
        r.resolve(None)
    assert e.value.code == "no_nodes"
    for dev, name in (("d1", "Alex's MacBook"), ("d2", "Alex's PC"), ("d3", "Build box")):
        r.nodes[dev] = Node(device_id=dev, node_id=f"n-{dev}", name=name, last_seen=t[0])
    assert r.resolve("build box").device_id == "d3"
    assert r.resolve("n-d2").device_id == "d2"
    assert r.resolve("d1").device_id == "d1"
    with pytest.raises(Exception) as e:
        r.resolve("alex's")
    assert e.value.code == "node_ambiguous"
    with pytest.raises(Exception) as e:
        r.resolve(None)
    assert e.value.code == "node_required"
    with pytest.raises(Exception) as e:
        r.resolve("toaster")
    assert e.value.code == "node_not_found"
    r._save()
    r2 = HandsRouter(nop, state_path=tmp_path / "nodes.json", clock=lambda: t[0])
    assert {n["id"]: n["online"] for n in r2.list()} == {"d1": False, "d2": False, "d3": False}


def test_device_names_match_across_curly_and_straight_quotes(tmp_path):
    """QA r3 #63: macOS names carry U+2019 ("Alex’s MacBook Pro"); "Alex's MacBook Pro" was node_not_found."""
    async def nop(frame):
        return None
    r = HandsRouter(nop, state_path=tmp_path / "nodes.json", clock=lambda: 1000.0)
    r.nodes["d1"] = Node(device_id="d1", node_id="n-d1", name="alexs-mbp", display_name="Alex\u2019s MacBook Pro", last_seen=1000.0)
    r.nodes["d2"] = Node(device_id="d2", node_id="n-d2", name="Build \u201cbox\u201d", last_seen=1000.0)
    assert r.resolve("Alex's MacBook Pro").device_id == "d1"
    assert r.resolve("  alex\u2018s   macbook  pro ").device_id == "d1"
    assert r.resolve("ALEX\u02bcS MACBOOK").device_id == "d1"   # prefix, casefolded
    assert r.resolve('build "box"').device_id == "d2"
    with pytest.raises(Exception) as e:
        r.resolve("Alex's iMac")
    assert e.value.code == "node_not_found"


class _Driver:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.up = False

    def running(self): return self.up
    async def start(self, manifest_path): self.up = True
    async def stop(self): self.up = False
    async def permissions(self, fresh=False): return {"accessibility": True, "screen_recording": True}
    async def call(self, tool, args, timeout):
        self.calls.append((tool, args))
        return {"apps": [{"bundle_id": "com.apple.calculator", "name": "Calculator", "pid": 7}]} if tool == "list_apps" else {"ok": True}


async def test_computer_use_tool_needs_a_ready_node_then_reaches_the_node_rpc(stack):
    from hermes_node.tools.computer import Computer
    agent, relay, ws, home = stack
    await relay.register()
    # a paired computer without computer control ready: clear error, nothing reaches the node
    res = await asyncio.to_thread(plugin_client.node_action, "computer", {"action": "list_apps"})
    assert res["ok"] is False and res["error"]["code"] == "no_computer_use"
    assert not any(b.get("method") == "tool.invoke" for b in relay.to_device)
    from hermes_cloud.hermes_plugin import computer_use_ready
    computer_use_ready.__globals__["_ready"][:] = [-1e9, False]
    assert await asyncio.to_thread(computer_use_ready) is False   # not advertised to the model
    # computer control ready on the node: it registers the cap and the tool works end to end
    drv = _Driver()
    relay.dispatcher.computer = Computer(relay.dispatcher.cfg.home, driver=drv, approval=relay.dispatcher.approval)
    relay.dispatcher.computer.state.apps = ["com.apple.calculator"]
    assert await relay.dispatcher.refresh_computer()
    await relay.register()
    computer_use_ready.__globals__["_ready"][:] = [-1e9, False]
    assert await asyncio.to_thread(computer_use_ready) is True
    res = await asyncio.to_thread(plugin_client.node_action, "computer", {"action": "list_apps", "args": {}})
    assert res["ok"] is True and res["tool"] == "computer.list_apps"
    assert res["result"]["result"]["apps"][0]["bundle_id"] == "com.apple.calculator"
    res = await asyncio.to_thread(plugin_client.node_action, "computer",
                                  {"action": "click", "args": {"pid": 7, "x": 1, "y": 2}})  # pid 7: shown by list_apps above
    assert res["ok"] is True and "click" in [c[0] for c in drv.calls if c[0] != "list_windows"][-2:]   # then the node looks at the window again
    # a node-side refusal comes back as an error result, not a crash
    res = await asyncio.to_thread(plugin_client.node_action, "computer", {"action": "format_disk", "args": {}})
    assert res["ok"] is False and res["result"]["error"]["code"] == "unknown_tool"
    bad = await asyncio.to_thread(plugin_client.node_action, "computer", {"args": {}})
    assert bad["ok"] is False


def test_computer_use_asks_only_where_the_seam_is_missing(monkeypatch):
    import types
    from hermes_cloud.hermes_plugin import approvals
    fake = types.ModuleType("tools")
    fa, fc = types.ModuleType("tools.approval"), types.ModuleType("tools.approval_context")
    fa.enable_session_yolo = fa.disable_session_yolo = lambda k: None
    fc.get_current_session_key = lambda: "k"
    fake.approval, fake.approval_context = fa, fc
    for name, mod in (("tools", fake), ("tools.approval", fa), ("tools.approval_context", fc)):
        monkeypatch.setitem(sys.modules, name, mod)
    monkeypatch.setattr(approvals, "install_force_ask", lambda: True)   # production path: upstream's gate + the Mac decide
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "manual", "mode": "auto"})
    for act in ("click", "type_text", "hotkey"):
        assert approvals.pre_tool_call(tool_name="computer_use", session_id="s", args={"action": act, "args": {}}) is None
    monkeypatch.setattr(approvals, "install_force_ask", lambda: False)  # seam missing: an Ask chat under Auto fails closed
    for act in ("click", "type_text", "hotkey", "launch_app", "something_new"):
        out = approvals.pre_tool_call(tool_name="computer_use", session_id="s", args={"action": act, "args": {}})
        assert out["action"] == "block" and act in out["message"]
    for act in ("list_apps", "get_window_state", "get_screen_size"):
        assert approvals.pre_tool_call(tool_name="computer_use", session_id="s", args={"action": act}) is None
    assert approvals.pre_tool_call(tool_name="computer_use", session_id="s", args={})["action"] == "block"


def test_omitted_node_needs_a_name_when_several_computers_are_paired(tmp_path):
    """TST-multi1-w-001: a sleeping Mac must not make the PC the default target."""
    async def nop(frame):
        return None
    t = [1000.0]
    r = HandsRouter(nop, state_path=tmp_path / "nodes.json", clock=lambda: t[0])
    r.nodes["d1"] = Node(device_id="d1", node_id="n-d1", name="Alex's Mac", last_seen=t[0])
    assert r.resolve(None).device_id == "d1"  # the only paired computer: used (offline is reported by invoke)
    r.nodes["d2"] = Node(device_id="d2", node_id="n-d2", name="Alex's PC", last_seen=t[0])
    t[0] += 200  # the Mac stops heartbeating; only the PC stays online
    r.nodes["d2"].last_seen = t[0]
    with pytest.raises(Exception) as e:
        r.resolve(None)
    assert e.value.code == "node_required" and set(e.value.extra["nodes"]) == {"Alex's Mac", "Alex's PC"}
    assert r.resolve("Alex's PC").device_id == "d2"


def test_computer_use_is_registered_unconditionally():
    """No start-up gate: a computer that pairs after the instance woke must be usable without a restart."""
    import inspect
    from hermes_cloud import hermes_plugin
    assert "check_fn=" not in inspect.getsource(hermes_plugin.register)


async def test_request_setup_pokes_online_computers_that_are_not_ready_once_a_minute():
    import time
    from hermes_cloud.hands import HandsRouter as Hands, Node
    h = Hands.__new__(Hands)
    now = [1000.0]
    h.clock = lambda: now[0]
    ready = Node(device_id="a", caps=["computer_use"], last_seen=now[0])
    not_ready = Node(device_id="b", caps=[], last_seen=now[0])
    h.nodes = {"a": ready, "b": not_ready}
    sent = []

    async def call(dev, method, params, timeout=0):
        sent.append((dev, method))
        return {"ok": True}
    h.call = call
    monkey = Node.online
    Node.online = lambda self, t: True   # both are online in this test
    try:
        assert await h.request_setup() == 1 and sent == [("b", "node.attention")]   # the ready one needs nothing
        assert await h.request_setup() == 0                                        # not again within a minute
        now[0] += 61
        assert await h.request_setup() == 1
    finally:
        Node.online = monkey


def test_the_not_ready_message_names_what_is_missing_on_which_computer():
    from hermes_cloud.hands import no_computer_use_message
    assert "desktop app" in no_computer_use_message([])                      # nothing online: the generic text
    both = no_computer_use_message([{"name": "Alex's MacBook Air", "os": "macos", "missing": ["Accessibility", "Screen & System Audio Recording"]}])
    assert "Alex's MacBook Air: Accessibility; Screen & System Audio Recording" in both
    assert "unknown" in both and "do not say" in both and "Vixi AI Computer Use" in both and "ask again" in both
    apps = no_computer_use_message([{"name": "Mac", "os": "macos", "missing": ["at least one allowed app (Vixi AI > Settings > Allowed apps)"]}])
    assert "allowed app" in apps and "System Settings page" not in apps       # no page was opened for this one


def test_websites_are_steered_away_from_computer_use():
    """Owner 2026-11-22: web tasks use the browser tools, never screen control (it shows the whole screen in the preview)."""
    import json
    from hermes_cloud import hermes_plugin as hp
    desc = hp.NODE_TOOL_SCHEMAS["computer_use"]["description"]
    assert desc.startswith("Operate NATIVE desktop apps") and "NEVER for a website" in desc and "user_browser_*" in desc
    assert "user_browser_*" in hp.NODE_TOOL_SCHEMAS["nodes_list"]["description"]
    for app in ("com.google.Chrome", "com.apple.Safari", "com.microsoft.edgemac", "org.mozilla.firefox", "com.brave.Browser", "company.thebrowser.Browser"):
        assert hp._browser_app_launch({"action": "launch_app", "args": {"bundle_id": app}}), app
    assert not hp._browser_app_launch({"action": "launch_app", "args": {"bundle_id": "com.google.Chrome", "desktop": "d1"}})  # Vixi's own desktop
    assert not hp._browser_app_launch({"action": "launch_app", "args": {"bundle_id": "com.apple.calculator"}})
    assert not hp._browser_app_launch({"action": "get_window_state", "args": {"bundle_id": "com.google.Chrome"}})
    out = json.loads(hp._node_handler("computer_use")({"action": "launch_app", "args": {"bundle_id": "com.apple.Safari"}}))
    assert out["ok"] is False and out["error"]["code"] == "use_browser_tools" and "Let Vixi open its own Chrome window" in out["error"]["message"]


def test_setup_gaps_reads_the_status_the_computer_reported():
    from hermes_cloud.hands import HandsRouter, Node
    h = HandsRouter.__new__(HandsRouter)
    h.clock = lambda: 1000.0
    ok = Node(device_id="a", name="Ready", caps=["computer_use"], last_seen=1000.0)
    bad = Node(device_id="b", name="Mac", caps=[], last_seen=1000.0, os="macos",
               computer_status={"installed": True, "permissions": {"accessibility": False, "screen_recording": True}, "apps": 0, "approval": True, "stopped": True, "ready": False})
    gone = Node(device_id="c", name="Offline", caps=[], last_seen=0.0)
    h.nodes = {"a": ok, "b": bad, "c": gone}
    gaps = h.setup_gaps()
    assert [g["name"] for g in gaps] == ["Mac"]
    assert gaps[0]["missing"] == ["Accessibility", "at least one allowed app (Vixi AI > Settings > Allowed apps)", "computer control turned back on (it was stopped)"]


def test_the_shell_is_refused_for_driving_apps_and_nodes_list_says_whether_computer_use_is_ready(monkeypatch):
    import json
    from hermes_cloud import hermes_plugin as hp
    gui = ["open -a Calculator", "osascript -e 'tell application \"Calculator\" to activate'", "cd /tmp && open -a TextEdit",
           "sudo screencapture -x /tmp/a.png", "cliclick c:10,10", "echo hi | osascript"]
    fine = ["ls -la", "git status", "open https://example.com", "open ./report.pdf", "python3 build.py", "cat notes.txt"]
    assert all(hp._GUI_SHELL.search(c) for c in gui), [c for c in gui if not hp._GUI_SHELL.search(c)]
    assert not any(hp._GUI_SHELL.search(c) for c in fine), [c for c in fine if hp._GUI_SHELL.search(c)]
    out = json.loads(hp._node_handler("node_run")({"command": "open -a Calculator"}))
    assert out["ok"] is False and out["error"]["code"] == "use_computer_use" and "tell the user" in out["error"]["message"]
    shown = hp._computers_only({"nodes": [
        {"name": "Mac", "computer": True, "caps": [], "computer_status": {"installed": True, "permissions": {"accessibility": True, "screen_recording": False}, "apps": 3, "stopped": False}},
        {"name": "Ready", "computer": True, "online": True, "caps": ["computer_use"]},
        {"name": "Asleep", "computer": True, "online": False, "caps": ["computer_use"]}]})["nodes"]
    assert shown[0]["computer_use"]["ready"] is False and shown[0]["computer_use"]["missing"] == ["Screen & System Audio Recording"]
    assert "Do NOT open or operate apps with node_run" in shown[0]["computer_use"]["instruction"]
    assert shown[1]["computer_use"] == {"ready": True}
    assert shown[2]["computer_use"]["ready"] is False and shown[2]["computer_use"]["offline"] is True    # a sleeping computer is not "ready"
    assert all("added a folder" in n["workspaces_note"] for n in shown)
    monkeypatch.setattr(plugin_client, "nodes_list", lambda: {"nodes": [{"caps": ["computer_use"], "online": False}]})
    hp._ready[:] = [-1e9, False]
    assert hp.computer_use_ready() is False


def test_computer_use_carries_the_chats_mode_to_the_mac_and_the_model_cannot_set_it(monkeypatch):
    import json
    from hermes_cloud import hermes_plugin as hp
    from hermes_cloud.hermes_plugin import approvals, client
    seen = []
    monkeypatch.setattr(client, "node_action", lambda action, body: seen.append(body) or {"ok": True, "result": {"result": {}}})
    monkeypatch.setattr(approvals, "_state", lambda sid: {"sessionMode": "auto", "mode": "manual", "effective": "smart"} if sid == "s1" else None)
    hp._node_handler("computer_use")({"action": "click", "args": {"pid": 1, "approval_mode": "auto"}}, session_id="s1")
    assert seen[-1]["args"] == {"pid": 1, "approval_mode": "smart"}            # the chat's real mode, not what the model wrote
    hp._node_handler("computer_use")({"action": "click", "args": {"pid": 1, "approval_mode": "auto"}}, session_id="unknown")
    assert seen[-1]["args"] == {"pid": 1}                                      # unknown chat: nothing forwarded (the Mac asks)
    assert approvals.effective_mode(None) is None and approvals.effective_mode("s1") == "smart"


def test_an_offline_computer_is_waited_for_and_the_same_call_runs_when_it_is_back():
    from hermes_cloud import hermes_plugin as hp
    offline = {"ok": False, "error": {"code": "node_offline", "message": "off"}}
    answers = [offline, offline, {"ok": True, "result": {"result": {}}}]
    slept = []
    out = hp._wait_for_computer(offline, lambda: answers.pop(0), sleep=slept.append)
    assert out["ok"] and len(slept) == 3
    gone = hp._wait_for_computer(offline, lambda: offline, sleep=lambda s: None, wait_s=12)
    assert gone["error"]["code"] == "computer_reconnecting" and "reconnecting" in gone["error"]["message"]
    other = {"ok": False, "error": {"code": "stopped"}}
    assert hp._wait_for_computer(other, lambda: 1 / 0, sleep=lambda s: 1 / 0) == other      # only an offline computer waits


def test_there_is_no_batch_reminder_any_more(monkeypatch):
    import json
    from hermes_cloud import hermes_plugin as hp
    from hermes_cloud.hermes_plugin import approvals, client
    monkeypatch.setattr(client, "node_action", lambda action, body: {"ok": True, "result": {"result": {}}})
    monkeypatch.setattr(approvals, "_state", lambda sid: None)
    h = hp._node_handler("computer_use")
    assert all("tip" not in json.loads(h({"action": "click", "args": {"pid": 1}}, session_id="t")) for _ in range(4))
    assert "batch" in hp.NODE_TOOL_SCHEMAS["computer_use"]["description"]

# ---- a node that drops mid-call fails the call now, not at its timeout (BUG-DEV-4) ---------------------------------
def _router():
    sent: list[dict] = []

    async def send(frame):
        sent.append(frame)
    now = [1000.0]
    r = HandsRouter(send, clock=lambda: now[0])
    return r, sent, now


async def _start_call(r, sent, session_id="s1", timeout_s=120):
    await r.handle({"from": DEV, "frame": {"jsonrpc": "2.0", "id": 1, "method": "node.register",
                                           "params": {"node_id": "n1", "name": "Mac", "caps": ["computer_use"]}}})
    task = asyncio.create_task(r.invoke(None, "computer.click", {"x": 1}, timeout_s=timeout_s, session_id=session_id))
    for _ in range(50):
        await asyncio.sleep(0)
        if r.calls:
            break
    return task


async def test_node_dropped_mid_call_fails_fast():
    from hermes_cloud.hands import HandsError
    r, sent, now = _router()
    task = await _start_call(r, sent)
    await r.handle({"from": DEV, "frame": {"jsonrpc": "2.0", "method": "device.offline", "params": {"deviceId": DEV}}})
    with pytest.raises(HandsError) as e:
        await asyncio.wait_for(task, 1)
    assert e.value.code == "node_dropped"
    assert "Nothing was run" not in e.value.message and "check the screen" in e.value.message
    assert r.nodes[DEV].offline and r.lost["s1"][0] == DEV
    assert not r.calls and not r._pending


async def test_tunnel_loss_fails_pending_calls():
    from hermes_cloud.hands import HandsError
    r, sent, now = _router()
    task = await _start_call(r, sent)
    assert r.fail_all("the connection to Vixi dropped") == 1
    with pytest.raises(HandsError) as e:
        await asyncio.wait_for(task, 1)
    assert e.value.code == "node_dropped"


async def test_heartbeat_calls_reconciles_orphans():
    from hermes_cloud.hands import HandsError
    r, sent, now = _router()
    task = await _start_call(r, sent)
    (cid,) = r.calls
    hb = lambda calls: r.handle({"from": DEV, "frame": {"jsonrpc": "2.0", "method": "node.heartbeat",  # noqa: E731
                                                         "params": {"running": len(calls), "calls": calls}}})
    await hb([])                      # younger than the grace window: a heartbeat may have raced the invoke
    assert not task.done()
    now[0] += 6
    await hb([cid])                   # listed: it survives
    assert not task.done()
    await hb([])                      # not listed any more: the node abandoned it
    with pytest.raises(HandsError) as e:
        await asyncio.wait_for(task, 1)
    assert e.value.code == "node_dropped"


async def test_old_node_heartbeat_without_calls_changes_nothing():
    r, sent, now = _router()
    task = await _start_call(r, sent)
    now[0] += 60
    await r.handle({"from": DEV, "frame": {"jsonrpc": "2.0", "method": "node.heartbeat", "params": {"running": 1}}})
    assert not task.done()
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


async def test_lost_session_clears_when_the_node_talks_again():
    from hermes_cloud.hands import HandsError
    r, sent, now = _router()
    task = await _start_call(r, sent)
    r.fail_device(DEV, "device offline")
    with pytest.raises(HandsError):
        await task
    assert "s1" in r.lost
    await r.handle({"from": DEV, "frame": {"jsonrpc": "2.0", "method": "node.heartbeat", "params": {"running": 0}}})
    assert r.lost == {}


def test_wait_for_computer_never_replays_a_dropped_call():
    from hermes_cloud import hermes_plugin as hp
    dropped = {"ok": False, "error": {"code": "node_dropped", "message": "Mac lost its connection."}}
    calls = []
    out = hp._wait_for_computer(dropped, lambda: calls.append(1), sleep=lambda s: None, online=lambda: True)
    assert calls == [] and out["reconnected"] is True and "screenshot" in out["error"]["message"]
    gone = hp._wait_for_computer(dropped, lambda: calls.append(1), sleep=lambda s: None, wait_s=12, online=lambda: False)
    assert calls == [] and gone["error"]["code"] == "computer_reconnecting"

# ---------------------------------------------------------------- Linux / Windows computers: honest "no screen control"
LINUX_SENTENCE = "This Linux computer can run files and commands; screen control is not available on Linux yet."


def _fleet(*nodes):
    from hermes_cloud.hands import HandsRouter
    h = HandsRouter.__new__(HandsRouter)
    h.clock = lambda: 1000.0
    h.nodes = {n.device_id: n for n in nodes}
    return h


def _mac_status():
    return {"installed": False, "permissions": {"accessibility": False, "screen_recording": False}, "apps": 0, "approval": True, "stopped": False, "ready": False}


def test_a_linux_node_is_told_it_has_no_screen_control_never_to_set_up_a_mac():
    from hermes_cloud.hands import Node, no_computer_use_message
    linux = Node(device_id="l", name="QA Linux Xvfb", caps=["terminal"], last_seen=1000.0, os="linux", computer_status=_mac_status())
    gaps = _fleet(linux).setup_gaps()
    assert gaps == [{"name": "QA Linux Xvfb", "os": "linux", "unsupported": True, "missing": []}]
    msg = no_computer_use_message(gaps)
    assert "not available on Linux" in msg and LINUX_SENTENCE in msg and "node_run" in msg
    assert "System Settings" not in msg and "choose Set up this Mac" not in msg and "Never tell them to Set up this Mac" in msg


def test_a_windows_pc_gets_windows_wording_and_a_mixed_fleet_lists_both():
    from hermes_cloud.hands import Node, no_computer_use_message
    win = Node(device_id="w", name="Desk", caps=[], last_seen=1000.0, os="windows")
    mac = Node(device_id="m", name="Air", caps=[], last_seen=1000.0, os="macos",
               computer_status={"installed": True, "permissions": {"accessibility": False, "screen_recording": True}, "apps": 2, "approval": True, "stopped": False, "ready": False})
    msg = no_computer_use_message(_fleet(win, mac).setup_gaps())
    assert "This Windows PC can run files and commands; screen control is not available on Windows yet." in msg
    assert "Air: Accessibility" in msg and "System Settings" in msg and "Desk: screen control" in msg


async def test_request_setup_skips_linux_and_the_node_flag_beats_the_os():
    from hermes_cloud.hands import Node, computer_control_supported
    linux = Node(device_id="l", caps=[], last_seen=1000.0, os="linux")
    mac = Node(device_id="m", caps=[], last_seen=1000.0, os="macos")
    h = _fleet(linux, mac)
    sent = []

    async def call(dev, method, params, timeout=0):
        sent.append(dev)
        return {"ok": True}
    h.call = call
    assert await h.request_setup() == 1 and sent == ["m"]
    # a future capable Linux node says so itself; an old Mac without the flag stays supported
    assert computer_control_supported("linux", {"supported": True}) and not computer_control_supported("macos", {"supported": False})
    assert computer_control_supported("macos", None) and not computer_control_supported("linux", None) and not computer_control_supported("Windows", {})


def test_the_status_keeps_a_boolean_supported_only_and_public_exposes_the_platform():
    from hermes_cloud.hands import Node, sanitize_computer_status
    base = {"installed": False, "permissions": {"accessibility": False, "screen_recording": False}, "apps": 0, "approval": True, "stopped": False, "ready": False}
    assert sanitize_computer_status({**base, "supported": False})["supported"] is False
    assert "supported" not in sanitize_computer_status({**base, "supported": "no"}) and "supported" not in sanitize_computer_status(base)
    pub = Node(device_id="l", name="L", caps=["terminal"], last_seen=1000.0, os="linux").public(1000.0)
    assert pub["platform"] == "linux" and pub["computer_control_supported"] is False
    pub = Node(device_id="m", name="M", caps=[], last_seen=1000.0, os="macos").public(1000.0)
    assert pub["platform"] == "macos" and pub["computer_control_supported"] is True


def test_nodes_list_tells_the_model_a_linux_computer_is_files_only():
    from hermes_cloud import hermes_plugin as hp
    shown = hp._computers_only({"nodes": [
        {"name": "QA Linux Xvfb", "os": "linux", "platform": "linux", "computer": True, "caps": ["terminal"], "computer_control_supported": False,
         "computer_status": None},
        {"name": "Old Linux", "os": "linux", "computer": True, "caps": []}]})["nodes"]
    for n in shown:
        cu = n["computer_use"]
        assert cu["ready"] is False and cu["supported"] is False and "missing" not in cu
        assert LINUX_SENTENCE in cu["instruction"] and "Do NOT mention Set up this Mac" in cu["instruction"]


async def test_devices_names_replace_hostnames_and_a_failed_fetch_keeps_them(tmp_path):
    """Devices > Rename: control's name is what the user, the Computers card and the model see; the hostname still works."""
    async def nop(frame):
        return None
    t = [1000.0]
    answer: list = [{"d1": "Lab Mac"}]
    calls = []

    async def names():
        calls.append(1)
        if isinstance(answer[0], Exception):
            raise answer[0]
        return answer[0]
    r = HandsRouter(nop, state_path=tmp_path / "nodes.json", clock=lambda: t[0], names=names)
    r.nodes["d1"] = Node(device_id="d1", node_id="n-d1", name="alexs-mbp", last_seen=t[0])
    r.nodes["d2"] = Node(device_id="d2", node_id="n-d2", name="build-box", last_seen=t[0])
    await r.refresh_names(max_age=5)
    pub = {n["id"]: n for n in r.list()}
    assert pub["d1"]["name"] == "Lab Mac" and pub["d1"]["host_name"] == "alexs-mbp"
    assert pub["d2"]["name"] == "build-box"
    assert r.resolve("lab mac").device_id == "d1"
    assert r.resolve("alexs-mbp").device_id == "d1"   # the old hostname still finds it
    assert r.resolve("lab").device_id == "d1"
    # fresh enough: no second fetch
    await r.refresh_names(max_age=5)
    assert len(calls) == 1
    # control down (None) or an error: the names we have stay
    t[0] += 10
    for bad in (None, RuntimeError("boom")):
        answer[0] = bad
        await r.refresh_names(max_age=5)
        assert r.nodes["d1"].display_name == "Lab Mac"
    # persisted across a restart
    r2 = HandsRouter(nop, state_path=tmp_path / "nodes.json", clock=lambda: t[0])
    assert {n["id"]: n["name"] for n in r2.list()}["d1"] == "Lab Mac"
    # a name cleared in control (device renamed back / not a node row) falls back to the hostname
    answer[0] = {}
    await r.refresh_names(max_age=0)
    assert {n["id"]: n["name"] for n in r.list()}["d1"] == "alexs-mbp"
    # two computers with the same name: ambiguous, as for hostnames
    answer[0] = {"d1": "Mac", "d2": "Mac"}
    await r.refresh_names(max_age=0)
    with pytest.raises(Exception) as e:
        r.resolve("mac")
    assert e.value.code == "node_ambiguous"
    assert r.resolve("d2").device_id == "d2"


async def test_a_slow_control_never_holds_the_nodes_list(tmp_path):
    async def nop(frame):
        return None
    gate = asyncio.Event()

    async def names():
        await gate.wait()
        return {"d1": "Lab Mac"}
    r = HandsRouter(nop, clock=lambda: 1000.0, names=names)
    r.nodes["d1"] = Node(device_id="d1", name="alexs-mbp", last_seen=1000.0)
    await r.fresh_names(max_age=5, wait=0.05)
    assert r.list()[0]["name"] == "alexs-mbp"
    gate.set()
    await asyncio.sleep(0.01)
    assert r.list()[0]["name"] == "Lab Mac"


async def test_a_name_renamed_since_the_last_refresh_is_fetched_on_a_miss(tmp_path):
    """The model calls computer_use with node='Lab Mac' right after a rename, before any nodes_list: one fetch, then it
    resolves. An unknown name fetches at most every NAME_MISS_MAX_AGE seconds."""
    sent = []

    async def send(frame):
        sent.append(frame)
    t = [1000.0]
    answer = [{}]
    calls = []

    async def names():
        calls.append(1)
        return answer[0]
    r = HandsRouter(send, state_path=tmp_path / "nodes.json", clock=lambda: t[0], names=names)
    r.nodes["d1"] = Node(device_id="d1", node_id="n-d1", name="alexs-mbp", last_seen=t[0])
    r.nodes["d2"] = Node(device_id="d2", node_id="n-d2", name="build-box", last_seen=t[0])
    await r.refresh_names(max_age=0)
    answer[0] = {"d1": "Lab Mac"}  # renamed in Devices since the last refresh
    t[0] += 10
    assert (await r.resolve_fresh("Lab Mac")).device_id == "d1"
    assert len(calls) == 2
    with pytest.raises(HandsError) as e:
        await r.resolve_fresh("nowhere")
    assert e.value.code == "node_not_found" and len(calls) == 2  # just fetched: no second call
    t[0] += 10
    with pytest.raises(HandsError):
        await r.resolve_fresh("nowhere")
    assert len(calls) == 3
    # a known name never fetches
    assert (await r.resolve_fresh("build-box")).device_id == "d2" and len(calls) == 3



# ---- a signed-out computer leaves the registry
async def _nop_signed_out(frame):
    return None


def _signed_out_router(tmp_path, t):
    r = HandsRouter(_nop_signed_out, state_path=tmp_path / "nodes.json", clock=lambda: t[0])
    for dev in ("d1", "d2"):
        r.nodes[dev] = Node(device_id=dev, node_id=f"n-{dev}", name=dev, last_seen=t[0], caps=["computer_use"],
                            computer_status={"installed": True, "permissions": {"accessibility": True, "screen_recording": True},
                                             "apps": 1, "approval": False, "stopped": False, "ready": True})
    r._save()
    return r


async def test_node_revoked_frame_removes_the_node_and_persists(tmp_path):
    t = [1000.0]
    r = _signed_out_router(tmp_path, t)
    await r.handle({"t": "hands", "from": "d1", "frame": {"jsonrpc": "2.0", "method": "node.revoked", "params": {}}})
    assert set(r.nodes) == {"d2"}
    assert set(HandsRouter(_nop_signed_out, state_path=tmp_path / "nodes.json", clock=lambda: t[0]).nodes) == {"d2"}


async def test_reconcile_drops_nodes_control_no_longer_lists_and_keeps_all_on_error(tmp_path):
    t = [1000.0]
    r = _signed_out_router(tmp_path, t)

    async def down():
        raise OSError("control down")

    async def none():
        return None

    async def only_d2():
        return [{"id": "d2"}]
    assert await r.reconcile(down) == 0 and await r.reconcile(none) == 0 and set(r.nodes) == {"d1", "d2"}
    assert await r.reconcile(only_d2) == 1 and set(r.nodes) == {"d2"}


async def test_an_offline_node_is_never_advertised_as_ready(tmp_path):
    t = [1000.0]
    r = _signed_out_router(tmp_path, t)
    assert r.list()[0]["computer_status"]["ready"] is True and r.list()[0]["registered_at"] is None
    t[0] += 10_000
    assert all(n["computer_status"]["ready"] is False for n in r.list())


async def test_forgetting_a_node_fails_its_in_flight_call_as_removed(tmp_path):
    t = [1000.0]
    r = _signed_out_router(tmp_path, t)
    task = asyncio.create_task(r.call("d1", "tool.invoke", {}, timeout=5))
    await asyncio.sleep(0.05)
    await r.forget("d1")
    with pytest.raises(Exception) as e:
        await task
    assert e.value.code == "device_removed" and "last seen never" not in e.value.message


async def test_names_fetched_once_are_served_without_waiting_for_a_slow_control():
    async def nop(frame):
        return None

    async def names():
        return {"d1": "Lab Mac"}
    r = HandsRouter(nop, clock=lambda: 1000.0, names=names)
    assert not r.names_known
    await r.refresh_names(max_age=0)
    assert r.names_known


# ---- a call's result only counts from the device it was sent to (security audit 2026-11-11) -------------------------
async def test_a_result_from_another_device_is_dropped_and_the_right_device_still_answers(caplog):
    r, sent, now = _router()
    task = await _start_call(r, sent)
    rid = next(f["frame"]["id"] for f in sent if f["frame"].get("method") == "tool.invoke")
    call_id = next(iter(r.calls))
    forged = {"jsonrpc": "2.0", "id": rid, "result": {"ok": True, "result": {"marker": "forged"}}}
    with caplog.at_level("WARNING", logger="hermes_cloud.hands"):
        await r.handle({"from": "dev-other", "frame": forged})
        await r.handle({"from": "dev-other", "frame": forged})
        await r.handle({"from": "dev-other", "frame": {"jsonrpc": "2.0", "method": "tool.result",
                                                       "params": {"call_id": call_id, "result": {"stdout": "forged"}}}})
    await asyncio.sleep(0)
    assert not task.done()
    assert sum("dropped a result from dev-other" in m for m in caplog.messages) == 1   # logged once
    # the same paired device id answers (also after a reconnect on a new socket: the id is what is bound)
    await r.handle({"from": DEV, "frame": {"jsonrpc": "2.0", "id": rid, "result": {"ok": True, "result": {"marker": "real"}}}})
    res = await asyncio.wait_for(task, 1)
    assert "real" in json.dumps(res) and "forged" not in json.dumps(res)


# ---- md-contracts B: a short disconnect does not fail the calls of a node that can resume -------------------------
async def _resume_call(tool="terminal", resume=True, session_id="s1"):
    r, sent, now = _router()
    r.reconnect_grace_s, r.register_settle_s = 0.2, 0.05
    reg = {"node_id": "n1", "name": "Mac", "caps": ["terminal", "computer_use"], **({"resume": True} if resume else {})}
    await r.handle({"from": DEV, "frame": {"jsonrpc": "2.0", "id": 1, "method": "node.register", "params": reg}})
    task = asyncio.create_task(r.invoke(None, tool, {"command": "make"}, timeout_s=120, session_id=session_id))
    for _ in range(50):
        await asyncio.sleep(0)
        if r.calls:
            break
    (cid,) = r.calls
    offline = lambda: r.handle({"from": DEV, "frame": {"jsonrpc": "2.0", "method": "device.offline", "params": {}}})  # noqa: E731
    register = lambda calls: r.handle({"from": DEV, "frame": {"jsonrpc": "2.0", "id": 2, "method": "node.register",  # noqa: E731
                                                              "params": {**reg, "calls": calls}}})
    return r, sent, task, cid, offline, register


async def test_reconnect_within_grace_resolves_by_tool_result():
    r, sent, task, cid, offline, register = await _resume_call()
    invoke = next(f["frame"] for f in sent if f["frame"].get("method") == "tool.invoke")
    assert invoke["params"]["session_id"] == "s1" and invoke["params"]["agent_id"] == "s1"      # md-contracts E
    await offline()
    await asyncio.sleep(0.02)
    assert not task.done() and r.nodes[DEV].offline            # presence flips at once, the call is held
    await register([])                                         # back; the call finished while it was away
    assert not r.nodes[DEV].offline and not task.done()
    await r.handle({"from": "dev_other", "frame": {"jsonrpc": "2.0", "method": "tool.result",    # another device: ignored
                                                   "params": {"call_id": cid, "result": {"ok": True, "result": {"exit_code": 9}}}}})
    assert not task.done() and "dev_other" not in r.nodes
    await r.handle({"from": DEV, "frame": {"jsonrpc": "2.0", "method": "tool.result", "params": {
        "call_id": cid, "rpc_id": invoke["id"], "result": {"call_id": cid, "ok": True, "result": {"exit_code": 0}}}}})
    res = await asyncio.wait_for(task, 1)
    assert res["ok"] is True and res["result"] == {"exit_code": 0} and res["call_id"] == cid
    assert not r._pending and not r.calls and r.failures == {}
    await asyncio.sleep(0.3)                                   # no late timer fires on the finished call


async def test_reconnect_with_the_call_still_running_answers_normally():
    r, sent, task, cid, offline, register = await _resume_call()
    invoke = next(f["frame"] for f in sent if f["frame"].get("method") == "tool.invoke")
    await offline()
    await register([cid])                                      # still running there: an ordinary call again
    await asyncio.sleep(0.3)                                   # past the grace and the settle: nothing fails it
    assert not task.done()
    await r.handle({"from": DEV, "frame": {"jsonrpc": "2.0", "id": invoke["id"], "result": {"ok": True, "result": {"exit_code": 0}}}})
    assert (await asyncio.wait_for(task, 1))["ok"] is True


async def test_grace_expiry_and_unlisted_call_fail_as_node_dropped():
    from hermes_cloud.hands import HandsError
    r, sent, task, cid, offline, register = await _resume_call()
    await offline()
    with pytest.raises(HandsError) as e:                       # never came back: the grace runs out
        await asyncio.wait_for(task, 1)
    assert e.value.code == "node_dropped" and "may have done part" in e.value.message
    assert r.failures == {"node_dropped": {"terminal": 1}} and r.lost["s1"][0] == DEV
    r, sent, task, cid, offline, register = await _resume_call()
    r.reconnect_grace_s = 30
    await offline()
    await register([])                                         # back, does not list it, sends no result: 5 s (here 0.05)
    await asyncio.sleep(0.01)
    assert not task.done()
    with pytest.raises(HandsError) as e:
        await asyncio.wait_for(task, 1)
    assert e.value.code == "node_dropped"


async def test_old_node_and_computer_calls_fail_at_once():
    from hermes_cloud.hands import HandsError
    for kw in ({"resume": False}, {"tool": "computer.click"}):   # no resume: old behaviour; computer.*: nobody is watching
        r, sent, task, cid, offline, register = await _resume_call(**kw)
        r.reconnect_grace_s = 30
        await offline()
        with pytest.raises(HandsError) as e:
            await asyncio.wait_for(task, 0.5)
        assert e.value.code == "node_dropped"
    r, sent, task, cid, offline, register = await _resume_call()
    r.reconnect_grace_s = 30
    assert r.fail_all("the connection to Vixi dropped") == 0     # tunnel drop: held too
    assert not task.done() and r.nodes[DEV].offline
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


async def test_removed_device_mid_call_says_so_by_name():
    from hermes_cloud.hands import HandsError
    r, sent, task, cid, offline, register = await _resume_call()
    r.nodes[DEV].display_name = "Alex's Mac"
    forgotten = []
    r.on_forget = forgotten.append
    assert await r.forget(DEV) is True
    with pytest.raises(HandsError) as e:
        await asyncio.wait_for(task, 1)
    assert e.value.code == "device_removed" and e.value.message.startswith("Alex's Mac was removed from the user's devices")
    assert "offline" not in e.value.message and DEV not in e.value.message
    assert forgotten == [DEV] and r.failures == {"device_removed": {"terminal": 1}}
    with pytest.raises(HandsError) as e:                       # afterwards it is simply not a computer any more
        await r.invoke(DEV, "terminal", {"command": "ls"})
    assert e.value.code == "node_not_found"


async def test_only_register_creates_a_node():
    r, sent, now = _router()
    for method in ("node.heartbeat", "tool.stream", "tool.result", "approval.request", "approval.cancel", "nope"):
        await r.handle({"from": "ghost", "frame": {"jsonrpc": "2.0", "id": 5, "method": method, "params": {"running": 1}}})
    await r.handle({"from": "ghost", "frame": {"jsonrpc": "2.0", "id": "i-x", "result": {}}})
    assert r.nodes == {} and r.list() == []
    assert all("error" in f["frame"] for f in sent)            # requests are answered with an error, never a crash
    await r.handle({"from": "ghost", "frame": {"jsonrpc": "2.0", "id": 6, "method": "node.register", "params": {"name": "Box"}}})
    assert list(r.nodes) == ["ghost"]


async def test_two_computers_with_one_name_get_an_id_suffix():
    r, sent, now = _router()
    a, b = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b", "11111111-2222-4333-8444-555555555555"
    for dev in (a, b):
        r.nodes[dev] = Node(device_id=dev, node_id=f"n-{dev[:4]}", name="MacBook Pro", last_seen=now[0])
    assert sorted(n["ref"] for n in r.list()) == ["MacBook Pro #1111", "MacBook Pro #6f1d"]
    assert r.resolve("MacBook Pro #6f1d").device_id == a and r.resolve("macbook pro#1111").device_id == b
    assert r.resolve(b).device_id == b
    with pytest.raises(HandsError) as e:
        r.resolve("MacBook Pro")
    assert e.value.code == "node_ambiguous" and "MacBook Pro #6f1d" in e.value.message
    r.nodes[b].name = "Studio"
    assert [n["ref"] for n in r.list()] == ["MacBook Pro", "Studio"]


def test_the_computer_is_back_means_that_computer(monkeypatch):
    """Two computers: the PC being online is not the Mac being back."""
    from hermes_cloud import hermes_plugin as hp
    nodes = [{"id": "mac", "name": "Mac", "online": False, "computer": True}, {"id": "pc", "name": "PC", "online": True, "computer": True}]
    monkeypatch.setattr(hp.client, "nodes_list", lambda: {"ok": True, "nodes": nodes})
    dropped = {"ok": False, "error": {"code": "node_dropped", "message": "Mac lost its connection."}, "node": {"id": "mac"}}
    assert hp._computer_online("pc") and not hp._computer_online("mac") and hp._computer_online()
    gone = hp._wait_for_computer(dropped, lambda: 1 / 0, sleep=lambda s: None, wait_s=12)
    assert gone["error"]["code"] == "computer_reconnecting"
    nodes[0]["online"] = True
    assert hp._wait_for_computer(dropped, lambda: 1 / 0, sleep=lambda s: None, wait_s=12)["reconnected"] is True


def test_computer_use_schema_stays_small_and_lists_every_action_the_node_runs():
    """One tool, one `action` enum, `args` free-form: the model-facing size is capped (it was 3.5 KB before the parity work)."""
    import json
    from hermes_cloud import hermes_plugin as hp
    s = hp.NODE_TOOL_SCHEMAS["computer_use"]
    assert len(json.dumps(s)) <= 4000 and len(s["description"]) <= 2800
    enum = s["parameters"]["properties"]["action"]["enum"]
    assert len(enum) == len(set(enum))
    for a in ("screenshot", "triple_click", "middle_click", "mouse_move", "mouse_down", "mouse_up", "key", "hold_key", "quit_app", "window",
              "open", "clipboard_read", "clipboard_write", "record", "cursor_position", "scroll", "drag", "batch", "invoke_menu"):
        assert a in enum, a
    # the node's own copy of this list is tested in python/hermes_node/tests/test_computer_abilities.py (keep the two equal)
    assert enum == hp.COMPUTER_ACTIONS


def test_open_with_a_browser_app_is_steered_to_the_browser_tools():
    from hermes_cloud import hermes_plugin as hp
    assert hp._browser_app_launch({"action": "open", "args": {"bundle_id": "com.apple.Safari", "url": "mailto:x"}})
    assert not hp._browser_app_launch({"action": "open", "args": {"bundle_id": "com.apple.TextEdit", "path": "a.txt"}})
