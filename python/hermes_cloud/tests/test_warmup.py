"""Wake latency (docs/qa/2026-10-29/fixes/wake-cold-start-latency.md): the sidecar's readiness gate, turn timing, the
``/turn-mark`` socket route, and the gateway plugin's bounded warm-up."""
from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
import time

import httpx
import pytest

from hermes_cloud.config import Settings
from hermes_cloud.hermes_plugin import timing as plugin_timing
from hermes_cloud.hermes_plugin import warmup as plugin_warmup
from hermes_cloud.warmup import MARKER, BootWarmup, TurnTimers, turn_session

DEAD_PID = 2 ** 22 + 12345  # above pid_max on Linux and macOS


class FakeGateway:
    def __init__(self, health_after: int = 0) -> None:
        self.calls: list[str] = []
        self.health_after = health_after

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path + (f"?{request.url.query.decode()}" if request.url.query else "")
        self.calls.append(path)
        if request.url.path == "/health":
            if sum(1 for c in self.calls if c == "/health") <= self.health_after:
                return httpx.Response(503)
            return httpx.Response(200, json={"status": "ok"})
        if request.url.path == "/api/sessions":
            assert request.headers["authorization"] == "Bearer k"
            return httpx.Response(200, json={"sessions": []})
        return httpx.Response(404)


def make(tmp_path, gw: FakeGateway, **kw) -> tuple[BootWarmup, list[int]]:
    done: list[int] = []
    http = httpx.AsyncClient(transport=httpx.MockTransport(gw.handler))
    w = BootWarmup(http=http, api_base="http://gw", api_key_fn=lambda: "k", run_dir=tmp_path, poll_s=0.01,
                   marker_poll_s=0.01, on_done=lambda: done.append(1), **kw)
    return w, done


def write_marker(tmp_path, pid: int, **extra) -> None:
    (tmp_path / MARKER).write_text(json.dumps({"pid": pid, "ms": 1200, "steps": {"imports": 900, "tools": 250}, **extra}))


async def test_waits_for_health_then_marker_then_session_db(tmp_path, caplog):
    gw = FakeGateway(health_after=2)
    w, done = make(tmp_path, gw)
    caplog.set_level(logging.INFO, "hermes_cloud.warmup")

    async def later():
        await asyncio.sleep(0.1)
        assert not any(c.startswith("/api/sessions") for c in gw.calls)  # nothing primed before the marker
        write_marker(tmp_path, os.getpid())

    await asyncio.gather(w.wait_ready(), later())
    assert gw.calls[:3] == ["/health", "/health", "/health"]
    assert gw.calls[-1] == "/api/sessions?limit=1"
    b = w.boot()
    assert b["healthMs"] <= b["gatewayWarmMs"] <= b["sessionDbMs"] <= b["readyMs"]
    assert b["steps"] == {"imports": 900, "tools": 250} and b["partial"] is False
    assert done == [1]
    assert any(r.getMessage().startswith("boot timing: ") for r in caplog.records)


async def test_missing_marker_returns_after_budget(tmp_path, caplog):
    gw = FakeGateway()
    w, done = make(tmp_path, gw, budget_s=0.3)
    caplog.set_level(logging.INFO, "hermes_cloud.warmup")
    t = time.monotonic()
    await asyncio.wait_for(w.wait_ready(), 2)
    assert 0.25 <= time.monotonic() - t < 1.0
    assert "connecting anyway" in caplog.text
    b = w.boot()
    assert b["partial"] is True and b["gatewayWarmMs"] is None and b["sessionDbMs"] is None
    assert not any(c.startswith("/api/sessions") for c in gw.calls)
    assert done == [1]


async def test_reconnect_returns_right_after_health(tmp_path):
    gw = FakeGateway()
    w, _ = make(tmp_path, gw, budget_s=0.3)
    write_marker(tmp_path, os.getpid())
    await w.wait_ready()
    (tmp_path / MARKER).unlink()  # even with the marker gone, a reconnect does not wait for it
    gw.calls.clear()
    t = time.monotonic()
    await w.wait_ready()
    assert time.monotonic() - t < 0.2
    assert gw.calls == ["/health"]


