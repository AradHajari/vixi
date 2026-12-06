"""Helper host pieces that need no gateway: the model endpoint from control's helper-env, and the slot count."""
import asyncio

from hermes_node.helper_host import model_endpoint, slots_for


def test_helper_env_from_control_maps_proxy_and_key():
    env = model_endpoint({"HERMES_MODEL_PROXY_URL": "https://models.example/", "HERMES_MODEL_KEY": "sk-x",
                          "HERMES_DEFAULT_MODEL": "m"})
    assert env["base_url"] == "https://models.example" and env["api_key"] == "sk-x" and env["HERMES_DEFAULT_MODEL"] == "m"


def test_explicit_values_win():
    assert model_endpoint({"base_url": "u", "api_key": "k", "HERMES_MODEL_PROXY_URL": "x"})["base_url"] == "u"


def test_slots():
    assert slots_for(16, {"on_battery": False, "battery_pct": None}) == 4
    assert slots_for(16, {"on_battery": True, "battery_pct": 50}) == 2
    assert slots_for(16, {"on_battery": True, "battery_pct": 10}) == 0
    assert slots_for(2, {"on_battery": False, "battery_pct": None}) == 1


def test_approval_answer_goes_to_the_running_helper():
    import asyncio
    from hermes_node.helper_host import HelperHost, _Helper

    sent = []

    class P:
        returncode = None
        stdin = None

    host = HelperHost.__new__(HelperHost)
    host.helpers = {}
    h = _Helper("sa-1", P(), None)
    host.helpers["sa-1"] = h
    host._send = lambda hh, msg: sent.append(msg) or True
    out = asyncio.run(host.handle("helper.approval", {"member_id": "sa-1", "id": "r1", "choice": "once"}))
    assert out == {"ok": True} and sent == [{"op": "approval_result", "id": "r1", "choice": "once"}]
    assert asyncio.run(host.handle("helper.approval", {"member_id": "nope", "id": "r", "choice": "once"}))["ok"] is False


async def test_reconnect_replay_is_paced_and_never_overflows_the_outbox():
    """6 helpers x 500 kept events replayed in one go filled the 512-frame outbox and kicked the socket (outbox_full)."""
    import asyncio
    from hermes_node.helper_host import HelperHost, _Helper
    from hermes_node.runtime import NodeRuntime, Outbox
    rt = NodeRuntime.__new__(NodeRuntime)
    rt._out = Outbox()
    rt._local_rids, rt._local_calls = {}, {}
    rt._kicked, rt._kick_reason = asyncio.Event(), None
    host = HelperHost.__new__(HelperHost)
    host.notify, host.room, host.helpers, host._offline_since = rt._notify, rt.drain_room, {}, None
    for m in ("sa-1", "sa-2", "sa-3"):
        h = _Helper(m, None, None)   # type: ignore[arg-type]
        h.events = [{"seq": i, "event": {"type": "tool"}} for i in range(1, 501)]
        host.helpers[m] = h
    got = []

    async def writer():           # a socket that drains one frame per loop turn
        while True:
            got.append(await rt._out.get())
            await asyncio.sleep(0)
    w = asyncio.create_task(writer())
    await asyncio.wait_for(host.on_reconnect(), 10)
    while len(rt._out):
        await asyncio.sleep(0)
    w.cancel()
    assert not rt._kicked.is_set(), rt._kick_reason
    assert len(got) == 1500


async def test_reconnect_replays_only_events_newer_than_the_primary_holds():
    """Item 70: every kept event was re-sent on each register. A primary that answers node.register with
    helper_seq {member: last seq} gets only what it is missing; one that does not still gets everything."""
    from hermes_node.helper_host import HelperHost, _Helper
    host = HelperHost.__new__(HelperHost)
    sent = []

    async def notify(method, params):
        sent.append((params["member_id"], params["seq"]))
    host.notify, host.room, host.helpers, host._offline_since = notify, None, {}, None
    for m in ("sa-1", "sa-2", "sa-3"):
        h = _Helper(m, None, None)   # type: ignore[arg-type]
        h.events = [{"seq": i, "event": {"type": "tool"}} for i in range(1, 11)]
        host.helpers[m] = h
    await host.on_reconnect({"helper_seq": {"sa-1": 8, "sa-2": 10, "sa-3": True}})
    assert sent == [("sa-1", 9), ("sa-1", 10)] + [("sa-3", i) for i in range(1, 11)]
    sent.clear()
    await host.on_reconnect({})
    assert len(sent) == 30


