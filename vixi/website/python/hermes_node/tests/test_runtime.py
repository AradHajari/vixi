"""NodeRuntime against a fake edge WebSocket (stands in for edge + instance)."""

import asyncio
import os
import time

import pytest

from hermes_node.config import Config
from hermes_node.hnp import Dispatcher
from hermes_node.runtime import EXIT_REVOKED, NodeRuntime, ws_url

from conftest import make_jwt

NO_CODERS = {"PATH": "/nonexistent"}


async def _approve(cmd, cwd, t):
    return True


def start(cfg, paired, edge, **kw):
    d = Dispatcher(cfg, notify=None, approval=kw.pop("approval", _approve), coder_env=NO_CODERS)  # type: ignore[arg-type]
    rt = NodeRuntime(edge.url, paired, d, **kw)
    task = asyncio.create_task(rt.run_forever())
    return rt, task


async def stop(rt, task):
    rt.stop()
    return await asyncio.wait_for(task, 10)


def _alive(pid: int) -> bool:
    """True if pid runs and is not a zombie (in a container without an init, killed orphans stay as zombies)."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    stat_path = f"/proc/{pid}/stat"
    if os.path.exists(stat_path):
        return open(stat_path).read().rsplit(")", 1)[1].split()[0] != "Z"
    import subprocess
    st = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return bool(st) and not st.startswith("Z")


def test_ws_url():
    assert ws_url("https://edge.x/") == "wss://edge.x/v1/connect"
    assert ws_url("http://127.0.0.1:1") == "ws://127.0.0.1:1/v1/connect"


async def test_register_frame_and_bearer_subprotocol(cfg, paired, edge):
    rt, task = start(cfg, paired, edge)
    reg = await edge.next_hands(lambda b: b.get("method") == "node.register")
    assert reg["jsonrpc"] == "2.0" and "id" in reg
    p = reg["params"]
    assert set(["node_id", "os", "caps", "workspaces", "version"]) <= set(p)
    assert p["node_id"] == cfg.node_id
    assert p["workspaces"] == cfg.workspaces
    assert "terminal" in p["caps"] and "file.read" in p["caps"]
    assert not any(c.startswith("coder.") for c in p["caps"])  # no coders on this PATH
    # token went in Sec-WebSocket-Protocol (bearer, <token>), not the URL
    assert edge.tokens and edge.tokens[0] == paired.tokens.access_token
    for _ in range(50):
        if rt.registered:
            break
        await asyncio.sleep(0.05)
    assert rt.registered
    assert await stop(rt, task) == 0


async def test_register_retried_after_instance_unavailable(cfg, paired, edge):
    edge.instance_running = False
    rt, task = start(cfg, paired, edge)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await asyncio.sleep(0.2)
    assert not rt.registered  # got -32003 instance_unavailable
    edge.instance_running = True
    await edge.set_presence("running")
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    for _ in range(50):
        if rt.registered:
            break
        await asyncio.sleep(0.05)
    assert rt.registered
    await stop(rt, task)


async def test_terminal_streams_and_returns_result(cfg, paired, edge, workspace):
    rt, task = start(cfg, paired, edge)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await edge.send_rpc({"jsonrpc": "2.0", "id": "i1", "method": "tool.invoke", "params": {
        "call_id": "c1", "tool": "terminal", "cwd": str(workspace), "timeout_s": 20,
        "args": {"command": "echo one; sleep 0.3; echo two; echo err >&2; pwd; exit 3"}}})
    chunks = {"stdout": "", "stderr": ""}
    while True:
        b = await edge.next_hands(lambda b: b.get("method") == "tool.stream" or b.get("id") == "i1")
        if b.get("method") == "tool.stream":
            assert b["params"]["call_id"] == "c1"
            chunks[b["params"]["stream"]] += b["params"]["chunk"]
            continue
        res = b["result"]
        break
    assert res["call_id"] == "c1" and res["ok"] is True and res["truncated"] is False
    r = res["result"]
    assert r["exit_code"] == 3 and not r["timed_out"] and not r["cancelled"]
    assert r["stdout"].splitlines() == ["one", "two", os.path.realpath(workspace)]
    assert chunks["stdout"] == r["stdout"] and chunks["stderr"] == "err\n"
    await stop(rt, task)


async def test_terminal_cancel_kills_process_group(cfg, paired, edge, workspace):
    rt, task = start(cfg, paired, edge)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    pidfile = workspace / "child.pid"
    await edge.send_rpc({"jsonrpc": "2.0", "id": "i2", "method": "tool.invoke", "params": {
        "call_id": "c2", "tool": "terminal", "cwd": str(workspace),
        "args": {"command": f"sleep 300 & echo $! > {pidfile}; echo started; wait"}}})
    await edge.next_hands(lambda b: b.get("method") == "tool.stream" and "started" in b["params"]["chunk"])
    child = int(pidfile.read_text())
    t0 = time.monotonic()
    await edge.send_rpc({"jsonrpc": "2.0", "id": "x2", "method": "tool.cancel", "params": {"call_id": "c2"}})
    ack = await edge.next_hands(lambda b: b.get("id") == "x2")
    assert ack["result"] == {"call_id": "c2", "cancelled": True}
    res = (await edge.next_hands(lambda b: b.get("id") == "i2"))["result"]
    assert res["ok"] and res["result"]["cancelled"] is True
    assert time.monotonic() - t0 < 5
    await asyncio.sleep(0.3)
    assert not _alive(child)  # the background child in the group is gone too
    await stop(rt, task)


async def test_terminal_timeout(cfg, paired, edge, workspace):
    rt, task = start(cfg, paired, edge)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await edge.send_rpc({"jsonrpc": "2.0", "id": "i3", "method": "tool.invoke", "params": {
        "call_id": "c3", "tool": "terminal", "timeout_s": 0.5, "stream": False, "args": {"command": "sleep 30"}}})
    res = (await edge.next_hands(lambda b: b.get("id") == "i3", timeout=10))["result"]
    assert res["ok"] and res["result"]["timed_out"] is True and res["result"]["exit_code"] != 0
    await stop(rt, task)


async def test_terminal_outside_workspace_rejected(cfg, paired, edge, tmp_path):
    rt, task = start(cfg, paired, edge)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await edge.send_rpc({"jsonrpc": "2.0", "id": "i4", "method": "tool.invoke", "params": {
        "call_id": "c4", "tool": "terminal", "cwd": "/", "args": {"command": "ls"}}})
    res = (await edge.next_hands(lambda b: b.get("id") == "i4"))["result"]
    assert res["ok"] is False and res["result"]["error"]["code"] == "path_outside_workspace"
    await stop(rt, task)


async def test_local_approval_denies(cfg, paired, edge, workspace):
    cfg.policy.require_local_approval = True
    asked = []

    async def deny(cmd, cwd, t):
        asked.append((cmd, cwd))
        return False

    rt, task = start(cfg, paired, edge, approval=deny)
    reg = await edge.next_hands(lambda b: b.get("method") == "node.register")
    assert "approval.local" in reg["params"]["caps"]
    await edge.send_rpc({"jsonrpc": "2.0", "id": "i5", "method": "tool.invoke", "params": {
        "call_id": "c5", "tool": "terminal", "args": {"command": "touch should-not-exist"}}})
    res = (await edge.next_hands(lambda b: b.get("id") == "i5"))["result"]
    assert res["ok"] is False and res["result"]["error"]["code"] == "denied_locally"
    assert asked and not (workspace / "should-not-exist").exists()
    await stop(rt, task)


async def test_file_tools_over_hands(cfg, paired, edge, workspace):
    rt, task = start(cfg, paired, edge)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await edge.send_rpc({"jsonrpc": "2.0", "id": "w", "method": "tool.invoke", "params": {
        "call_id": "fw", "tool": "file.write", "args": {"path": "sub/a.txt", "content": "hello", "mkdirs": True}}})
    assert (await edge.next_hands(lambda b: b.get("id") == "w"))["result"]["ok"]
    await edge.send_rpc({"jsonrpc": "2.0", "id": "r", "method": "tool.invoke", "params": {
        "call_id": "fr", "tool": "file.read", "args": {"path": "sub/a.txt"}}})
    r = (await edge.next_hands(lambda b: b.get("id") == "r"))["result"]
    assert r["ok"] and r["result"]["content"] == "hello" and r["result"]["eof"]
    await edge.send_rpc({"jsonrpc": "2.0", "id": "l", "method": "tool.invoke", "params": {
        "call_id": "fl", "tool": "file.list", "args": {"recursive": True}}})
    lst = (await edge.next_hands(lambda b: b.get("id") == "l"))["result"]["result"]["entries"]
    assert {"sub", os.path.join("sub", "a.txt")} <= {e["path"] for e in lst}
    await edge.send_rpc({"jsonrpc": "2.0", "id": "u", "method": "nope", "params": {}})
    assert (await edge.next_hands(lambda b: b.get("id") == "u"))["error"]["code"] == -32601
    await stop(rt, task)


async def test_close_4003_stops_runtime(cfg, paired, edge):
    edge.close_code_on_connect = 4003
    rt, task = start(cfg, paired, edge)
    assert await asyncio.wait_for(task, 10) == EXIT_REVOKED


async def test_upgrade_401_refreshes_then_stops_when_revoked(cfg, paired, edge, fake_control):
    edge.reject_status = 401
    fake_control.revoked = True
    rt, task = start(cfg, paired, edge)
    assert await asyncio.wait_for(task, 10) == EXIT_REVOKED
    assert len(fake_control.refresh_calls) == 1


async def test_upgrade_401_refresh_then_reconnects(cfg, paired, edge, fake_control):
    edge.reject_status = 401
    rt, task = start(cfg, paired, edge)
    for _ in range(100):
        if fake_control.refresh_calls:
            break
        await asyncio.sleep(0.05)
    edge.reject_status = None
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    assert edge.tokens[-1] == paired.tokens.access_token  # reconnected with the refreshed token
    await stop(rt, task)


async def test_heartbeat(cfg, paired, edge):
    rt, task = start(cfg, paired, edge, heartbeat_s=0.2)
    hb = await edge.next_hands(lambda b: b.get("method") == "node.heartbeat", timeout=5)
    assert hb["params"]["node_id"] == cfg.node_id
    assert hb["params"]["calls"] == []   # the cloud fails any call it sent that is not listed here
    await stop(rt, task)


async def test_heartbeat_answer_not_registered_registers_again(cfg, paired, edge):
    # The instance restarted behind a tunnel that came straight back: no presence change, so the beat's answer says so.
    rt, task = start(cfg, paired, edge, heartbeat_s=0.2)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    edge.heartbeat_unknown = True
    await edge.next_hands(lambda b: b.get("method") == "node.heartbeat" and "id" in b, timeout=5)
    edge.heartbeat_unknown = False
    await edge.next_hands(lambda b: b.get("method") == "node.register", timeout=5)
    await stop(rt, task)


async def test_proactive_refresh_before_expiry(cfg, home, edge, fake_control):
    from hermes_node.control import Control, TokenManager
    from hermes_node.keys import DeviceKey
    from conftest import DEVICE_ID

    key = DeviceKey(bytes(range(32)))
    fake_control.public_key = key.public_key
    TokenManager.save_new(home, DEVICE_ID, make_jwt(time.time() + 95), fake_control.refresh_token)
    tm = TokenManager(home, Control("http://control", transport=fake_control.transport()), key)
    rt, task = start(cfg, tm, edge)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    for _ in range(200):
        if fake_control.refresh_calls:
            break
        await asyncio.sleep(0.05)
    assert fake_control.refresh_calls, "token was not refreshed before expiry"
    await stop(rt, task)


async def test_heartbeat_reregisters_when_folders_change_on_disk(cfg, paired, edge, tmp_path):
    rt, task = start(cfg, paired, edge, heartbeat_s=0.2)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    other = Config.load(cfg.home)   # a second process (the CLI) adds a folder
    d = tmp_path / "newfolder"
    d.mkdir()
    real = other.add_workspace(str(d))
    other.save()
    await edge.next_hands(lambda b: b.get("method") == "node.register" and real in b["params"]["workspaces"], timeout=5)
    await stop(rt, task)


async def test_heartbeat_reregisters_even_if_another_caller_already_refreshed(cfg, paired, edge, tmp_path):
    # A status call / tool call consumes Config.refresh()'s one-shot True; the heartbeat must still notice the new folder.
    rt, task = start(cfg, paired, edge, heartbeat_s=0.4)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    other = Config.load(cfg.home)
    d = tmp_path / "newfolder2"
    d.mkdir()
    real = other.add_workspace(str(d))
    other.save()
    assert rt.dispatcher.cfg.refresh() is True   # e.g. the Mac app's folders poll got there first
    assert real in rt.dispatcher.cfg.workspaces
    await edge.next_hands(lambda b: b.get("method") == "node.register" and real in b["params"]["workspaces"], timeout=5)
    await stop(rt, task)


# ---- a folder added from the CLI reaches the instance without a reconnect
async def _registered(rt):
    for _ in range(100):
        if rt.registered and rt._last_params is not None:
            return
        await asyncio.sleep(0.05)
    raise AssertionError("never registered")


def _count_registers(edge):
    return len([f for f in list(edge.received._queue) if f.get("body", {}).get("method") == "node.register"])


async def test_cli_added_folder_is_registered_within_two_seconds(cfg, paired, edge, tmp_path):
    from hermes_node.config import Config
    rt, task = start(cfg, paired, edge, heartbeat_s=3600)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    new = tmp_path / "added"
    new.mkdir()
    other = Config.load(cfg.home)             # what `vixi-node workspaces add` does in its own process
    real = other.add_workspace(str(new))
    other.save()
    t0 = time.monotonic()
    reg = await edge.next_hands(lambda b: b.get("method") == "node.register" and real in b["params"]["workspaces"], timeout=2.5)
    assert time.monotonic() - t0 < 2.5 and reg["params"]["workspaces"]
    await stop(rt, task)


async def test_unrelated_config_edit_does_not_register_again(cfg, paired, edge):
    from hermes_node.config import Config
    rt, task = start(cfg, paired, edge, heartbeat_s=3600)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    await asyncio.sleep(0.5)
    before = _count_registers(edge)
    other = Config.load(cfg.home)
    other.name = "renamed"
    other.save()
    await asyncio.sleep(1.6)
    assert _count_registers(edge) == before
    await stop(rt, task)


async def test_burst_of_changes_sends_one_register(cfg, paired, edge):
    rt, task = start(cfg, paired, edge, heartbeat_s=3600)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    await asyncio.sleep(0.5)
    before = _count_registers(edge)
    cfg.workspaces.append("/tmp/one-more")
    for _ in range(5):
        rt.request_register()
    await asyncio.sleep(0.6)
    assert _count_registers(edge) == before + 1
    await stop(rt, task)


async def test_folders_set_triggers_register(cfg, paired, edge):
    from hermes_node.local_api import LocalApi, LocalApprovals
    from hermes_node.tools.computer import Computer
    rt, task = start(cfg, paired, edge, heartbeat_s=3600)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    api = LocalApi(cfg.home, Computer(cfg.home), LocalApprovals(), config=cfg)
    api.on_change = lambda refresh: rt.request_register(refresh_computer=refresh)
    api.approver = None
    path = cfg.workspaces[0]
    await api.handle({"op": "folders.set", "path": path, "on": False})
    reg = await edge.next_hands(lambda b: b.get("method") == "node.register" and path not in b["params"]["workspaces"], timeout=3)
    assert reg
    await stop(rt, task)


async def test_change_during_an_in_flight_register_is_registered_after_it(cfg, paired, edge):
    rt, task = start(cfg, paired, edge, heartbeat_s=3600)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    await asyncio.sleep(0.5)
    gate = asyncio.Event()
    real = rt._register
    calls = []

    async def slow():
        calls.append(1)
        await gate.wait()                 # params are computed after this in the real one; the change below lands mid-flight
        await real()
    rt._register = slow                   # type: ignore[method-assign]
    cfg.workspaces.append("/tmp/first")
    rt.request_register()
    await asyncio.sleep(0.4)              # the first registration is now in flight
    cfg.workspaces.append("/tmp/second")
    rt.request_register()                 # arrives while it is in flight
    gate.set()
    reg = await edge.next_hands(lambda b: b.get("method") == "node.register" and "/tmp/second" in b["params"]["workspaces"], timeout=3)
    assert reg
    await stop(rt, task)


async def test_cli_add_then_app_folders_set_both_reach_the_instance(cfg, paired, edge, tmp_path):
    from hermes_node.config import Config
    from hermes_node.local_api import LocalApi, LocalApprovals
    from hermes_node.tools.computer import Computer
    rt, task = start(cfg, paired, edge, heartbeat_s=3600)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    api = LocalApi(cfg.home, Computer(cfg.home), LocalApprovals(), config=cfg)
    api.on_change = lambda refresh: rt.request_register(refresh_computer=refresh)
    api.approver = None
    new = tmp_path / "cli-added"
    new.mkdir()
    other = Config.load(cfg.home)
    real = other.add_workspace(str(new))
    other.save()
    first = cfg.workspaces[0]
    await api.handle({"op": "folders.set", "path": first, "on": False})      # the app acts before the 1 s watcher noticed the CLI
    reg = await edge.next_hands(lambda b: b.get("method") == "node.register" and real in b["params"]["workspaces"]
                                and first not in b["params"]["workspaces"], timeout=4)
    assert reg
    assert real in Config.load(cfg.home).workspaces            # the app's save did not drop the CLI's folder
    await stop(rt, task)


# ---- multi-device connection fixes: calls survive a reconnect, backoff, token refresh, frame size, one node per home
def start_ev(cfg, paired, edge, **kw):
    """start() plus the runtime's events, and fast reconnects."""
    events: list[tuple[str, dict]] = []
    rt, task = start(cfg, paired, edge, on_event=lambda k, d: events.append((k, d)), **kw)
    rt.backoff_min_s = 0.05
    return rt, task, events