async def test_stale_marker_of_a_dead_gateway_is_ignored(tmp_path):
    gw = FakeGateway()
    w, _ = make(tmp_path, gw, budget_s=0.3)
    write_marker(tmp_path, DEAD_PID)
    await w.wait_ready()
    assert w.boot()["gatewayWarmMs"] is None and w.boot()["partial"] is True


async def test_old_gateway_plugin_without_warmup_is_not_waited_for(tmp_path):
    plugin_yaml = tmp_path / "plugin.yaml"
    plugin_yaml.write_text('name: hermes-cloud\nversion: "0.1.0"\n')
    w, _ = make(tmp_path, FakeGateway(), budget_s=5, old_plugin_grace_s=0.1)
    w.plugin_yaml = plugin_yaml
    t = time.monotonic()
    await w.wait_ready()
    assert time.monotonic() - t < 1.0


def test_shipped_plugin_declares_the_warmup():
    from pathlib import Path

    from hermes_cloud.warmup import plugin_has_warmup
    assert plugin_has_warmup(Path(plugin_warmup.__file__).with_name("plugin.yaml"))


# ------------------------------------------------------------------------------------------------ turn timing
class Clock:
    def __init__(self) -> None:
        self.t = 100.0

    def __call__(self) -> float:
        return self.t


def test_turn_timer_counts_deltas_across_chunk_splits_and_cold_once(caplog):
    clock, wall = Clock(), Clock()
    timers = TurnTimers(clock=clock, wall=wall)
    caplog.set_level(logging.INFO, "hermes_cloud.warmup")
    t = timers.start("/api/sessions/s%201/chat/stream")
    assert t.session == "s 1" and t.cold
    clock.t += 0.05
    t.headers(200)
    clock.t += 0.2
    t.feed(b"event: run.started\ndata: {}\n\nevent: assistant.del")
    assert t.deltas == 0
    clock.t += 0.1
    t.feed(b"ta\ndata: {\"delta\":\"event: assistant.delta\"}\n\nevent: assistant.delta\r\ndata: {}\n\n")
    t.feed(b"event: assistant.delta\n")
    t.feed(b"data: " + b"x" * 40 + b"event: assistant.delta")  # not a line of its own
    t.feed(b"\nevent: run.completed\ndata: {}\n\n")
    clock.t += 0.5
    out = t.finish()
    assert out["deltas"] == 3
    assert out["headersMs"] == 50 and out["firstDeltaMs"] == 350 and out["totalMs"] == 850
    assert out["cold"] is True and out["llmCallMs"] is None
    assert t.finish() is None  # logged once
    assert sum(r.getMessage().startswith("turn timing: ") for r in caplog.records) == 1
    assert timers.start("/api/sessions/s2/chat/stream").cold is False


async def test_turn_timer_wraps_a_stream():
    timers = TurnTimers()
    t = timers.start("/api/sessions/s1/chat/stream")

    async def src():
        for c in (b"event: assistant.", b"delta\ndata: {}\n\n", b"event: assistant.delta\ndata: {}\n\n"):
            yield c

    got = [c async for c in t.wrap(src())]
    assert b"".join(got).count(b"assistant.delta") == 2 and t.deltas == 2


def test_turn_mark_sets_llm_call_for_open_timer_only():
    clock, wall = Clock(), Clock()
    wall.t = 5000.0
    timers = TurnTimers(clock=clock, wall=wall)
    t = timers.start("/api/sessions/abc/chat/stream")
    assert timers.mark("abc", 5000.4)
    assert timers.mark("abc", 5009.0)  # a later model call of the same turn: the first one stays
    assert t.summary()["llmCallMs"] == 400
    assert not timers.mark("unknown", 5000.1)
    assert not timers.mark(None, 5000.1)
    t.finish()
    assert not timers.mark("abc", 5001.0)  # closed


def test_turn_session_for_runs_body():
    assert turn_session("/v1/runs", b'{"session_id":"x1","input":"hi"}') == "x1"
    assert turn_session("/v1/runs", b"not json") is None
    assert turn_session("/api/sessions/a/chat") is None


