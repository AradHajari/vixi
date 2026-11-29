"""p05_cron_wake on the real (patched) ticker loops, on a virtual clock.

Upstream's tests/cron/test_cron_ticker_drift.py pins the plain loop's contract by counting ``stop_event.wait`` calls (one
per cycle). p05 deliberately waits in short slices so a due job wakes the ticker on its second, so the call count differs;
the behaviour that contract protects is checked here instead: ticks stay at k * interval (no drift), an overrunning tick
re-baselines (no burst of zero-length cycles), and a job already due ends the wait at once.

Needs the patched upstream tree importable (PYTHONPATH=<patched hermes-agent>, its venv); skipped otherwise:
    PYTHONPATH=<up23p> HERMES_HOME=$(mktemp -d) <up23p>/.venv/bin/python -m pytest images/hermes-user/patches/test_cron_wake.py
"""
from __future__ import annotations

import json
import time as real_time
from unittest.mock import patch

import pytest

sp = pytest.importorskip("cron.scheduler_provider")
if "wait_until_due" not in open(sp.__file__, encoding="utf-8").read():
    pytest.skip("cron/scheduler_provider.py is not patched (run install.py on the tree first)", allow_module_level=True)

INTERVAL = 60.0


class _Clock:
    now = 100.0

    @classmethod
    def monotonic(cls):
        return cls.now


class _Stop:
    """Advances the virtual clock on every wait; stops once ``until`` virtual seconds have passed."""

    def __init__(self, until: float):
        self.until = 100.0 + until
        self.waits: list[float] = []

    def is_set(self):
        return _Clock.now >= self.until

    def wait(self, timeout=None):
        self.waits.append(timeout)
        _Clock.now += timeout
        return self.is_set()


def _drive(loop, home, monkeypatch, *, tick_cost, until):
    _Clock.now = 100.0
    monkeypatch.setattr(sp, "time", _Clock)
    monkeypatch.setenv("HERMES_HOME", str(home))
    ticks: list[float] = []

    def fake_tick(*args, **kwargs):
        ticks.append(_Clock.now)
        _Clock.now += tick_cost
        return 0

    (home / "cron").mkdir(exist_ok=True)
    stop = _Stop(until)
    provider = sp.InProcessCronScheduler()
    with patch.object(provider, "recover_interrupted", return_value=0), \
         patch("cron.scheduler.tick", side_effect=fake_tick), \
         patch("cron.jobs.record_ticker_heartbeat"), \
         patch("cron.jobs.clear_ticker_error"), \
         patch("cron.vixi_cron_wake._default_homes", return_value=[home]):
        provider.start(stop, interval=INTERVAL, profile_homes=None if loop == "single" else [("p1", home)])
    return ticks, stop


@pytest.mark.parametrize("loop", ["single", "multiplex"])
def test_ticks_stay_on_the_interval_grid(loop, tmp_path, monkeypatch):
    ticks, _ = _drive(loop, tmp_path, monkeypatch, tick_cost=0.25, until=20 * INTERVAL)
    offsets = [t - ticks[0] for t in ticks]
    assert len(ticks) == 20
    assert all(abs(o - k * INTERVAL) < 0.1 for k, o in enumerate(offsets)), offsets  # no +0.25 s per cycle


@pytest.mark.parametrize("loop", ["single", "multiplex"])
def test_overrun_rebaselines_instead_of_bursting(loop, tmp_path, monkeypatch):
    ticks, stop = _drive(loop, tmp_path, monkeypatch, tick_cost=1.7 * INTERVAL, until=8 * INTERVAL)
    gaps = [b - a for a, b in zip(ticks, ticks[1:])]
    assert gaps and all(g == pytest.approx(2.7 * INTERVAL) for g in gaps), gaps  # tick cost + one full interval
    assert all(w > 0 for w in stop.waits)


@pytest.mark.parametrize("loop", ["single", "multiplex"])
def test_a_due_job_wakes_the_ticker_at_once(loop, tmp_path, monkeypatch):
    (tmp_path / "cron").mkdir()
    due = real_time.time() - 1  # already due (epoch clock; the virtual clock only drives the ticker's deadline)
    (tmp_path / "cron/jobs.json").write_text(json.dumps({"jobs": [
        {"id": "j1", "enabled": True, "state": "scheduled", "next_run_at": due}]}), encoding="utf-8")
    ticks, _ = _drive(loop, tmp_path, monkeypatch, tick_cost=0.0, until=3 * INTERVAL)
    assert len(ticks) >= 2 and ticks[1] - ticks[0] < 2.0, ticks  # woke within a slice, not after 60 s
    # one wake per occurrence: afterwards the cadence is back to the interval
    assert all(b - a == pytest.approx(INTERVAL, abs=0.1) for a, b in zip(ticks[1:], ticks[2:])), ticks