async def _until(cond, timeout=10.0):
    t0 = time.monotonic()
    while not cond():
        assert time.monotonic() - t0 < timeout, "condition never became true"
        await asyncio.sleep(0.02)


def _drain(edge):
    """Forget what the edge has received so far (a connection registers more than once: at start and on `running`)."""
    while not edge.received.empty():
        edge.received.get_nowait()


async def test_register_says_resume(cfg, paired, edge):
    rt, task = start(cfg, paired, edge)
    reg = await edge.next_hands(lambda b: b.get("method") == "node.register")
    assert reg["params"]["resume"] is True
    await stop(rt, task)


async def test_result_finished_while_disconnected_is_replayed_after_register(cfg, paired, edge, workspace):
    rt, task, events = start_ev(cfg, paired, edge)
    rt.backoff_min_s = 1.0                                   # the reconnect takes longer than the command
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    await edge.send_rpc({"jsonrpc": "2.0", "id": "i1", "method": "tool.invoke", "params": {
        "call_id": "c1", "tool": "terminal", "cwd": str(workspace), "stream": False,
        "args": {"command": "sleep 0.3; echo x >> runs.txt; echo done"}}})
    await _until(lambda: "c1" in rt.dispatcher.running)
    _drain(edge)
    edge.drop()
    reg = await edge.next_hands(lambda b: b.get("method") in ("node.register", "tool.result") or b.get("id") == "i1")
    assert reg.get("method") == "node.register", "the result must wait for the register"
    assert "c1" in reg["params"]["calls"]                   # finished but still owed: the instance must keep holding it
    note = await edge.next_hands(lambda b: b.get("method") == "tool.result")
    assert "id" not in note
    assert note["params"]["call_id"] == "c1" and note["params"]["rpc_id"] == "i1"
    res = note["params"]["result"]
    assert res["ok"] is True and res["result"]["stdout"] == "done\n"
    assert not any(k == "calls_abandoned" for k, _ in events)
    # the same call again (the instance retried): the same result, and the command did not run twice
    await edge.send_rpc({"jsonrpc": "2.0", "id": "i1b", "method": "tool.invoke", "params": {
        "call_id": "c1", "tool": "terminal", "cwd": str(workspace), "stream": False,
        "args": {"command": "sleep 0.3; echo x >> runs.txt; echo done"}}})
    again = (await edge.next_hands(lambda b: b.get("id") == "i1b"))["result"]
    assert again == res and (workspace / "runs.txt").read_text() == "x\n"
    await stop(rt, task)