async def test_register_replays_helpers_only_when_newly_registered_and_once_per_connect():
    import asyncio
    from hermes_node.runtime import NodeRuntime
    rt = NodeRuntime.__new__(NodeRuntime)
    calls = []

    class D:
        computer_summary = {}

        def register_params(self):
            return {"workspaces": []}
    rt.dispatcher, rt.registered, rt._done, rt._grace, rt._registered_at = D(), False, {}, None, None
    rt._register_inflight, rt._tasks = None, set()
    rt.on_event = lambda *a: None

    class L:
        def update(self, **k):
            pass
    rt.link = L()
    gate = asyncio.Event()

    async def request(method, params, timeout=15.0):
        calls.append(method)
        await gate.wait()
        return {}
    rt.request = request
    replays = []

    async def on_registered(res):
        replays.append(1)
    rt.on_registered = on_registered
    a, b = rt._spawn_register(), rt._spawn_register()     # connect + presence 'running' race
    assert a is b
    gate.set()
    await a
    await rt._register()                                    # a caps re-register of a registered node
    await asyncio.sleep(0)
    assert calls == ["node.register", "node.register"] and replays == [1]


class _Packs:
    def __init__(self, delay: float = 0.0):
        self.delay, self.ensures, self.held = delay, 0, []

    async def ensure(self):
        import asyncio
        from pathlib import Path
        from hermes_node.runner import Pack
        self.ensures += 1
        await asyncio.sleep(self.delay)
        return Pack(Path("/nonexistent/pack"), "v1")

    def hold(self, v):
        self.held.append(v)

    def release(self, v):
        self.held.remove(v)


def _host(tmp_path, packs, workspaces=()):
    import sys
    from types import SimpleNamespace
    from hermes_node.helper_host import HelperHost
    from hermes_node.tools import confine
    spawned = []

    class R:
        status = SimpleNamespace(enabled=True)
        cfg = SimpleNamespace(home=tmp_path / "node", workspaces=list(workspaces))

        def sandbox_kind(self):
            return "seatbelt"

        async def _api(self, *a, **k):
            import httpx
            return httpx.Response(200, json={"env": {"HERMES_MODEL_PROXY_URL": "https://m", "HERMES_MODEL_KEY": "k"}})

        def _base_env(self, pack):
            return {}

        def box_helper(self, argv, pack, write):
            spawned.append(write)
            return confine.Wrapped([sys.executable, "-c", "import time; time.sleep(30)"], "os")
    R.packs = packs

    async def request(*a, **k):
        raise RuntimeError("not_yours")

    async def notify(*a, **k):
        pass
    return HelperHost(R(), request, notify, cores=24), spawned


async def test_concurrent_helper_starts_respect_slots_and_a_late_start_never_spawns(tmp_path, monkeypatch):
    import asyncio
    from hermes_node import helper_host as hh
    monkeypatch.setattr(hh, "power", lambda: {"on_battery": False, "battery_pct": None})
    host, spawned = _host(tmp_path, _Packs(delay=0.05))
    host.cores = 4                                                   # 1 slot
    res = await asyncio.gather(*(host.start(f"m{i}", {"goal": "x"}) for i in range(3)))
    assert [r["ok"] for r in res].count(True) == 1 and len(spawned) == 1
    assert sorted(r.get("error", {}).get("code", "") for r in res) == ["", "busy", "busy"]
    host.cores = 24
    late = await host.start("late", {"goal": "x", "deadline_ms": 10})   # the primary gave up before the pack was ready
    assert late["ok"] is False and late["error"]["code"] == "timeout" and len(spawned) == 1
    for h in list(host.helpers.values()):
        h.proc.kill()
        await h.proc.wait()


async def test_helper_in_a_shared_folder_leaves_no_state_there(tmp_path, monkeypatch):
    from hermes_node import helper_host as hh
    monkeypatch.setattr(hh, "power", lambda: {"on_battery": False, "battery_pct": None})
    proj = tmp_path / "proj"
    proj.mkdir()
    packs = _Packs()
    host, spawned = _host(tmp_path, packs, workspaces=[str(proj)])
    r = await host.start("m1", {"goal": "x", "cwd": str(proj)})
    h = host.helpers["m1"]
    # the box may write the shared folder and the helper's own HERMES_HOME (which lives outside it)
    assert r["ok"] and spawned == [[str(proj.resolve()), str(h.state / ".home")]]
    assert list(proj.iterdir()) == [] and (h.state / "helper.log").exists() and packs.held == ["v1"]
    h.proc.kill()
    await h.proc.wait()
    host._cleanup(h)
    assert not h.state.exists() and proj.exists() and packs.held == []


