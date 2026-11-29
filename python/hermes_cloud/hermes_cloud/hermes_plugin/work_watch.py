"""Keeps the Work tools in step with the org context while the gateway runs (stdlib only).

One daemon thread long-polls the agent daemon (``GET /work/context/wait?rev=N``), which answers as soon as the user's
org or kind changes. Each answer reseeds ``org``, reconciles the tools (``work.sync``) and acknowledges the revision
(``POST /work/applied``), so the daemon can tell control "ready". An unreachable daemon is retried forever with a
capped backoff, so the gateway no longer needs the daemon to be up when the plugin loads. An older daemon without the
wait endpoint is polled on ``/work/context/fresh`` instead.
"""
from __future__ import annotations

import logging
import threading
from typing import Any

from . import client, org, work

log = logging.getLogger("hermes_cloud.work")

WAIT_S = 25
FALLBACK_POLL_S = 15.0
BACKOFF_MAX = 15.0
WARN_EVERY_S = 60.0

_thread: threading.Thread | None = None
_stop = threading.Event()
_start_lock = threading.Lock()


def step(rev: int) -> tuple[int, float]:
    """One poll. Returns (revision to ask for next, seconds to pause before the next poll). Raises on failure."""
    status, payload = client.call("GET", f"/work/context/wait?rev={rev}&timeout={WAIT_S}", timeout=WAIT_S + 5)
    if status == 404:  # daemon from before the long-poll: plain polling
        status, payload = client.call("GET", "/work/context/fresh", timeout=10)
        if status == 200 and isinstance(payload, dict):
            org.seed(payload)
            work.sync(payload)
            return rev, FALLBACK_POLL_S
        raise RuntimeError(f"HTTP {status}")
    if status != 200 or not isinstance(payload, dict):
        raise RuntimeError(f"HTTP {status}")
    new_rev = int(payload.get("rev") or 0)
    ctx = payload.get("context")
    if new_rev != rev and isinstance(ctx, dict):
        org.seed(ctx)
        in_org = work.sync(ctx)
        log.info("work tools: in_org=%s (%d tools)", in_org, len(work.registered()))
        try:
            client.call("POST", "/work/applied", {"rev": new_rev}, timeout=5)
        except Exception:  # noqa: BLE001 - the next poll re-acknowledges nothing; ready just waits for the 20 s loop
            pass
    return new_rev, 0.0


def _loop() -> None:
    rev, failures, last_warn = 0, 0, 0.0
    import time
    while not _stop.is_set():
        try:
            rev, pause = step(rev)
            failures = 0
        except Exception as exc:  # noqa: BLE001 - must never take the gateway down
            failures += 1
            now = time.monotonic()
            if now - last_warn >= WARN_EVERY_S:
                last_warn = now
                log.warning("hermes_cloud.work: org context unavailable (%s), retrying", exc)
            pause = min(2.0 ** (failures - 1), BACKOFF_MAX)
        if pause and _stop.wait(pause):
            break


def start() -> None:
    """Start the watcher once per process."""
    global _thread
    with _start_lock:
        if _thread is not None and _thread.is_alive():
            return
        _stop.clear()
        _thread = threading.Thread(target=_loop, name="hermes-cloud-work-watch", daemon=True)
        _thread.start()


def stop(join: float = 0) -> None:
    global _thread
    _stop.set()
    t = _thread
    if t is not None and join:
        t.join(join)
    if t is not None and not t.is_alive():
        _thread = None