async def test_call_still_running_after_reconnect_answers_the_original_request(cfg, paired, edge, workspace):
    rt, task, events = start_ev(cfg, paired, edge)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    await edge.send_rpc({"jsonrpc": "2.0", "id": "i2", "method": "tool.invoke", "params": {
        "call_id": "c2", "tool": "terminal", "cwd": str(workspace), "stream": False, "args": {"command": "sleep 1.2; echo late"}}})
    await _until(lambda: "c2" in rt.dispatcher.running)
    _drain(edge)
    edge.drop()
    reg = await edge.next_hands(lambda b: b.get("method") == "node.register")
    assert reg["params"]["calls"] == ["c2"]
    res = (await edge.next_hands(lambda b: b.get("id") == "i2"))["result"]
    assert res["ok"] and res["result"]["stdout"] == "late\n"
    assert edge.connections == 2
    await stop(rt, task)


async def test_grace_expiry_cancels_running_calls(cfg, paired, edge, workspace):
    rt, task, events = start_ev(cfg, paired, edge)
    rt.grace_s = 0.5
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    pidfile = workspace / "child.pid"
    await edge.send_rpc({"jsonrpc": "2.0", "id": "i3", "method": "tool.invoke", "params": {
        "call_id": "c3", "tool": "terminal", "cwd": str(workspace),
        "args": {"command": f"sleep 300 & echo $! > {pidfile}; echo started; wait"}}})
    await edge.next_hands(lambda b: b.get("method") == "tool.stream" and "started" in b["params"]["chunk"])
    child = int(pidfile.read_text())
    edge.reject_status = 503                                 # the edge stays unreachable past the grace
    edge.drop()
    await asyncio.sleep(0.25)
    assert "c3" in rt.dispatcher.running and _alive(child)   # still running inside the grace
    await _until(lambda: any(k == "calls_abandoned" and d.get("reason") == "grace_expired" for k, d in events))
    gone = next(d for k, d in events if k == "calls_abandoned")
    assert gone["calls"] == ["c3"]
    await _until(lambda: not rt.dispatcher.running and not _alive(child), timeout=5)
    assert not task.done()                                   # the node itself keeps trying to reconnect
    await stop(rt, task)