async def test_a_helper_that_fails_to_spawn_releases_the_pack_and_leaves_no_state(tmp_path, monkeypatch):
    from hermes_node import helper_host as hh
    monkeypatch.setattr(hh, "power", lambda: {"on_battery": False, "battery_pct": None})
    packs = _Packs()
    host, spawned = _host(tmp_path, packs)

    def broken_box(argv, pack, write):
        raise OSError("no sandbox")
    host.runner.box_helper = broken_box
    import pytest
    with pytest.raises(OSError):
        await host.start("m1", {"goal": "x"})
    assert packs.held == [] and not (host.root / "m1").exists() and host.running() == 0


async def test_done_is_retried_with_jitter_and_dropped_after_a_bounded_time(tmp_path, monkeypatch):
    """An unreachable primary kept the result (and its state and pack version) retried up to 10,000 times (~83 h)."""
    from types import SimpleNamespace
    from hermes_node import helper_host as hh
    now = [1_000_000.0]
    monkeypatch.setattr(hh, "time", SimpleNamespace(time=lambda: now[0], monotonic=lambda: 0.0))
    jitter = []
    monkeypatch.setattr(hh, "random", SimpleNamespace(uniform=lambda a, b: jitter.append((a, b)) or 0.0))
    packs = _Packs()
    host, _ = _host(tmp_path, packs)
    tries = []

    async def unreachable(method, params, timeout=15.0):
        tries.append(method)
        now[0] += 60                  # each attempt plus its wait: a minute of wall clock
        raise ConnectionError("not connected")
    host.request = unreachable
    h = hh._Helper("m1", None, tmp_path, state=host.root / "m1", version="v1")   # type: ignore[arg-type]
    h.done = {"ok": True}
    packs.hold("v1")
    host.helpers["m1"] = h
    await asyncio.wait_for(host._deliver_done(h), 5)
    assert 10 <= len(tries) <= hh.DONE_GIVE_UP_S / 60 + 1 and set(tries) == {"helper.done"}
    assert jitter and all(a < 1 < b for a, b in jitter)
    assert "m1" not in host.helpers and packs.held == []


async def test_helpers_are_stopped_after_the_primary_declared_this_computer_lost(tmp_path, monkeypatch):
    """Away past LOST_AFTER_S the primary settles the helper host_lost and re-runs the work itself: the helper here
    kept running (tokens, tools) and its result was ignored. A short blip keeps it running."""
    from types import SimpleNamespace
    from hermes_node import helper_host as hh
    monkeypatch.setattr(hh, "power", lambda: {"on_battery": False, "battery_pct": None})
    monkeypatch.setattr(hh, "STOP_GRACE_S", 0.2)
    now = [1_000_000.0]
    real = hh.time
    monkeypatch.setattr(hh, "time", SimpleNamespace(time=lambda: now[0], monotonic=real.monotonic))
    host, _ = _host(tmp_path, _Packs())
    sent = []

    async def request(method, params, timeout=15.0):
        sent.append(method)
        return {"ok": True}
    host.request = request
    assert (await host.start("m1", {"goal": "x"}))["ok"]
    h = host.helpers["m1"]
    host.on_disconnect()
    now[0] += 30                              # a Wi-Fi blip: the primary still waits for it
    await host.on_reconnect()
    assert not h.stopping and h.proc.returncode is None
    host.on_disconnect()
    now[0] += hh.LOST_AFTER_S + 1             # the laptop slept: the primary took the work back
    await host.on_reconnect()
    assert h.stopping
    await asyncio.wait_for(h.proc.wait(), 5)
    for _ in range(100):
        if "m1" not in host.helpers:
            break
        await asyncio.sleep(0.05)
    # its result still goes out: a primary that settled it keeps its own, one that did not look meanwhile stops waiting
    assert "m1" not in host.helpers and "helper.done" in sent


