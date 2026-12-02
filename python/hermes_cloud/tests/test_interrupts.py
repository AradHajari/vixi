"""The user's interrupt stops side effects (owner incident 2026-11-22): the plugin guard, the turn-end events other modules
subscribe to (payments), the next-turn note, and Send now's route (no background turn, halt before the yield, hook fired)."""
from __future__ import annotations

import asyncio
import importlib.util
import json
import sys
import threading
import types
from pathlib import Path

import pytest

from hermes_cloud.hermes_plugin import interrupts

PATCHES = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "patches"


def _tools_interrupt(monkeypatch, value):
    mod = types.ModuleType("tools.interrupt")
    mod.is_interrupted = lambda: value
    monkeypatch.setitem(sys.modules, "tools", types.ModuleType("tools"))
    monkeypatch.setitem(sys.modules, "tools.interrupt", mod)


def test_no_tool_call_starts_once_the_turn_is_interrupted(monkeypatch):
    _tools_interrupt(monkeypatch, True)
    for tool in ("user_browser_click", "request_payment", "terminal", "computer_use", "send_message"):
        out = interrupts.pre_tool_call(tool_name=tool, args={})
        assert out["action"] == "block" and out["message"] == interrupts.BLOCKED
    assert "still running" not in interrupts.BLOCKED and "background" not in interrupts.BLOCKED
    _tools_interrupt(monkeypatch, False)
    assert interrupts.pre_tool_call(tool_name="terminal", args={}) is None


def test_the_guard_never_breaks_a_tool_call_when_upstream_is_missing(monkeypatch):
    monkeypatch.setitem(sys.modules, "tools.interrupt", None)   # import fails
    assert interrupts.pre_tool_call(tool_name="terminal") is None


def test_turn_events_reach_subscribers_with_the_reason():
    got: list[interrupts.TurnEvent] = []
    off = interrupts.subscribe(got.append)
    interrupts.subscribe(lambda ev: 1 / 0)               # a broken subscriber breaks nobody
    try:
        interrupts.on_agent_loop_stopped(session_key="s1", session_id="s1", run_id="run_1", reason="send_now", platform="api")
        interrupts.on_turn_end(session_id="s1", turn_id="t1", completed=False, failed=False, interrupted=True)
        interrupts.on_turn_end(session_id="s1", turn_id="t2", completed=True, failed=False, interrupted=False)
        interrupts.on_turn_end(session_id="s1", turn_id="t3", completed=False, failed=True, interrupted=False)
    finally:
        off()
        interrupts._subscribers.clear()
    assert [(e.kind, e.reason, e.stopped) for e in got] == [
        ("stop_requested", "send_now", True), ("turn_ended", "interrupted", True),
        ("turn_ended", "completed", False), ("turn_ended", "failed", True)]
    assert got[0].run_id == "run_1" and got[1].session_id == "s1" and got[1].turn_id == "t1"


def test_register_adds_the_guard_and_both_turn_hooks():
    seen: list[str] = []
    ctx = types.SimpleNamespace(register_hook=lambda name, fn, *a, **k: seen.append(name))
    interrupts.register(ctx)
    assert seen == ["pre_tool_call", "on_session_end", "agent_loop_stopped"]


def _hist(*rows):
    return [dict(zip(("role", "content"), r)) if isinstance(r, tuple) else r for r in rows]


CANCELLED = "[Tool execution skipped — user_browser_click was not started. New message]"


def test_the_note_follows_a_cut_off_turn_only():
    cut = _hist(("user", "rent it"), ("assistant", ""), ("tool", '{"ok": true}'), ("tool", CANCELLED), ("user", "what is going on"))
    assert interrupts.cut_off(cut)
    assert interrupts.pre_llm_call(conversation_history=cut) == {"context": interrupts.NOTE}
    send_now = _hist(("user", "rent it"), ("assistant", ""), ("tool", "[Tool call not started: the user pressed Send now, so this turn is being ended.]"), ("user", "hi"))
    assert interrupts.cut_off(send_now)
    clean = _hist(("user", "rent it"), ("assistant", ""), ("tool", '{"ok": true}'), ("assistant", "done"), ("user", "thanks"))
    assert not interrupts.cut_off(clean) and interrupts.pre_llm_call(conversation_history=clean) is None
    # a steer hold is not an interruption: the model read the steer and went on
    held = _hist(("user", "rent it"), ("assistant", ""), ("tool", "[Tool call not started: the user sent you a message while you were working.]"),
                 {"role": "user", "content": "[OUT-OF-BAND USER MESSAGE ...]", "display_kind": "steer"}, ("assistant", "ok"), ("user", "next"))
    assert not interrupts.cut_off(held)
    # an interruption two turns ago is not "the previous turn"
    old = _hist(("user", "a"), ("tool", CANCELLED), ("user", "b"), ("assistant", "c"), ("user", "d"))
    assert not interrupts.cut_off(old)
    assert not interrupts.cut_off(None) and not interrupts.cut_off([])


def test_the_note_rides_the_plugins_one_pre_llm_call():
    from hermes_cloud import hermes_plugin as hp
    cut = _hist(("user", "rent it"), ("assistant", ""), ("tool", CANCELLED), ("user", "what is going on"))
    out = hp._pre_llm_call(session_id="s", turn_id="t", user_message="what is going on", conversation_history=cut)
    assert out and interrupts.NOTE in out["context"]
    assert "interrupted" not in (hp._pre_llm_call(session_id="s", turn_id="t", user_message="x",
                                                  conversation_history=_hist(("user", "x"))) or {"context": ""})["context"]