async def test_computer_calls_are_cancelled_at_once_on_disconnect(cfg, paired, edge):
    rt, task, events = start_ev(cfg, paired, edge)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    started = asyncio.Event()

    async def slow_invoke(action, args, timeout_s=30, cancel=None):
        started.set()
        await asyncio.sleep(60)
    rt.dispatcher.computer.invoke = slow_invoke              # type: ignore[method-assign]
    await edge.send_rpc({"jsonrpc": "2.0", "id": "i4", "method": "tool.invoke", "params": {"call_id": "c4", "tool": "computer.click", "args": {}}})
    await asyncio.wait_for(started.wait(), 5)
    edge.drop()
    await _until(lambda: ("calls_abandoned", {"calls": ["c4"], "reason": "disconnected"}) in events)
    await _until(lambda: not rt.dispatcher.running)
    await stop(rt, task)


async def test_control_unreachable_at_refresh_does_not_exit(cfg, home, edge, fake_control):
    from hermes_node.control import Control, TokenManager
    from hermes_node.keys import DeviceKey
    from conftest import DEVICE_ID

    key = DeviceKey(bytes(range(32)))
    fake_control.public_key = key.public_key
    TokenManager.save_new(home, DEVICE_ID, make_jwt(time.time() + 20), fake_control.refresh_token)     # needs a refresh before connecting
    tm = TokenManager(home, Control("http://control", transport=fake_control.transport()), key)
    tm.min_gap_s = 0.0
    fake_control.down = True
    rt, task, events = start_ev(cfg, tm, edge)
    await _until(lambda: sum(1 for k, d in events if k == "error" and d.get("error") == "auth_0") >= 2)
    assert not task.done() and not edge.tokens               # still alive, backing off, never connected with a stale token
    fake_control.down = False
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    assert len(fake_control.refresh_calls) == 1
    assert await stop(rt, task) == 0