async def test_turn_mark_socket_route(tmp_path):
    from hermes_cloud.agent import Agent
    s = Settings(hermes_home=tmp_path, socket_path=tmp_path / "agent.sock")
    agent = Agent(s, proc=tmp_path)
    try:
        timer = agent.turn_timers.start("/api/sessions/s1/chat/stream")
        status, payload = await agent.handle_socket("POST", "/turn-mark", json.dumps({"session": "s1", "at": time.time()}).encode())
        assert status == 200 and payload == {"ok": True} and timer.t_llm is not None
        status, payload = await agent.handle_socket("POST", "/turn-mark", json.dumps({"session": "nope", "at": time.time()}).encode())
        assert status == 200 and payload == {"ok": False}
    finally:
        await agent.http.aclose()


async def test_boot_rides_on_the_first_reported_snapshot_only(tmp_path):
    from hermes_cloud.agent import Agent
    s = Settings(hermes_home=tmp_path, socket_path=tmp_path / "agent.sock", api_url="http://ctl", instance_token="t")
    agent = Agent(s, proc=tmp_path)
    posted: list[dict] = []
    agent.http = httpx.AsyncClient(transport=httpx.MockTransport(
        lambda r: (posted.append(json.loads(r.content)) or httpx.Response(204)) if r.url.path.endswith("/activity")
        else httpx.Response(503)))
    try:
        assert "boot" not in await agent.snapshot()  # gate not open yet
        agent.warmup.done = True
        assert await agent.report_once(force=True)
        assert await agent.report_once(force=True)
        assert "boot" in posted[0] and "boot" not in posted[1]
    finally:
        await agent.http.aclose()


# ------------------------------------------------------------------------------------------------ gateway plugin
def test_plugin_warmup_runs_only_in_the_gateway():
    assert plugin_warmup.is_gateway_process({"HERMES_S6_SUPERVISED_CHILD": "1"}, ["hermes", "gateway", "run"])
    assert not plugin_warmup.is_gateway_process({}, ["hermes", "gateway", "run"])
    assert not plugin_warmup.is_gateway_process({"HERMES_S6_SUPERVISED_CHILD": "1"}, ["hermes", "chat"])


def test_desktop_gateway_writes_the_warm_marker(monkeypatch, tmp_path):
    """Item 115: the node's gateway (HERMES_DESKTOP_RUNNER=1, no s6) must write the marker or the sidecar waits 15 s."""
    monkeypatch.setenv("HERMES_DESKTOP_RUNNER", "1")
    monkeypatch.delenv("HERMES_S6_SUPERVISED_CHILD", raising=False)
    monkeypatch.setenv("HERMES_CLOUD_RUN_DIR", str(tmp_path))
    monkeypatch.setattr(plugin_warmup.sys, "argv", ["hermes", "gateway", "run", "--replace"])
    monkeypatch.setattr(plugin_warmup, "STEPS", [])
    monkeypatch.setattr(plugin_warmup, "SIDE_STEPS", [])
    monkeypatch.setattr(plugin_warmup.gc, "freeze", lambda: None)
    checked = threading.Event()
    monkeypatch.setattr(plugin_warmup, "check_plugin", lambda path: checked.set())
    t = plugin_warmup.start_gateway_warmup()
    assert t is not None
    t.join(10)
    assert json.loads((tmp_path / MARKER).read_text())["pid"] == os.getpid()
    assert checked.wait(5)   # the registration check starts with it (QA r3 #50)
    monkeypatch.setattr(plugin_warmup.sys, "argv", ["hermes", "chat"])
    assert plugin_warmup.start_gateway_warmup() is None


def test_plugin_warmup_skips_failures_and_writes_marker(tmp_path):
    def boom():
        raise RuntimeError("vendor down")

    marker = tmp_path / MARKER
    payload = plugin_warmup.warm(marker, steps=[("a", lambda: None, None), ("b", boom, None),
                                                ("c", lambda: None, lambda: False), ("d", lambda: None, None)])
    d = json.loads(marker.read_text())
    assert d == payload and d["pid"] == os.getpid() and set(d["steps"]) == {"a", "d"} and "partial" not in d


