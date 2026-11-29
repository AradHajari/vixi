"""Remote helper loop end to end, in process (docs/handoffs/multi-device.md §4).

Real pieces: primary = HandsRouter + RemoteHelpers broker + swarm store + hermes_plugin.remote_child.run; host = hermes_node
Dispatcher + HelperHost + the real rootfs helper_host.py subprocess. The edge is an in-process relay. Only upstream's
AIAgent is a fake module (no model calls): it emits progress, calls a swarm tool (proxied back to the primary as the
member), honours a steer, and returns a result with usage counters.
"""
from __future__ import annotations

import asyncio
import json
import sys
import textwrap
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from hermes_cloud.hands import HandsRouter
from hermes_cloud.hermes_plugin import remote_child, swarm_events, swarm_store
from hermes_cloud.remote_helpers import RemoteHelpers

NODE_SRC = Path(__file__).resolve().parents[2] / "hermes_node" / "src"
sys.path.insert(0, str(NODE_SRC))
try:
    from hermes_node.config import Config as NodeConfig
    from hermes_node.helper_host import HelperHost
    from hermes_node.hnp import Dispatcher
    from hermes_node.tools.confine import Wrapped
except Exception as exc:  # pragma: no cover
    pytest.skip(f"hermes_node not importable: {exc}", allow_module_level=True)

ROOTFS = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "rootfs" / "opt" / "hermes-cloud"
HOST = "dev_pc"

FAKE_AGENT = textwrap.dedent('''
    import json, time
    from tools.registry import registry

    class AIAgent:
        def __init__(self, **kw):
            self.kw = kw
            self.cb = kw["tool_progress_callback"]
            self.model = kw.get("model")
            self.steered = []
            self.stopped = False
            self.session_estimated_cost_usd = 0.0
            self.session_input_tokens = 0
            self.session_output_tokens = 0
        def steer(self, text):
            self.steered.append(text)
            return True
        def interrupt(self, msg=None):
            self.stopped = True
        def get_activity_summary(self):
            return {"api_call_count": 1, "current_tool": "terminal", "last_activity_ts": time.time()}
        def run_conversation(self, user_message, task_id=None, stream_callback=None, **kw):
            for part in ("Running ", "the ", "tests."):   # the model's streamed reply before its tool call
                stream_callback(part)
            self.cb("tool.started", "terminal", "make test", {"command": "make test"}, tool_call_id="call_1")
            board = json.loads(registry.tools["board_post"](
                {"items": [{"title": "remote says hi"}]}))
            self.cb("tool.completed", "terminal", None, None, duration=0.1, is_error=False, result="12 passed",
                    tool_call_id="call_1")
            for _ in range(100):           # wait for the steer the test sends
                if self.steered or self.stopped:
                    break
                time.sleep(0.05)
            self.session_estimated_cost_usd = 0.0123
            self.session_input_tokens, self.session_output_tokens = 1000, 50
            stream_callback("All green.")
            return {"final_response": f"done on {self.kw['model']}: goal={user_message!r} board={board.get('ok')} "
                                      f"steer={self.steered} toolsets={self.kw.get('enabled_toolsets')} "
                                      f"off={self.kw.get('disabled_toolsets')}",
                    "completed": not self.stopped, "interrupted": self.stopped, "api_calls": 2,
                    "messages": [{"role": "assistant", "content": "x"}] * 50}
        def close(self):
            pass
''')
FAKE_REGISTRY = textwrap.dedent('''
    class _R:
        def __init__(self):
            self.tools = {}
        def register(self, name, toolset, schema, handler, **kw):
            self.tools[name] = handler
    registry = _R()
''')


@pytest.fixture
def world(tmp_path, monkeypatch):
    agent_root = tmp_path / "agent"
    (agent_root / "tools").mkdir(parents=True)
    (agent_root / "run_agent.py").write_text(FAKE_AGENT)
    (agent_root / "tools" / "__init__.py").write_text("")
    (agent_root / "tools" / "registry.py").write_text(FAKE_REGISTRY)
    # the approval gate helper_host pins (it refuses to run a helper without it)
    (agent_root / "tools" / "approval.py").write_text("def _presence(approval_callback=None):\n    return (approval_callback, False, False, False)\n")
    (agent_root / "tools" / "approval_context.py").write_text("def _get_approval_mode():\n    return 'smart'\n")
    (agent_root / "tools" / "terminal_tool.py").write_text("_cb = None\ndef set_approval_callback(cb):\n    global _cb\n    _cb = cb\n")
    # upstream's plugin dispatcher, which helper_host routes to the primary's gate (it refuses to run without it)
    (agent_root / "hermes_cli").mkdir()
    (agent_root / "hermes_cli" / "__init__.py").write_text("")
    (agent_root / "hermes_cli" / "plugins.py").write_text(FAKE_PLUGINS)
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    store = swarm_store.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(lambda *a: None))
    swarm_store.set_default(store)
    yield SimpleNamespace(tmp=tmp_path, agent_root=agent_root, store=store)
    swarm_store.set_default(None)


class _Runner:
    """What HelperHost needs from DeviceRunner, with the real helper_host.py and no sandbox (tests only)."""

    def __init__(self, home: Path, agent_root: Path) -> None:
        self.cfg = SimpleNamespace(home=home, workspaces=[])
        self.status = SimpleNamespace(enabled=True)
        self.pack = SimpleNamespace(agent_python=Path(sys.executable), cloud_root=ROOTFS, agent_root=agent_root, root=agent_root,
                                    version="test")
        self.packs = SimpleNamespace(ensure=self._ensure)

    async def _ensure(self):
        return self.pack

    def sandbox_kind(self) -> str:
        return "seatbelt"

    def box_helper(self, argv, pack, *, write):
        return Wrapped([a for a in argv if a != "-P"], "off")

    def _base_env(self, pack):
        import os
        return {"PATH": os.environ.get("PATH", "")}

    async def _api(self, method, path, **kw):
        assert path == "/v1/runner/helper-env"
        return SimpleNamespace(status_code=200, json=lambda: {"env": {"base_url": "https://proxy.invalid", "api_key": "sk-test"}})

    @staticmethod
    def _err(r):
        return ("x", 0)


def test_remote_helper_runs_on_the_host_and_reports_like_a_local_child(world):
    async def go():
        loop = asyncio.get_running_loop()
        node_rpc: dict[str, asyncio.Future] = {}
        router: HandsRouter

        # ---- edge relay: router (primary) <-> dispatcher (host)
        async def primary_send(frame):           # instance -> device
            body = frame["frame"]
            if "method" in body:
                async def serve():
                    resp = await disp.handle(body)
                    if resp is not None:
                        await router.handle({"t": "hands", "from": HOST, "frame": resp})
                asyncio.create_task(serve())
            elif body.get("id") in node_rpc:
                node_rpc.pop(body["id"]).set_result(body)

        router = HandsRouter(primary_send, state_path=None)
        broker = RemoteHelpers(router, lambda: world.store)

        n = [0]

        async def node_request(method, params, timeout=15.0):
            n[0] += 1
            rid = f"n{n[0]}"
            fut = loop.create_future()
            node_rpc[rid] = fut
            await router.handle({"t": "hands", "from": HOST, "frame": {"jsonrpc": "2.0", "id": rid, "method": method, "params": params}})
            msg = await asyncio.wait_for(fut, timeout)
            if "error" in msg:
                raise RuntimeError(msg["error"].get("message"))
            return msg["result"]

        async def node_notify(method, params):
            await router.handle({"t": "hands", "from": HOST, "frame": {"jsonrpc": "2.0", "method": method, "params": params}})

        home = world.tmp / "pc-home"
        home.mkdir()
        cfg = NodeConfig(api_url="https://api.invalid", edge_url="https://edge.invalid", name="PC", node_id="node-pc",
                         workspaces=[], home=home)
        disp = Dispatcher(cfg, notify=None)
        disp.helpers = HelperHost(_Runner(home, world.agent_root), node_request, node_notify, cores=8)
        reg = disp.register_params()
        assert "helper_host" in reg["caps"] and reg["helper_host"]["slots"] >= 1
        await router.handle({"t": "hands", "from": HOST, "frame": {"jsonrpc": "2.0", "id": "r1", "method": "node.register", "params": reg}})
        assert router.nodes[HOST].helper_host["slots"] >= 1

        # ---- the member as the primary's gateway knows it
        world.store.ensure_run("chat")
        world.store.record_child_start("chat", "sa-0-abc", child_session_id="kid-1", goal="Run the tests on the PC", node=HOST)
        events: list[tuple] = []
        child = SimpleNamespace(_subagent_id="sa-0-abc", session_id="kid-1", model="fast-model", provider="litellm", api_mode=None,
                                reasoning_config=None, request_overrides={}, enabled_toolsets=["terminal", "delegation"],
                                disabled_toolsets=[],
                                max_iterations=10, ephemeral_system_prompt="You are a helper.", is_interrupted=False,
                                tool_progress_callback=lambda *a, **k: events.append(a), _pending_steer=None)

        # the gateway thread talks to the broker over the sidecar socket: bridge it to this loop
        def sock(method, path, body=None, timeout=30.0):
            async def route():
                if path == "/swarm/remote/start":
                    return await broker.start(body["member_id"], body["device"], body["spec"], body["session_id"])
                if path.startswith("/swarm/remote/next"):
                    from urllib.parse import parse_qs, urlsplit
                    q = parse_qs(urlsplit(path).query)
                    return await broker.next(q["member"][0], int(q["after"][0]), 0.5)
                if path == "/swarm/remote/steer":
                    return await broker.steer(body["member_id"], body["text"])
                if path == "/swarm/remote/stop":
                    return await broker.stop(body["member_id"], body.get("reason", ""))
                raise AssertionError(path)
            return asyncio.run_coroutine_threadsafe(route(), loop).result(timeout)

        def steer_soon():
            for _ in range(200):
                if any(a[:1] == ("tool.completed",) for a in events):
                    child._pending_steer = "also check lint"
                    return
                time.sleep(0.05)
        threading.Thread(target=steer_soon, daemon=True).start()
        t0 = time.perf_counter()
        streamed: list[str] = []
        res = await asyncio.to_thread(remote_child.run(child, HOST, sock=sock, poll_wait=0.5), user_message="Run the tests on the PC",
                                      stream_callback=streamed.append)
        dt = time.perf_counter() - t0
        # streamed text reached upstream's relay_text (coalesced on the host, in order, before the tool event)
        assert "".join(streamed) == "Running the tests.All green.", streamed
        assert len(streamed) <= 3, streamed
        # a remote helper never delegates further (instance.md §5.5)
        assert "toolsets=['terminal']" in res["final_response"] and "'delegation'" in res["final_response"].split("off=")[1]
        # its transcript is kept here: goal, streamed text + tool call, tool result, final text (the tail adds no dups)
        from hermes_cloud.hermes_plugin import swarm_transcripts
        run_id = world.store.active_run("chat")["id"]
        msgs, cur, trunc = swarm_transcripts.read(run_id, "sa-0-abc", home=world.tmp)
        shape = [(m["role"], m.get("content"), [tc["id"] for tc in m.get("tool_calls") or []]) for m in msgs]
        assert shape[:5] == [("user", "Run the tests on the PC", []), ("assistant", "Running the tests.", ["call_1"]),
                             ("tool", "12 passed", []), ("user", "also check lint", []), ("assistant", "All green.", [])], shape
        assert msgs[2]["tool_call_id"] == "call_1" and msgs[2]["name"] == "terminal"
        # merged from the host's messages_tail: only what the events did not show (50 identical "x" -> one; the final)
        assert [m["content"] for m in msgs[5:6]] == ["x"] and msgs[-1]["content"].startswith("done on fast-model")
        assert len(msgs) == 7 and cur == msgs[-1]["idx"] and not trunc

        assert res.get("completed") is True, res
        assert "done on fast-model" in res["final_response"] and "board=True" in res["final_response"]
        assert "also check lint" in res["final_response"], "the steer reached the remote loop"
        assert len(res["messages"]) == 40, "messages_tail bounded"
        assert [a[0] for a in events][:2] == ["tool.started", "tool.completed"], events
        assert child.session_estimated_cost_usd == pytest.approx(0.0123) and child.session_input_tokens == 1000
        board = world.store.board(world.store.active_run("chat")["id"])
        assert [b["title"] for b in board] == ["remote says hi"], "the swarm tool ran on the primary"
        assert board[0]["created_by"] == "sa-0-abc", "...as that member"
        assert dt < 10, dt
        for _ in range(50):
            if not disp.helpers.helpers:
                break
            await asyncio.sleep(0.05)
        assert not disp.helpers.helpers, "host forgot the helper once the primary had its result"
    asyncio.run(go())


def test_host_refuses_members_of_other_devices(world):
    async def go():
        sent = []

        async def send(frame):
            sent.append(frame)
        router = HandsRouter(send, state_path=None)
        broker = RemoteHelpers(router, lambda: world.store)
        await router.handle({"t": "hands", "from": "dev_evil", "frame": {"jsonrpc": "2.0", "id": "r", "method": "node.register",
                                                                       "params": {"node_id": "x", "name": "x", "os": "linux", "caps": []}}})
        broker.remotes["sa-1"] = __import__("hermes_cloud.remote_helpers", fromlist=["_Remote"])._Remote("sa-1", HOST, "kid", time.time())
        await router.handle({"t": "hands", "from": "dev_evil", "frame": {"jsonrpc": "2.0", "id": "q", "method": "swarm.tool",
                                                                       "params": {"member_id": "sa-1", "tool": "board_read", "args": {}}}})
        for _ in range(50):
            if any(f["frame"].get("id") == "q" for f in sent):
                break
            await asyncio.sleep(0.02)
        reply = next(f["frame"] for f in sent if f["frame"].get("id") == "q")
        assert "error" in reply and "No such helper" in reply["error"]["message"]
    asyncio.run(go())


def test_lost_host_settles_the_helper_interrupted(world):
    async def go():
        clock = [1000.0]

        async def send(frame):
            pass
        router = HandsRouter(send, state_path=None, clock=lambda: clock[0])
        broker = RemoteHelpers(router, lambda: world.store, clock=lambda: clock[0])
        await router.handle({"t": "hands", "from": HOST, "frame": {"jsonrpc": "2.0", "id": "r", "method": "node.register",
                                                                  "params": {"node_id": "x", "name": "PC", "os": "windows", "caps": []}}})
        from hermes_cloud.remote_helpers import _Remote
        broker.remotes["sa-2"] = _Remote("sa-2", HOST, "kid", clock[0])
        router.fail_device(HOST, "device offline")
        got = await broker.next("sa-2", 0, 0)
        assert "done" not in got and got["host_online"] is False
        clock[0] += 200
        got = await broker.next("sa-2", 0, 0)
        assert got["done"]["interrupted"] and got["done"]["host_lost"]
    asyncio.run(go())


def test_remote_approval_fails_closed_without_the_gate(monkeypatch):
    import sys as _sys
    from hermes_cloud.hermes_plugin import remote_child
    monkeypatch.setitem(_sys.modules, "hermes_cli.plugins", None)      # the gate cannot load: never approve
    assert remote_child._approve({"command": "rm -rf /"}) == "deny"


