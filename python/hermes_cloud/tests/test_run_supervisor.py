"""The run supervisor ends runs the gateway can no longer end: gateway down, run vanished, computer gone for good."""
import json
import sqlite3
import time
from pathlib import Path

from hermes_cloud import events_journal, run_supervisor as rs
from hermes_cloud.hands import HandsRouter, Node


class FakeGateway:
    def __init__(self):
        self.up = True
        self.status: str | None = "running"
        self.stops: list[str] = []
        self.stop_ok = True

    async def healthy(self):
        return self.up

    async def run_status(self, run_id):
        return self.status

    async def stop(self, run_id):
        self.stops.append(run_id)
        return self.stop_ok


def _db(home: Path):
    db = sqlite3.connect(home / "vixi-events.sqlite")
    db.execute("CREATE TABLE IF NOT EXISTS events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq))")
    db.execute("CREATE TABLE IF NOT EXISTS runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
    return db


def _seed(home: Path, state="running", terminal: str | None = None):
    db = _db(home)
    with db:
        db.execute("INSERT INTO runs VALUES ('s1', 'r1', ?, ?)", (state, time.time()))
        db.execute("INSERT INTO events VALUES ('s1', 1, 'run.started', ?, ?)", (json.dumps({"seq": 1, "run_id": "r1"}), time.time()))
        if terminal:
            db.execute("INSERT INTO events VALUES ('s1', 2, ?, ?, ?)", (terminal, json.dumps({"seq": 2, "run_id": "r1"}), time.time()))
    db.close()


def _state(home: Path):
    db = _db(home)
    try:
        return (db.execute("SELECT state FROM runs").fetchone()[0],
                [(n, json.loads(p)) for n, p in db.execute("SELECT name, payload FROM events ORDER BY seq")])
    finally:
        db.close()


def _sup(tmp_path, gw=None):
    now = [10_000.0]

    async def send(_f):
        pass
    hands = HandsRouter(send, clock=lambda: now[0])
    return rs.RunSupervisor(tmp_path, gw or FakeGateway(), hands, clock=lambda: now[0]), now, hands


async def test_gateway_down_three_ticks_fails_the_run_instance_restarted(tmp_path):
    _seed(tmp_path)
    gw = FakeGateway()
    sup, now, _ = _sup(tmp_path, gw)
    gw.up = False
    await sup.tick()
    await sup.tick()
    assert _state(tmp_path)[0] == "running"           # two bad ticks are not enough
    await sup.tick()
    state, events = _state(tmp_path)
    assert state == "failed" and events[-1][0] == "run.failed"
    assert events[-1][1]["code"] == "instance_restarted" and events[-1][1]["seq"] == 2 and events[-1][1]["run_id"] == "r1"
    await sup.tick()
    assert len(_state(tmp_path)[1]) == 2              # exactly one terminal event


async def test_a_healthy_tick_resets_the_down_count(tmp_path):
    _seed(tmp_path)
    gw = FakeGateway()
    sup, _, _ = _sup(tmp_path, gw)
    gw.up = False
    await sup.tick()
    await sup.tick()
    gw.up = True
    await sup.tick()
    gw.up = False
    await sup.tick()
    await sup.tick()
    assert _state(tmp_path)[0] == "running"


async def test_run_missing_from_the_gateway_is_interrupted(tmp_path):
    _seed(tmp_path)
    gw = FakeGateway()
    gw.status = "missing"
    sup, _, _ = _sup(tmp_path, gw)
    await sup.tick()
    state, events = _state(tmp_path)
    assert state == "failed" and events[-1][1]["code"] == "interrupted"


async def test_gateway_says_over_but_no_terminal_event_after_the_grace(tmp_path):
    _seed(tmp_path)
    gw = FakeGateway()
    gw.status = "completed"
    sup, now, _ = _sup(tmp_path, gw)
    await sup.tick()
    assert _state(tmp_path)[0] == "running"           # the gateway's own terminal event may be on its way
    now[0] += rs.TERMINAL_GRACE_S + 1
    await sup.tick()
    assert _state(tmp_path)[1][-1][1]["code"] == "interrupted"


async def test_an_existing_terminal_event_means_no_write(tmp_path):
    _seed(tmp_path, terminal="run.completed")
    gw = FakeGateway()
    gw.status = "missing"
    sup, _, _ = _sup(tmp_path, gw)
    await sup.tick()
    assert [n for n, _ in _state(tmp_path)[1]] == ["run.started", "run.completed"]
    assert events_journal.fail_run(tmp_path, "s1", "r1", "interrupted", "x") is False


async def test_computer_gone_for_good_flags_stops_then_writes_if_the_gateway_does_not(tmp_path):
    _seed(tmp_path)
    gw = FakeGateway()
    sup, now, hands = _sup(tmp_path, gw)
    now[0] = time.time() + 200                       # after the seeded run began
    hands.nodes["d1"] = Node(device_id="d1", last_seen=now[0] - 500)
    hands.lost["s1"] = ("d1", now[0] - 100)
    await sup.tick()
    assert gw.stops == []                              # only 100 s: it may come back
    now[0] += rs.NODE_GONE_S
    await sup.tick()
    assert gw.stops == ["r1"]
    db = _db(tmp_path)
    assert db.execute("SELECT code, message FROM run_flags WHERE session='s1' AND run_id='r1'").fetchone() == (
        "node_offline", "Your computer went offline.")
    db.close()
    assert _state(tmp_path)[0] == "running"
    now[0] += rs.STOP_GRACE_S - 1
    await sup.tick()
    assert _state(tmp_path)[0] == "running"            # the gateway still has time to end it itself
    now[0] += 2
    await sup.tick()
    state, events = _state(tmp_path)
    assert state == "failed" and events[-1][1]["code"] == "node_offline" and events[-1][1]["error"] == "Your computer went offline."
    assert gw.stops == ["r1"]


async def test_a_computer_that_came_back_is_not_a_reason(tmp_path):
    _seed(tmp_path)
    gw = FakeGateway()
    sup, now, hands = _sup(tmp_path, gw)
    hands.nodes["d1"] = Node(device_id="d1", last_seen=now[0])     # online again
    hands.lost["s1"] = ("d1", now[0] - 1000)
    await sup.tick()
    assert gw.stops == []


def test_fail_run_is_idempotent_and_matches_the_gateway_helper(tmp_path, monkeypatch):
    import importlib.util
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "gw"))
    spec = importlib.util.spec_from_file_location(
        "vixi_events_parity", Path(__file__).resolve().parents[3] / "images/hermes-user/patches/vixi_events.py")
    vixi = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(vixi)
    vixi.record_run("s1", "r1", "running")
    (tmp_path / "side").mkdir()
    for home, fail in ((tmp_path / "gw", lambda: vixi.fail_run("s1", "r1", "interrupted")),
                       (tmp_path / "side", lambda: events_journal.fail_run(tmp_path / "side", "s1", "r1", "interrupted",
                                                                          vixi.FAIL_MESSAGES["interrupted"]))):
        if home.name == "side":
            db = sqlite3.connect(home / "vixi-events.sqlite")
            db.executescript("CREATE TABLE events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, PRIMARY KEY(session, seq));"
                             "CREATE TABLE runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL);"
                             "INSERT INTO runs VALUES ('s1','r1','running',1);"
                             "INSERT INTO events VALUES ('s1',1,'run.started','{\"seq\":1,\"run_id\":\"r1\"}',1);")
            db.commit()
            db.close()
        else:
            j = vixi.Journal("s1")
            j.append("run.started", {"seq": 1, "run_id": "r1"})
            j.close()
        assert fail() is True and fail() is False

    def read(home):
        db = sqlite3.connect(home / "vixi-events.sqlite")
        rows = [(n, json.loads(p)) for n, p in db.execute("SELECT name, payload FROM events ORDER BY seq")]
        st = db.execute("SELECT state FROM runs").fetchone()[0]
        db.close()
        for _, p in rows:
            p.pop("ts", None)
        return rows, st
    assert read(tmp_path / "gw") == read(tmp_path / "side")
    assert read(tmp_path / "gw")[1] == "failed"