def test_plugin_warmup_is_bounded(tmp_path):
    release = threading.Event()
    marker = tmp_path / MARKER
    t = time.monotonic()
    payload = plugin_warmup.warm(marker, steps=[("fast", lambda: None, None), ("stuck", lambda: release.wait(5), None)],
                                 budget_s=0.2)
    release.set()
    assert time.monotonic() - t < 1.0
    assert payload["partial"] is True and set(payload["steps"]) == {"fast"}
    assert json.loads(marker.read_text())["partial"] is True


def test_pre_llm_call_marks_once_per_turn(monkeypatch):
    sent: list[tuple] = []
    monkeypatch.setattr(plugin_timing.client, "call", lambda *a, **kw: sent.append(a))
    plugin_timing.pre_llm_call(session_id="s1", turn_id="t1", platform="api_server")
    plugin_timing.pre_llm_call(session_id="s1", turn_id="t1", platform="api_server")
    plugin_timing.pre_llm_call(session_id="s1", turn_id="t2", platform="api_server")
    plugin_timing.pre_llm_call(session_id="s2", turn_id="t1", platform="telegram")
    for _ in range(50):
        if len(sent) >= 2:
            break
        time.sleep(0.01)
    time.sleep(0.05)
    assert [(m, p, b["session"]) for m, p, b in sent] == [("POST", "/turn-mark", "s1")] * 2


@pytest.fixture(autouse=True)
def _reset_plugin_timing():
    plugin_timing._seen.clear()


# ---- register() must finish inside upstream's 5 s plugin load deadline (QA P0, staging sha-1eb0122) ----
class _RecordingCtx:
    def __init__(self, events):
        self.events = events

    def register_tool(self, name, **kw):
        self.events.append(("tool", name))

    def register_hook(self, *a, **kw):
        self.events.append(("hook", a[0] if a else ""))

    def register_system_prompt_section(self, id, content, **kw):
        self.events.append(("section", id))

    def __getattr__(self, name):  # any other registrar the shipped plugin uses
        if name.startswith("register_"):
            return lambda *a, **kw: self.events.append((name, ""))
        raise AttributeError(name)


def test_register_starts_the_warmup_last(monkeypatch):
    """The warm-up imports run_agent/model_tools (seconds of GIL + import locks on a 2-CPU instance). Started before the
    registrations it starved the plugin's own load past the 5 s deadline and the plugin lost every tool."""
    from hermes_cloud import hermes_plugin

    events: list = []
    monkeypatch.setattr(plugin_warmup, "start_gateway_warmup", lambda: events.append(("warmup", "")))
    hermes_plugin.register(_RecordingCtx(events))
    kinds = [k for k, _ in events]
    assert kinds.count("warmup") == 1
    assert events[-1] == ("warmup", "")
    assert kinds.count("tool") > 20


def test_register_does_not_wait_on_a_slow_sidecar(monkeypatch):
    """Every client call takes 3 s (honouring its timeout, as a real socket does): register() still returns inside
    the budget, because nothing in it blocks on the sidecar for longer than REGISTER_FETCH_TIMEOUT_S."""
    import time

    from hermes_cloud import hermes_plugin
    from hermes_cloud.hermes_plugin import client, org

    org.reset()

    def slow_call(method, path, body=None, timeout=30.0):
        time.sleep(min(3.0, timeout))
        raise OSError("sidecar slow")

    monkeypatch.setattr(client, "call", slow_call)
    monkeypatch.setattr(plugin_warmup, "start_gateway_warmup", lambda: None)
    t = time.monotonic()
    hermes_plugin.register(_RecordingCtx([]))
    took = time.monotonic() - t
    assert took < 2.5, f"register() took {took:.2f}s with a slow sidecar (upstream load deadline is 5 s)"


