"""Wake the built-in cron ticker at a job's due second (Vixi image patch p05_cron_wake; UX-CONN-11).

Upstream's ticker sleeps a fixed ``interval`` (60 s) between ticks and ``on_jobs_changed`` is a no-op for the built-in
provider, so a one-shot "in 1 minute" fired 0-60 s late. ``wait_until_due`` replaces that sleep: it still ends at the
same deadline, but returns early once an enabled job's ``next_run_at`` has passed. Each second it only ``stat``s every
profile's ``cron/jobs.json``; the file is parsed again only when its stamp changes (a create/update/fire wrote it).

Each due occurrence ``(home, job id, next_run_at)`` wakes the ticker once: a job the tick could not fire (another
gateway holds the lock, it is still running) does not turn the 60 s cadence into a busy loop. Any error falls back to
upstream's plain ``stop_event.wait``. Upstream PR: "cron: wake built-in ticker at next due time".
"""
from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable

STEP_S = 1.0
_SKIP_STATES = ("paused", "completed", "disabled")
_woken: set[tuple[str, str, str]] = set()   # occurrences that already woke the ticker


def _ts(value: Any) -> float | None:
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        v = float(value)
        return v / 1000.0 if v > 1e12 else v
    try:
        dt = datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).timestamp()


def _default_homes() -> list[Path]:
    from hermes_constants import get_process_hermes_home  # noqa: PLC0415 - only inside the hermes tree
    home = Path(get_process_hermes_home())
    homes = [home]
    prof = home / "profiles"
    if prof.is_dir():
        homes += sorted(p for p in prof.iterdir() if p.is_dir())
    return homes


def _stamp(path: Path) -> tuple[int, int, int] | None:
    try:
        st = path.stat()
    except OSError:
        return None
    return st.st_mtime_ns, st.st_size, st.st_ino


def _candidates(files: Iterable[Path]) -> list[tuple[float, tuple[str, str, str]]]:
    """``(due epoch, occurrence key)`` of every runnable job (same filter as hermes_cloud.activity.next_cron_fire)."""
    out: list[tuple[float, tuple[str, str, str]]] = []
    for f in files:
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        jobs = data.get("jobs", []) if isinstance(data, dict) else data if isinstance(data, list) else []
        for job in jobs:
            if not isinstance(job, dict):
                continue
            if not job.get("enabled", True) or job.get("paused_at") or str(job.get("state") or "") in _SKIP_STATES:
                continue
            ts = _ts(job.get("next_run_at"))
            if ts is not None:
                out.append((ts, (str(f), str(job.get("id")), str(job.get("next_run_at")))))
    return sorted(out)


def wait_until_due(stop_event: Any, deadline: float, homes_fn: Callable[[], Iterable[Path]] | None = None, *,
                   clock: Callable[[], float] = time.monotonic) -> None:
    """Sleep until ``deadline``, ``stop_event`` is set, or a job falls due. ``deadline`` is on ``clock``: the ticker passes
    its own module's ``time.monotonic``, so the deadline and "now" always come from the same clock."""
    global _woken
    try:
        stamps: dict[Path, Any] = {}
        cands: list[tuple[float, tuple[str, str, str]]] = []
        while not stop_event.is_set():
            remaining = deadline - clock()
            if remaining <= 0:
                return
            files = [Path(h) / "cron" / "jobs.json" for h in (homes_fn() if homes_fn else _default_homes())]
            now_stamps = {f: _stamp(f) for f in files}
            if now_stamps != stamps:
                stamps, cands = now_stamps, _candidates(files)
                live = {k for _, k in cands}
                _woken &= live                       # bounded: forget occurrences that moved on
            now = time.time()
            due = {k for ts, k in cands if ts <= now and k not in _woken}
            if due:
                _woken |= due
                return
            upcoming = [ts - now for ts, k in cands if ts > now]
            step = min(STEP_S, remaining, *(upcoming[:1] or [STEP_S]))
            stop_event.wait(max(0.01, step))
    except Exception:  # noqa: BLE001 - never break the ticker: upstream's plain wait
        remaining = deadline - clock()
        if remaining > 0:
            stop_event.wait(remaining)