def _event(home: Path, seq: int, name: str, at: float, run_id="r1"):
    db = _db(home)
    with db:
        db.execute("INSERT INTO events VALUES ('s1', ?, ?, ?, ?)", (seq, name, json.dumps({"seq": seq, "run_id": run_id}), at))
    db.close()


async def test_a_run_that_only_reasons_is_stopped_after_the_no_progress_window(tmp_path):
    """QA-097: finish_reason=length loops produced only reasoning.delta for 17 min and never a terminal event."""
    _seed(tmp_path)
    gw = FakeGateway()
    sup, now, _hands = _sup(tmp_path, gw)
    t0 = time.time()
    db = _db(tmp_path)
    with db:
        db.execute("UPDATE events SET at=? WHERE seq=1", (t0,))
    db.close()
    for i in range(5):
        _event(tmp_path, 10 + i, "reasoning.delta", t0 + 100 * i)
    now[0] = t0 + rs.NO_PROGRESS_S - 1
    await sup.tick()
    assert gw.stops == []
    now[0] = t0 + rs.NO_PROGRESS_S
    await sup.tick()
    assert gw.stops == ["r1"]
    db = _db(tmp_path)
    assert db.execute("SELECT code FROM run_flags WHERE run_id='r1'").fetchone() == ("no_progress",)
    db.close()


async def test_tool_steps_text_and_open_tools_count_as_progress(tmp_path):
    _seed(tmp_path)
    gw = FakeGateway()
    sup, now, _hands = _sup(tmp_path, gw)
    t0 = time.time()
    db = _db(tmp_path)
    with db:
        db.execute("UPDATE events SET at=? WHERE seq=1", (t0,))
    db.close()
    _event(tmp_path, 3, "message.delta", t0 + 500)
    now[0] = t0 + 500 + rs.NO_PROGRESS_S - 1
    await sup.tick()
    assert gw.stops == []                               # answer text moved it
    _event(tmp_path, 4, "tool.started", t0 + 700)       # a 30-minute command is running
    now[0] = t0 + 2500
    await sup.tick()
    assert gw.stops == []


async def test_a_run_waiting_for_approval_is_never_stalled(tmp_path):
    _seed(tmp_path, state="waiting_for_approval")
    gw = FakeGateway()
    sup, now, _hands = _sup(tmp_path, gw)
    now[0] = time.time() + 3 * 3600
    await sup.tick()
    assert gw.stops == []


async def test_a_turn_past_the_wall_clock_is_stopped_even_with_progress(tmp_path):
    _seed(tmp_path)
    gw = FakeGateway()
    sup, now, _hands = _sup(tmp_path, gw)
    t0 = time.time()
    db = _db(tmp_path)
    with db:
        db.execute("UPDATE events SET at=? WHERE seq=1", (t0,))
    db.close()
    _event(tmp_path, 3, "message.delta", t0 + rs.MAX_RUN_S - 5)
    now[0] = t0 + rs.MAX_RUN_S
    await sup.tick()
    assert gw.stops == ["r1"]
