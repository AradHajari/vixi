"""Owner incident 2026-11-23: a message sent while a long terminal command ran never got through.

    python -m pytest images/hermes-user/patches/test_steer_yield.py

* a steer asks every running tool worker to yield (the command goes to the background list, the message is read within ~2 s);
  an unclaimed request is withdrawn after STEER_YIELD_S so a later command never yields by surprise;
* Send now no longer yields a command (it is killed by the hard interrupt): ``handle_interrupt`` reports backgrounded 0;
* p58 patches ``AIAgent.steer`` to call the yield.
"""
from __future__ import annotations

import importlib.util
import sys
import threading
import time
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))


def _fake_interrupt(monkeypatch):
    pending: set[int] = set()
    mod = types.ModuleType("tools.context")  # upstream's yield registry (tools.interrupt before v0.23.6)
    mod._lock, mod._yield_threads = threading.Lock(), pending
    mod.request_yield = pending.add
    mod.consume_yield = lambda t: (t in pending) and (pending.discard(t) or True)
    monkeypatch.setitem(sys.modules, "tools", types.ModuleType("tools"))
    monkeypatch.setitem(sys.modules, "tools.context", mod)
    return pending


def _steer_mod():
    spec = importlib.util.spec_from_file_location("vixi_steer_t", HERE / "vixi_steer.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def _agent(tids):
    return types.SimpleNamespace(_tool_worker_threads={t: object() for t in tids}, _tool_worker_threads_lock=threading.Lock())


def test_steer_requests_a_yield_of_every_running_step_and_withdraws_it(monkeypatch):
    pending = _fake_interrupt(monkeypatch)
    m = _steer_mod()
    monkeypatch.setattr(m, "STEER_YIELD_S", 0.2)
    m.yield_for_steer(_agent([11, 12]))
    assert pending == {11, 12}
    deadline = time.time() + 2
    while pending and time.time() < deadline:
        time.sleep(0.02)
    assert pending == set(), "an unclaimed yield request must be withdrawn"


def test_steer_with_no_running_step_requests_nothing(monkeypatch):
    pending = _fake_interrupt(monkeypatch)
    _steer_mod().yield_for_steer(_agent([]))
    _steer_mod().yield_for_steer(None)
    assert pending == set()


def test_steer_patch_hooks_the_agent_steer():
    import p58_steer_hold as p
    assert "yield_for_steer(self)" in p.STEER_NEW
    text = ("        self._turn_user_intervened = True\n        return True\n\n    def redirect(self, text: str) -> bool:\n")
    assert p.STEER_OLD in text and text.replace(p.STEER_OLD, p.STEER_NEW).count("yield_for_steer") == 1


def test_send_now_route_yields_a_running_command_never_kills_it():
    """Owner 2026-11-25: the 2026-11-23 kill rule is reverted; the route hands running commands to the background first."""
    src = (HERE / "vixi_interrupt.py").read_text(encoding="utf-8")
    assert "moved = await asyncio.to_thread(yield_running_steps, agent)" in src
    assert "moved = yield_running_steps(agent)" in src
    assert "moved = 0" not in src


def test_a_long_foreground_command_survives_send_now(monkeypatch):
    """Real subprocess, the wait loop's contract (terminal_backends/environment.py): the interrupt flag is checked BEFORE the yield
    request, so the route must yield first. After yield_running_steps the `sleep` is alive and handed over, not killed."""
    import subprocess
    import vixi_interrupt as vi
    pending = _fake_interrupt(monkeypatch)
    proc = subprocess.Popen(["sleep", "30"], start_new_session=True)
    out: dict = {}
    tracker: dict = {}
    lock = threading.Lock()

    def worker():
        tid = threading.get_ident()
        with lock:
            tracker[tid] = object()
        try:
            while proc.poll() is None:
                if tid in pending:       # consume_yield
                    pending.discard(tid)
                    out["handed"] = proc.pid
                    time.sleep(0.3)   # the tool call is still returning its "yielded_to_background" result
                    return
                time.sleep(0.01)
        finally:
            with lock:
                tracker.pop(tid, None)
    t = threading.Thread(target=worker)
    t.start()
    time.sleep(0.1)
    agent = types.SimpleNamespace(_tool_worker_threads=tracker, _tool_worker_threads_lock=lock)
    try:
        assert vi.yield_running_steps(agent, take_s=2, settle_s=2) == 1
        t.join(2)
        assert out.get("handed") == proc.pid
        assert proc.poll() is None, "the person's long command must still be running"
    finally:
        proc.kill()
        proc.wait()


def test_a_steer_is_delivered_with_upstream_redirect_first():
    m = _steer_mod()
    calls = []
    ag = types.SimpleNamespace(redirect=lambda t: calls.append(("redirect", t)) or True, steer=lambda t: calls.append(("steer", t)) or True)
    assert m.deliver(ag, "hi") is True and calls == [("redirect", "hi")]


def test_a_steer_falls_back_to_the_buffered_steer_when_redirect_declines_or_is_missing():
    m = _steer_mod()
    calls = []
    steer = lambda t: calls.append(("steer", t)) or True  # noqa: E731
    assert m.deliver(types.SimpleNamespace(redirect=lambda t: False, steer=steer), "a") is True
    assert m.deliver(types.SimpleNamespace(steer=steer), "b") is True

    def boom(t):
        raise RuntimeError("x")
    assert m.deliver(types.SimpleNamespace(redirect=boom, steer=steer), "c") is True
    assert calls == [("steer", "a"), ("steer", "b"), ("steer", "c")]


def test_the_steer_route_patch_calls_deliver_and_never_interrupts():
    import p61_late_steer as p
    assert "_vixi_steer_note.deliver(agent, steer_text)" in p.STEER_NEW
    assert "interrupt" not in p.STEER_NEW.replace("_vixi_steer_note", "")