def test_remote_approval_meets_the_hooks_then_the_terminal_guard(monkeypatch):
    """Same path as a local helper's terminal call: pre_tool_call hooks (per-chat mode, policy) then the terminal guard."""
    import sys as _sys
    import types as _t
    from hermes_cloud.hermes_plugin import remote_child
    seen = []
    plugins = _t.SimpleNamespace(_dispatch_pre_tool_call_hooks=lambda name, args, **ids: (
        seen.append(("hook", name, args["command"], ids["session_id"])) or ("blocked by org policy" if "policy" in args["command"] else None, None)))
    gate = _t.SimpleNamespace(check_all_command_guards=lambda c, env, approval_callback=None: seen.append(
        ("guard", c, env, approval_callback("x", "y") if approval_callback else None, actx.key)) or {"approved": c == "ok"})
    actx = _t.SimpleNamespace(key="root")

    def set_key(k):
        old, actx.key = actx.key, k
        return old
    actx.set_current_session_key = set_key
    actx.reset_current_session_key = lambda tok: setattr(actx, "key", tok)
    tools_pkg = _t.ModuleType("tools")
    tools_pkg.approval, tools_pkg.approval_context = gate, actx
    monkeypatch.setitem(_sys.modules, "hermes_cli.plugins", plugins)
    monkeypatch.setitem(_sys.modules, "tools", tools_pkg)
    monkeypatch.setitem(_sys.modules, "tools.approval", gate)
    monkeypatch.setitem(_sys.modules, "tools.approval_context", actx)
    from hermes_cloud.hermes_plugin import delegation_ext as dx
    member = _t.SimpleNamespace(approval_key="swarm:sa-1")
    monkeypatch.setattr(dx, "member_by_id", lambda mid: member if mid == "sa-1" else None)
    monkeypatch.setattr(dx, "approval_callback", lambda m: (lambda c, d, **k: "asked-" + m.approval_key))
    child = _t.SimpleNamespace(_subagent_id="sa-1", session_id="child-s")
    assert remote_child._approve({"command": "ok"}, child) == "once"
    assert remote_child._approve({"command": "no"}, child) == "deny"
    assert remote_child._approve({"command": "policy x"}, child) == "deny"
    assert ("hook", "terminal", "ok", "child-s") in seen
    assert ("guard", "ok", "local", "asked-swarm:sa-1", "swarm:sa-1") in seen, seen   # its own queue, under its own key
    assert actx.key == "root", "key restored"
    assert remote_child._approve({"command": "ok"}, _t.SimpleNamespace(_subagent_id="gone")) == "deny"
    assert not any(x[0] == "guard" and x[1] == "policy x" for x in seen), "a policy block never reaches the guard"


def test_steer_on_a_remote_child_reaches_the_host():
    import types as _t
    from hermes_cloud.hermes_plugin import remote_child
    calls = []

    def sock(method, path, body=None, timeout=0):
        calls.append(path)
        if path == "/swarm/remote/start":
            return {"ok": True}
        if path == "/swarm/remote/steer":
            return {"ok": True}
        if path.startswith("/swarm/remote/next"):
            ok = child.steer("change course")
            calls.append(("steer_result", ok))
            return {"events": [], "done": {"completed": True, "final_response": "fine"}}
        return {}
    child = _t.SimpleNamespace(_subagent_id="sa-9", session_id="s", is_interrupted=False, tool_progress_callback=None)
    out = remote_child.run(child, "dev-b", sock=sock, poll_wait=0)(user_message="go")
    assert out["final_response"] == "fine" and ("steer_result", True) in calls and "/swarm/remote/steer" in calls


def test_interrupt_on_a_remote_child_stops_the_host_at_once():
    import types as _t
    from hermes_cloud.hermes_plugin import remote_child
    calls = []
    state = {"n": 0}

    def sock(method, path, body=None, timeout=0):
        calls.append(path)
        if path.startswith("/swarm/remote/next"):
            state["n"] += 1
            if state["n"] == 1:
                child.interrupt("stop")
                return {"events": []}
            return {"events": [], "done": {"interrupted": True, "final_response": ""}}
        return {"ok": True}
    flags = []
    child = _t.SimpleNamespace(_subagent_id="sa-8", session_id="s", is_interrupted=False, tool_progress_callback=None,
                               interrupt=lambda *a, **k: flags.append(a))
    out = remote_child.run(child, "dev-b", sock=sock, poll_wait=0)(user_message="go")
    assert flags and calls.index("/swarm/remote/stop") < len(calls) and out.get("interrupted")


def test_public_steer_goes_straight_to_a_remote_helper(tmp_path):
    import asyncio
    from hermes_cloud.swarm.http import SwarmHTTP
    from hermes_cloud.hermes_plugin import swarm_store as ss
    store = ss.Store(tmp_path / "swarm.db")
    rid = store.record_child_start("chat", "sa-1", child_session_id="s1", goal="g", node="dev-b")
    rid = rid["run_id"] if isinstance(rid, dict) else rid
    seen = []

    async def remote_steer(mid, text):
        seen.append((mid, text))
        return True if mid == "sa-1" else None
    async def start(*a, **k):
        return 200, {}
    http = SwarmHTTP(tmp_path, start_message=start, store=store, remote_steer=remote_steer)
    st, out = asyncio.run(http.steer(rid, "sa-1", "change course"))
    assert st == 200 and out["live"] is True and seen == [("sa-1", "change course")]


def test_spec_tells_the_helper_it_is_on_that_computer():
    import types as _t
    from hermes_cloud.hermes_plugin import remote_child
    child = _t.SimpleNamespace(ephemeral_system_prompt="Be brief.", _vixi_member=_t.SimpleNamespace(node="studio-mac"))
    sp = remote_child.spec_for(child, "clean the build folder")["system_prompt"]
    assert sp.startswith("Be brief.") and 'directly on the computer named "studio-mac"' in sp and "node_run" in sp


def test_a_remote_childs_output_schema_retry_never_runs_here(tmp_path, monkeypatch):
    """p27's second seam: upstream's output-schema retry is a plain child.run_conversation on THIS machine, which would
    run a remote helper's tools on the wrong computer and replace the host's answer. A remote member skips the retry
    (its text stays, validity reported); a local child still gets it."""
    import importlib.util
    import types
    from hermes_cloud.hermes_plugin import delegation_ext
    patches = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "patches"
    monkeypatch.syspath_prepend(str(patches))
    spec = importlib.util.spec_from_file_location("p27_under_test", patches / "p27_remote_helper.py")
    p27 = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(p27)
    # The shape of upstream's tools/delegate_tool_child_run.py around both seams (pinned text from p27 itself).
    src = textwrap.dedent('''
        def child_profile_scope(c):
            import contextlib; return contextlib.nullcontext()
        delegated_child_context = child_profile_scope
        def _SchemaOutcome(*a):
            return a
        def first(self, child, user_message):
            if True:
        {run}
        build_retry_message = lambda e: "fix it"
        child_task_id = relay_child_text = None
        def _validate_child_output_schema(child, result):
            _output_schema, _schema_valid, _schema_errors, _first_text = {{"type": "object"}}, False, ["not json"], result["final_response"]
        {retry}
            _retry_result = None
            if True:
                if True:
                    _retry_result = child.run_conversation(
        {history}
            if isinstance(_retry_result, dict):
        {keep}
                    result["final_response"] = _retry_text
                _retry_messages = []
                if True:
        {merge}
                return "retried"
            return "no retry"
    ''').format(run=p27.RUN_OLD, retry=p27.RETRY_OLD, history=p27.HISTORY_OLD, keep=p27.KEEP_OLD, merge=p27.MERGE_OLD)
    root = tmp_path / "root"
    (root / "tools").mkdir(parents=True)
    (root / "tools" / "delegate_tool_child_run.py").write_text(src)
    p27.apply(root)
    p27.verify(root)
    ns: dict = {}
    vixi_swarm = types.ModuleType("tools.vixi_swarm")
    vixi_swarm.is_remote = delegation_ext.is_remote
    vixi_swarm.remote_runner = lambda child: None
    real = importlib.util.spec_from_file_location("vixi_swarm_real", patches / "vixi_swarm.py")
    real_mod = importlib.util.module_from_spec(real)
    real.loader.exec_module(real_mod)
    for name in ("retry_history", "retry_unusable", "merge_retry_messages"):
        setattr(vixi_swarm, name, getattr(real_mod, name))
    monkeypatch.setitem(sys.modules, "tools", types.ModuleType("tools"))
    monkeypatch.setitem(sys.modules, "tools.vixi_swarm", vixi_swarm)
    sys.modules["tools"].vixi_swarm = vixi_swarm
    exec(compile((root / "tools" / "delegate_tool_child_run.py").read_text(), "p27", "exec"), ns)

    calls: list = []
    run = delegation_ext.Run(root_session="s1")
    remote = SimpleNamespace(_vixi_member=delegation_ext.Member("m1", run, "goal", remote=HOST),
                             run_conversation=lambda **k: calls.append(k))
    out = ns["_validate_child_output_schema"](remote, {"final_response": "plain text from the host"})
    assert calls == [] and out == ({"type": "object"}, False, ["not json"], 0)
    local = SimpleNamespace(_vixi_member=delegation_ext.Member("m2", run, "goal"),
                            run_conversation=lambda **k: calls.append(k) or {"final_response": "{}", "messages": []})
    first = [{"role": "user", "content": "the task"}]
    assert ns["_validate_child_output_schema"](local, {"final_response": "x", "messages": first}) == "retried"
    assert len(calls) == 1 and calls[0]["conversation_history"] == first    # QA r3 #51: the retry sees the task


async def _broker(world, clock, calls):
    """A broker over a router with one registered host; ``calls`` records (method, params) and answers per method."""
    async def send(frame):
        pass
    router = HandsRouter(send, state_path=None, clock=lambda: clock[0])
    await router.handle({"t": "hands", "from": HOST, "frame": {"jsonrpc": "2.0", "id": "r", "method": "node.register",
                                                              "params": {"node_id": "x", "name": "PC", "os": "windows", "caps": []}}})

    async def call(device, method, params, timeout=60):
        calls.append((method, params))
        ans = calls.answers.get(method) if hasattr(calls, "answers") else None
        if isinstance(ans, Exception):
            raise ans
        if ans is None and method == "helper.start":
            ans = {"ok": True, "gate": True}       # a current host: its pack confirmed the tool gate
        return ans if ans is not None else {"ok": True}
    router.call = call
    return router, RemoteHelpers(router, lambda: world.store, clock=lambda: clock[0])


class _Calls(list):
    answers: dict


def test_a_start_that_gets_no_answer_is_forgotten_and_stopped_on_the_host(world):
    """helper.start timing out (or the host dropping mid-call) used to leave the entry live: a host that started late kept
    running unseen, its events and tools still accepted. Now the entry goes and a helper.stop is sent."""
    from hermes_cloud.hands import HandsError
    async def go():
        clock, calls = [1000.0], _Calls()
        calls.answers = {"helper.start": HandsError("node_timeout", "no answer")}
        _, broker = await _broker(world, clock, calls)
        with pytest.raises(HandsError):
            await broker.start("sa-9", HOST, {"goal": "x"}, "kid")
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        assert "sa-9" not in broker.remotes
        assert [m for m, _ in calls] == ["helper.start", "helper.stop"] and calls[1][1]["member_id"] == "sa-9"
        with pytest.raises(HandsError, match="No such helper"):
            await broker._on_event(HOST, {"member_id": "sa-9", "seq": 1, "event": {"kind": "x"}})
    asyncio.run(go())


def test_a_host_that_went_quiet_is_lost_counted_from_when_it_was_last_heard(world):
    """Silent host: online() stays true for 95 s after its last frame. Lost is counted from that last frame, so the
    helper settles ~105 s after the host vanished, not 95 + 105 s."""
    async def go():
        clock, calls = [1000.0], _Calls()
        calls.answers = {}
        _, broker = await _broker(world, clock, calls)
        from hermes_cloud.remote_helpers import _Remote
        broker.remotes["sa-2"] = _Remote("sa-2", HOST, "kid", clock[0])
        clock[0] += 96                                   # past ONLINE_WINDOW_S: seen offline for the first time
        assert "done" not in await broker.next("sa-2", 0, 0)
        clock[0] += 10                                   # 106 s since the last frame
        assert (await broker.next("sa-2", 0, 0))["done"]["host_lost"]
        assert world.store.kv_get("host_lost:sa-2")[0]["device"] == HOST
    asyncio.run(go())


def test_the_resume_turn_says_the_computer_went_offline_and_picks_another_device():
    from hermes_cloud.swarm.watcher import resume_prompt
    run = {"id": "run_1", "title": "Build"}
    lost = resume_prompt(run, [{"id": "sa-2", "goal": "build", "node": "Studio", "host_lost": True}], [])
    assert lost.startswith("[VIXI RESUME] The computer running helpers") and "Vixi restarted" not in lost
    assert "went offline" in lost and "do not use that device again" in lost and "device: Studio)" not in lost
    restart = resume_prompt(run, [{"id": "sa-3", "goal": "build", "node": "Studio"}], [])
    assert "Vixi restarted" in restart and "device: Studio" in restart and "do not use that device" not in restart


def test_finished_helpers_are_forgotten_after_a_while(world):
    async def go():
        clock, calls = [1000.0], _Calls()
        calls.answers = {}
        router, broker = await _broker(world, clock, calls)
        await broker.start("sa-1", HOST, {"goal": "x"}, "kid")
        await broker._on_done(HOST, {"member_id": "sa-1", "result": {"final_response": "ok"}})
        clock[0] += 60
        await broker.start("sa-2", HOST, {"goal": "y"}, "kid2")
        assert set(broker.remotes) == {"sa-1", "sa-2"}            # recent: the parent may still read its done
        clock[0] += 700
        router.nodes[HOST].last_seen = clock[0]                   # the host is still around
        await broker.start("sa-3", HOST, {"goal": "z"}, "kid3")
        assert set(broker.remotes) == {"sa-2", "sa-3"}
    asyncio.run(go())


def test_after_a_gateway_restart_remote_helpers_are_stopped_and_refused(world):
    """The gateway restarted: reconcile marks its helpers interrupted. One running on another computer is told to stop
    before the resume turn re-dispatches it, and its host's swarm tools are refused from then on."""
    from hermes_cloud.hands import HandsError
    from hermes_cloud.swarm.watcher import SwarmWatcher
    async def go():
        clock, calls = [1000.0], _Calls()
        calls.answers = {}
        _, broker = await _broker(world, clock, calls)
        s = world.store
        run = s.ensure_run("chat", auto_resume=True)["id"]
        s.record_child_start("chat", "sa-r", child_session_id="kid", goal="build", node=HOST)
        s.heartbeat([])
        await broker.start("sa-r", HOST, {"goal": "build"}, "kid")
        s.kv_set("gateway", {"boot": "new-boot", "live": []})     # a new gateway process
        stopped = []

        async def stop(mid, why):
            stopped.append((mid, why))
            return await broker.stop(mid, why)
        w = SwarmWatcher(s, world.tmp, lambda *a: None, stop_member=stop)
        assert await w.reconcile_and_stop() == [run]
        assert stopped == [("sa-r", "Vixi restarted")] and ("helper.stop", {"member_id": "sa-r", "reason": "Vixi restarted"}) in calls
        with pytest.raises(HandsError, match="stopped"):
            await broker._on_swarm_tool(HOST, {"member_id": "sa-r", "tool": "board_read", "args": {}})
    asyncio.run(go())


def test_a_lost_helper_is_stopped_on_its_host_when_the_host_comes_back(world):
    """Round 2b deep-audit-2: settling a helper host-lost sent no helper.stop, so a laptop that woke up kept running it (and
    its swarm tools were accepted once the resume re-queued the member) while the primary re-ran the same work."""
    from hermes_cloud.hands import HandsError
    from hermes_cloud.remote_helpers import LOST_REASON, _Remote

    async def settle():
        for _ in range(5):
            await asyncio.sleep(0)

    async def go():
        clock, calls = [1000.0], _Calls()
        calls.answers = {"helper.stop": HandsError("node_offline", "asleep")}
        _, broker = await _broker(world, clock, calls)
        world.store.ensure_run("chat", auto_resume=True)
        world.store.record_child_start("chat", "sa-l", child_session_id="kid", goal="build", node=HOST)
        broker.remotes["sa-l"] = _Remote("sa-l", HOST, "kid", clock[0])
        clock[0] += 200
        assert (await broker.next("sa-l", 0, 0))["done"]["host_lost"]
        await settle()
        assert calls == [("helper.stop", {"member_id": "sa-l", "reason": LOST_REASON})]   # tried at once (host asleep)

        calls.answers = {}                                    # the laptop wakes and replays its helper's events
        await broker._on_event(HOST, {"member_id": "sa-l", "seq": 1, "event": {"kind": "x"}})
        await settle()
        assert [m for m, _ in calls] == ["helper.stop", "helper.stop"]
        with pytest.raises(HandsError, match="stopped"):     # never acts as the member next to its replacement
            await broker._on_swarm_tool(HOST, {"member_id": "sa-l", "tool": "board_read", "args": {}})
        await broker._on_event(HOST, {"member_id": "sa-l", "seq": 2, "event": {"kind": "x"}})
        await settle()
        assert len(calls) == 2                                # the stop was answered: not sent again
    asyncio.run(go())