async def test_control_unreachable_in_the_refresher_keeps_the_session(cfg, paired, edge, fake_control, monkeypatch):
    import hermes_node.runtime as runtime
    rt, task, events = start_ev(cfg, paired, edge)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    fake_control.down = True
    with pytest.raises(runtime.ControlError):
        await paired.refresh(force=True)                     # what the refresher would hit
    await asyncio.sleep(0.2)
    assert rt.registered and edge.connections == 1 and not task.done()
    await stop(rt, task)


async def test_close_4004_reconnects_and_1008_waits(cfg, paired, edge):
    rt, task, events = start_ev(cfg, paired, edge)
    rt.slow_close_s = 0.6
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    await asyncio.sleep(0.2)
    _drain(edge)
    await edge.conn.close(4004, "token expired")
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    assert ("closed", {"code": 4004}) in events and not task.done()
    await _registered(rt)
    await asyncio.sleep(0.2)
    _drain(edge)
    t0 = time.monotonic()
    await edge.conn.close(1008, "rate limited")
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    assert time.monotonic() - t0 >= 0.55                     # at least slow_close_s, although the backoff was at its minimum
    slow = [d for k, d in events if k == "backoff" and d["code"] == 1008]
    assert slow and slow[0]["delay"] >= 0.6
    assert edge.connections == 3
    await stop(rt, task)


async def test_backoff_grows_until_a_session_stayed_registered(cfg, paired, edge):
    edge.close_code_on_connect = 1011                        # the upgrade is accepted, then the socket closes at once
    rt, task, events = start_ev(cfg, paired, edge)
    await _until(lambda: sum(1 for k, _ in events if k == "backoff") >= 4)
    delays = [d["delay"] for k, d in events if k == "backoff"][:4]
    assert delays[3] > delays[0] * 3                         # 0.05, 0.1, 0.2, 0.4 (with jitter): an accepted upgrade alone resets nothing
    edge.close_code_on_connect = None
    rt.stable_s = 0.2
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    await asyncio.sleep(0.3)                                 # registered for longer than stable_s
    _drain(edge)
    n = sum(1 for k, _ in events if k == "backoff")
    await edge.conn.close(1011, "restart")
    await _until(lambda: sum(1 for k, _ in events if k == "backoff") > n)
    assert [d["delay"] for k, d in events if k == "backoff"][n] <= 0.06 * 1.2
    await stop(rt, task)


async def test_upgrade_401_retries_once_then_backs_off(cfg, paired, edge, fake_control):
    edge.reject_status = 401
    rt, task, events = start_ev(cfg, paired, edge)
    rt.backoff_min_s = 0.3
    t0 = time.monotonic()
    await _until(lambda: sum(1 for k, _ in events if k == "rejected") >= 2)
    assert time.monotonic() - t0 < 0.2                           # the second try came with no wait
    await asyncio.sleep(0.12)
    assert sum(1 for k, _ in events if k == "rejected") == 2     # ... the third waits for the backoff
    assert sum(1 for k, _ in events if k == "backoff") == 1 and len(fake_control.refresh_calls) == 2
    await stop(rt, task)