def test_warmup_waits_for_the_plugin_sweep(monkeypatch, tmp_path):
    """The warm thread does not start its imports while upstream's discovery lock (held for the whole plugin sweep) is taken."""
    import sys
    import threading
    import time
    import types

    lock = threading.RLock()
    fake = types.SimpleNamespace(_plugin_manager=types.SimpleNamespace(_discovery_lock=lock))
    monkeypatch.setitem(sys.modules, "hermes_cli", types.SimpleNamespace(plugins=fake))
    monkeypatch.setitem(sys.modules, "hermes_cli.plugins", fake)
    started = threading.Event()
    held = threading.Event()

    def sweep():
        with lock:
            held.set()
            time.sleep(0.4)

    th = threading.Thread(target=sweep)
    th.start()
    held.wait(2)
    t = time.monotonic()
    plugin_warmup.warm(tmp_path / "m.json", steps=[("s", started.set, None)], wait_discovery=True)
    assert started.is_set() and time.monotonic() - t >= 0.3
    th.join()


def test_warmup_primes_the_model_sdk_and_the_capability_tree(monkeypatch):
    """The first reply after a wake used to import the model SDK and build the tree's search indexes itself."""
    import sys
    import types

    called: list[str] = []
    adapter = types.ModuleType("agent.anthropic_adapter")
    adapter._get_anthropic_sdk = lambda: called.append("sdk")
    monkeypatch.setitem(sys.modules, "agent", types.ModuleType("agent"))
    monkeypatch.setitem(sys.modules, "agent.anthropic_adapter", adapter)
    from hermes_cloud.hermes_plugin import skills as plugin_skills

    class FakeTree:
        def _build_search(self):
            called.append("search")

    class FakeLive:
        def tree(self):
            return FakeTree()

    monkeypatch.setattr(plugin_skills, "live", lambda: FakeLive())
    monkeypatch.setattr(plugin_warmup, "_imports", lambda: None)
    assert [n for n, _fn, _en in plugin_warmup.SIDE_STEPS] == ["sdk", "skills"]  # a second lane, beside STEPS
    plugin_warmup._sdk()
    plugin_warmup._skills()
    assert called == ["sdk", "search"]


def test_boot_trim_drops_the_eager_dashboard_and_the_opted_out_skills_sync(monkeypatch, tmp_path):
    import sys
    import types

    from hermes_cloud.hermes_plugin import boot_trim

    run_api = types.ModuleType("gateway.run_api")
    run_api.warm_gateway_dashboard = lambda runner: pytest.fail("the dashboard must not be warmed")
    tools = types.ModuleType("tools")
    sync = types.ModuleType("tools.skills_sync")
    sync.sync_skills = lambda quiet=False: pytest.fail("the bundled catalogue must not be walked")
    monkeypatch.setitem(sys.modules, "gateway", types.ModuleType("gateway"))
    monkeypatch.setitem(sys.modules, "gateway.run_api", run_api)
    monkeypatch.setattr(sys.modules["gateway"], "run_api", run_api, raising=False)
    monkeypatch.setitem(sys.modules, "tools", tools)
    monkeypatch.setitem(sys.modules, "tools.skills_sync", sync)
    monkeypatch.setattr(tools, "skills_sync", sync, raising=False)
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    assert boot_trim.apply() == ["dashboard"]  # no opt-out marker: upstream's skills sync stays
    assert run_api.warm_gateway_dashboard(object()) is None
    (tmp_path / boot_trim.NO_BUNDLED_SKILLS_MARKER).write_text("opted out\n")
    assert boot_trim.apply() == ["dashboard", "skills_sync"]
    assert sync.sync_skills(quiet=True)["total_bundled"] == 0
    del run_api.warm_gateway_dashboard  # upstream renamed it: leave things as they are, no crash
    assert boot_trim.apply() == ["skills_sync"]


