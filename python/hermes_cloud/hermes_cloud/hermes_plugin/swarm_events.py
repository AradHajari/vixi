"""``swarm.*`` events onto the ROOT session's chat stream and journal (docs/SWARM.md §6). Stdlib only.

Two ways onto the stream, tried in order:

1. Inside the gateway, while the root session has a live session-chat run in this process: the run's own event queue
   (``gateway/platforms/vixi_swarm_events.py``, installed by patch p09). ``enqueue`` journals the payload (p04) before it is
   delivered, so the device that sent the turn sees it on its open response and every other device sees it on
   ``/stream``.
2. Otherwise (no live run, the sidecar, a test): one row straight into the journal (``vixi-events.sqlite``), with the
   same ``BEGIN IMMEDIATE`` + ``seq = MAX+1`` as ``vixi_events.fail_run``. Followers tail the journal every 250 ms
   (sessions.stream), and a reload replays it. A live queue that later writes the same seq moves past it (p04 handles
   the IntegrityError), so the two writers never lose a row.

Fail-soft everywhere: an event is observation; a journal that is busy or missing never breaks a tool call or a turn.
``swarm.run`` is throttled to one per second per run AND member unless the run's or that member's status changed (the
trailing one per member goes out from ``flush()``, called by the gateway control thread and the sidecar watcher).
"""
from __future__ import annotations

import json
import logging
import os
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Callable

log = logging.getLogger("hermes_cloud.swarm")

BODY_MAX = 2048          # message bodies on the stream (the full body stays in swarm.db)
RUN_THROTTLE_S = 1.0
_JOURNAL_DDL = ("CREATE TABLE IF NOT EXISTS events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, "
                "PRIMARY KEY(session, seq))")


def home() -> Path:
    return Path(os.environ.get("HERMES_HOME", "/opt/data"))


def journal_path(h: Path | None = None) -> Path:
    return (h or home()) / "vixi-events.sqlite"


def journal_append(session_id: str, name: str, payload: dict[str, Any], *, h: Path | None = None) -> int | None:
    """Append one event row; returns its seq (None on any failure). The payload gets ``session_id``, ``seq``, ``ts``."""
    if not session_id:
        return None
    try:
        db = sqlite3.connect(journal_path(h), timeout=5, isolation_level=None)
    except sqlite3.Error:
        return None
    try:
        db.execute("PRAGMA busy_timeout=5000")
        db.execute(_JOURNAL_DDL)
        db.execute("BEGIN IMMEDIATE")
        try:
            seq = int(db.execute("SELECT COALESCE(MAX(seq), 0) FROM events WHERE session=?",
                                 (session_id,)).fetchone()[0] or 0) + 1
            now = time.time()
            body = {**payload, "session_id": session_id, "seq": seq, "ts": now}
            db.execute("INSERT INTO events VALUES (?, ?, ?, ?, ?)",
                       (session_id, seq, name, json.dumps(body, ensure_ascii=False, default=str), now))
            db.execute("COMMIT")
            return seq
        except BaseException:
            db.execute("ROLLBACK")
            raise
    except sqlite3.Error as exc:
        log.debug("swarm: journal append %s failed: %s", name, exc)
        return None
    finally:
        db.close()


def live_enqueue(session_id: str, name: str, payload: dict[str, Any]) -> bool:
    """Gateway only: put the event on the session's live run queue (patch p09). False when there is none."""
    try:
        from gateway.platforms import vixi_swarm_events as vixi_swarm  # type: ignore[import-not-found]
    except Exception:  # noqa: BLE001 - outside the gateway, or an image without p09
        return False
    try:
        return bool(vixi_swarm.emit(session_id, name, dict(payload)))
    except Exception:  # noqa: BLE001
        return False


def live_run(session_id: str) -> str | None:
    """Gateway only: the session's live run id (patch p09), or None (no live run, outside the gateway, older image)."""
    try:
        from gateway.platforms import vixi_swarm_events as vixi_swarm  # type: ignore[import-not-found]
    except Exception:  # noqa: BLE001
        return None
    fn = getattr(vixi_swarm, "live_run", None)
    try:
        run = fn(session_id) if callable(fn) else None
    except Exception:  # noqa: BLE001
        return None
    return run if isinstance(run, str) and run else None


def default_sink(session_id: str, name: str, payload: dict[str, Any]) -> None:
    if live_enqueue(session_id, name, payload):
        return
    if journal_append(session_id, name, payload) is None:
        time.sleep(0.05)   # a busy journal (another writer's transaction): one more try, then say so
        if journal_append(session_id, name, payload) is None:
            log.warning("swarm: event %s for %s was not journaled", name, session_id[:8])


