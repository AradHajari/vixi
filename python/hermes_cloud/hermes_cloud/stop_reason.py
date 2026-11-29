"""Why the agent's process stopped: the owner's own action (sign-out, quitting the app, an update) versus a crash.

A run that was still going when the gateway went away used to end ``run.failed(instance_restarted)`` whatever the cause,
so a sign-out or an app update read as a crash ("Vixi restarted while working. Try again."). The desktop app (Tauri)
writes ``<node home>/stop-reason.json`` before it stops the node; the node (hermes_node/runner.py) copies the reason to
``$HERMES_HOME/vixi-stop-reason.json`` BEFORE it signals the gateway, and whoever ends the cut-off run afterwards reads it:

* the gateway's next start (``vixi_events.reset_stale_runs``, which consumes the file),
* this sidecar's run supervisor (a gateway that went away while the sidecar lives),
* the gateway's journal, which stamps ``stop_reason`` on the ``run.cancelled(restarted)`` of a clean drain.

The file is ``{"reason": "signed_out" | "app_quit" | "app_restarted", "at": <epoch s>}``. The words below are the
same as ``vixi_events.FAIL_MESSAGES`` (the gateway patch cannot import this package; a test keeps them in step) and
``RUN_FAILED_TEXT`` in packages/ui/src/lib/chat.ts. Every one of these runs is resumable: the chat's Continue picks the
turn up again (resume.py), nothing is re-sent.
"""
from __future__ import annotations

import json
import logging
import os
import time
from pathlib import Path

log = logging.getLogger("hermes_cloud.stop_reason")

FILE = "vixi-stop-reason.json"
#: A marker older than this is a leftover, never the cause of a crash that happens now.
MAX_AGE_S = 12 * 3600.0
#: The sidecar supervisor ends a run itself only while the sign-out/quit is this fresh (the gateway start has no limit
#: but MAX_AGE_S: a computer that was off for hours still tells why its turn stopped).
LIVE_AGE_S = 10 * 60.0

#: code -> plain words (what a client shows when it does not know the code). English; clients localize by the code.
FAILURES: dict[str, str] = {
    "signed_out": "Vixi stopped because you signed out. Nothing was lost. Press Continue to pick up where it left off.",
    "app_quit": "Vixi AI was closed while working. Nothing was lost. Press Continue to pick up where it left off.",
    "app_restarted": "Vixi AI was updated and restarted while working. Press Continue to pick up where it left off.",
}
#: Codes of a run that ended because the process went away; clients offer Continue (resume), never a re-send.
RESUMABLE = frozenset({"instance_restarted", "interrupted", *FAILURES})


def path(home: Path | str) -> Path:
    return Path(home) / FILE


def write(home: Path | str, reason: str, *, now: float | None = None) -> bool:
    """Record why the process is about to stop. Unknown reasons are not recorded (they stay a plain restart)."""
    if reason not in FAILURES:
        return False
    target = path(home)
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_suffix(".tmp")
        tmp.write_text(json.dumps({"reason": reason, "at": time.time() if now is None else now}), encoding="utf-8")
        os.replace(tmp, target)
        return True
    except OSError as exc:
        log.warning("stop_reason: could not write the marker: %s", exc)
        return False


def read(home: Path | str, *, now: float | None = None, max_age_s: float = MAX_AGE_S) -> tuple[str, float] | None:
    """``(reason, at)`` of a fresh marker, else None (missing, unreadable, unknown reason, or older than ``max_age_s``)."""
    try:
        data = json.loads(path(home).read_text(encoding="utf-8"))
        reason, at = str(data["reason"]), float(data["at"])
    except (OSError, ValueError, KeyError, TypeError):
        return None
    t = time.time() if now is None else now
    if reason not in FAILURES or t - at > max_age_s or at - t > 300:
        return None
    return reason, at


def failure(home: Path | str, *, now: float | None = None, max_age_s: float = MAX_AGE_S) -> tuple[str, str] | None:
    """``(code, plain words)`` for a run the process's stop cut off, from the marker; None when there is none."""
    hit = read(home, now=now, max_age_s=max_age_s)
    return (hit[0], FAILURES[hit[0]]) if hit else None


def clear(home: Path | str) -> None:
    try:
        path(home).unlink(missing_ok=True)
    except OSError:
        pass