async def test_a_sleep_counts_from_when_the_computer_went_to_sleep(tmp_path, monkeypatch):
    """The socket drop is only noticed after the wake: counting from then missed every sleep."""
    from types import SimpleNamespace
    from hermes_node import helper_host as hh
    from hermes_node.runtime import NodeRuntime
    now = [1_000_000.0]
    monkeypatch.setattr(hh, "time", SimpleNamespace(time=lambda: now[0], monotonic=lambda: 0.0))
    host, _ = _host(tmp_path, _Packs())
    stopped = []
    monkeypatch.setattr(host, "_stop", lambda h, why: stopped.append(h.member_id))
    h = hh._Helper("m1", None, tmp_path)   # type: ignore[arg-type]
    host.helpers["m1"] = h
    rt = NodeRuntime.__new__(NodeRuntime)
    rt._done, rt._calls, rt._local_calls, rt._grace = {}, {}, {}, None
    rt._stop = asyncio.Event()
    rt._stop.set()
    rt.on_disconnected = host.on_disconnect
    rt._asleep_since = now[0] - 600         # the heartbeat saw a 10 min sleep and kicked the socket
    rt._disconnected(lost=True)
    assert rt._asleep_since is None
    now[0] += 3                             # reconnected right after the wake
    await host.on_reconnect()
    assert stopped == ["m1"]
    stopped.clear()
    rt._disconnected(lost=True)             # a plain drop counts from now
    now[0] += 3
    await host.on_reconnect()
    assert stopped == []


def test_primary_refusals_mean_settled_there():
    from hermes_node.helper_host import _settled_there
    from hermes_node.runtime import HnpError
    assert _settled_there(HnpError(-32000, "No such helper on this computer."))
    assert _settled_there(HnpError(-32000, "This helper was stopped."))
    assert not _settled_there(ConnectionError("not connected"))


def _ready_host(tmp_path, packs, ready_line):
    """A host whose helper process prints ``ready_line`` (the runtime pack's own ready line) after reading its spec."""
    import sys
    from hermes_node.tools import confine
    host, spawned = _host(tmp_path, packs)
    script = ("import sys, json, time, os\nsys.stdin.readline()\n"
              f"if {ready_line!r}: print(json.dumps(dict(json.loads({ready_line!r}), pid=os.getpid())), flush=True)\n"
              "time.sleep(30)\n")

    def box(argv, pack, write):
        spawned.append(write)
        return confine.Wrapped([sys.executable, "-c", script], "os")
    host.runner.box_helper = box
    return host, spawned


async def test_a_gated_start_waits_for_the_packs_ready_line_and_refuses_one_without_the_gate(tmp_path, monkeypatch):
    """review-instance-fixes #1: the primary asks for pre_tool_gate, which only the runtime pack's helper_host honours.
    The node now answers helper.start from the pack's own ready line (`gate`); an older pack (no `gate`) is killed at
    once and refused (no_gate), so it never runs a tool call ungated. An older primary (no gate asked) is answered at once."""
    import asyncio
    from hermes_node import helper_host as hh
    monkeypatch.setattr(hh, "power", lambda: {"on_battery": False, "battery_pct": None})
    spec = {"goal": "x", "pre_tool_gate": True}

    packs = _Packs()
    host, _ = _ready_host(tmp_path / "new", packs, '{"t": "ready", "gate": true}')
    r = await host.start("m1", spec)
    assert r["ok"] is True and r["gate"] is True, r
    assert (await host.start("m1", spec))["gate"] is True, "a retried start says the same"
    h = host.helpers["m1"]
    h.proc.kill()
    await h.proc.wait()

    packs = _Packs()
    host, _ = _ready_host(tmp_path / "old", packs, '{"t": "ready"}')
    r = await host.start("m2", {"goal": "x", "swarm_schemas": {"_pre_tool_gate": True}})   # mirrored key: same
    assert r["ok"] is False and r["error"]["code"] == "no_gate", r
    assert "m2" not in host.helpers and host.running() == 0
    for _ in range(200):                     # killed, then its state and pack released; no result sent anywhere
        if not packs.held:
            break
        await asyncio.sleep(0.02)
    assert packs.held == [] and not (host.root / "m2").exists()

    packs = _Packs()
    host, _ = _ready_host(tmp_path / "older-primary", packs, '')     # never says ready: an older primary does not wait
    r = await asyncio.wait_for(host.start("m3", {"goal": "x"}), 5)
    assert r["ok"] is True and "gate" not in r
    h = host.helpers["m3"]
    h.proc.kill()
    await h.proc.wait()
