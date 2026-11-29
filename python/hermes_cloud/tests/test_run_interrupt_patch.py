"""Patch p16 (``POST /v1/runs/{id}/interrupt``, Vixi "Send now") and the answer-timer marker in p04's vixi_events.

The p16 tests need the pinned, patched upstream tree on ``sys.path`` (``gateway.platforms.api_server`` importable), e.g.
``PYTHONPATH=<up23p> <up23p>/.venv/bin/python -m pytest tests/test_run_interrupt_patch.py``; skipped otherwise. They run
the real ``api_server_runs._load_owned_run`` / ``_handle_stop_run`` against a stub adapter, and show the reason the route
exists: upstream's Stop reaps the turn's background processes, the interrupt does not."""
from __future__ import annotations

import asyncio
import importlib.util
import json
import shutil
import sys
from pathlib import Path

import pytest

PATCHES = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "patches"


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_via_marker_for_auto_and_timer(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    vixi = _load("vixi_events_via", PATCHES / "vixi_events.py")
    assert vixi._via({"X-Vixi-Via": "auto"}) == {"via": "auto"}
    assert vixi._via({"X-Vixi-Via": "timer", "X-Vixi-After": "20"}) == {"via": "timer", "after_s": 20}
    assert vixi._via({"X-Vixi-Via": "timer", "X-Vixi-After": "x"}) == {"via": "timer", "after_s": 0}
    assert vixi._via({}) == {}


try:
    import gateway.platforms.api_server as _api  # noqa: F401  (the pinned upstream tree)
    from gateway.platforms import api_server_runs as _runs
    HAVE_UPSTREAM = True
except Exception:  # noqa: BLE001
    HAVE_UPSTREAM = False
needs_upstream = pytest.mark.skipif(not HAVE_UPSTREAM, reason="needs the pinned upstream tree on PYTHONPATH")


@needs_upstream
def test_p16_applies_once_and_compiles(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(PATCHES))
    root = tmp_path / "tree"
    (root / "gateway/platforms").mkdir(parents=True)
    shutil.copy(Path(_api.__file__), root / "gateway/platforms/api_server.py")
    p16 = _load("p16_run_interrupt", PATCHES / "p16_run_interrupt.py")
    p16.apply(root)
    p16.verify(root)
    p16.apply(root)   # a re-run is a no-op
    text = (root / "gateway/platforms/api_server.py").read_text()
    assert text.count("routes.extend(_vixi_interrupt.routes(self))") == 1
    compile(text, "api_server.py", "exec")


class _Agent:
    def __init__(self):
        self.interrupts = 0

    def interrupt(self, message=None, **_kw):
        self.interrupts += 1
        return True


class _Adapter:
    def __init__(self, agent, status="running"):
        self._active_run_agents = {"run_1": agent} if agent else {}
        self._active_run_tasks = {}
        self._status = {"run_id": "run_1", "status": status} if status else None
        self._stopping_run_ids = set()
        self.gateway_runner = type("R", (), {"session_authority": None})()

    def _check_run_auth(self, request, *, permission):
        return None

    def _check_auth(self, request):
        return None

    def _request_owns_run(self, request, run_id):
        return run_id == "run_1"

    def _durable_run_status(self, request, run_id):
        return self._status

    def _set_run_status(self, run_id, status, **kw):
        self._status = {"run_id": run_id, "status": status}
        return self._status


class _Req:
    def __init__(self, run_id="run_1"):
        self.match_info = {"run_id": run_id}
        self.headers = {}


@needs_upstream
def test_interrupt_ends_the_turn_and_never_reaps(monkeypatch):
    vi = _load("vixi_interrupt_under_test", PATCHES / "vixi_interrupt.py")
    reaped: list[str] = []
    monkeypatch.setattr(_api, "_reap_disconnected_agent_processes", lambda agent, source="": reaped.append(source))
    agent = _Agent()
    r = asyncio.run(vi.handle_interrupt(_Adapter(agent), _Req()))
    assert r.status == 200 and json.loads(r.body)["status"] == "interrupting"
    assert agent.interrupts == 1 and reaped == []
    # Not running here (over, or not started): 409 run_not_active; someone else's run: upstream's 404.
    r = asyncio.run(vi.handle_interrupt(_Adapter(None, status=None), _Req()))
    assert r.status == 404
    r = asyncio.run(vi.handle_interrupt(_Adapter(_Agent(), status="completed"), _Req()))
    assert r.status == 409 and json.loads(r.body)["error"]["code"] == "run_not_active"
    r = asyncio.run(vi.handle_interrupt(_Adapter(_Agent()), _Req("run_other")))
    assert r.status == 404


@needs_upstream
def test_upstream_stop_reaps_background_processes(monkeypatch):
    """Why Send now does not use Stop: upstream's ``/stop`` reaps what the turn started in the background."""
    reaped: list[str] = []
    monkeypatch.setattr(_api, "_reap_disconnected_agent_processes", lambda agent, source="": reaped.append(source))
    monkeypatch.setattr(_api, "request_hard_interrupt", lambda agent, reason, **kw: None)
    r = asyncio.run(_runs._handle_stop_run(_Adapter(_Agent()), _Req(), _api_server=_api))
    assert r.status == 200 and reaped == ["api_server_run_stop"]


@needs_upstream
def test_send_now_on_a_finished_authority_run_is_409(monkeypatch):
    """QA-099: a Stopped run (admission terminal, outcome cancelled) answered 200 ``interrupting`` because stop_run
    returns the outcome ``cancelled``; it is 409 run_not_active so the app sends the queued message as a normal turn."""
    vi = _load("vixi_interrupt_under_test", PATCHES / "vixi_interrupt.py")
    from gateway.platforms import api_server_authority_runs as auth

    stopped: list[str] = []

    async def stop_run(adapter, run_id):
        stopped.append(run_id)
        return {"run_id": run_id, "status": "cancelled"}
    adapter = _Adapter(None, status="cancelled")
    adapter.gateway_runner = type("R", (), {"session_authority": object()})()
    monkeypatch.setattr(auth, "run_admission", lambda a, rid: (object(), {"status": "terminal", "outcome": "cancelled"}))
    monkeypatch.setattr(auth, "stop_run", stop_run)
    r = asyncio.run(vi.handle_interrupt(adapter, _Req()))
    assert r.status == 409 and json.loads(r.body)["error"]["code"] == "run_not_active" and stopped == []