def test_openai_availability_check_does_not_import_the_sdk(monkeypatch):
    import sys
    import types

    from hermes_cloud.hermes_plugin import boot_trim

    imported = []

    def upstream_check() -> bool:
        imported.append("openai")  # what `import openai` costs, ~1.1 s of CPU, on every boot
        return True

    common = types.ModuleType("plugins.image_gen._common")
    common.openai_importable = upstream_check
    plugin = types.ModuleType("image_gen_openai_plugin")  # `from ._common import openai_importable` before our register()
    plugin.openai_importable = upstream_check
    other = types.ModuleType("unrelated")
    other.openai_importable = lambda: "mine"
    pkg = types.ModuleType("plugins")
    image_gen = types.ModuleType("plugins.image_gen")
    image_gen._common = common
    for name, mod in (("plugins", pkg), ("plugins.image_gen", image_gen), ("plugins.image_gen._common", common),
                      ("image_gen_openai_plugin", plugin), ("unrelated", other)):
        monkeypatch.setitem(sys.modules, name, mod)
    monkeypatch.setattr(pkg, "image_gen", image_gen, raising=False)
    assert boot_trim.openai_probe() is True
    assert common.openai_importable is boot_trim._openai_installed and plugin.openai_importable is boot_trim._openai_installed
    assert other.openai_importable() == "mine" and imported == []
    monkeypatch.setattr(boot_trim.importlib.util, "find_spec", lambda name: None if name == "openai" else object())
    assert plugin.openai_importable() is False  # not installed: the image backend still reports unavailable
    del common.openai_importable  # upstream renamed it: leave things as they are
    assert boot_trim.openai_probe() is False


def test_warm_up_freezes_the_boot_heap_only_when_asked(monkeypatch, tmp_path):
    import gc

    frozen = []
    monkeypatch.setattr(gc, "freeze", lambda: frozen.append(1))
    plugin_warmup.warm(tmp_path / "m1.json", steps=[], side_steps=[])
    assert frozen == []
    plugin_warmup.warm(tmp_path / "m2.json", steps=[], side_steps=[], freeze=True)
    assert frozen == [1]


def test_search_indexes_are_built_on_first_search_not_with_the_prompt_index(tmp_path):
    from hermes_cloud.hermes_plugin import skills as plugin_skills

    leaf = tmp_path / "pay" / "invoice"
    leaf.mkdir(parents=True)
    (leaf / "SKILL.md").write_text("---\nname: invoice\ndescription: Send an invoice to a customer.\n---\nBody.\n")
    tree = plugin_skills.Tree(tmp_path)
    assert "index" not in tree.__dict__ and plugin_skills.render_index(tree)  # the prompt index needs none of them
    assert "index" not in tree.__dict__ and "_phrases" not in tree.__dict__
    assert tree.index is not None and {"index", "keys", "bindex", "examples", "_phrases", "ex_leaf"} <= set(tree.__dict__)
    with pytest.raises(AttributeError):
        tree.nothing_like_it


def test_planned_stop_never_imports_gateway_run_during_plugin_load(monkeypatch):
    """register() runs while gateway.run is still executing: importing it there blocked on its module lock until upstream's
    5 s plugin deadline dropped the whole plugin (staging 2026-11-16). A partly run module is patched later, from a thread."""
    import sys
    import time as _t
    import types
    from hermes_cloud.hermes_plugin import boot_trim

    partial = types.ModuleType("gateway.run")       # in sys.modules, the watcher not defined yet
    monkeypatch.setitem(sys.modules, "gateway", types.ModuleType("gateway"))
    monkeypatch.setitem(sys.modules, "gateway.run", partial)
    t0 = _t.monotonic()
    assert boot_trim._planned_stop() is False
    assert _t.monotonic() - t0 < 0.5

    def watcher(*, poll_interval=0.5):
        return poll_interval
    partial._run_planned_stop_watcher = watcher
    assert boot_trim._planned_stop() is True         # a finished module is patched in place
    assert watcher.__kwdefaults__["poll_interval"] == boot_trim.PLANNED_STOP_POLL_S


