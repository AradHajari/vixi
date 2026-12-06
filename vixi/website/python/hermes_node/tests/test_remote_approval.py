"""Phone as approval remote for computer.* actions: first answer wins between the Mac sheet and the phone; fail closed."""

import asyncio
from pathlib import Path
from typing import Any

import pytest

from hermes_node.config import Config
from hermes_node.hnp import Dispatcher, summarize_computer
from hermes_node.local_api import LocalApprovals
from hermes_node.runtime import NodeRuntime
from hermes_node.tools.computer import Computer

from conftest import DEVICE_ID, FakePhone
from test_computer import PERMS_OK, FakeDriver, run
from test_runtime import NO_CODERS, start, stop


class FakeRemote:
    def __init__(self, delivered: int = 1, available: bool = True, boom: bool = False):
        self.delivered, self._available, self.boom = delivered, available, boom
        self.announced: list[dict[str, Any]] = []
        self.cancelled: list[tuple[str, str]] = []

    def available(self): return self._available
    async def announce(self, entry):
        self.announced.append(entry)
        if self.boom:
            raise RuntimeError("-32601 method not found")
        return self.delivered
    async def cancel(self, request_id, outcome): self.cancelled.append((request_id, outcome))


async def _pending(a: LocalApprovals):
    for _ in range(100):
        if a.pending:
            return next(iter(a.pending.values()))
        await asyncio.sleep(0.01)
    raise AssertionError("nothing pending")


def test_phone_approves_before_the_mac_sheet():
    async def go():
        a = LocalApprovals(); a.remote = FakeRemote(); a.last_poll = 1e12  # sheet connected
        import time; a.last_poll = time.monotonic()
        t = asyncio.create_task(a.ask("click Send", "computer", 5))
        e = await _pending(a)
        assert a.remote.announced[0]["request_id"] == e["request_id"] and a.remote.announced[0]["summary"] == "click Send"
        assert a.resolve_remote(e["request_id"], True) is True
        assert await t is True
        await asyncio.sleep(0.05)
        assert a.remote.cancelled == []            # the phone won: nothing to dismiss there
        assert a.pending == {}                      # the Mac sheet's next poll no longer lists it
    run(go())


def test_mac_sheet_wins_and_dismisses_the_phone_and_late_phone_answer_is_ignored():
    async def go():
        import time
        a = LocalApprovals(); a.remote = FakeRemote(); a.last_poll = time.monotonic()
        t = asyncio.create_task(a.ask("type hi", "computer", 5))
        e = await _pending(a)
        assert a.resolve(e["id"], False, e["nonce"]) is True
        assert await t is False
        await asyncio.sleep(0.05)
        assert a.remote.cancelled == [(e["request_id"], "local")]
        assert a.resolve_remote(e["request_id"], True) is False   # too late: cannot flip a decided approval
    run(go())


def test_second_answer_cannot_override_the_first():
    async def go():
        import time
        a = LocalApprovals(); a.remote = FakeRemote(); a.last_poll = time.monotonic()
        t = asyncio.create_task(a.ask("click", "computer", 5))
        e = await _pending(a)
        assert a.resolve_remote(e["request_id"], False) is True
        assert a.resolve_remote(e["request_id"], True) is False
        assert a.resolve(e["id"], True, e["nonce"]) is False
        assert await t is False
    run(go())


def test_phone_only_works_without_the_mac_app_open():
    async def go():
        a = LocalApprovals(); a.remote = FakeRemote()       # sheet never polled
        t = asyncio.create_task(a.ask("click", "computer", 5))
        e = await _pending(a)
        a.resolve_remote(e["request_id"], True)
        assert await t is True
    run(go())


@pytest.mark.parametrize("remote", [FakeRemote(delivered=0), FakeRemote(boom=True), FakeRemote(available=False)])
def test_no_phone_reached_and_no_sheet_denies(remote):
    a = LocalApprovals(); a.remote = remote
    assert run(a.ask("click", "computer", 5)) is False


def test_no_phone_reached_but_sheet_open_keeps_waiting_for_the_sheet():
    async def go():
        import time
        a = LocalApprovals(); a.remote = FakeRemote(delivered=0); a.last_poll = time.monotonic()
        t = asyncio.create_task(a.ask("click", "computer", 5))
        e = await _pending(a)
        await asyncio.sleep(0.05)
        assert not t.done()
        a.resolve(e["id"], True, e["nonce"])
        assert await t is True
    run(go())


def test_timeout_denies_and_dismisses_phone():
    async def go():
        a = LocalApprovals(); a.remote = FakeRemote()
        assert await a.ask("click", "computer", 0.05) is False  # type: ignore[arg-type]
        await asyncio.sleep(0.05)
        assert a.remote.cancelled and a.remote.cancelled[0][1] == "timeout"
    run(go())