# ---------------------------------------------------------------- Send now's route and the retired detach
def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_the_detach_is_off_unless_asked_for(monkeypatch):
    vd = _load("vixi_detach_off", PATCHES / "vixi_detach.py")
    monkeypatch.delenv("VIXI_SEND_NOW_DETACH", raising=False)
    assert vd.enabled() is False
    monkeypatch.setenv("VIXI_SEND_NOW_DETACH", "0")
    assert vd.enabled() is False
    # with it off, run_conversation is the plain direct call: nothing is ever wrapped, so nothing can be moved
    class A:
        def run_conversation(self, message, **kw):
            return ("ran", message, kw)
    assert vd.run_conversation(A(), "hi", {"x": 1}) == ("ran", "hi", {"x": 1})
    assert vd.request(A(), "run_1") is None


@pytest.fixture()
def route(monkeypatch):
    """vixi_interrupt with a stubbed aiohttp and gateway (the real ones need the pinned upstream tree)."""
    web = types.SimpleNamespace(Request=object, Response=object,
                                json_response=lambda body, status=200: types.SimpleNamespace(status=status, body=json.dumps(body).encode()))
    aio = types.ModuleType("aiohttp")
    aio.web = web
    monkeypatch.setitem(sys.modules, "aiohttp", aio)
    state = {"halted": [], "stops": [], "hooks": [], "agent": None}

    agent = types.SimpleNamespace(session_id="chat1")
    state["agent"] = agent

    def halt(a, on=True):
        state["halted"].append(on)
        a._vixi_halt_calls = on
    vixi_steer = types.ModuleType("agent.vixi_steer")
    vixi_steer.halt = halt
    monkeypatch.setitem(sys.modules, "agent", types.ModuleType("agent"))
    monkeypatch.setitem(sys.modules, "agent.vixi_steer", vixi_steer)
    sys.modules["agent"].vixi_steer = vixi_steer

    runs = types.ModuleType("gateway.platforms.api_server_runs")
    runs._load_owned_run = lambda adapter, request, **kw: ("run_1", {"status": "running"}, None, None, None)
    authority_runs = types.ModuleType("gateway.platforms.api_server_authority_runs")
    authority = types.SimpleNamespace(adopted={"chat1": (3, agent)})
    authority_runs.run_admission = lambda adapter, rid: (authority, {"status": "started", "target_session_id": "chat1", "generation": 3})

    async def stop_run(adapter, rid):
        state["stops"].append((rid, getattr(agent, "_vixi_halt_calls", None)))   # the halt is still on while the stop lands
        return {"status": "stopping"}
    authority_runs.stop_run = stop_run
    authority_runs.store_error_response = lambda *a, **k: None
    api_server = types.ModuleType("gateway.platforms.api_server")
    api_server._openai_error = lambda *a, **k: {}
    perr = types.ModuleType("persistence.core.errors")
    perr.AuthorityRefusal = RuntimeError
    plugins = types.ModuleType("hermes_cli.plugins")
    fired = threading.Event()

    def invoke_hook(name, **kw):
        state["hooks"].append((name, kw))
        fired.set()
    plugins.invoke_hook = invoke_hook
    for name, mod in (("gateway", types.ModuleType("gateway")), ("gateway.platforms", types.ModuleType("gateway.platforms")),
                      ("gateway.platforms.api_server_runs", runs), ("gateway.platforms.api_server", api_server),
                      ("gateway.platforms.api_server_authority_runs", authority_runs), ("persistence", types.ModuleType("persistence")), ("persistence.core", types.ModuleType("persistence.core")),
                      ("persistence.core.errors", perr),
                      ("hermes_cli", types.ModuleType("hermes_cli")), ("hermes_cli.plugins", plugins)):
        monkeypatch.setitem(sys.modules, name, mod)
    sys.modules["gateway.platforms"].api_server_runs = runs
    vi = _load("vixi_interrupt_t", PATCHES / "vixi_interrupt.py")
    adapter = types.SimpleNamespace(gateway_runner=types.SimpleNamespace(session_authority=object()))
    return types.SimpleNamespace(vi=vi, adapter=adapter, state=state, fired=fired, agent=agent)


def test_send_now_ends_the_turn_halts_new_calls_and_tells_the_plugins(route):
    req = types.SimpleNamespace(match_info={"run_id": "run_1"}, headers={})
    r = asyncio.run(route.vi.handle_interrupt(route.adapter, req))
    body = json.loads(r.body)
    assert r.status == 200 and body["status"] == "interrupting" and "background_turn" not in body
    assert route.state["halted"] == [True, False]                       # halted first, released once the stop is in
    assert route.state["stops"] == [("run_1", True)]                    # the stop landed while the halt was on
    assert route.fired.wait(2)
    name, kw = route.state["hooks"][0]
    assert name == "agent_loop_stopped" and kw["session_id"] == "chat1" and kw["reason"] == "send_now" and kw["run_id"] == "run_1"
    assert not hasattr(route.vi, "_detach") and not hasattr(route.vi, "_wait_detached")   # no background turn exists any more
