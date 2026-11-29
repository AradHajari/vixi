"""Fire scheduled jobs on the second they fall due, not up to a minute late (UX-CONN-11).

Both built-in ticker loops (``InProcessCronScheduler.start`` and ``_start_multiplex``; a Vixi instance runs the
multiplex one) end each cycle with ``stop_event.wait(max(0.0, next_tick - now))``: a fixed 60 s sleep that a newly
created or newly due job cannot shorten (``on_jobs_changed`` is a no-op for the built-in provider). Both now sleep
through ``cron.vixi_cron_wake.wait_until_due``: same deadline, but it returns as soon as a job's ``next_run_at``
passes (one ``stat`` per second per profile, a JSON parse only when jobs.json changes). After an early wake the seam
re-anchors ``next_tick`` to now: upstream adds the interval to the old deadline (``next_tick += wait_for``), which
would otherwise stretch the following idle sleep to almost two intervals. So idle cycles stay one interval (60 s)
apart and the ticker heartbeat keeps its cadence. Upstream PR: "cron: wake built-in ticker at next due time".
"""
from pathlib import Path

from install import Drift, must_contain, replace

FILE = "cron/scheduler_provider.py"
OLD = "            stop_event.wait(max(0.0, next_tick - now))\n"
NEW = ("            from cron.vixi_cron_wake import wait_until_due  # Vixi p05: fire at the due second\n"
       "            wait_until_due(stop_event, next_tick, None, clock=time.monotonic)\n"
       "            next_tick = min(next_tick, time.monotonic())  # Vixi p05: woke early -> next idle wait is one interval\n")


def apply(root: Path) -> list[Path]:
    path = root / FILE
    text = path.read_text(encoding="utf-8")
    if text.count(NEW) == 2 and OLD not in text:
        return [path]  # already applied
    path.write_text(replace(text, OLD, NEW, count=2), encoding="utf-8")
    return [path]


def verify(root: Path) -> None:
    must_contain(root / FILE, NEW)
    text = (root / FILE).read_text(encoding="utf-8")
    if text.count(NEW) != 2 or OLD in text:
        raise Drift(f"{FILE}: expected both ticker loops to wait through wait_until_due")