def test_dispatcher_resolve_stop_status_and_caps(tmp_path: Path):
    async def go():
        a = LocalApprovals(); a.remote = FakeRemote(); phone = FakePhone().wire(a)
        c = Computer(tmp_path, driver=FakeDriver(), approval=a.ask); c.state.apps = ["com.apple.calculator"]
        disp = Dispatcher(Config(home=tmp_path), notify=None, computer=c, approvals=a)  # type: ignore[arg-type]
        await disp.refresh_computer()
        assert {"approval.remote", "control.remote", "computer_use"} <= set(disp.caps())
        assert disp.register_params()["computer"] == {"installed": True, "permissions": PERMS_OK, "apps": 1,
                                                       "approval": True, "stopped": False, "ready": True, "supported": True}
        call = asyncio.create_task(c.invoke("click", {"element_index": 1}))
        e = await _pending(a)
        r = await disp.handle({"jsonrpc": "2.0", "id": 1, "method": "approval.resolve", "params": phone.answer(e)})
        assert r["result"] == {"resolved": True} and (await call) == {"result": {"ok": True}}
        bad = await disp.handle({"jsonrpc": "2.0", "id": 2, "method": "approval.resolve", "params": {"request_id": "x", "allow": "yes"}})
        assert bad["error"]["code"] == -32602
        # remote emergency stop: pending approval denied, control stopped, no way to resume remotely
        call = asyncio.create_task(c.invoke("click", {"element_index": 1}))
        await _pending(a)
        st = await disp.handle({"jsonrpc": "2.0", "id": 3, "method": "node.stop"})
        assert st["result"]["stopped"] is True and st["result"]["computer"]["ready"] is False
        with pytest.raises(Exception):
            await call
        assert "computer_use" not in disp.caps()
        r = await disp.handle({"jsonrpc": "2.0", "id": 4, "method": "node.resume"})
        assert r["error"]["code"] == -32601 and c.state.stopped is True
        # ... and nothing else runs either: the dialog promises Vixi "can't control this computer"
        r = await disp.handle({"jsonrpc": "2.0", "id": 5, "method": "tool.invoke",
                               "params": {"call_id": "after-stop", "tool": "file.read", "args": {"path": "x"}}})
        assert r["result"]["ok"] is False and r["result"]["result"]["error"]["code"] == "stopped"
    run(go())


def test_emergency_stop_cancels_running_terminal_calls(tmp_path: Path):
    async def go():
        a = LocalApprovals()
        c = Computer(tmp_path, driver=FakeDriver(), approval=a.ask)
        disp = Dispatcher(Config(home=tmp_path), notify=None, computer=c, approvals=a)  # type: ignore[arg-type]
        running = asyncio.Event()
        disp.running["long"] = running
        await disp.handle({"jsonrpc": "2.0", "id": 1, "method": "node.stop"})
        assert running.is_set()
    run(go())


async def test_emergency_stop_result_says_it_was_an_emergency_stop(cfg: Config, workspace: Path):
    """#37: a terminal call ended by node.stop came back {cancelled: true} with no reason, so the agent could only guess."""
    a = LocalApprovals()
    disp = Dispatcher(cfg, notify=None, computer=Computer(cfg.home, driver=FakeDriver(), approval=a.ask), approvals=a)  # type: ignore[arg-type]

    async def call(cid: str) -> dict[str, Any]:
        return await disp.handle({"jsonrpc": "2.0", "id": cid, "method": "tool.invoke", "params": {
            "call_id": cid, "tool": "terminal", "cwd": str(workspace), "stream": False, "args": {"command": "sleep 30"}}})

    async def started(cid: str) -> None:
        for _ in range(200):
            if cid in disp.running:
                return
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.2)

    t = asyncio.create_task(call("user"))
    await started("user")
    await asyncio.sleep(0.2)
    await disp.handle({"jsonrpc": "2.0", "id": 1, "method": "tool.cancel", "params": {"call_id": "user"}})
    r = (await asyncio.wait_for(t, 20))["result"]["result"]
    assert r["cancelled"] is True and r.get("stopped_by") == "cancel"

    t = asyncio.create_task(call("em"))
    await started("em")
    await asyncio.sleep(0.2)
    await disp.handle({"jsonrpc": "2.0", "id": 2, "method": "node.stop"})
    r = (await asyncio.wait_for(t, 20))["result"]["result"]
    assert r["cancelled"] is True and r["stopped_by"] == "emergency_stop"
    assert not disp.stop_reason


def test_without_approvals_wired_the_remote_methods_do_not_exist(tmp_path: Path):
    disp = Dispatcher(Config(home=tmp_path), notify=None)  # type: ignore[arg-type]
    for m in ("node.stop", "approval.resolve"):
        r = run(disp.handle({"jsonrpc": "2.0", "id": 1, "method": m, "params": {"request_id": "x", "allow": True}}))
        assert r["error"]["code"] in (-32601, -32602)
    assert "approval.remote" not in disp.caps()


def test_summarize_computer_has_no_activity_or_app_ids():
    s = summarize_computer({"installed": True, "permissions": PERMS_OK, "apps": ["com.secret.app"], "approval": True,
                            "stopped": False, "ready": True, "session": True, "expires_in": 9})
    assert s["apps"] == 1 and "com.secret.app" not in str(s) and "session" not in s