class Emitter:
    """Process-wide emitter. ``sink(session, name, payload)`` is replaceable (the sidecar routes through the gateway
    channel so the sender's open response carries the event too; tests capture).

    ``swarm.run`` is throttled PER MEMBER (§14.2, instance.md fact 9): one held-back payload per ``(run, member id)``
    (``None`` = a run-level update), at most one send per key per ``RUN_THROTTLE_S``. A change of the run's status or
    of that member's status goes out at once; the trailing payload of each key goes out from ``flush()``. Run-level
    fields (status, spend, counts) of a held payload are refreshed from the newest ``swarm.run`` of its run when it is
    sent, so a held member update never carries an older run status than one already sent."""

    def __init__(self, sink: Callable[[str, str, dict[str, Any]], None] | None = None):
        self.sink = sink or default_sink
        self._lock = threading.Lock()
        self._last_run: dict[tuple[str, str | None], tuple[float, str | None]] = {}  # key -> (sent at, member status)
        self._run_status: dict[str, str] = {}                                     # run id -> last sent run status
        self._run_latest: dict[str, dict[str, Any]] = {}                           # run id -> newest run-level fields
        self._pending_run: dict[tuple[str, str | None], tuple[str, dict[str, Any]]] = {}  # key -> (session, payload)

    @staticmethod
    def _member_key(payload: dict[str, Any]) -> tuple[str | None, str | None]:
        m = payload.get("member")
        if isinstance(m, dict) and m.get("id"):
            return str(m["id"]), (str(m["status"]) if m.get("status") is not None else None)
        return None, None

    def emit(self, session_id: str | None, name: str, payload: dict[str, Any], *, force: bool = False) -> None:
        if not session_id:
            return
        if name == "swarm.run":
            rid = str(payload.get("run_id") or "")
            mid, mstatus = self._member_key(payload)
            key = (rid, mid)
            now = time.monotonic()
            with self._lock:
                self._run_latest[rid] = {k: v for k, v in payload.items() if k != "member"}
                last = self._last_run.get(key)
                same = (last is not None and self._run_status.get(rid) == str(payload.get("status"))
                        and last[1] == mstatus)
                if not force and same and now - last[0] < RUN_THROTTLE_S:
                    self._pending_run[key] = (session_id, payload)
                    return
                self._last_run[key] = (now, mstatus)
                self._run_status[rid] = str(payload.get("status"))
                self._pending_run.pop(key, None)
                if len(self._last_run) > 2000:
                    self._last_run = dict(list(self._last_run.items())[-500:])
                for d in (self._run_status, self._run_latest):
                    if len(d) > 500:
                        for k in list(d)[:-200]:
                            d.pop(k, None)
        self._send(session_id, name, payload)

    def flush(self) -> None:
        """Send held-back ``swarm.run`` events whose second is up (one per run and member)."""
        now = time.monotonic()
        due: list[tuple[str, dict[str, Any]]] = []
        with self._lock:
            for key, (sid, payload) in list(self._pending_run.items()):
                last = self._last_run.get(key)
                if not last or now - last[0] >= RUN_THROTTLE_S:
                    self._pending_run.pop(key, None)
                    latest = self._run_latest.get(key[0])
                    if latest:
                        payload = {**payload, **latest, **({"member": payload["member"]} if "member" in payload else {})}
                    due.append((sid, payload))
                    self._last_run[key] = (now, self._member_key(payload)[1])
                    self._run_status[key[0]] = str(payload.get("status"))
        for sid, payload in due:
            self._send(sid, "swarm.run", payload)

    def _send(self, session_id: str, name: str, payload: dict[str, Any]) -> None:
        try:
            self.sink(session_id, name, stream_payload(name, payload))
        except Exception:  # noqa: BLE001 - observation only
            log.debug("swarm: emit %s failed", name, exc_info=True)


def stream_payload(name: str, payload: dict[str, Any]) -> dict[str, Any]:
    """On the session stream ``run_id`` is the API (chat) run: the queue stamps it and replay filters on it. The
    swarm run therefore travels as ``swarm_run_id`` (also inside a ``message`` / ``item``)."""
    if not name.startswith("swarm."):
        return payload
    out = dict(payload)
    if "run_id" in out:
        out["swarm_run_id"] = out.pop("run_id")
    for k in ("message", "item"):
        if isinstance(out.get(k), dict) and "run_id" in out[k]:
            inner = dict(out[k])
            inner["swarm_run_id"] = inner.pop("run_id")
            out[k] = inner
    return out


EMITTER = Emitter()


def clip(text: Any, n: int = BODY_MAX) -> str:
    s = "" if text is None else str(text)
    return s if len(s) <= n else s[: n - 1] + "…"