async def test_auth_frame_after_token_refresh(cfg, paired, edge):
    rt, task, events = start_ev(cfg, paired, edge)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    old = paired.tokens.access_token
    await asyncio.sleep(1.1)                                 # a JWT with another `exp` second
    await paired.refresh(force=True)
    assert paired.tokens.access_token != old
    f = await edge.next_frame(lambda f: f.get("ch") == "auth")
    assert f == {"ch": "auth", "kind": "token", "body": {"token": paired.tokens.access_token}}
    # an older edge answers with an error frame: ignored, the socket stays
    await edge.conn.send('{"ch":"auth","kind":"error","body":{"code":"invalid"}}')
    await asyncio.sleep(0.2)
    assert rt.registered and edge.connections == 1
    assert ("auth", {"ok": False, "exp": None}) in events
    await stop(rt, task)


async def test_non_ascii_result_fits_and_an_oversize_one_is_too_large(cfg, paired, edge, workspace):
    rt, task, events = start_ev(cfg, paired, edge)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    text = "я" * 200_000                                     # 400 KB of UTF-8; 1.2 MB if every letter were escaped as \uXXXX
    (workspace / "ru.txt").write_text(text, encoding="utf-8")
    await edge.send_rpc({"jsonrpc": "2.0", "id": "r1", "method": "tool.invoke", "params": {"call_id": "f1", "tool": "file.read", "args": {"path": "ru.txt"}}})
    r = (await edge.next_hands(lambda b: b.get("id") == "r1"))["result"]
    assert r["ok"] and r["result"]["content"] == text
    # 510 KB on disk, but every newline is two bytes in JSON: over the frame budget
    (workspace / "big.txt").write_text(("я" + "\n" * 8) * 51_000, encoding="utf-8")
    await edge.send_rpc({"jsonrpc": "2.0", "id": "r2", "method": "tool.invoke", "params": {"call_id": "f2", "tool": "file.read", "args": {"path": "big.txt"}}})
    r = (await edge.next_hands(lambda b: b.get("id") == "r2"))["result"]
    assert r["ok"] is False and r["result"]["error"]["code"] == "too_large" and "smaller range" in r["result"]["error"]["message"]
    # the socket was never dropped for it
    await edge.send_rpc({"jsonrpc": "2.0", "id": "r3", "method": "tool.invoke", "params": {"call_id": "f3", "tool": "file.read", "args": {"path": "ru.txt", "length": 20}}})
    assert (await edge.next_hands(lambda b: b.get("id") == "r3"))["result"]["ok"]
    assert edge.connections == 1 and not any(k == "closed" for k, _ in events)
    await stop(rt, task)