# ---------------------------------------------------------------- over the wire (fake edge standing in for edge + instance)
async def test_announce_and_resolve_over_hands(cfg, paired, edge, home):
    a = LocalApprovals()
    phone = FakePhone().wire(a)
    c = Computer(home, driver=FakeDriver(), approval=a.ask); c.state.apps = ["com.apple.calculator"]
    d = Dispatcher(cfg, notify=None, coder_env=NO_CODERS, computer=c, approvals=a)  # type: ignore[arg-type]
    rt = NodeRuntime(edge.url, paired, d)
    a.remote = rt
    task = asyncio.create_task(rt.run_forever())
    reg = await edge.next_hands(lambda b: b.get("method") == "node.register")
    assert {"approval.remote", "control.remote"} <= set(reg["params"]["caps"]) and reg["params"]["computer"]["ready"] is True
    for _ in range(100):
        if rt.available():
            break
        await asyncio.sleep(0.02)
    call = asyncio.create_task(c.invoke("click", {"element_index": 1}))
    req = await edge.next_hands(lambda b: b.get("method") == "approval.request")
    p = req["params"]
    assert p["kind"] == "computer" and "click" in p["summary"] and p["node_id"] == cfg.node_id and p["expires_at"] > 0
    await edge.send_rpc({"jsonrpc": "2.0", "id": req["id"], "result": {"delivered": 1}})
    assert p["device_id"] == DEVICE_ID and isinstance(p["nonce"], str) and len(p["nonce"]) >= 16
    signed = phone.answer({"request_id": p["request_id"], "phone_nonce": p["nonce"]})
    await edge.send_rpc({"jsonrpc": "2.0", "id": "i1", "method": "approval.resolve", "params": signed})
    ack = await edge.next_hands(lambda b: b.get("id") == "i1")
    assert ack["result"] == {"resolved": True}
    assert (await call) == {"result": {"ok": True}}
    await stop(rt, task)


async def test_old_instance_without_the_method_falls_back_to_deny(cfg, paired, edge, home):
    a = LocalApprovals()
    c = Computer(home, driver=FakeDriver(), approval=a.ask); c.state.apps = ["com.apple.calculator"]
    d = Dispatcher(cfg, notify=None, coder_env=NO_CODERS, computer=c, approvals=a)  # type: ignore[arg-type]
    rt = NodeRuntime(edge.url, paired, d)
    a.remote = rt
    task = asyncio.create_task(rt.run_forever())
    await edge.next_hands(lambda b: b.get("method") == "node.register")
    for _ in range(100):
        if rt.available():
            break
        await asyncio.sleep(0.02)
    call = asyncio.create_task(c.invoke("click", {"element_index": 1}))
    req = await edge.next_hands(lambda b: b.get("method") == "approval.request")
    await edge.send_rpc({"jsonrpc": "2.0", "id": req["id"], "error": {"code": -32601, "message": "method not found"}})
    with pytest.raises(Exception) as ei:
        await asyncio.wait_for(call, 5)
    assert "not approved" in str(ei.value) or getattr(ei.value, "code", "") == "denied_locally"
    cancel = await edge.next_hands(lambda b: b.get("method") == "approval.cancel")
    assert cancel["params"]["request_id"] == req["params"]["request_id"]
    await stop(rt, task)


def test_local_status_reports_whether_the_phone_is_asked(tmp_path: Path):
    from hermes_node.local_api import LocalApi

    async def go():
        a = LocalApprovals()
        c = Computer(tmp_path, driver=FakeDriver(), approval=a.ask)
        api = LocalApi(tmp_path, c, a)
        assert (await api.handle({"op": "status"}))["remote_approvals"] is False
        a.remote = FakeRemote()
        assert (await api.handle({"op": "status"}))["remote_approvals"] is True
    run(go())


def test_summarize_computer_reports_whether_this_os_can_ever_do_screen_control():
    base = {"installed": False, "permissions": {}, "apps": [], "approval": True, "stopped": False, "ready": False}
    assert summarize_computer({**base, "supported": False})["supported"] is False
    assert summarize_computer({**base, "supported": True})["supported"] is True
    assert summarize_computer(base)["supported"] is True        # a status from before the flag existed


async def test_a_linux_node_is_unsupported_has_no_computer_use_cap_and_ignores_attention(cfg, home, monkeypatch):
    import sys
    monkeypatch.setattr(sys, "platform", "linux")
    c = Computer(home, driver=None)
    d = Dispatcher(cfg, notify=None, coder_env=NO_CODERS, computer=c)  # type: ignore[arg-type]
    await d.refresh_computer()
    assert c.supported() is False and (await c.status())["supported"] is False
    p = d.register_params()
    assert "computer_use" not in p["caps"] and p["computer"]["supported"] is False
    r = await d.handle({"jsonrpc": "2.0", "id": 1, "method": "node.attention", "params": {}})
    assert r["result"]["ok"] is True and r["result"]["opens"] is False and not c.state.attention_at
