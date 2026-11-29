"""Image patch p05: the cron ticker wakes at a job's due second instead of sleeping the full minute (UX-CONN-11)."""
import importlib.util
import json
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

PATCHES = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "patches"


def _wake():
    spec = importlib.util.spec_from_file_location("vixi_cron_wake", PATCHES / "vixi_cron_wake.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    return mod


def _jobs(home: Path, *jobs):
    (home / "cron").mkdir(parents=True, exist_ok=True)
    (home / "cron" / "jobs.json").write_text(json.dumps({"jobs": list(jobs)}))


def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat()


def test_returns_at_the_due_second_not_the_deadline(tmp_path):
    w = _wake()
    _jobs(tmp_path, {"id": "a", "enabled": True, "next_run_at": _iso(time.time() + 1.5)},
          {"id": "p", "enabled": True, "state": "paused", "next_run_at": _iso(time.time() + 0.2)})
    t0 = time.monotonic()
    w.wait_until_due(threading.Event(), t0 + 60, lambda: [tmp_path])
    assert 1.3 <= time.monotonic() - t0 <= 1.8


def test_job_created_mid_sleep_wakes_the_ticker(tmp_path):
    w = _wake()
    _jobs(tmp_path)
    threading.Timer(0.3, lambda: _jobs(tmp_path, {"id": "b", "next_run_at": _iso(time.time() + 0.5)})).start()
    t0 = time.monotonic()
    w.wait_until_due(threading.Event(), t0 + 60, lambda: [tmp_path])
    assert time.monotonic() - t0 <= 2.2


def test_stop_event_and_a_stuck_due_job_do_not_spin(tmp_path):
    w = _wake()
    _jobs(tmp_path, {"id": "c", "next_run_at": _iso(time.time() - 5)})   # due but the tick could not fire it
    stop = threading.Event()
    t0 = time.monotonic()
    w.wait_until_due(stop, t0 + 60, lambda: [tmp_path])                 # wakes once for this occurrence
    assert time.monotonic() - t0 < 0.5
    t1 = time.monotonic()
    w.wait_until_due(stop, t1 + 1.2, lambda: [tmp_path])                 # ...then waits out the deadline
    assert time.monotonic() - t1 >= 1.1
    stop.set()
    t2 = time.monotonic()
    w.wait_until_due(stop, t2 + 60, lambda: [tmp_path])
    assert time.monotonic() - t2 < 0.1


def test_seam_keeps_idle_cycles_one_interval_apart(monkeypatch):
    """After an early wake the next idle sleep is one interval from now, not from the old deadline (~2 intervals)."""
    import sys
    import types

    sys.path.insert(0, str(PATCHES))
    try:
        import p05_cron_wake as p05
        from install import replace
    finally:
        sys.path.remove(str(PATCHES))
    # The upstream loop tail (cron/scheduler_provider.py at HERMES_SHA), twice like the single + multiplex loops.
    tail = ("        while not stop_event.is_set():\n"
            "            ticks.append(time.monotonic())\n"
            "            next_tick += wait_for\n"
            "            now = time.monotonic()\n"
            "            if next_tick < now:\n"
            "                next_tick = now + wait_for\n"
            + p05.OLD)
    src = replace(tail + tail, p05.OLD, p05.NEW, count=2)
    assert src.count(p05.NEW) == 2
    clock = {"t": 1000.0}
    deadlines: list[float] = []

    def fake_wait(stop_event, deadline, _homes, *, clock_fn):
        assert clock_fn() == clock["t"]      # the patched loop passes its own (module) clock through
        deadlines.append(deadline - clock["t"])
        clock["t"] += 5.0 if len(deadlines) == 1 else max(0.0, deadline - clock["t"])  # 1st: a job due 5 s in
        if len(deadlines) >= 3:
            stop_event.set()

    monkeypatch.setitem(sys.modules, "cron", types.ModuleType("cron"))
    monkeypatch.setitem(sys.modules, "cron.vixi_cron_wake", types.SimpleNamespace(wait_until_due=lambda *a, clock: fake_wait(*a, clock_fn=clock)))
    fake_time = types.SimpleNamespace(monotonic=lambda: clock["t"])
    scope = {"stop_event": threading.Event(), "time": fake_time, "ticks": [], "next_tick": clock["t"], "wait_for": 60.0}
    loop = "if True:\n" + src[: len(src) // 2]          # one patched loop, indented as in the method body
    exec(loop, scope)
    assert deadlines[0] == 60.0
    assert deadlines[1] == 60.0     # woke 5 s in: the next idle wait is one interval, not 115 s
    assert deadlines[2] == 60.0