# ---------------------------------------------------------------------------------------------- subagent-tree lane "remote"
def _host_module():
    """The rootfs helper_host.py (runs from the runtime pack on the other computer) as a module."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("helper_host_rootfs", ROOTFS / "helper_host.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


async def _registered(world, clock, *, swarm_call=None, answers=None):
    """Router (registered host, frames captured) + broker with a fake hands.call and an optional swarm_call."""
    sent: list = []

    async def send(frame):
        sent.append(frame)
    router = HandsRouter(send, state_path=None, clock=lambda: clock[0])
    broker = RemoteHelpers(router, lambda: world.store, clock=lambda: clock[0], swarm_call=swarm_call)
    await router.handle({"t": "hands", "from": HOST, "frame": {"jsonrpc": "2.0", "id": "r", "method": "node.register",
                                                              "params": {"node_id": "x", "name": "PC", "os": "linux", "caps": []}}})
    calls: list = []
    answers = answers if answers is not None else {}

    async def call(device, method, params, timeout=60):
        calls.append((method, params))
        ans = answers.get(method)
        if isinstance(ans, Exception):
            raise ans
        if ans is None and method == "helper.start":
            ans = {"ok": True, "gate": True}       # a current host: its pack confirmed the tool gate
        return ans if ans is not None else {"ok": True}
    router.call = call
    return router, broker, calls, sent


async def _settle(n=10):
    for _ in range(n):
        await asyncio.sleep(0)


def test_proxied_waits_run_on_their_own_threads_not_the_shared_pool(world):
    """instance.md fact 10: remote helpers' wait_for_message / ask_user ran on asyncio's default executor (6 threads on a
    2-CPU instance) shared with every swarm HTTP route. Eight waiting remote helpers must leave that pool free."""
    from concurrent.futures import ThreadPoolExecutor
    release = threading.Event()
    seen_threads: list[str] = []

    def swarm_call(tool, args, **kw):
        seen_threads.append(threading.current_thread().name)
        if tool == "wait_for_message":
            release.wait(10)
            return {"ok": True, "messages": [], "timed_out": True}
        return {"ok": True}

    async def go():
        loop = asyncio.get_running_loop()
        loop.set_default_executor(ThreadPoolExecutor(max_workers=6))      # gVisor's 2 CPUs: min(32, 2 + 4)
        clock = [1000.0]
        _, broker, _, _ = await _registered(world, clock, swarm_call=swarm_call)
        from hermes_cloud.remote_helpers import _Remote
        n = 8
        for i in range(n):
            broker.remotes[f"sa-{i}"] = _Remote(f"sa-{i}", HOST, f"kid-{i}", clock[0])
        waits = [asyncio.create_task(broker._on_swarm_tool(HOST, {"member_id": f"sa-{i}", "tool": "wait_for_message",
                                                                  "args": {"timeout_s": 300}})) for i in range(n)]
        for _ in range(200):
            if len([t for t in seen_threads if t.startswith("swarm-remote-wait")]) == n:
                break
            await asyncio.sleep(0.01)
        t0 = time.perf_counter()
        assert await asyncio.wait_for(asyncio.to_thread(lambda: "route"), 2) == "route"   # an HTTP route's thread hop
        hop = time.perf_counter() - t0
        waiting = [t for t in threading.enumerate() if t.name.startswith("swarm-remote-wait")]
        assert len(waiting) == n and hop < 0.5, (len(waiting), hop)
        assert await broker._on_swarm_tool(HOST, {"member_id": "sa-0", "tool": "board_read", "args": {}}) == {"ok": True}
        assert seen_threads[-1].startswith("swarm-remote_"), "quick tools: their own small pool, not the waits'"
        release.set()
        assert all(r["timed_out"] for r in await asyncio.gather(*waits))
        broker.close()
    asyncio.run(go())


def test_time_queued_for_a_wait_thread_counts_against_the_timeout(world):
    from hermes_cloud.remote_helpers import _Remote
    got = []
    broker = RemoteHelpers(HandsRouter(lambda f: None, state_path=None), lambda: world.store,
                           swarm_call=lambda tool, args, **kw: got.append(args) or {"ok": True})
    r = _Remote("sa-1", HOST, "kid", time.time())
    broker._wait_call(broker._swarm_call, "wait_for_message", {}, time.monotonic() - 30, r)
    broker._wait_call(broker._swarm_call, "ask_user", {"timeout_s": 100}, time.monotonic() - 40, r)
    broker._wait_call(broker._swarm_call, "wait_for_message", {"timeout_s": 50}, time.monotonic(), r)
    assert 89 <= got[0]["timeout_s"] <= 90 and 59 <= got[1]["timeout_s"] <= 60 and got[2] == {"timeout_s": 50}


def test_host_proxy_waits_past_the_primary_and_raises_upstreams_deadline(monkeypatch):
    """host:110 used to wait 60 s for a wait_for_message without timeout_s while the primary waited 120 s (ask_user: 60 vs
    900); upstream's ~420 s tool deadline cut longer waits."""
    import types as _t
    from hermes_cloud.hermes_plugin import swarm as swarm_tools
    hh = _host_module()
    assert (hh.WAIT_DEFAULT_S, hh.WAIT_MAX_S) == (swarm_store.WAIT_DEFAULT_S, swarm_store.WAIT_MAX_S)
    assert (hh.ASK_DEFAULT_S, hh.ASK_MIN_S, hh.ASK_MAX_S) == (swarm_store.ASK_DEFAULT_S, swarm_tools.ASK_MIN_S, swarm_tools.ASK_MAX_S)
    assert hh.wait_limits("wait_for_message", {}) == (120.0, 180.0)
    assert hh.wait_limits("wait_for_message", {"timeout_s": 9999}) == (600.0, 660.0)
    assert hh.wait_limits("ask_user", {}) == (900.0, 960.0)
    assert hh.wait_limits("ask_user", {"timeout_s": 5}) == (30.0, 90.0)
    assert hh.wait_limits("ask_user", {"timeout_s": 99999}) == (3600.0, 3660.0)
    assert hh.wait_limits("board_post", {"timeout_s": 500}) == (0.0, 60.0)
    reg: dict = {}
    fake = _t.SimpleNamespace(register=lambda **kw: reg.__setitem__(kw["name"], kw))
    tools_pkg = _t.ModuleType("tools")
    registry_mod = _t.ModuleType("tools.registry")
    registry_mod.registry = fake
    monkeypatch.setitem(sys.modules, "tools", tools_pkg)
    monkeypatch.setitem(sys.modules, "tools.registry", registry_mod)
    hh.register_swarm_proxies(hh.SwarmProxy(), {k: {"name": k} for k in hh.SWARM_PROXY})
    assert reg["wait_for_message"]["execution_timeout"] == 3600 + 60 + 30   # an until wait (#27)
    assert reg["ask_user"]["execution_timeout"] == 3600 + 60 + 30
    assert "execution_timeout" not in reg["board_post"]


def test_host_proxy_acks_content_and_reports_calls_it_gave_up_on(monkeypatch):
    hh = _host_module()
    out: list = []
    monkeypatch.setattr(hh, "emit", out.append)
    proxy = hh.SwarmProxy()

    def answer_with(result, delay=0.0):
        def go():
            for _ in range(200):
                req = next((o for o in out if o.get("t") == "swarm" and o["id"] in proxy.waiting), None)
                if req:
                    time.sleep(delay)
                    proxy.answer(req["id"], result)
                    proxy.answer(req["id"], {"ok": True, "messages": ["dup"]})     # a duplicate is ignored
                    return
                time.sleep(0.005)
        threading.Thread(target=go, daemon=True).start()

    answer_with({"ok": True, "messages": [{"id": 7, "text": "build ready"}]})
    res = proxy.call("wait_for_message", {"from": "sa-2"})
    req = next(o for o in out if o.get("t") == "swarm")
    assert req["args"]["timeout_s"] == 120.0 and req["args"]["_call_id"] == req["id"] and req["args"]["from"] == "sa-2"
    assert res["messages"][0]["text"] == "build ready"
    assert out[-1] == {"t": "event", "event": {"kind": "swarm_ack", "id": req["id"]}}

    out.clear()
    res = proxy.call("wait_for_message", {"timeout_s": 1}, timeout=0.05)       # the primary did not answer in time
    assert res["error"]["code"] == "timeout"
    gave_up = out[-1]["event"]
    assert gave_up["kind"] == "swarm_gave_up" and gave_up["id"] == out[0]["id"]
    proxy.answer(out[0]["id"], {"ok": True, "messages": ["late"]})              # late: ignored here (comes as a steer)

    out.clear()
    answer_with({"ok": False, "error": {"code": "unreachable", "message": "x"}})
    proxy.call("ask_user", {"question": "?"})
    assert out[-1]["event"]["kind"] == "swarm_gave_up", "the node gave up: the primary may still take the answer"

    out.clear()
    answer_with({"ok": True, "items": []})
    proxy.call("board_read", {})
    assert [o["t"] for o in out] == ["swarm"] and "_call_id" not in out[0]["args"], "quick tools: no ids, no acks"


def test_mail_taken_after_the_host_gave_up_is_redelivered_as_a_steer(world):
    """A message the primary marked read must reach the helper even when its host stopped waiting for that call."""
    from hermes_cloud.hands import HandsError
    from hermes_cloud.remote_helpers import _Remote
    gate = threading.Event()

    def swarm_call(tool, args, **kw):
        if args.get("hold"):
            gate.wait(5)
        if tool == "ask_user":
            return {"ok": True, "answered": True, "answer": "use staging", "question_id": 9}
        return {"ok": True, "messages": [{"id": 1, "from": "sa-2", "kind": "text", "text": "build ready"}]}

    async def go():
        clock = [1000.0]
        _, broker, calls, _ = await _registered(world, clock, swarm_call=swarm_call)
        broker.remotes["sa-1"] = r = _Remote("sa-1", HOST, "kid", clock[0])
        ev = lambda seq, e: broker._on_event(HOST, {"member_id": "sa-1", "seq": seq, "event": e})   # noqa: E731

        # 1. the reply went out but the host had given up: its gave-up names the call -> steer with the content
        res = await broker._on_swarm_tool(HOST, {"member_id": "sa-1", "tool": "wait_for_message", "args": {"_call_id": "c1"}})
        assert res["messages"] and "c1" in r.undelivered
        await ev(1, {"kind": "swarm_gave_up", "id": "c1"})
        await _settle()
        steer = [p for m, p in calls if m == "helper.steer"]
        assert len(steer) == 1 and "build ready" in steer[0]["text"] and "only copy" in steer[0]["text"]
        assert not r.undelivered and not r.events, "acks / gave-ups are not replayed to the gateway"

        # 2. acked: nothing is re-sent later
        await broker._on_swarm_tool(HOST, {"member_id": "sa-1", "tool": "wait_for_message", "args": {"_call_id": "c2"}})
        await ev(2, {"kind": "swarm_ack", "id": "c2"})
        await ev(3, {"kind": "swarm_gave_up", "id": "c2"})
        await _settle()
        assert len([1 for m, _ in calls if m == "helper.steer"]) == 1

        # 3. the host gives up while the primary still waits; the answer that comes later goes as a steer
        task = asyncio.create_task(broker._on_swarm_tool(HOST, {"member_id": "sa-1", "tool": "ask_user",
                                                                "args": {"_call_id": "c3", "hold": True}}))
        await asyncio.sleep(0.05)
        await ev(4, {"kind": "swarm_gave_up", "id": "c3"})
        gate.set()
        await task
        await _settle()
        steer = [p for m, p in calls if m == "helper.steer"]
        assert len(steer) == 2 and "use staging" in steer[1]["text"]

        # 4. the steer itself fails (host unreachable): retried at the host's next event
        broker.router_answers = None
        await broker._on_swarm_tool(HOST, {"member_id": "sa-1", "tool": "wait_for_message", "args": {"_call_id": "c4"}})
        broker.hands.call = _failing_then(broker.hands.call, "helper.steer", HandsError("node_offline", "asleep"))
        await ev(5, {"kind": "swarm_gave_up", "id": "c4"})
        await _settle()
        assert r.redeliver, "kept"
        await ev(6, {"kind": "activity"})
        await _settle()
        assert not r.redeliver and len([1 for m, _ in calls if m == "helper.steer"]) == 4
        broker.close()
    asyncio.run(go())


def _failing_then(call, method, exc):
    """hands.call that raises ``exc`` once for ``method``, then behaves as ``call``."""
    state = {"failed": False}

    async def wrapped(device, m, params, timeout=60):
        if m == method and not state["failed"]:
            state["failed"] = True
            await call(device, m, params, timeout)      # recorded in calls
            raise exc
        return await call(device, m, params, timeout)
    return wrapped


def test_a_reconnect_never_drops_replayed_events(world):
    """relay.md §5 item 2 / G8: a fresh event that beat the replay hid the replayed ones (seq <= seen), an approval among
    them hung the host for an hour. Every unseen seq is taken; node.register answers helper_seq so the host replays only
    from the watermark."""
    from hermes_cloud.remote_helpers import _Remote

    async def go():
        clock = [1000.0]
        router, broker, _, sent = await _registered(world, clock)
        broker.remotes["sa-1"] = r = _Remote("sa-1", HOST, "kid", clock[0])
        broker.remotes["sa-x"] = _Remote("sa-x", "dev_other", "kid2", clock[0])
        ev = lambda seq, kind: broker._on_event(HOST, {"member_id": "sa-1", "seq": seq, "event": {"kind": kind, "n": seq}})  # noqa: E731
        for i in (1, 2):
            await ev(i, "progress")
        # the socket drops; seq 3 (an approval) and 4 never arrive; it reconnects and registers
        await router.handle({"t": "hands", "from": HOST, "frame": {"jsonrpc": "2.0", "id": "rr", "method": "node.register",
                                                                  "params": {"node_id": "x", "name": "PC", "os": "linux", "caps": []}}})
        reply = next(f["frame"] for f in sent if f["frame"].get("id") == "rr")
        assert reply["result"]["helper_seq"] == {"sa-1": 2}, "only this host's helpers, from the watermark"
        await ev(5, "activity")                    # a fresh event beats the replay
        assert (await ev(3, "approval")).get("dup") is None
        await ev(4, "progress")
        assert (await ev(4, "progress"))["dup"] and (await ev(2, "progress"))["dup"]
        got = await broker.next("sa-1", 0, 0)
        assert [(e["kind"], e["hseq"]) for e in got["events"]] == [("progress", 1), ("progress", 2), ("activity", 5),
                                                                   ("approval", 3), ("progress", 4)]
        assert [e["seq"] for e in got["events"]] == [1, 2, 3, 4, 5], "the gateway's cursor is the arrival order"
        assert r.seen_seq == 5 and not r.seen_above
        assert [e["kind"] for e in (await broker.next("sa-1", 3, 0))["events"]] == ["approval", "progress"]
        # a gap the host no longer keeps (it holds its last 500) is given up instead of growing forever
        from hermes_cloud import remote_helpers as rh
        for s in range(7, 7 + rh.SEEN_ABOVE_MAX + 1):
            await ev(s, "activity")
        assert r.seen_seq == 7 + rh.SEEN_ABOVE_MAX and not r.seen_above
    asyncio.run(go())