def test_fit_result_and_wire_size():
    from hermes_node.hnp import RESULT_MAX_BYTES, dumps_wire, fit_result, wire_size
    assert dumps_wire({"a": "я"}) == '{"a":"я"}' and wire_size({"a": "я"}) == 10
    assert "\\ud800" in dumps_wire({"a": "\ud800"})          # a lone surrogate cannot be UTF-8: escaped form
    ok = {"call_id": "c", "ok": True, "result": {"content": "я" * 400_000}, "truncated": False}
    assert fit_result(ok) is ok
    big = fit_result({"call_id": "c", "ok": True, "result": {"content": "я" * (RESULT_MAX_BYTES // 2 + 10)}, "truncated": False})
    assert big["call_id"] == "c" and big["ok"] is False and big["result"]["error"]["code"] == "too_large"


async def test_outbox_answers_go_before_live_output_which_is_merged_and_bounded():
    from hermes_node.runtime import Outbox
    out = Outbox(max_frames=2, max_stream_chars=10)
    out.put_stream("c1", "stdout", "aa")
    out.put_stream("c1", "stdout", "bb")                     # joins the queued chunk of the same call and stream
    out.put_stream("c1", "stderr", "E")
    assert out.put({"ch": "hands", "n": 1}) and out.put({"ch": "hands", "n": 2})
    assert out.put({"ch": "hands", "n": 3}) is False          # bounded: the caller drops the socket instead of growing
    assert (await out.get())[0]["n"] == 1 and (await out.get())[0]["n"] == 2
    first = (await out.get())[0]["body"]
    assert first["method"] == "tool.stream" and first["params"] == {"call_id": "c1", "stream": "stdout", "chunk": "aabb"}
    assert (await out.get())[0]["body"]["params"]["stream"] == "stderr"
    out.put_stream("c2", "stdout", "x" * 8)
    out.put_stream("c2", "stderr", "y" * 8)                  # over the bound: the oldest live output is skipped
    last = (await out.get())[0]["body"]["params"]
    assert last["stream"] == "stderr" and last["chunk"].endswith("y" * 8) and "skipped" in last["chunk"]
    assert len(out) == 0


async def test_failed_register_is_retried_quickly(cfg, paired, edge):
    edge.register_errors = 2
    rt, task = start(cfg, paired, edge, heartbeat_s=3600)
    rt.register_retry_s = (0.1, 0.1, 0.1)
    t0 = time.monotonic()
    await _registered(rt)
    assert time.monotonic() - t0 < 3 and edge.register_errors == 0
    await stop(rt, task)


async def test_sleep_wake_forces_a_reconnect(cfg, paired, edge, monkeypatch):
    import hermes_node.runtime as runtime
    rt, task, events = start_ev(cfg, paired, edge, heartbeat_s=3600)
    rt.clock_tick_s = 0.1
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    real, jump = time.time, {"s": 0.0}
    monkeypatch.setattr(runtime.time, "time", lambda: real() + jump["s"])
    await asyncio.sleep(0.25)
    _drain(edge)
    jump["s"] = 120.0                                        # the wall clock ran on while the monotonic one stood still: sleep
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    assert any(k == "wake" for k, _ in events) and edge.connections == 2
    assert [d["delay"] for k, d in events if k == "backoff"] == [0.0]
    await stop(rt, task)


async def test_no_ping_frames_on_the_wire(cfg, paired, edge):
    rt, task = start(cfg, paired, edge, heartbeat_s=0.1)
    await edge.next_hands(lambda b: b.get("method") == "node.heartbeat")
    await edge.next_hands(lambda b: b.get("method") == "node.heartbeat")
    await stop(rt, task)
    assert not [f for f in list(edge.received._queue) if f.get("ch") == "ping"]


async def test_busy_instead_of_unbounded_calls(cfg, monkeypatch, workspace):
    import hermes_node.hnp as hnp
    monkeypatch.setitem(hnp.FAMILY_LIMITS, "terminal", 1)

    async def notify(m, p): pass
    d = Dispatcher(cfg, notify=notify, approval=_approve, coder_env=NO_CODERS)
    first = asyncio.create_task(d.invoke({"call_id": "a", "tool": "terminal", "args": {"command": "sleep 0.4"}, "stream": False}))
    await asyncio.sleep(0.1)
    second = await d.invoke({"call_id": "b", "tool": "terminal", "args": {"command": "echo hi"}, "stream": False})
    assert second["ok"] is False and second["result"]["error"]["code"] == "busy"
    same = await d.invoke({"call_id": "a", "tool": "terminal", "args": {"command": "sleep 0.4"}, "stream": False})   # a repeat joins the run
    assert same is await first and same["ok"]
    assert (await d.invoke({"call_id": "c", "tool": "terminal", "args": {"command": "echo hi"}, "stream": False}))["ok"]


async def test_approval_carries_the_chat_identity(cfg, paired, edge):
    from hermes_node.approval import call_fields
    from hermes_node.local_api import LocalApprovals
    cfg.policy.require_local_approval = True
    seen = []

    async def approve(cmd, cwd, t):
        seen.append(call_fields())
        return True
    rt, task = start(cfg, paired, edge, approval=approve)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await edge.send_rpc({"jsonrpc": "2.0", "id": "a1", "method": "tool.invoke", "params": {
        "call_id": "ca", "tool": "terminal", "session_id": "sess-1", "agent_id": "agent-2", "args": {"command": "true"}}})
    await edge.next_hands(lambda b: b.get("id") == "a1")
    assert seen == [{"session_id": "sess-1", "agent_id": "agent-2", "call_id": "ca"}]
    assert call_fields() == {}                               # only inside the call

    # the computer approval entry (Mac sheet + phone) and the approval.request sent to the instance
    sent = {}

    async def request(method, params, timeout=15.0):
        sent[method] = params
        return {"delivered": 1}
    rt.request = request                                     # type: ignore[method-assign]
    approvals = LocalApprovals()
    approvals.remote = rt
    rt.registered, rt.instance_status = True, "running"
    from hermes_node.approval import CALL_CONTEXT
    tok = CALL_CONTEXT.set({"call_id": "cb", "session_id": "sess-9"})
    try:
        ask = asyncio.ensure_future(approvals.ask("Click Send", "click", 5))
        await _until(lambda: "approval.request" in sent)
    finally:
        CALL_CONTEXT.reset(tok)
    entry = approvals.list()[0]
    assert entry["session_id"] == "sess-9" and entry["call_id"] == "cb" and "agent_id" not in entry
    p = sent["approval.request"]
    assert p["session_id"] == "sess-9" and p["call_id"] == "cb" and "agent_id" not in p and p["request_id"] == entry["request_id"]
    approvals.deny_all()
    assert await ask is False
    await stop(rt, task)


async def test_link_json_follows_the_connection(cfg, paired, edge):
    import json
    from hermes_node import cli
    rt, task, events = start_ev(cfg, paired, edge)
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    await _registered(rt)
    rt.link.flush()
    link = json.loads((cfg.home / "link.json").read_text())
    assert link["state"] == "connected" and link["registered"] is True and link["instance_status"] == "running"
    assert link["last_close_code"] is None and link["next_retry_s"] is None and 0 < link["token_seconds_left"] <= 900
    assert set(link) == {"state", "since", "registered", "instance_status", "last_close_code", "last_error", "next_retry_s", "token_seconds_left"}
    await stop(rt, task)
    link = json.loads((cfg.home / "link.json").read_text())
    assert link["state"] == "stopped" and link["registered"] is False
    # `status --json`: a file that says connected while no node holds the home (it crashed) reads as stopped
    (cfg.home / "link.json").write_text(json.dumps({**link, "state": "connected", "registered": True}))
    seen = cli.link_info(cfg.home, None)
    assert seen["state"] == "stopped" and seen["registered"] is False
    (cfg.home / "revoked.json").write_text("{}")
    assert cli.link_info(cfg.home, None)["state"] == "revoked"


async def test_second_node_on_one_home_exits_without_touching_the_first(cfg, paired, monkeypatch, capsys):
    from hermes_node import cli
    from hermes_node.lockfile import NODE_LOCK, FileLock, node_running
    monkeypatch.setattr(cli, "RUN_LOCK_WAIT_S", 0.2)
    cfg.api_url = "https://control.example"                  # _run builds a real Control (https only); never contacted here
    first = FileLock(cfg.home / NODE_LOCK)                   # the node that already runs on this home
    assert first.try_acquire()
    first.write_info({"pid": 4242})
    (cfg.home / "node.sock").write_text("the first node's socket")
    assert node_running(cfg.home)
    assert await cli._run(cfg) == cli.EXIT_ALREADY_RUNNING == 5
    out = capsys.readouterr().out
    assert "already running" in out and "4242" in out
    assert (cfg.home / "node.sock").read_text() == "the first node's socket"     # not stolen
    first.release()
    assert not node_running(cfg.home)
    assert "exit 5" in cli.build_parser().format_help().replace("\n", " ") or " 5 run:" in cli.build_parser().format_help().replace("\n", " ")


async def test_doctor_reports_each_step(cfg, paired, edge, fake_control, capsys):
    import json
    from hermes_node import cli
    cfg.api_url, cfg.edge_url = "http://127.0.0.1:9", edge.url
    rc = await cli._doctor(cfg, True, transport=fake_control.transport())
    rep = json.loads(capsys.readouterr().out)
    checks = {c["check"]: c for c in rep["checks"]}
    assert {"paired", "api.dns", "api.tls", "edge.dns", "edge.tls", "clock", "token", "websocket", "local_socket"} <= set(checks)
    assert checks["paired"]["ok"] and checks["edge.dns"]["ok"] and checks["edge.tls"]["ok"] and checks["clock"]["ok"]
    assert checks["token"]["ok"] and checks["websocket"]["ok"]
    assert not checks["api.tls"]["ok"] and not checks["local_socket"]["ok"]      # nothing listens there; no node runs
    assert rc == 1 and rep["ok"] is False and rep["link"]["state"] == "stopped" and "lines" in rep["log"]
    assert edge.tokens                                       # the upgrade was really tried, with the bearer token
    (cfg.home / "logs").mkdir()
    (cfg.home / "logs" / "node.log").write_text("\n".join(f"line {i}" for i in range(80)) + "\n")
    await cli._doctor(cfg, False, transport=fake_control.transport())
    out = capsys.readouterr().out
    assert "PASS  websocket:" in out and "FAIL  local_socket:" in out and "line 79" in out and "line 29" not in out and "line 30" in out


async def test_edge_drop_never_cancels_calls_from_the_local_runner():
    """The on-device runner's calls come over the local hands link: an edge redeploy or a Wi-Fi blip must not kill its
    computer-use or long terminal calls (computer.* was cancelled at once, everything else after the grace)."""
    import collections
    from types import SimpleNamespace
    from hermes_node.runtime import NodeRuntime
    rt = NodeRuntime.__new__(NodeRuntime)
    events = []
    rt.on_event = lambda k, d: events.append((k, d))
    rt._done, rt._grace, rt.grace_s, rt.resend_window_s = collections.OrderedDict(), None, 0.05, 5.0
    rt._stop = asyncio.Event()
    forever = lambda: asyncio.create_task(asyncio.sleep(60))
    rt._calls = {"loc-cu": (forever(), "computer.click"), "loc-sh": (forever(), "terminal.run"),
                 "edge-cu": (forever(), "computer.click"), "edge-sh": (forever(), "terminal.run")}
    rt._local_calls = {"loc-cu": SimpleNamespace(closed=False), "loc-sh": SimpleNamespace(closed=False)}
    rt._disconnected(lost=True)
    await asyncio.sleep(0)
    assert rt._calls["edge-cu"][0].cancelled() and not rt._calls["loc-cu"][0].done()
    await rt._grace
    assert rt._calls["edge-sh"][0].cancelled()
    assert not rt._calls["loc-cu"][0].done() and not rt._calls["loc-sh"][0].done()
    assert "edge-sh" in events[-1][1]["calls"] and not {"loc-cu", "loc-sh"} & set(events[-1][1]["calls"])
    for t, _ in rt._calls.values():
        t.cancel()


async def test_reconnect_and_wait_skips_a_long_backoff(cfg, paired, edge):
    """#72: after an outage the runner reaches control while the edge socket waits out a backoff grown during it; it asks the
    runtime to reconnect now instead of releasing as 'offline'."""
    edge.reject_status = 503
    rt, task, events = start_ev(cfg, paired, edge)
    rt.backoff_min_s = rt.backoff_max_s = 600.0             # an outage-sized backoff
    await _until(lambda: any(k == "backoff" for k, _ in events))
    edge.reject_status = None
    t0 = time.monotonic()
    assert await rt.reconnect_and_wait(10.0) is True
    assert time.monotonic() - t0 < 10 and rt.registered
    await stop(rt, task)


async def test_coder_events_are_sent_whole_and_in_order_not_merged_as_text(cfg, paired, edge):
    """Regression (live proof 2026-11-23): tool.stream{stream:"coder.event", event} went through the text-chunk queue, which
    kept only `chunk` (empty): the instance's coder feed got nothing and the member chat stayed empty."""
    from hermes_node.runtime import Outbox
    rt, task = start(cfg, paired, edge, heartbeat_s=3600)
    out = Outbox()
    rt._out = out
    await rt._notify("tool.stream", {"call_id": "c1", "stream": "coder.event", "event": {"type": "message.delta", "text": "a"}})
    await rt._notify("tool.stream", {"call_id": "c1", "stream": "coder.event", "event": {"type": "message.delta", "text": "b"}})
    await rt._notify("tool.stream", {"call_id": "c1", "stream": "stdout", "chunk": "plain"})
    got = [(await out.get())[0]["body"]["params"] for _ in range(3)]
    assert [g.get("event", {}).get("text") for g in got[:2]] == ["a", "b"]
    assert got[2]["chunk"] == "plain"
    await stop(rt, task)