def test_idle_trim_defers_while_gateway_run_is_loading(monkeypatch):
    """idle_trim imports gateway modules: inside register() (gateway.run still executing) it must return at once and patch
    from a thread, never block the plugin load (same deadlock as boot_trim's planned-stop patch, staging 2026-11-16)."""
    import sys
    import time as _t
    import types
    from hermes_cloud.hermes_plugin import idle_trim

    called = []
    monkeypatch.setitem(sys.modules, "gateway", types.ModuleType("gateway"))
    monkeypatch.setitem(sys.modules, "gateway.run", types.ModuleType("gateway.run"))
    monkeypatch.setattr(idle_trim, "apply_now", lambda: called.append(1) or [])
    t0 = _t.monotonic()
    assert idle_trim.apply() is None
    assert _t.monotonic() - t0 < 0.5
    for _ in range(50):
        if called:
            break
        _t.sleep(0.02)
    assert called == [1]


def test_marker_pid_check_never_signals_on_windows(monkeypatch):
    """Now that the desktop gateway writes the marker, the sidecar checks its pid on Windows too, where
    os.kill(pid, 0) is TerminateProcess: it must go through OpenProcess instead."""
    from hermes_cloud import warmup as sidecar_warmup

    def boom(*a):
        raise AssertionError("os.kill on Windows terminates the process")

    monkeypatch.setattr(sidecar_warmup.sys, "platform", "win32")
    monkeypatch.setattr(sidecar_warmup.os, "kill", boom)
    monkeypatch.setattr(sidecar_warmup, "_win_pid_alive", lambda pid: pid == 4242)
    assert sidecar_warmup.pid_alive(4242) is True
    assert sidecar_warmup.pid_alive(4243) is False


async def test_an_abandoned_plugin_load_is_noticed_restarted_once_then_reported(tmp_path, caplog):
    """QA r3 #50: at load avg 150+ upstream abandoned hermes-cloud's register() (5 s deadline) and node_run / the vixi
    delegation backend vanished with nothing noticing. The gateway now writes what it registered; the sidecar logs an
    error, restarts a computer's gateway once, and reports needs_attention when it is still missing."""
    from hermes_cloud.warmup import PluginReadiness
    regs = iter([{"nodeRun": False, "delegation": False}] * 3)
    t0 = time.monotonic()
    out = plugin_warmup.check_plugin(tmp_path / "gateway-plugin.json", wait_s=0.3, poll_s=0.05,
                                     check=lambda: next(regs, {"nodeRun": False, "delegation": False}),
                                     discovered=lambda s: True)
    assert out["nodeRun"] is False and time.monotonic() - t0 >= 0.3      # re-checked until the wait ran out
    restarts = []

    async def restart(pid):
        restarts.append(pid)
        return True
    r = PluginReadiness(tmp_path, restart=restart)
    with caplog.at_level(logging.ERROR):
        assert (await r.check())["state"] == "restarting"
    assert restarts == [os.getpid()] and "gateway plugin not loaded" in caplog.text
    assert (await r.check())["state"] == "restarting"                    # same gateway: evaluated once
    plugin_warmup.check_plugin(tmp_path / "gateway-plugin.json", wait_s=0, check=lambda: {"nodeRun": False, "delegation": True},
                               discovered=lambda s: True)
    st = await r.check()                                                 # the respawned gateway misses it again
    assert st == {"state": "needs_attention", "missing": ["nodeRun"]} and restarts == [os.getpid()]
    plugin_warmup.check_plugin(tmp_path / "gateway-plugin.json", wait_s=0, check=lambda: {"nodeRun": True, "delegation": True},
                               discovered=lambda s: True)
    assert (await r.check())["state"] == "ok"
    cloud = PluginReadiness(tmp_path / "x")                              # the cloud container: no restart, no marker yet
    assert (await cloud.check())["state"] == "unknown"


def test_plugin_check_waits_out_a_slow_sweep_before_calling_a_miss(tmp_path):
    seq = iter([{"nodeRun": False, "delegation": None}, {"nodeRun": True, "delegation": None}])
    out = plugin_warmup.check_plugin(tmp_path / "p.json", wait_s=5, poll_s=0.01, check=lambda: next(seq),
                                     discovered=lambda s: True)
    assert out["nodeRun"] is True and json.loads((tmp_path / "p.json").read_text())["nodeRun"] is True