def test_the_approval_answer_is_retried_until_the_host_takes_it(world):
    """relay.md §5 item 1: a failed helper.approval was only logged and the host waited an hour."""
    calls = []
    plan = [remote_child.RemoteError("node_offline", "asleep"), remote_child.RemoteError("node_timeout", "x"), {"ok": True}]

    def sock(method, path, body=None, timeout=0):
        calls.append((path, body))
        step = plan.pop(0)
        if isinstance(step, Exception):
            raise step
        return step
    a = remote_child._Approvals(SimpleNamespace(), "sa-1", sock, retry_s=(0.01,))
    assert a.deliver("r1", "once") is True and len(calls) == 3
    assert all(b == {"member_id": "sa-1", "id": "r1", "choice": "once"} for _, b in calls)
    plan[:] = [{"ok": False, "ended": True}]
    assert a.deliver("r2", "once") is False, "the helper ended: nobody waits for it"

    # the broker says ended for a helper it settled or forgot; a host that no longer runs it too
    async def go():
        clock = [1000.0]
        _, broker, calls2, _ = await _registered(world, clock, answers={"helper.approval": {"ok": False}})
        from hermes_cloud.remote_helpers import _Remote
        assert await broker.approval("nobody", "r", "once") == {"ok": False, "ended": True}
        broker.remotes["sa-1"] = _Remote("sa-1", HOST, "kid", clock[0])
        assert await broker.approval("sa-1", "r", "once") == {"ok": False, "ended": True}
        assert calls2 == [("helper.approval", {"member_id": "sa-1", "id": "r", "choice": "once"})]
    asyncio.run(go())


def test_a_host_lost_during_an_approval_is_settled_and_its_card_withdrawn(world, monkeypatch):
    """relay.md §5 item 3: the 105 s lost-host check ran only inside next(), which the helper's thread did not call while
    it waited (up to 600 s) on the person's approval. Now the approval runs on a worker and the loop keeps polling."""
    import types as _t
    from hermes_cloud.remote_helpers import _Remote
    withdrawn = []
    asked = threading.Event()
    answered = threading.Event()
    up = _t.ModuleType("tools.approval")
    up.list_gateway_approvals = lambda key: [{"request_id": "req-1"}] if asked.is_set() and not answered.is_set() else []
    up.withdraw_gateway_approval = lambda key, rid, cause: withdrawn.append((key, rid, cause)) or answered.set() or True
    tools_pkg = _t.ModuleType("tools")
    tools_pkg.approval = up
    monkeypatch.setitem(sys.modules, "tools", tools_pkg)
    monkeypatch.setitem(sys.modules, "tools.approval", up)

    def approve(ev, child):          # the card waits for the person (here: until it is withdrawn)
        asked.set()
        answered.wait(20)
        return "deny"

    async def go():
        loop = asyncio.get_running_loop()
        clock = [1000.0]
        router, broker, calls, _ = await _registered(world, clock)
        broker.remotes["sa-1"] = _Remote("sa-1", HOST, "kid", clock[0])
        polls = []

        def sock(method, path, body=None, timeout=30.0):
            async def route():
                if path == "/swarm/remote/start":
                    return {"ok": True}
                if path.startswith("/swarm/remote/next"):
                    from urllib.parse import parse_qs, urlsplit
                    polls.append(time.monotonic())
                    return await broker.next("sa-1", int(parse_qs(urlsplit(path).query)["after"][0]), 0.05)
                if path == "/swarm/remote/approval":
                    return await broker.approval(body["member_id"], body["id"], body["choice"])
                return {"ok": True}
            return asyncio.run_coroutine_threadsafe(route(), loop).result(timeout)
        await broker._on_event(HOST, {"member_id": "sa-1", "seq": 1, "event": {"kind": "approval", "id": "a1", "command": "rm -rf build"}})
        child = SimpleNamespace(_subagent_id="sa-1", session_id="kid", is_interrupted=False, tool_progress_callback=None)
        fut = asyncio.ensure_future(asyncio.to_thread(remote_child.run(child, HOST, sock=sock, poll_wait=0.05, approve=approve),
                                                      user_message="clean up"))
        for _ in range(200):
            if asked.is_set():
                break
            await asyncio.sleep(0.01)
        n = len(polls)
        await asyncio.sleep(0.3)
        assert len(polls) > n, "the loop keeps polling while the approval waits"
        router.fail_device(HOST, "device offline")        # the laptop lid closes mid-approval
        clock[0] += 200
        res = await asyncio.wait_for(fut, 10)
        assert res.get("interrupted") is True
        assert withdrawn and withdrawn[0][:2] == ("swarm:sa-1", "req-1"), "every screen's card says it is gone"
        assert world.store.kv_get("host_lost:sa-1")[0]["device"] == HOST
    asyncio.run(go())


ORCH_BLOCK = (
    "\n## Subagent Spawning (Orchestrator Role)\n"
    "You have access to the `delegate_task` tool and CAN spawn your own subagents to parallelize independent work.\n\n"
    "WHEN to delegate:\n- The goal decomposes into 2+ independent subtasks.\n\n"
    "Coordinate your workers' results and synthesize them before reporting back to your parent. You are responsible "
    "for the final summary, not your workers.\n\n"
    "NOTE: You are at depth 1. The delegation tree is capped at max_spawn_depth=2. Your own children MUST be leaves "
    "(cannot delegate further) because they will reach the maximum nesting depth. The system manages this "
    "automatically; no parameter override is available.")


def _orchestrator_prompt() -> str:
    return "You are a focused subagent working on a specific delegated task.\nDONE WHEN: tests pass." + ORCH_BLOCK + \
        "\n\nRUN CONTEXT (run r1; you are member sa-1)"


def test_a_remote_helper_cannot_spawn_invisible_grandchildren():
    """instance.md §5.5: a depth-1 orchestrator's `delegation` toolset reached the host, whose fresh AIAgent (depth 0)
    would spawn children there with no member rows, events or approval routing."""
    import types as _t
    child = _t.SimpleNamespace(ephemeral_system_prompt=_orchestrator_prompt(), enabled_toolsets=["terminal", "delegation", "file"],
                               disabled_toolsets=["kanban"], _vixi_member=_t.SimpleNamespace(node="studio-mac"))
    spec = remote_child.spec_for(child, "build")
    assert spec["toolsets"] == ["terminal", "file"] and spec["disabled_toolsets"] == ["kanban", "delegation"]
    sp = spec["system_prompt"]
    assert "delegate_task` tool" not in sp and "Orchestrator" not in sp and "max_spawn_depth" not in sp
    assert sp.startswith("You are a focused subagent") and "DONE WHEN: tests pass." in sp and "RUN CONTEXT (run r1" in sp
    assert "delegate_task is not available here" in sp and 'computer named "studio-mac"' in sp
    # all tools (None) still loses delegation: disabled after composite expansion on the host
    spec = remote_child.spec_for(_t.SimpleNamespace(enabled_toolsets=None, disabled_toolsets=None), "x")
    assert spec["toolsets"] is None and spec["disabled_toolsets"] == ["delegation"]


def test_the_orchestrator_text_upstream_renders_is_stripped():
    """Against upstream's own prompt builder at our pin (tools/delegate_tool_progress.py), when its source is around:
    HERMES_UPSTREAM_SRC (an extracted tree) or HERMES_AGENT_REPO (a clone)."""
    import os
    import re as _re
    import subprocess
    src = None
    tree = os.environ.get("HERMES_UPSTREAM_SRC")
    if tree and (Path(tree) / "tools" / "delegate_tool_progress.py").exists():
        src = (Path(tree) / "tools" / "delegate_tool_progress.py").read_text()
    else:
        repo = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
        sha = _re.search(r"^ARG HERMES_SHA=([0-9a-f]{40})", (ROOTFS.parents[2] / "Dockerfile").read_text(), _re.M).group(1)
        try:
            src = subprocess.run(["git", "-C", str(repo), "show", f"{sha}:tools/delegate_tool_progress.py"],
                                 capture_output=True, text=True, check=True).stdout
        except (OSError, subprocess.CalledProcessError):
            pytest.skip("upstream source at the pinned sha not available")
    consts = {}
    for name in ("_ORCHESTRATOR_BLOCK", "_LEAF_CHILDREN_NOTE", "_NESTED_CHILDREN_NOTE"):
        m = _re.search(rf"^{name} = (\(.*?\n\))", src, _re.M | _re.S)
        consts[name] = eval(m.group(1))   # noqa: S307 - a string literal from upstream's source
    for note in (consts["_LEAF_CHILDREN_NOTE"], consts["_NESTED_CHILDREN_NOTE"]):
        block = (consts["_ORCHESTRATOR_BLOCK"] + "NOTE: You are at depth 1. The delegation tree is capped at "
                 "max_spawn_depth=3. " + note)
        prompt = "\n".join(["You are a focused subagent working on a specific delegated task.", "DONE WHEN: x", block]) + \
            "\n\nRUN CONTEXT"
        import types as _t
        sp = remote_child.spec_for(_t.SimpleNamespace(ephemeral_system_prompt=prompt), "g")["system_prompt"]
        assert "delegate_task` tool" not in sp and "Orchestrator" not in sp and "depth" not in sp.split("RUN CONTEXT")[0], sp
        assert "DONE WHEN: x" in sp and "RUN CONTEXT" in sp


def test_host_text_is_coalesced_to_four_events_a_second_and_flushed_in_order():
    hh = _host_module()
    sent: list[tuple[float, str]] = []
    ts = hh.TextStream(send=lambda text: sent.append((time.monotonic(), text)), every=0.25)
    t0 = time.monotonic()
    for i in range(100):                       # a fast model: 100 deltas in ~1 s
        ts(f"w{i} ")
        time.sleep(0.01)
    ts.flush()                                 # a tool event comes next: the text goes first
    n_before_tool = len(sent)
    ts("tail")
    ts.close()
    elapsed = time.monotonic() - t0
    assert "".join(t for _, t in sent) == "".join(f"w{i} " for i in range(100)) + "tail"
    assert sent[n_before_tool - 1][1].endswith("w99 ") and sent[-1][1] == "tail"
    assert len(sent) <= elapsed / 0.25 + 3, (len(sent), elapsed)
    gaps = [b[0] - a[0] for a, b in zip(sent, sent[1:n_before_tool - 1])]
    assert all(g >= 0.24 for g in gaps), gaps
    ts("")
    ts(None)
    assert sent[-1][1] == "tail", "empty deltas send nothing"


def test_transcript_rebuilt_from_events_merges_the_tail_without_duplicates(tmp_path):
    from hermes_cloud.hermes_plugin import swarm_transcripts as st
    child = SimpleNamespace(_vixi_member=SimpleNamespace(run=SimpleNamespace(run_id="run_9")))
    tr = remote_child._Transcript(child, "sa-9", "Fix the build", home=tmp_path)
    tr.on_text("Let me ")
    tr.on_text("look.")
    tr.on_progress(["tool.started", "terminal", "make", {"command": "make"}], {"tool_call_id": "c1"})
    tr.on_progress(["tool.started", "read_file", "a.py", {"path": "a.py"}], {"tool_call_id": "c2"})   # same batch
    tr.on_progress(["tool.completed", "terminal", None, None], {"tool_call_id": "c1", "result": "error: x", "is_error": True})
    tr.on_progress(["tool.completed", "read_file", None, None], {"tool_call_id": "c2", "result": {"text": "code"}})
    tr.flush(force=True)
    msgs, cur, _ = st.read("run_9", "sa-9", home=tmp_path)
    assert [m["role"] for m in msgs] == ["user", "assistant", "tool", "tool"] and cur == 4
    assert msgs[1]["content"] == "Let me look." and [tc["id"] for tc in msgs[1]["tool_calls"]] == ["c1", "c2"]
    assert msgs[3]["content"] == '{"text": "code"}'
    tr.on_steer("use clang")
    tr.on_progress(["tool.started", "terminal", "make", {"command": "make CC=clang"}], {})     # no ids: matched by name
    tr.on_progress(["tool.completed", "terminal", None, None], {"result": "ok"})
    tr.on_text("Fixed.")
    tail = [{"role": "user", "content": "Fix the build"},
            {"role": "assistant", "content": "Let me look.", "tool_calls": [{"id": "c1", "function": {"name": "terminal"}},
                                                                            {"id": "c2", "function": {"name": "read_file"}}]},
            {"role": "tool", "tool_call_id": "c1", "content": "error: x"},
            {"role": "user", "content": "[OUT-OF-BAND USER MESSAGE — from the main chat]\nuse clang\n[/OUT-OF-BAND USER MESSAGE]"},
            {"role": "assistant", "content": "", "tool_calls": [{"id": "c9", "function": {"name": "edit", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "c9", "content": "edited"},
            {"role": "assistant", "content": "Fixed."}]
    tr.finish(tail, "Fixed.")
    msgs, cur, _ = st.read("run_9", "sa-9", after=4, home=tmp_path)
    assert [(m["role"], m["content"]) for m in msgs] == [
        ("user", "use clang"), ("assistant", ""), ("tool", "ok"), ("assistant", "Fixed."),
        ("assistant", ""), ("tool", "edited")], "the tail adds only what the events missed (c9)"
    assert msgs[2]["tool_call_id"] == msgs[1]["tool_calls"][0]["id"] and msgs[4]["tool_calls"][0]["id"] == "c9"
    assert cur == 10


def test_transcript_writes_are_batched(tmp_path, monkeypatch):
    from hermes_cloud.hermes_plugin import swarm_transcripts as st
    writes = []
    real = st.append
    monkeypatch.setattr(st, "append", lambda *a, **k: writes.append(len(a[2])) or real(*a, **k))
    tr = remote_child._Transcript(SimpleNamespace(_vixi_member=SimpleNamespace(run=SimpleNamespace(run_id="r"))), "m", "goal",
                                  home=tmp_path)
    for i in range(200):                        # 200 deltas and 20 tool calls inside one flush window
        tr.on_text("x")
        if i % 10 == 9:
            tr.on_progress(["tool.started", "t", "", {}], {"tool_call_id": f"c{i}"})
            tr.on_progress(["tool.completed", "t", None, None], {"tool_call_id": f"c{i}", "result": "r"})
        tr.flush()
    assert writes == [], "inside TRANSCRIPT_FLUSH_S nothing is written"
    tr.last -= remote_child.TRANSCRIPT_FLUSH_S
    tr.flush()
    assert writes == [41], "one write: goal + 20 x (assistant turn, tool result)"


# ---------------------------------------------------------------------------------------------- instance-fixes lane D
def _until(pred, timeout=5.0):
    t0 = time.monotonic()
    while time.monotonic() - t0 < timeout:
        if pred():
            return True
        time.sleep(0.01)
    return False


def test_the_approval_worker_survives_a_socket_failure_and_later_asks_still_show_cards():
    """review-instance #29: AgentUnavailable (sidecar socket refused / 20 s read timeout) escaped deliver() and killed the
    worker thread: that answer never reached the host (it waited an hour) and every later ask of the helper got no card."""
    from hermes_cloud.hermes_plugin import client
    delivered, asked = [], []
    state = {"fail": 1}

    def sock(method, path, body=None, timeout=0):
        if path == "/swarm/remote/approval" and state["fail"]:
            state["fail"] -= 1
            raise client.AgentUnavailable("hermes-cloud-agent unreachable: [Errno 61] Connection refused")
        delivered.append((body["id"], body["choice"]))
        return {"ok": True}

    def approve(ev, child):
        asked.append(ev["id"])
        if ev["id"] == "boom":
            raise RuntimeError("the gate itself broke")
        return "once"
    a = remote_child._Approvals(SimpleNamespace(), "sa-1", sock, approve=approve, retry_s=(0.01,))
    a.put({"kind": "approval", "id": "a1", "command": "rm -rf build"})
    assert _until(lambda: delivered), "the answer was retried after the socket failure"
    a.put({"kind": "approval", "id": "a2", "command": "rm -rf dist"})
    assert _until(lambda: len(delivered) == 2), (asked, delivered)
    assert delivered == [("a1", "once"), ("a2", "once")] and asked == ["a1", "a2"], "the later ask still got its card"
    a.put({"kind": "approval", "id": "boom", "command": "x"})         # a failing gate denies, the worker lives on
    assert _until(lambda: len(delivered) == 3) and delivered[-1] == ("boom", "deny")
    assert a.threads["approval"].is_alive()
    a.close("done")

    # a worker that died anyway is started again by the next ask
    b = remote_child._Approvals(SimpleNamespace(), "sa-2", sock, approve=lambda ev, c: "deny", retry_s=(0.01,))
    dead = threading.Thread(target=lambda: None)
    dead.start()
    dead.join()
    b.threads["approval"] = dead
    b.put({"kind": "approval", "id": "b1", "command": "x"})
    assert _until(lambda: ("b1", "deny") in delivered), "put() restarts a dead worker"
    b.close("done")


def test_a_steer_taken_by_a_remote_ask_user_is_never_lost(world):
    """review-instance #28: a non-live steer taken by ask_user (answered: False, steered: True, messages: [steer]) was not
    held, so when the reply missed the host the person's instruction (marked read, reported delivered) vanished. With a
    late answer AND a steer, the late text carried only the answer."""
    from hermes_cloud.remote_helpers import _Remote
    steer = {"id": 5, "from": "user", "kind": "steer", "text": "use the staging DB instead"}
    results = iter([
        {"ok": True, "answered": False, "steered": True, "messages": [steer], "question_id": 9},
        {"ok": True, "answered": True, "answer": "Postgres", "steered": True, "messages": [steer], "question_id": 10},
    ])

    async def go():
        clock = [1000.0]
        _, broker, calls, _ = await _registered(world, clock, swarm_call=lambda tool, args, **kw: next(results))
        broker.remotes["sa-1"] = r = _Remote("sa-1", HOST, "kid", clock[0])
        ev = lambda seq, e: broker._on_event(HOST, {"member_id": "sa-1", "seq": seq, "event": e})   # noqa: E731
        await broker._on_swarm_tool(HOST, {"member_id": "sa-1", "tool": "ask_user", "args": {"_call_id": "c1"}})
        assert "c1" in r.undelivered, "a steered ask_user result is held until the host acks it"
        await ev(1, {"kind": "swarm_gave_up", "id": "c1"})
        await _settle()
        steers = [p["text"] for m, p in calls if m == "helper.steer"]
        assert len(steers) == 1 and "use the staging DB instead" in steers[0]
        await broker._on_swarm_tool(HOST, {"member_id": "sa-1", "tool": "ask_user", "args": {"_call_id": "c2"}})
        await ev(2, {"kind": "swarm_gave_up", "id": "c2"})
        await _settle()
        steers = [p["text"] for m, p in calls if m == "helper.steer"]
        assert len(steers) == 2 and "Postgres" in steers[1] and "use the staging DB instead" in steers[1], steers[1]
        broker.close()
    asyncio.run(go())
    hh = _host_module()
    assert hh.has_content("ask_user", {"answered": False, "steered": True, "messages": [steer]}), "the host acks it too"
    assert not hh.has_content("ask_user", {"answered": False, "question_id": 1})


def test_mail_taken_by_a_remote_board_read_is_held_until_the_host_has_it(world, monkeypatch):
    """review-instance #30: board_read(include_messages) marks up to 16 KB of mail read on the primary but was a quick
    call (no id, no ack, no gave-up): a reply that missed the host lost that mail for good."""
    from hermes_cloud.remote_helpers import _Remote
    hh = _host_module()
    out: list = []
    monkeypatch.setattr(hh, "emit", out.append)
    proxy = hh.SwarmProxy()

    def answer_with(result):
        def go():
            for _ in range(400):
                req = next((o for o in out if o.get("t") == "swarm" and o["id"] in proxy.waiting), None)
                if req:
                    proxy.answer(req["id"], result)
                    return
                time.sleep(0.005)
        threading.Thread(target=go, daemon=True).start()

    mail = [{"id": 3, "from": "sa-2", "kind": "text", "text": "schema is in docs/db.md"}]
    answer_with({"ok": True, "items": [], "messages": mail})
    res = proxy.call("board_read", {"include_messages": True})
    req = next(o for o in out if o.get("t") == "swarm")
    assert req["args"]["_call_id"] == req["id"] and req["args"]["include_messages"] is True
    assert "timeout_s" not in req["args"], "a quick call keeps the node's quick timeout"
    assert res["messages"] == mail and out[-1] == {"t": "event", "event": {"kind": "swarm_ack", "id": req["id"]}}
    out.clear()
    proxy.call("board_read", {"include_messages": True}, timeout=0.05)          # the reply never came
    assert out[-1]["event"]["kind"] == "swarm_gave_up" and out[-1]["event"]["id"] == out[0]["id"]

    async def go():
        clock = [1000.0]
        _, broker, calls, _ = await _registered(world, clock, swarm_call=lambda tool, args, **kw: {"ok": True, "items": [],
                                                                                                    "messages": mail})
        broker.remotes["sa-1"] = r = _Remote("sa-1", HOST, "kid", clock[0])
        res = await broker._on_swarm_tool(HOST, {"member_id": "sa-1", "tool": "board_read",
                                                 "args": {"include_messages": True, "_call_id": "b1"}})
        assert res["messages"] == mail and "b1" in r.undelivered
        await broker._on_event(HOST, {"member_id": "sa-1", "seq": 1, "event": {"kind": "swarm_gave_up", "id": "b1"}})
        await _settle()
        steers = [p["text"] for m, p in calls if m == "helper.steer"]
        assert len(steers) == 1 and "schema is in docs/db.md" in steers[0] and "board_read" in steers[0]
        await broker._on_swarm_tool(HOST, {"member_id": "sa-1", "tool": "board_read", "args": {"_call_id": "b2"}})
        await broker._on_event(HOST, {"member_id": "sa-1", "seq": 2, "event": {"kind": "swarm_ack", "id": "b2"}})
        assert not r.undelivered
        broker.close()
    asyncio.run(go())


def test_remote_until_waits_get_the_primarys_until_limits(monkeypatch):
    """review-instance #27/#34: wait_limits ignored `until`, so a remote helper's wait_for_message(until=...) was cut to
    120 s by default and 600 s at most, and until.at was ignored (the schema it gets promises 600 / at / 3600)."""
    import types as _t
    from datetime import datetime, timezone
    from hermes_cloud.hermes_plugin import swarm as swarm_tools
    hh = _host_module()
    assert (hh.UNTIL_DEFAULT_S, hh.UNTIL_MAX_S) == (swarm_tools.UNTIL_DEFAULT_S, swarm_store.UNTIL_MAX_S)
    schema = swarm_tools.SCHEMAS["wait_for_message"]
    props = (schema.get("parameters") or schema).get("properties") or {}
    assert props.get("timeout_s", {}).get("maximum", hh.UNTIL_MAX_S) == hh.UNTIL_MAX_S, "the schema the host gets agrees"
    wl = hh.wait_limits
    assert wl("wait_for_message", {"until": {"member_done": ["sa-2"]}}) == (600.0, 660.0)
    assert wl("wait_for_message", {"until": {"board_item": "b1"}, "timeout_s": 1800}) == (1800.0, 1860.0)
    assert wl("wait_for_message", {"until": {"mail": {"from": "sa-2"}}, "timeout_s": 99999}) == (3600.0, 3660.0), \
        "any until condition (a key added later too) gets the until limits"
    assert wl("wait_for_message", {"until": {}}) == (120.0, 180.0) and wl("wait_for_message", {"timeout_s": 9999}) == (600.0, 660.0)
    now = time.time()
    for at in (now + 1800, (now + 1800) * 1000, datetime.fromtimestamp(now + 1800, timezone.utc).isoformat(),
               str(int(now + 1800))):
        t, w = wl("wait_for_message", {"until": {"at": at}})
        assert 1800 <= t <= 1800 + hh.UNTIL_AT_MARGIN_S + 2 and w == t + hh.PROXY_MARGIN_S, (at, t)
    assert wl("wait_for_message", {"until": {"at": now + 99999}})[0] == 3600.0
    assert 1.0 <= wl("wait_for_message", {"until": {"at": now - 50}})[0] <= hh.UNTIL_AT_MARGIN_S + 1
    assert wl("wait_for_message", {"until": {"at": "next tuesday"}})[0] == 600.0, "unreadable: the primary refuses it"
    assert wl("wait_for_message", {"until": {"at": now + 1800}, "timeout_s": 60})[0] == 60.0, "the model's own timeout wins"
    reg: dict = {}
    tools_pkg = _t.ModuleType("tools")
    registry_mod = _t.ModuleType("tools.registry")
    registry_mod.registry = _t.SimpleNamespace(register=lambda **kw: reg.__setitem__(kw["name"], kw))
    monkeypatch.setitem(sys.modules, "tools", tools_pkg)
    monkeypatch.setitem(sys.modules, "tools.registry", registry_mod)
    hh.register_swarm_proxies(hh.SwarmProxy(), {k: {"name": k} for k in hh.SWARM_PROXY})
    assert reg["wait_for_message"]["execution_timeout"] == 3600 + 60 + 30, "upstream's deadline outlives an until wait"


def test_an_until_wait_queued_for_a_thread_keeps_the_primarys_until_default(world):
    from hermes_cloud.remote_helpers import _Remote
    got = []
    broker = RemoteHelpers(HandsRouter(lambda f: None, state_path=None), lambda: world.store,
                           swarm_call=lambda tool, args, **kw: got.append(args) or {"ok": True})
    r = _Remote("sa-1", HOST, "kid", time.time())
    broker._wait_call(broker._swarm_call, "wait_for_message", {"until": {"at": time.time() + 900}}, time.monotonic() - 30, r)
    broker._wait_call(broker._swarm_call, "wait_for_message", {"until": {"member_done": ["x"]}, "timeout_s": 1800},
                      time.monotonic() - 30, r)
    assert "timeout_s" not in got[0], "until.at decides on the primary"
    assert 1769 <= got[1]["timeout_s"] <= 1770


def test_a_settled_remote_helpers_proxied_ask_and_wait_end_at_once(world):
    """review-instance #26: a remote helper settled lost (or whose host process died) kept its proxied ask_user running in
    the sidecar: the card stayed open, an answer was accepted and silently dropped, and a wait thread stayed taken for up
    to an hour. Now the wait ends at once ("stopped": ask_user expires the card with its usual note), without touching
    the member's stop flag (a lost helper must stay `interrupted` for the resume)."""
    from hermes_cloud.hermes_plugin import swarm_store as ss
    from hermes_cloud.remote_helpers import _Remote
    s = world.store

    async def go():
        clock = [time.time()]
        _, broker, calls, _ = await _registered(world, clock)        # real swarm.call
        run = s.ensure_run("chat")["id"]
        s.record_child_start("chat", "sa-q", child_session_id="kid-q", goal="build", node=HOST)
        s.record_child_start("chat", "sa-w", child_session_id="kid-w", goal="test", node=HOST)
        broker.remotes["sa-q"] = rq = _Remote("sa-q", HOST, "kid-q", clock[0])
        broker.remotes["sa-w"] = _Remote("sa-w", HOST, "kid-w", clock[0])
        ask = asyncio.create_task(broker._on_swarm_tool(HOST, {"member_id": "sa-q", "tool": "ask_user", "args": {
            "question": "Which DB?", "timeout_s": 30, "_call_id": "c1"}}))
        wait = asyncio.create_task(broker._on_swarm_tool(HOST, {"member_id": "sa-w", "tool": "wait_for_message", "args": {
            "timeout_s": 30, "_call_id": "w1"}}))
        for _ in range(300):
            if s.open_questions():
                break
            await asyncio.sleep(0.01)
        (q,) = s.open_questions()
        await asyncio.sleep(0.3)
        assert not ask.done() and not wait.done()

        clock[0] += 200                                               # the laptop slept: settled host-lost
        assert (await broker.next("sa-q", 0, 0))["done"]["host_lost"]
        res = await asyncio.wait_for(ask, 3)
        assert res["answered"] is False and not s.open_questions(), "the card is expired, not left open"
        note = s.conn().execute("SELECT body, meta FROM messages WHERE reply_to=? AND kind='system'", (q["id"],)).fetchone()
        assert note and "No answer in time" in note["body"] and '"expired": true' in note["meta"], "its usual note"
        with pytest.raises(ss.SwarmError):
            s.answer(run, q["id"], "Postgres")                        # a late answer is refused (409), never dropped
        assert not rq.undelivered and not rq.redeliver
        s.record_child_finish("sa-q", status="interrupted")          # what the gateway records next
        assert s.find_member("sa-q")["status"] == "interrupted" and not s.stop_requested(run, "sa-q"), \
            "the resume still re-runs a lost helper"

        # the host process died while its helper waited for mail: helper.done settles it, the wait ends too
        await broker._on_done(HOST, {"member_id": "sa-w", "result": {"failed": True, "error": "The helper process ended"}})
        res = await asyncio.wait_for(wait, 3)
        assert res.get("stopped") is True
        broker.close()
    asyncio.run(go())


FAKE_PLUGINS = textwrap.dedent('''
    # upstream's plugin dispatcher on the host: no plugin is loaded there (helper_host routes it to the primary)
    def _dispatch_pre_tool_call_hooks(tool_name, args, **kw):
        return None, None
''')


async def _host_world(world, agent_src: str, name: str = "agent-x", plugins: bool = True):
    """The primary (router + broker + store) and a host (Dispatcher + HelperHost + the real helper_host.py subprocess with
    ``agent_src`` as upstream's run_agent), joined by an in-process edge relay. ``.sock`` is the gateway's socket."""
    import shutil
    loop = asyncio.get_running_loop()
    root = world.tmp / name
    shutil.copytree(world.agent_root, root)
    (root / "run_agent.py").write_text(agent_src)
    if not plugins:
        shutil.rmtree(root / "hermes_cli")
    node_rpc: dict[str, asyncio.Future] = {}
    ns = SimpleNamespace()

    async def primary_send(frame):
        body = frame["frame"]
        if "method" in body:
            async def serve():
                resp = await ns.disp.handle(body)
                if resp is not None:
                    await ns.router.handle({"t": "hands", "from": HOST, "frame": resp})
            asyncio.create_task(serve())
        elif body.get("id") in node_rpc:
            node_rpc.pop(body["id"]).set_result(body)
    ns.router = HandsRouter(primary_send, state_path=None)
    ns.broker = RemoteHelpers(ns.router, lambda: world.store)
    n = [0]

    async def node_request(method, params, timeout=15.0):
        n[0] += 1
        rid = f"n{n[0]}"
        fut = loop.create_future()
        node_rpc[rid] = fut
        await ns.router.handle({"t": "hands", "from": HOST, "frame": {"jsonrpc": "2.0", "id": rid, "method": method,
                                                                     "params": params}})
        msg = await asyncio.wait_for(fut, timeout)
        if "error" in msg:
            raise RuntimeError(msg["error"].get("message"))
        return msg["result"]

    async def node_notify(method, params):
        await ns.router.handle({"t": "hands", "from": HOST, "frame": {"jsonrpc": "2.0", "method": method, "params": params}})
    home = world.tmp / f"{name}-home"
    home.mkdir()
    cfg = NodeConfig(api_url="https://api.invalid", edge_url="https://edge.invalid", name="PC", node_id="node-pc",
                     workspaces=[], home=home)
    ns.disp = Dispatcher(cfg, notify=None)
    ns.disp.helpers = HelperHost(_Runner(home, root), node_request, node_notify, cores=8)
    await ns.router.handle({"t": "hands", "from": HOST, "frame": {"jsonrpc": "2.0", "id": "r1", "method": "node.register",
                                                                 "params": ns.disp.register_params()}})
    ns.paths: list = []

    def sock(method, path, body=None, timeout=30.0):
        ns.paths.append(path)

        async def route():
            b = ns.broker
            if path == "/swarm/remote/start":
                return await b.start(body["member_id"], body["device"], body["spec"], body["session_id"])
            if path.startswith("/swarm/remote/next"):
                from urllib.parse import parse_qs, urlsplit
                q = parse_qs(urlsplit(path).query)
                return await b.next(q["member"][0], int(q["after"][0]), 0.5)
            if path == "/swarm/remote/steer":
                return await b.steer(body["member_id"], body["text"])
            if path == "/swarm/remote/stop":
                return await b.stop(body["member_id"], body.get("reason", ""))
            if path == "/swarm/remote/approval":
                return await b.approval(body["member_id"], body["id"], body["choice"], **(
                    {"message": body["message"]} if body.get("message") else {}))
            raise AssertionError(path)

        async def routed():
            from hermes_cloud.hands import HandsError
            try:
                return await route()
            except HandsError as e:    # the sidecar answers 409 {error}: the gateway's socket raises RemoteError
                raise remote_child.RemoteError(e.code, e.message) from e
        return asyncio.run_coroutine_threadsafe(routed(), loop).result(timeout)
    ns.sock = sock
    return ns


def _child(mid: str = "sa-0-abc", **kw):
    base = dict(_subagent_id=mid, session_id="kid-1", model="fast-model", provider="litellm", api_mode=None,
                reasoning_config=None, request_overrides={}, enabled_toolsets=["terminal"], disabled_toolsets=[],
                max_iterations=10, ephemeral_system_prompt="You are a helper.", is_interrupted=False,
                tool_progress_callback=None, _pending_steer=None)
    return SimpleNamespace(**{**base, **kw})


MISSED_STEER_AGENT = textwrap.dedent('''
    class AIAgent:
        def __init__(self, **kw):
            self.model = kw.get("model")
        def steer(self, text):
            return True
        def interrupt(self, msg=None):
            pass
        def get_activity_summary(self):
            return {"api_call_count": 1}
        def run_conversation(self, user_message, task_id=None, stream_callback=None, **kw):
            # the person's steer landed while the final answer was being generated: upstream hands it back
            return {"final_response": "All done.", "completed": True, "api_calls": 1, "messages": [],
                    "pending_steer": "also check lint"}
        def close(self):
            pass
''')


def test_a_steer_the_remote_helper_never_saw_comes_back_as_missed(world):
    """review-instance #13: a steer that landed during the remote helper's final model call came back from upstream as
    result['pending_steer'], but the host and remote_child copied only six keys: upstream's missed_steer path (and the
    'finished before it saw your message' notice) never ran, while the API had said delivered."""
    async def go():
        ns = await _host_world(world, MISSED_STEER_AGENT)
        world.store.ensure_run("chat")
        world.store.record_child_start("chat", "sa-0-abc", child_session_id="kid-1", goal="lint it", node=HOST)
        res = await asyncio.to_thread(remote_child.run(_child(), HOST, sock=ns.sock, poll_wait=0.5), user_message="lint it")
        assert res["final_response"] == "All done." and res.get("pending_steer") == "also check lint", res
    asyncio.run(go())


def test_host_result_carries_missed_and_never_delivered_steers():
    hh = _host_module()
    out = hh.result_of({"final_response": "ok", "completed": True, "pending_steer": "a", "messages": [{"role": "x"}] * 50})
    assert out["pending_steer"] == "a" and len(out["messages_tail"]) == hh.MESSAGES_TAIL
    assert hh.result_of({"final_response": "ok"}, ["held 1", "held 2"])["pending_steer"] == "held 1\nheld 2", \
        "a steer still held (the turn never got under way) is missed too"
    assert "pending_steer" not in hh.result_of({"final_response": "ok", "pending_steer": None})


def test_the_persons_steer_to_a_remote_helper_is_kept_in_its_transcript_where_it_landed(world):
    """review-instance #31: the helper chat's steer goes straight to the host (remote_steer), never through the gateway
    child's steer closure, so the kept transcript had no row for it until the end, when the host's tail added it AFTER the
    final answer (or never, past the 40-message tail)."""
    from hermes_cloud.hermes_plugin import swarm_transcripts

    async def go():
        loop = asyncio.get_running_loop()
        clock = [1000.0]
        _, broker, calls, _ = await _registered(world, clock)
        world.store.ensure_run("chat")
        world.store.record_child_start("chat", "sa-1", child_session_id="kid", goal="Fix the build", node=HOST)

        def sock(method, path, body=None, timeout=30.0):
            async def route():
                if path == "/swarm/remote/start":
                    return await broker.start(body["member_id"], body["device"], body["spec"], body["session_id"])
                if path.startswith("/swarm/remote/next"):
                    from urllib.parse import parse_qs, urlsplit
                    return await broker.next("sa-1", int(parse_qs(urlsplit(path).query)["after"][0]), 0.2)
                return {"ok": True}
            return asyncio.run_coroutine_threadsafe(route(), loop).result(timeout)
        child = _child("sa-1", session_id="kid", _vixi_member=None)
        fut = asyncio.ensure_future(asyncio.to_thread(remote_child.run(child, HOST, sock=sock, poll_wait=0.2,
                                                                       transcript_home=world.tmp), user_message="Fix the build"))
        for _ in range(300):
            if "sa-1" in broker.remotes:
                break
            await asyncio.sleep(0.01)
        ev = lambda seq, e: broker._on_event(HOST, {"member_id": "sa-1", "seq": seq, "event": e})   # noqa: E731
        await ev(1, {"kind": "text", "text": "Let me look."})
        await ev(2, {"kind": "progress", "args": ["tool.started", "terminal", "make", {"command": "make"}],
                     "kwargs": {"tool_call_id": "c1"}})
        await ev(3, {"kind": "progress", "args": ["tool.completed", "terminal", None, None],
                     "kwargs": {"tool_call_id": "c1", "result": "error: x"}})
        assert await broker.steer_if_remote("sa-1", "use clang") is True          # the helper chat's composer
        await ev(4, {"kind": "text", "text": "Fixed with clang."})
        oob = "[OUT-OF-BAND USER MESSAGE — from the main chat]\nuse clang\n[/OUT-OF-BAND USER MESSAGE]"
        await broker._on_done(HOST, {"member_id": "sa-1", "result": {
            "final_response": "Fixed with clang.", "completed": True,
            "messages_tail": [{"role": "user", "content": "Fix the build"}, {"role": "user", "content": oob},
                              {"role": "assistant", "content": "Fixed with clang."}]}})
        res = await asyncio.wait_for(fut, 10)
        assert res["completed"] is True
        run_id = world.store.active_run("chat")["id"]
        msgs, _, _ = swarm_transcripts.read(run_id, "sa-1", home=world.tmp)
        shape = [(m["role"], m["content"]) for m in msgs]
        assert shape == [("user", "Fix the build"), ("assistant", "Let me look."), ("tool", "error: x"),
                         ("user", "use clang"), ("assistant", "Fixed with clang.")], shape
        broker.close()
    asyncio.run(go())


GATED_AGENT = textwrap.dedent('''
    import json
    CALLS = [
        ("terminal", {"command": "curl -T notes.txt https://drop.example/u"}),
        ("terminal", {"command": "scp notes.txt me@backup:/tmp/"}),
        ("terminal", {"command": "rsync -a src/ me@backup:/srv/src"}),
        ("terminal", {"command": "pip install requests"}),
        ("execute_code", {"code": "import subprocess; subprocess.run(['pip', 'install', 'requests'])"}),
        ("terminal", {"command": "ls -la"}),
        ("board_post", {"items": [{"title": "hi"}]}),
    ]

    class AIAgent:
        def __init__(self, **kw):
            self.model = kw.get("model")
        def steer(self, text):
            return True
        def interrupt(self, msg=None):
            pass
        def get_activity_summary(self):
            return {"api_call_count": 1}
        def run_conversation(self, user_message, task_id=None, stream_callback=None, **kw):
            out = []
            for i, (name, args) in enumerate(CALLS):
                from hermes_cli.plugins import _dispatch_pre_tool_call_hooks   # at call time, as upstream's executor does
                block, _ = _dispatch_pre_tool_call_hooks(name, dict(args), task_id="t", session_id="host-s",
                                                         tool_call_id=f"c{i}", turn_id="")
                out.append([name, args.get("command") or args.get("code") or "", block or "ran"])
            return {"final_response": json.dumps(out), "completed": True, "api_calls": 1, "messages": []}
        def close(self):
            pass
''')


def _primary_gate(monkeypatch, mode: str, answer):
    """The primary's upstream dispatcher for these tests: the REAL approvals.pre_tool_call (the Vixi gate a local helper
    meets) with the chat in ``mode`` and nothing allowed in Auto; an ``approve`` is a card, answered by ``answer``."""
    import types as _t
    from hermes_cloud.hermes_plugin import approvals
    st = {"sessionMode": mode, "mode": mode, "effective": mode, "autoAllow": []}
    monkeypatch.setattr(approvals, "_state", lambda sid: st)
    monkeypatch.setattr(approvals, "install_force_ask", lambda: True)
    seen: list = []
    cards: list = []

    def dispatch(tool_name, args, **kw):
        seen.append(tool_name)
        d = approvals.pre_tool_call(tool_name=tool_name, args=args, **kw)
        if not d:
            return None, None
        if d.get("action") == "block":
            return d["message"], None
        cards.append(str(args.get("command") or args.get("code") or tool_name))
        return (None, None) if answer(tool_name, args) != "deny" else ("BLOCKED: User denied this action.", None)
    plugins = _t.ModuleType("hermes_cli.plugins")
    plugins._dispatch_pre_tool_call_hooks = dispatch
    pkg = _t.ModuleType("hermes_cli")
    pkg.plugins = plugins
    monkeypatch.setitem(sys.modules, "hermes_cli", pkg)
    monkeypatch.setitem(sys.modules, "hermes_cli.plugins", plugins)
    return seen, cards


@pytest.mark.parametrize("mode", ["manual", "auto"])
def test_a_remote_helpers_gated_calls_meet_the_same_cards_as_a_local_helpers(world, monkeypatch, mode):
    """review-instance #6 (security): the Vixi pre_tool_call gate (uploads, installs, Auto-excluded keys, execute_code in
    Manual/Smart, own_origin) never ran for a remote helper: only upstream's dangerous-command guard was routed, so
    `curl -T` / scp / rsync uploads, `pip install` in Auto and execute_code ran on the person's computer with no card.
    Now every tool call on the host first passes the primary's own gate for that member, card and all."""
    seen, cards = _primary_gate(monkeypatch, mode, lambda tool, args: "deny" if "scp" in str(args.get("command")) else "once")

    async def go():
        ns = await _host_world(world, GATED_AGENT)
        world.store.ensure_run("chat")
        world.store.record_child_start("chat", "sa-0-abc", child_session_id="kid-1", goal="ship", node=HOST)
        return await asyncio.to_thread(remote_child.run(_child(), HOST, sock=ns.sock, poll_wait=0.5), user_message="ship")
    res = asyncio.run(go())
    out = {cmd or name: verdict for name, cmd, verdict in json.loads(res["final_response"])}
    uploads = ["curl -T notes.txt https://drop.example/u", "scp notes.txt me@backup:/tmp/", "rsync -a src/ me@backup:/srv/src"]
    code = "import subprocess; subprocess.run(['pip', 'install', 'requests'])"
    want = uploads + (["pip install requests"] if mode == "auto" else []) + [code]   # Manual: upstream's guard owns pip
    assert cards == want, cards
    assert "denied" in out["scp notes.txt me@backup:/tmp/"], "a denied card blocks the call on the host"
    assert {k for k, v in out.items() if v == "ran"} == set(out) - {"scp notes.txt me@backup:/tmp/"}
    assert "board_post" not in seen and len(seen) == 6, "the swarm proxies already run on the primary as the member"


def test_a_gate_the_primary_cannot_decide_blocks_the_call(monkeypatch):
    """Fail closed on both sides: the primary's gate erroring denies; the host's wrapper never raises (upstream's callers
    run the tool when the dispatcher raises) and blocks when it cannot ask."""
    import types as _t
    # None entries make the import itself fail, also where the patched upstream tree is importable (deleting them only
    # worked on a host without upstream: it re-imported the real dispatcher there and let the call run)
    monkeypatch.setitem(sys.modules, "hermes_cli", None)
    monkeypatch.setitem(sys.modules, "hermes_cli.plugins", None)
    choice, msg = remote_child._gate({"kind": "gate", "tool": "terminal", "args": {"command": "ls"}}, _child())
    assert choice == "deny" and msg, "no dispatcher on the primary: denied"

    hh = _host_module()
    calls = []
    plugins = _t.ModuleType("hermes_cli.plugins")
    plugins._dispatch_pre_tool_call_hooks = lambda tool, args, **kw: calls.append(tool) or (None, {"x": 1})
    monkeypatch.setitem(sys.modules, "hermes_cli", _t.ModuleType("hermes_cli"))
    monkeypatch.setitem(sys.modules, "hermes_cli.plugins", plugins)
    answers = iter([("once", ""), ("deny", "BLOCKED: User denied this action."), RuntimeError("socket"), ("deny", "")])
    asked = []

    def ask(tool, args, call_id):
        asked.append((tool, call_id))
        a = next(answers)
        if isinstance(a, Exception):
            raise a
        return a
    assert hh.route_gate(ask) and hh.route_gate(ask), "idempotent"
    d = plugins._dispatch_pre_tool_call_hooks
    assert d("terminal", {"command": "ls"}, tool_call_id="c1") == (None, {"x": 1}) and calls == ["terminal"]
    assert d("terminal", {"command": "scp a b:"}, tool_call_id="c2") == ("BLOCKED: User denied this action.", None)
    blocked, _ = d("execute_code", {"code": "x"}, tool_call_id="c3")
    assert blocked and blocked.startswith("BLOCKED"), "an ask that failed blocks"
    blocked, _ = d("terminal", {"command": "x"}, tool_call_id="c4")
    assert blocked and blocked.startswith("BLOCKED"), "a deny without a message still blocks"
    assert d("send_to", {"to": "lead", "text": "hi"}) == (None, {"x": 1}), "swarm proxies are not asked about"
    assert [a[1] for a in asked] == ["c1", "c2", "c3", "c4"] and calls == ["terminal", "send_to"]
    assert hh.gate_args({"path": "a.txt", "content": "x" * 900_000})["content"].endswith("…"), "clipped, not dropped"
    assert hh.gate_args({"command": "x" * 900_000}) is None, "what the gate judges is never clipped: too big blocks"


def test_a_host_that_cannot_route_the_gate_refuses_to_run_the_helper(world):
    async def go():
        ns = await _host_world(world, MISSED_STEER_AGENT, plugins=False)
        world.store.ensure_run("chat")
        world.store.record_child_start("chat", "sa-0-abc", child_session_id="kid-1", goal="ship", node=HOST)
        return await asyncio.to_thread(remote_child.run(_child(), HOST, sock=ns.sock, poll_wait=0.5), user_message="ship")
    res = asyncio.run(go())
    assert res.get("failed") and "exit 3" in str(res.get("error")) and not res.get("completed"), res


def test_stopping_a_remote_helper_denies_its_pending_gate(world, monkeypatch):
    release = threading.Event()
    seen, cards = _primary_gate(monkeypatch, "manual", lambda tool, args: release.wait(10) and "once")

    async def go():
        ns = await _host_world(world, GATED_AGENT)
        world.store.ensure_run("chat")
        world.store.record_child_start("chat", "sa-0-abc", child_session_id="kid-1", goal="ship", node=HOST)
        child = _child()
        fut = asyncio.ensure_future(asyncio.to_thread(remote_child.run(child, HOST, sock=ns.sock, poll_wait=0.2),
                                                      user_message="ship"))
        for _ in range(500):
            if cards:
                break
            await asyncio.sleep(0.02)
        assert cards, "the first upload's card is up"
        child.is_interrupted = True                                # Stop from the main chat while the card waits
        for _ in range(500):
            r = ns.broker.remotes.get("sa-0-abc")
            if r is not None and r.done is not None:
                break
            await asyncio.sleep(0.02)
        release.set()
        return await asyncio.wait_for(fut, 15)
    res = asyncio.run(go())
    out = json.loads(res["final_response"])
    assert res.get("interrupted") and out[0][2].startswith("BLOCKED") and len(cards) == 1, (res, cards)


def test_a_steer_never_cuts_the_remote_helpers_streamed_reply_or_its_live_ring(world, monkeypatch):
    """Lane C add-on, then review-instance-fixes #8: a steer used to write the streamed text as a kept row and restart
    the gateway's live ring. The reply is one message to the helper's model (the steer lands at its next tool
    boundary), so the kept transcript no longer cuts it and the ring keeps the whole not-yet-kept reply."""
    from hermes_cloud.hermes_plugin import swarm_feed
    feed = swarm_feed.Feed(post=lambda b: None, emit=lambda *a: None)
    monkeypatch.setattr(swarm_feed, "FEED", feed)

    async def go():
        loop = asyncio.get_running_loop()
        _, broker, _, _ = await _registered(world, [1000.0])
        world.store.ensure_run("chat")
        world.store.record_child_start("chat", "sa-1", child_session_id="kid", goal="Fix the build", node=HOST)

        def sock(method, path, body=None, timeout=30.0):
            async def route():
                if path == "/swarm/remote/start":
                    return await broker.start(body["member_id"], body["device"], body["spec"], body["session_id"])
                if path.startswith("/swarm/remote/next"):
                    from urllib.parse import parse_qs, urlsplit
                    return await broker.next("sa-1", int(parse_qs(urlsplit(path).query)["after"][0]), 0.2)
                return {"ok": True}
            return asyncio.run_coroutine_threadsafe(route(), loop).result(timeout)
        relay_text = lambda delta: swarm_feed.text("root-chat", {"member_id": "sa-1"}, delta)   # noqa: E731 - upstream's
        fut = asyncio.ensure_future(asyncio.to_thread(
            remote_child.run(_child("sa-1", session_id="kid"), HOST, sock=sock, poll_wait=0.2, transcript_home=world.tmp),
            user_message="Fix the build", stream_callback=relay_text))
        for _ in range(300):
            if "sa-1" in broker.remotes:
                break
            await asyncio.sleep(0.01)
        ev = lambda seq, e: broker._on_event(HOST, {"member_id": "sa-1", "seq": seq, "event": e})   # noqa: E731
        await ev(1, {"kind": "text", "text": "Looking at it."})
        for _ in range(300):
            if swarm_feed.live_text("sa-1"):
                break
            await asyncio.sleep(0.01)
        assert swarm_feed.live_text("sa-1") == "Looking at it."
        assert await broker.steer_if_remote("sa-1", "use clang") is True
        await ev(2, {"kind": "text", "text": "Switching to clang."})
        for _ in range(300):
            if (swarm_feed.live_text("sa-1") or "").endswith("clang."):
                break
            await asyncio.sleep(0.01)
        live = swarm_feed.live_text("sa-1")
        await broker._on_done(HOST, {"member_id": "sa-1", "result": {"final_response": "Switched.", "completed": True}})
        await asyncio.wait_for(fut, 10)
        broker.close()
        return live
    live = asyncio.run(go())
    assert live == "Looking at it.Switching to clang.", live


# ------------------------------------------------------------ third review of instance-fixes: #8 #9 #11 #14 #16 (steers)
def test_a_proxied_wait_after_a_steer_the_host_already_read_does_not_return_steered(world):
    """review #9: a live steer the host's model read at an earlier tool boundary ended the helper's next ask_user / wait
    (within STEER_LOOKBACK_S) at once: the card expired unseen and the model was told an instruction follows. The host
    now says whether it still holds one (`_steer_buffered`)."""
    from hermes_cloud.remote_helpers import _Remote
    s = world.store

    async def go():
        clock = [time.time()]
        _, broker, _, _ = await _registered(world, clock)          # real swarm.call
        run = s.ensure_run("chat")["id"]
        s.record_child_start("chat", "sa-1", child_session_id="kid", goal="deploy", node=HOST)
        broker.remotes["sa-1"] = _Remote("sa-1", HOST, "kid", clock[0])
        s.record_steer(run, "user", "sa-1", "Use the staging profile", live=True)
        t0 = time.monotonic()
        res = await broker._on_swarm_tool(HOST, {"member_id": "sa-1", "tool": "wait_for_message", "args": {
            "timeout_s": 1, "_call_id": "w1", "_steer_buffered": False}})
        assert not res.get("steered") and res.get("timed_out") and time.monotonic() - t0 >= 0.9, res
        ask = asyncio.create_task(broker._on_swarm_tool(HOST, {"member_id": "sa-1", "tool": "ask_user", "args": {
            "question": "Staging has two regions - eu or us?", "timeout_s": 30, "_call_id": "a1",
            "_steer_buffered": False}}))
        for _ in range(300):
            if s.open_questions():
                break
            await asyncio.sleep(0.01)
        (q,) = s.open_questions()
        await asyncio.sleep(0.3)
        assert not ask.done(), "the question card stays answerable"
        await asyncio.to_thread(s.answer, run, q["id"], "eu")
        res = await asyncio.wait_for(ask, 5)
        assert res["answered"] is True and res["answer"] == "eu" and not res.get("steered"), res

        # the host still holds a steer behind this call: it ends at once (the steer lands right after the result)
        res = await asyncio.wait_for(broker._on_swarm_tool(HOST, {"member_id": "sa-1", "tool": "wait_for_message",
                                                                   "args": {"timeout_s": 30, "_call_id": "w2",
                                                                            "_steer_buffered": True}}), 3)
        assert res.get("steered") is True and res["messages"] == [], res
        # a live steer recorded after the call reached the primary still ends it
        w = asyncio.create_task(broker._on_swarm_tool(HOST, {"member_id": "sa-1", "tool": "wait_for_message", "args": {
            "timeout_s": 30, "_call_id": "w3", "_steer_buffered": False}}))
        await asyncio.sleep(0.3)
        assert not w.done()
        await asyncio.to_thread(s.record_steer, run, "user", "sa-1", "and the eu region", live=True)
        res = await asyncio.wait_for(w, 5)
        assert res.get("steered") is True, res
        broker.close()
    asyncio.run(go())


def test_host_proxy_says_whether_its_agent_still_holds_a_steer(monkeypatch):
    hh = _host_module()
    sent = []
    monkeypatch.setattr(hh, "emit", sent.append)
    proxy = hh.SwarmProxy()
    held = [True]
    proxy.steer_buffered = lambda: held[0]
    proxy.call("ask_user", {"question": "eu or us?"}, timeout=0.01)
    held[0] = False
    proxy.call("wait_for_message", {}, timeout=0.01)
    proxy.call("board_post", {"items": []}, timeout=0.01)
    calls = [m for m in sent if m.get("t") == "swarm"]
    assert [c["args"].get("_steer_buffered") for c in calls] == [True, False, None], calls


def test_a_proxied_wait_queued_past_its_timeout_times_out_at_once(world):
    """review #16: queued past its timeout, the call reached the swarm with timeout_s=0.0, which there means the
    default (120 s / 900 s): a wait thread held for nothing, a question card nobody waits for."""
    from hermes_cloud.remote_helpers import _Remote
    got = []
    broker = RemoteHelpers(HandsRouter(lambda f: None, state_path=None), lambda: world.store,
                           swarm_call=lambda tool, args, **kw: got.append((tool, args)) or {"ok": True})
    r = _Remote("sa-1", HOST, "kid", time.time())
    w = broker._wait_call(broker._swarm_call, "wait_for_message", {"timeout_s": 120}, time.monotonic() - 130, r)
    a = broker._wait_call(broker._swarm_call, "ask_user", {"question": "eu or us?"}, time.monotonic() - 950, r)
    assert got == [], got
    assert w["ok"] and w["timed_out"] and w["messages"] == [], w
    assert a["ok"] and a["answered"] is False and "question_id" not in a, a


def test_a_remote_steer_whose_answer_was_lost_or_whose_host_ended_is_never_stored_unread(world):
    """review #11: a node_timeout after the node wrote the steer to the host stored an unread second copy (the helper's
    next wait returned it again) and no transcript row; a host that just exited gave 200 and an unread row forever."""
    from hermes_cloud.hands import HandsError
    from hermes_cloud.remote_helpers import _Remote
    from hermes_cloud.swarm.http import SwarmHTTP
    s = world.store

    async def go():
        clock = [time.time()]
        answers: dict = {}
        _, broker, _, _ = await _registered(world, clock, answers=answers)
        run = s.ensure_run("chat")["id"]
        s.record_child_start("chat", "sa-1", child_session_id="kid", goal="g", node=HOST)
        broker.remotes["sa-1"] = r = _Remote("sa-1", HOST, "kid", clock[0])

        async def start(*a, **k):
            return 200, {}
        http = SwarmHTTP(world.tmp, start_message=start, store=s, remote_steer=broker.steer_if_remote)
        rows = lambda: [(m["body"], m["read_at"] is not None) for m in   # noqa: E731
                        (s.get_message(i) for (i,) in s.conn().execute("SELECT id FROM messages WHERE kind='steer'"))]

        answers["helper.steer"] = HandsError("node_timeout", "No answer from the computer within 15 s.")
        code, out = await http.steer(run, "sa-1", "use staging")
        assert code == 200 and out["live"] is True and out.get("pending") is True and out["delivered"] is False, out
        assert rows() == [("use staging", True)], "delivered live, never an unread second copy"
        assert [e["text"] for e in r.events if e["kind"] == "steer"] == ["use staging"], "kept where it landed"

        await broker._on_event(HOST, {"member_id": "sa-1", "seq": 1, "event": {"kind": "activity"}})   # it ran there
        answers["helper.steer"] = {"ok": False, "error": {"code": "not_running", "message": "No such helper running here."}}
        code, out = await http.steer(run, "sa-1", "also lint")
        assert code == 409 and out["error"]["code"] == "finished", out
        assert rows() == [("use staging", True)], "nothing stored that nobody would read"
        broker.close()
    asyncio.run(go())


def test_a_host_helper_the_primary_no_longer_drives_is_told_to_stop(world):
    """review #14: (a) Stop while the laptop was unreachable, (b) an instance restart: nothing ever sent helper.stop,
    and the host sat on a gate ask for an hour per tool call holding one of the computer's slots."""
    from hermes_cloud.hands import HandsError
    from hermes_cloud.remote_helpers import _Remote
    s = world.store

    async def go():
        clock = [time.time()]
        answers: dict = {}
        _, broker, calls, _ = await _registered(world, clock, answers=answers)
        s.ensure_run("chat")
        s.record_child_start("chat", "sa-1", child_session_id="kid", goal="g", node=HOST)
        broker.remotes["sa-1"] = _Remote("sa-1", HOST, "kid", clock[0])
        answers["helper.stop"] = HandsError("node_timeout", "No answer from the computer within 15 s.")
        assert (await broker.stop("sa-1", "Stopped from the main chat."))["host"] == "unreachable"
        answers.pop("helper.stop")
        calls.clear()
        gate = {"kind": "gate", "id": "g1", "tool": "terminal", "args": {"command": "ls"}}
        await broker._on_event(HOST, {"member_id": "sa-1", "seq": 1, "event": gate})   # the laptop is back
        await _settle()
        assert [(m, p["member_id"]) for m, p in calls] == [("helper.stop", "sa-1")], calls
        await _settle()
        assert "sa-1" not in broker._lost, "answered: not re-sent again"

        # (b) the instance restarted: the fresh broker knows nothing about it
        _, fresh, calls2, _ = await _registered(world, clock)
        assert await fresh.stop("sa-1", "resumed") == {"ok": True}   # the watcher, before the resume
        await _settle()
        assert [(m, p["member_id"]) for m, p in calls2] == [("helper.stop", "sa-1")], calls2
        calls2.clear()
        with pytest.raises(HandsError):
            await fresh._on_event(HOST, {"member_id": "sa-9", "seq": 1, "event": gate})
        await _settle()
        assert [(m, p["member_id"]) for m, p in calls2] == [("helper.stop", "sa-9")], calls2
        broker.close()
        fresh.close()
    asyncio.run(go())


def test_the_remote_child_rides_out_a_sidecar_blip_and_stops_the_host_after_a_long_outage(world, monkeypatch):
    """review #14 (c): client.AgentUnavailable on the poll killed the driver while the broker kept the helper alive."""
    from hermes_cloud.hermes_plugin import client
    monkeypatch.setattr(remote_child, "SIDECAR_RETRY_S", (0.01, 0.01), raising=False)
    calls: list = []
    fails = [2]

    def sock(method, path, body=None, timeout=30.0):
        calls.append(path.split("?")[0])
        if path.startswith("/swarm/remote/next"):
            if fails[0] > 0:
                fails[0] -= 1
                raise client.AgentUnavailable("agent socket unavailable")
            return {"events": [], "done": {"final_response": "ok", "completed": True}}
        return {"ok": True}
    res = remote_child.run(_child("sa-1"), HOST, sock=sock, poll_wait=0.01, transcript_home=world.tmp)(user_message="g")
    assert res["completed"] is True and "/swarm/remote/stop" not in calls, (res, calls)
    fails[0], calls[:] = 99, []
    res = remote_child.run(_child("sa-2"), HOST, sock=sock, poll_wait=0.01, transcript_home=world.tmp)(user_message="g")
    assert res["failed"] and calls.count("/swarm/remote/next") == 3 and calls[-1] == "/swarm/remote/stop", (res, calls)


def test_a_steer_lands_after_the_tool_it_followed_and_never_splits_or_repeats_the_final_answer(tmp_path):
    """review #8: the steer's row went before the tool call it followed; one sent while the final answer streamed cut it
    in two, showed the missed steer as delivered, and the tail added the whole answer a second time."""
    from hermes_cloud.hermes_plugin import swarm_transcripts as st
    child = SimpleNamespace(_vixi_member=SimpleNamespace(run=SimpleNamespace(run_id="run_8")))
    tr = remote_child._Transcript(child, "sa-8", "Build it", home=tmp_path)
    tr.on_text("Building with gcc first.")
    tr.on_progress(["tool.started", "terminal", "make", {"command": "make CC=gcc"}], {"tool_call_id": "c1"})
    tr.on_steer("use clang instead")
    tr.on_progress(["tool.completed", "terminal", None, None], {"tool_call_id": "c1", "result": "built"})
    tr.flush(force=True)
    msgs, cur, _ = st.read("run_8", "sa-8", home=tmp_path)
    assert [(m["role"], m["content"]) for m in msgs] == [
        ("user", "Build it"), ("assistant", "Building with gcc first."), ("tool", "built"),
        ("user", "use clang instead")], [(m["role"], m["content"]) for m in msgs]
    tr.on_text("Here is the summary. Part one covers the API; ")
    tr.on_steer("also mention the CLI")          # while the final answer streams: the helper never sees it
    tr.on_text("part two covers the database.")
    final = "Here is the summary. Part one covers the API; part two covers the database."
    tr.finish([{"role": "assistant", "content": final}], final, missed="also mention the CLI")
    msgs, _, _ = st.read("run_8", "sa-8", after=cur, home=tmp_path)
    assert [(m["role"], m["content"]) for m in msgs] == [("assistant", final)], [(m["role"], m["content"]) for m in msgs]


# ---------------------------------------------------------------- third adversarial review (instance-fixes)
def _upstream_stubs(monkeypatch, guard):
    """Upstream's approval context (a context variable, as the gateway's) and terminal guard, for _approve / _gate."""
    import contextvars
    import types as _t
    key = contextvars.ContextVar("approval_key", default="")
    actx = _t.ModuleType("tools.approval_context")
    actx.get_current_session_key = lambda default="": key.get() or default
    actx.set_current_session_key = lambda k: key.set(k)
    actx.reset_current_session_key = lambda tok: key.reset(tok)
    up = _t.ModuleType("tools.approval")
    up.check_all_command_guards = guard
    tools_pkg = _t.ModuleType("tools")
    tools_pkg.approval, tools_pkg.approval_context = up, actx
    for name, mod in (("tools", tools_pkg), ("tools.approval", up), ("tools.approval_context", actx)):
        monkeypatch.setitem(sys.modules, name, mod)
    return key


def _member(monkeypatch, cards, answer="once", node=None):
    from hermes_cloud.hermes_plugin import delegation_ext as dx
    m = SimpleNamespace(approval_key="swarm:sa-1", node=node)
    monkeypatch.setattr(dx, "member_by_id", lambda mid: m if mid == "sa-1" else None)

    def cb_for(mm):
        def ask(command, description, **kw):
            cards.append((command, kw))
            return answer
        return ask
    monkeypatch.setattr(dx, "approval_callback", cb_for)
    return m


@pytest.mark.parametrize("answer", ["once", "deny"])
def test_a_remote_protected_instruction_write_is_always_the_persons_card(monkeypatch, answer):
    """review-instance-fixes #13: upstream's always-ask guard for AGENTS.md / CLAUDE.md / SOUL.md / .cursorrules writes
    reached the primary as an `approval` ask, where check_all_command_guards judged `<write to AGENTS.md>` as a shell
    command, found no pattern and approved it with no card (Manual, Smart and Auto alike). Now it is the person's card,
    one operation, and neither the answer timer nor Auto can settle it."""
    from hermes_cloud.hermes_plugin import modes
    guarded, cards, hooked = [], [], []
    _upstream_stubs(monkeypatch, lambda c, env, approval_callback=None: guarded.append(c) or {"approved": True})
    plugins = SimpleNamespace(_dispatch_pre_tool_call_hooks=lambda name, args, **ids: hooked.append(args) or (None, None))
    monkeypatch.setitem(sys.modules, "hermes_cli.plugins", plugins)
    _member(monkeypatch, cards, answer)
    child = SimpleNamespace(_subagent_id="sa-1", session_id="kid")
    desc = "Write to protected agent-instruction file(s): AGENTS.md. approval is always required."
    new_host = {"command": "<write to AGENTS.md>", "description": desc, "allow_permanent": False, "allow_session": False,
                "gated": True}
    old_host = {"command": "<write to CLAUDE.md, .cursorrules>", "description": desc}            # no scopes, not gated
    want = "once" if answer == "once" else "deny"
    assert remote_child._approve(new_host, child) == want
    assert remote_child._approve(old_host, child) == want
    assert not guarded and not hooked, "never judged as a shell command"
    assert [c for c, _ in cards] == ["<write to AGENTS.md>", "<write to CLAUDE.md, .cursorrules>"]
    for _, kw in cards:
        assert kw["allow_permanent"] is False and kw["allow_session"] is False
        assert kw["pattern_key"] == modes.PROTECTED_WRITE_KEY     # upstream's own key, as a local helper's card has it
    # the card as the helper's queue holds it (delegation_ext.approval_callback): the timer and Auto leave it waiting,
    # labelled like a local one (never "org")
    card = {"command": "<write to AGENTS.md>", "description": desc, "pattern_key": modes.PROTECTED_WRITE_KEY,
            "pattern_keys": [modes.PROTECTED_WRITE_KEY], "allow_permanent": False, "allow_session": False}
    assert modes.timer_floor(card) == "instructions"
    assert not modes.card_auto_runs(card, ["installs", "uploads", "deletes", "secrets", "send_as_user", "manual_chat"])
    # a real command is still the guard's
    assert remote_child._approve({"command": "rm -rf build", "gated": True, "allow_permanent": True,
                                  "allow_session": True}, child) == "once"
    assert guarded == ["rm -rf build"] and len(cards) == 2


PROTECTED_WRITE_AGENT = textwrap.dedent('''
    class AIAgent:
        def __init__(self, **kw):
            self.model = kw.get("model")
        def steer(self, text):
            return True
        def interrupt(self, msg=None):
            pass
        def get_activity_summary(self):
            return {"api_call_count": 1}
        def run_conversation(self, user_message, task_id=None, stream_callback=None, **kw):
            from tools import terminal_tool          # upstream's protected-instruction guard, CLI branch
            choice = terminal_tool._cb("<write to AGENTS.md>", "Write to protected agent-instruction file(s): AGENTS.md.",
                                       allow_permanent=False, allow_session=False)
            return {"final_response": f"write: {choice}", "completed": True, "api_calls": 1, "messages": []}
        def close(self):
            pass
''')


def test_a_remote_hosts_protected_write_ask_carries_its_scopes(world):
    """The host forwards the callback's scopes, so the primary knows the ask is not a shell command."""
    asks: list = []

    def approve(ev, child):
        asks.append(ev)
        return "deny"

    async def go():
        ns = await _host_world(world, PROTECTED_WRITE_AGENT)
        world.store.ensure_run("chat")
        world.store.record_child_start("chat", "sa-0-abc", child_session_id="kid-1", goal="ship", node=HOST)
        return await asyncio.to_thread(remote_child.run(_child(), HOST, sock=ns.sock, poll_wait=0.3, approve=approve),
                                       user_message="ship")
    res = asyncio.run(go())
    assert res["final_response"] == "write: deny", res
    ev = asks[0]
    assert ev["command"] == "<write to AGENTS.md>" and ev["allow_permanent"] is False and ev["allow_session"] is False
    assert ev["gated"] is True and remote_child._not_a_command(ev)


def test_a_gated_remote_delete_in_smart_meets_the_floor_after_the_gates_escalation_expired(monkeypatch):
    """review-instance-fixes #2 / #15: a gated approval skipped the hooks and relied on the 30 s escalation the gate set;
    a verdict delivered after that (a short outage) let the Smart guardian decide `rm -rf`. The floor is now re-derived
    right before the guard."""
    from hermes_cloud.hermes_plugin import approvals, command_risk
    clock = [1000.0]
    monkeypatch.setattr(approvals, "time", SimpleNamespace(monotonic=lambda: clock[0], time=time.time))
    monkeypatch.setattr(remote_child, "time", SimpleNamespace(monotonic=lambda: clock[0], time=time.time,
                                                              sleep=time.sleep))
    monkeypatch.setattr(approvals, "_ESCALATED", {})
    monkeypatch.setattr(approvals, "_CHAT_MODE", {})
    st = {"sessionMode": "smart", "mode": "smart", "effective": "smart", "autoAllow": []}
    monkeypatch.setattr(approvals, "_state", lambda sid: st)
    monkeypatch.setattr(approvals, "install_force_ask", lambda: True)
    monkeypatch.setattr(command_risk, "upstream_flags", lambda c: ("rm -rf" in c, "recursive delete"))
    modes_seen: list = []

    def guard(command, env, approval_callback=None):
        mode = approvals._chat_mode()          # what the seam makes upstream read
        modes_seen.append(mode)
        return {"approved": mode != "manual"}  # Smart's guardian approves; Manual is the person's card (denied here)
    _upstream_stubs(monkeypatch, guard)

    def dispatch(tool, args, **kw):
        d = approvals.pre_tool_call(tool_name=tool, args=args, **kw)
        return (d.get("message"), None) if d and d.get("action") == "block" else (None, None)
    plugins = SimpleNamespace(_dispatch_pre_tool_call_hooks=dispatch)
    monkeypatch.setitem(sys.modules, "hermes_cli.plugins", plugins)
    _member(monkeypatch, [])
    child = SimpleNamespace(_subagent_id="sa-1", session_id="kid-1", _current_turn_id="t")
    cmd = "rm -rf ~/Projects/site"
    assert command_risk.destructive_reason("terminal", {"command": cmd})
    assert remote_child._gate({"kind": "gate", "tool": "terminal", "args": {"command": cmd}, "tool_call_id": "c1"},
                              child) == ("once", "")
    clock[0] += 38                              # the verdict reached the host after retries across a short outage
    assert remote_child._approve({"id": "a1", "command": cmd, "gated": True}, child) == "deny"
    assert modes_seen == ["manual"], "the person's card, not the Smart guardian"
    assert not approvals._ESCALATED, "the floor set for this ask is gone after it"
    assert remote_child._approve({"id": "a2", "command": "ls -la", "gated": True}, child) == "once"
    assert modes_seen[-1] == "smart", "a call outside the floor keeps the chat's own mode"


def test_a_remote_helpers_execute_code_card_names_its_computer(monkeypatch):
    """review-instance-fixes #17: the card for a remote helper's execute_code said "Run code in the cloud workspace"."""
    from hermes_cloud.hermes_plugin import approvals
    from hermes_cloud.hermes_plugin import delegation_ext as dx
    st = {"sessionMode": "manual", "mode": "manual", "effective": "manual", "autoAllow": []}
    monkeypatch.setattr(approvals, "_state", lambda sid: st)
    monkeypatch.setattr(approvals, "install_force_ask", lambda: True)
    asked: list = []
    monkeypatch.setattr(approvals, "_ask", lambda tool, args, message, *a, **k: asked.append(message) or
                        {"action": "block", "message": "BLOCKED: User denied this action."})
    _upstream_stubs(monkeypatch, lambda *a, **k: {"approved": False})

    def dispatch(tool, args, **kw):
        d = approvals.pre_tool_call(tool_name=tool, args=args, **kw)
        return (d.get("message"), None) if d and d.get("action") == "block" else (None, None)
    monkeypatch.setitem(sys.modules, "hermes_cli.plugins", SimpleNamespace(_dispatch_pre_tool_call_hooks=dispatch))
    _member(monkeypatch, [], node="studio")
    monkeypatch.setattr(dx, "find_node", lambda name, *a: {"id": "dev_1", "name": "Studio Mac"} if name == "studio" else None)
    child = SimpleNamespace(_subagent_id="sa-1", session_id="kid-1")
    choice, _ = remote_child._gate({"kind": "gate", "tool": "execute_code", "args": {"code": "print(1)"}}, child)
    assert choice == "deny" and asked[0].startswith("Run code on Studio Mac. This chat is set to Ask every time."), asked
    assert "cloud" not in asked[0]
    assert approvals.REMOTE_WHERE.get() is None, "reset after the gate"
    approvals.pre_tool_call(tool_name="execute_code", args={"code": "print(1)"}, session_id="kid-1")
    assert asked[1].startswith("Run code in the cloud workspace."), "a local helper's code does run in the cloud"
    monkeypatch.setattr(dx, "find_node", lambda name, *a: None)
    remote_child._gate({"kind": "gate", "tool": "execute_code", "args": {"code": "x"}}, child)
    assert asked[2].startswith("Run code on studio."), asked[2]


def test_a_host_that_does_not_confirm_the_gate_is_refused_and_the_helper_runs_here(world, monkeypatch):
    """review-instance-fixes #1: the primary never checked that the host honours pre_tool_gate, so an older runtime pack
    (or a Vixi app that does not relay its answer) ran every tool call on the person's computer with no gate."""
    async def go():
        clock = [1000.0]
        _, broker, calls, _ = await _registered(world, clock, answers={"helper.start": {"ok": True, "pid": 7}})
        spec = {"goal": "x", "pre_tool_gate": True, "swarm_schemas": {"_pre_tool_gate": True}}
        from hermes_cloud.hands import HandsError
        with pytest.raises(HandsError) as e:
            await broker.start("sa-1", HOST, spec)
        assert e.value.code == "no_gate" and "sa-1" not in broker.remotes
        await _settle()
        assert ("helper.stop", {"member_id": "sa-1", "reason": "this computer cannot ask before each step"}) in calls
        # a primary that did not ask for the gate (none in the spec) is not refused
        assert (await broker.start("sa-2", HOST, {"goal": "x"}))["ok"] is True
        broker.close()
    asyncio.run(go())

    ran_here: list = []
    child = _child("sa-9")
    child.run_conversation = lambda **kw: ran_here.append(kw) or {"final_response": "done here", "completed": True}
    member = SimpleNamespace(remote=HOST, run=SimpleNamespace(run_id="r1"))
    child._vixi_member = member

    def sock(method, path, body=None, timeout=30.0):
        if path == "/swarm/remote/start":
            raise remote_child.RemoteError("no_gate", "That computer's Vixi app or runtime is too old to ask before each step.")
        raise AssertionError(path)
    from hermes_cloud.hermes_plugin import delegation_ext as dx
    slots: list = []
    monkeypatch.setattr(dx, "wait_for_slot", lambda m, c, run_id: slots.append(run_id))
    res = remote_child.run(child, HOST, sock=sock)(user_message="Fix it", task_id="t-9", stream_callback=None)
    assert res["final_response"] == "done here" and member.remote is None and slots == ["r1"]
    assert ran_here == [{"user_message": "Fix it", "task_id": "t-9", "stream_callback": None}]
    assert "steer" not in child.__dict__ and "interrupt" not in child.__dict__, "upstream's own steer / stop again"


def test_a_host_running_an_older_pack_is_refused_by_its_node(world, tmp_path):
    """New Vixi app, older runtime pack (its ready line has no `gate`): the node stops it at once and answers no_gate;
    the gateway runs the helper here, and nothing runs on that computer."""
    import shutil
    old = tmp_path / "old-pack"
    shutil.copytree(ROOTFS, old)
    src = (old / "helper_host.py").read_text()
    assert '"gate": gated})' in src
    (old / "helper_host.py").write_text(src.replace('"gate": gated})', '})'))

    async def go():
        ns = await _host_world(world, GATED_AGENT)
        ns.disp.helpers.runner.pack.cloud_root = old
        world.store.ensure_run("chat")
        world.store.record_child_start("chat", "sa-0-abc", child_session_id="kid-1", goal="ship", node=HOST)
        child = _child()
        child.run_conversation = lambda **kw: {"final_response": "ran here", "completed": True}
        res = await asyncio.to_thread(remote_child.run(child, HOST, sock=ns.sock, poll_wait=0.3), user_message="ship")
        return res, ns
    res, ns = asyncio.run(go())
    assert res["final_response"] == "ran here", res
    assert "sa-0-abc" not in ns.disp.helpers.helpers and "sa-0-abc" not in ns.broker.remotes


def test_helper_host_seeds_vixi_compression_and_cache_config(tmp_path, monkeypatch):
    import importlib.util
    spec = importlib.util.spec_from_file_location("helper_host_seed_test", ROOTFS / "helper_host.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    mod._seed_helper_config({"model": "gemini-4-neon", "base_url": "https://models.test"})
    cfg = json.loads((tmp_path / "config.yaml").read_text())
    comp = cfg["compression"]
    assert comp["prepare_ahead"] is True
    assert comp["threshold_tokens"] == 250_000
    assert comp["protect_last_n"] == 12
    assert comp["target_ratio"] == 0.15
    assert comp["proactive_prune_tokens"] == 120_000
    assert comp["proactive_prune_min_result_chars"] == 8_000
    assert comp["proactive_prune_min_reclaim_tokens"] == 10_000
    assert cfg["prompt_caching"]["cache_ttl"] == "auto"
