"""Cross-device sessions on the instance (docs/handoffs/cross-device-contract.md, Sidecar section).

* ``SessionMeta``: the session's origin (cloud instance or a paired computer), first write wins, and the chat's
  devices (``session_devices``, docs/handoffs/devices-live-contract.md A), in ``$HERMES_HOME/vixi-session-meta.sqlite``.
  This process is the only writer; the gateway plugin reads the same file to pick a node tool's device
  (hermes_plugin/session_devices.py).
* ``stream``: ``GET /hermes-cloud/sessions/:id/stream`` SSE: journal rows after the cursor, then a 250 ms tail of the
  gateway's journal (patch p04, vixi-events.sqlite) until the client goes away. Frames carry the journaled payload.
* ``state``: active run, pending approvals, last seq, origin.
* ``SessionReporter``: keeps control's index a cache of the instance: run-state / meta / title / rename changes and
  deletes -> control ``POST /internal/instance/sessions`` (debounced), plus a periodic reconcile against control's
  ``GET /internal/instance/sessions``. Failed / cancelled runs are recorded in ``outcomes`` for ``/runs``.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import sqlite3
import time
from pathlib import Path
from typing import Any, AsyncIterator, Awaitable, Callable
from urllib.parse import unquote

from . import events_journal, outcomes, stop_reason
from .hermes_plugin.fsgate import FileGate
from .hermes_plugin.session_devices import device_removed, device_rows, devices_view

log = logging.getLogger("hermes_cloud.sessions")

POLL_S = 0.25
KEEPALIVE_S = 15.0
ACTIVE = ("running", "waiting_for_approval")
OSES = ("macos", "windows", "linux", "ios", "android", "web")
_UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


def unlisted_on_gateway(s: dict[str, Any]) -> bool:
    """Not a row of the chat list: archived / hidden by the user, or a helper's own session (a delegate_task child:
    upstream's ``source`` "subagent" / ``is_internal_child``, which its list endpoints omit too). A helper session that
    got a run row (QA-OTHER-2) must never show up as a chat."""
    return bool(s.get("archived") or s.get("hidden") or s.get("is_internal_child") or s.get("source") == "subagent")


def meta_path(home: Path) -> Path:
    return home / "vixi-session-meta.sqlite"


def validate_origin(o: Any) -> dict[str, Any]:
    """The contract's ``Origin`` (control validates the same shape: deviceId is a device UUID or null)."""
    if not isinstance(o, dict):
        raise ValueError("origin must be an object")
    kind, dev, name, os_ = o.get("kind"), o.get("deviceId"), o.get("name"), o.get("os")
    if kind not in ("cloud", "node"):
        raise ValueError("origin.kind must be cloud or node")
    if dev is not None and not (isinstance(dev, str) and _UUID.match(dev)):
        raise ValueError("origin.deviceId must be a device id or null")
    if kind == "node" and dev is None:
        raise ValueError("a node origin needs its deviceId")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 120:
        raise ValueError("origin.name (1-120 chars) is required")
    if os_ is not None and os_ not in OSES:
        raise ValueError(f"origin.os must be one of {', '.join(OSES)} or null")
    return {"kind": kind, "deviceId": dev.lower() if dev else None, "name": name.strip(), "os": os_}


DEVICE_STATES = ("connected", "disconnected")
DEVICE_ADDED_BY = ("origin", "user", "agent")
# lastUsedAt is stamped on every node call; re-report the row to control at most this often for a stamp alone.
USE_REPORT_EVERY_S = 60.0

_DEVICES_DDL = ("CREATE TABLE IF NOT EXISTS session_devices (session TEXT NOT NULL, device_id TEXT NOT NULL, "
                "state TEXT NOT NULL, added_by TEXT NOT NULL, added_at REAL NOT NULL, last_used_at REAL, "
                "is_default INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (session, device_id))")


# Devices removed for good (signed out / removed in Devices): a chat that started on one has no implied origin row.
_REMOVED_DDL = "CREATE TABLE IF NOT EXISTS removed_devices (device_id TEXT PRIMARY KEY, at REAL NOT NULL)"


class SessionMeta:
    def __init__(self, home: Path):
        self.path = meta_path(home)

    def _db(self) -> sqlite3.Connection:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        # Rollback journal, not WAL: the gateway (another unix user) opens it read-only and must not need the -shm file.
        db = sqlite3.connect(self.path, timeout=5)
        try:
            db.execute("CREATE TABLE IF NOT EXISTS meta (session TEXT PRIMARY KEY, origin TEXT NOT NULL, created REAL)")
            db.execute(_DEVICES_DDL)
            db.execute(_REMOVED_DDL)
        except Exception:
            db.close()
            raise
        return db

    @staticmethod
    def _origin(db: sqlite3.Connection, session_id: str) -> dict[str, Any] | None:
        row = db.execute("SELECT origin FROM meta WHERE session=?", (session_id,)).fetchone()
        return json.loads(row[0]) if row else None

    def get(self, session_id: str) -> dict[str, Any] | None:
        if not self.path.exists():
            return None
        db = self._db()
        try:
            return self._origin(db, session_id)
        finally:
            db.close()

    def set_origin(self, session_id: str, origin: Any) -> tuple[dict[str, Any], bool]:
        """First write wins: returns (stored origin, whether this call wrote it). A node origin connects its computer
        to the chat as the default device (``addedBy: origin``)."""
        o = validate_origin(origin)
        db = self._db()
        try:
            with db:
                cur = db.execute("INSERT OR IGNORE INTO meta VALUES (?, ?, ?)", (session_id, json.dumps(o), time.time()))
                if cur.rowcount == 1 and o["kind"] == "node":
                    self._connect(db, session_id, o["deviceId"], "origin", default=True)
            row = db.execute("SELECT origin FROM meta WHERE session=?", (session_id,)).fetchone()
        finally:
            db.close()
        return json.loads(row[0]), cur.rowcount == 1

    def forget(self, session_id: str) -> None:
        """The chat is gone (the gateway plugin only reads this file)."""
        if not self.path.exists():
            return
        db = self._db()
        try:
            with db:
                db.execute("DELETE FROM meta WHERE session=?", (session_id,))
                db.execute("DELETE FROM session_devices WHERE session=?", (session_id,))
        finally:
            db.close()

    # ---- session devices (contract A) ------------------------------------------------------------------------------
    def devices(self, session_id: str) -> dict[str, Any]:
        """``{devices: SessionDevice[], defaultDeviceId}``."""
        if not self.path.exists():
            return devices_view([])
        db = self._db()
        try:
            return devices_view(device_rows(db, session_id, self._origin(db, session_id)))
        finally:
            db.close()

    def _materialize(self, db: sqlite3.Connection, session_id: str) -> None:
        """Writes the implied origin row of a chat from before session devices, so a change keeps it."""
        if db.execute("SELECT 1 FROM session_devices WHERE session=? LIMIT 1", (session_id,)).fetchone():
            return
        o = self._origin(db, session_id)
        if isinstance(o, dict) and o.get("kind") == "node" and o.get("deviceId") and not device_removed(db, str(o["deviceId"]).lower()):
            created = db.execute("SELECT created FROM meta WHERE session=?", (session_id,)).fetchone()
            db.execute("INSERT INTO session_devices VALUES (?, ?, 'connected', 'origin', ?, NULL, 1)",
                       (session_id, str(o["deviceId"]).lower(), (created[0] if created and created[0] else time.time())))

    @staticmethod
    def _has_default(db: sqlite3.Connection, session_id: str) -> bool:
        return bool(db.execute("SELECT 1 FROM session_devices WHERE session=? AND state='connected' AND is_default=1",
                               (session_id,)).fetchone())

    def _set_default(self, db: sqlite3.Connection, session_id: str, device_id: str | None) -> None:
        db.execute("UPDATE session_devices SET is_default=CASE WHEN device_id=? THEN 1 ELSE 0 END WHERE session=?",
                   (device_id, session_id))

    def _connect(self, db: sqlite3.Connection, session_id: str, device_id: str, added_by: str, *,
                 default: bool = False) -> None:
        """Connected (kept: who first added it); the default when asked or when the chat has none."""
        db.execute("INSERT INTO session_devices VALUES (?, ?, 'connected', ?, ?, NULL, 0) "
                   "ON CONFLICT(session, device_id) DO UPDATE SET state='connected'",
                   (session_id, device_id, added_by, time.time()))
        db.execute("DELETE FROM removed_devices WHERE device_id=?", (device_id,))   # it is paired (again)
        if default or not self._has_default(db, session_id):
            self._set_default(db, session_id, device_id)

    def _drop_devices(self, db: sqlite3.Connection, where: str, args: tuple) -> tuple[list[str], list[str]]:
        """Deletes the matching device rows; a chat that loses its default gets the most recently used connected one.
        Returns (the chats whose rows changed, the device ids dropped)."""
        hit = db.execute(f"SELECT DISTINCT session, device_id FROM session_devices WHERE {where}", args).fetchall()
        gone = {str(r[1]) for r in hit}
        sessions = {str(r[0]) for r in hit}
        db.execute(f"DELETE FROM session_devices WHERE {where}", args)
        for sid in sessions:
            if not self._has_default(db, sid):
                nxt = db.execute("SELECT device_id FROM session_devices WHERE session=? AND state='connected' "
                                 "ORDER BY COALESCE(last_used_at, 0) DESC, added_at DESC LIMIT 1", (sid,)).fetchone()
                self._set_default(db, sid, nxt[0] if nxt else None)
        return sorted(sessions), sorted(gone)   # (chats, device ids)

    def forget_device(self, device_id: str) -> list[str]:
        """The device was removed for good: no chat keeps it (rows deleted, and chats that started on it lose their
        implied origin row), so the reporter stops sending it to control. Returns the chats to re-report."""
        dev = device_id.lower()
        db = self._db()
        try:
            with db:
                sessions, _ = self._drop_devices(db, "device_id=?", (dev,))
                db.execute("INSERT OR REPLACE INTO removed_devices VALUES (?, ?)", (dev, time.time()))
                implied = [str(r[0]) for r in db.execute("SELECT session FROM meta WHERE origin LIKE ?", (f"%{dev}%",))]
            return sorted(set(sessions) | set(implied))
        finally:
            db.close()

    def keep_devices(self, active: set[str]) -> list[str]:
        """Reconcile: drop the rows of every device control no longer lists (removed while this instance slept, or
        before removals cleaned up after themselves). ``active`` = the user's device ids. Returns the chats to re-report."""
        active = {a.lower() for a in active}
        if not active or not self.path.exists():
            return []   # an empty list is more likely a wrong answer than a user with no device at all
        db = self._db()
        try:
            with db:
                marks = ",".join("?" * len(active))
                sessions, gone = self._drop_devices(db, f"device_id NOT IN ({marks})", tuple(sorted(active)))
                known = {str(r[0]) for r in db.execute("SELECT device_id FROM removed_devices")}
                for sid, origin in db.execute("SELECT session, origin FROM meta WHERE origin LIKE '%node%'").fetchall():
                    try:   # chats that started on a removed computer and never got a row: their implied row goes too
                        dev = str(json.loads(origin).get("deviceId") or "").lower()
                    except (ValueError, AttributeError):
                        continue
                    if dev and dev not in active and dev not in known:
                        gone.append(dev)
                        sessions.append(str(sid))
                for dev in set(gone):
                    db.execute("INSERT OR REPLACE INTO removed_devices VALUES (?, ?)", (dev, time.time()))
            return sorted(set(sessions))
        finally:
            db.close()

    def connect(self, session_id: str, device_id: str, *, added_by: str = "user", default: bool = False) -> dict[str, Any]:
        """``PUT .../devices/:deviceId``: connect (``addedBy`` kept when the row exists), optionally as the default."""
        if added_by not in DEVICE_ADDED_BY:
            raise ValueError("added_by must be origin, user or agent")
        dev = device_id.lower()
        db = self._db()
        try:
            with db:
                self._materialize(db, session_id)
                self._connect(db, session_id, dev, added_by, default=default)
            return devices_view(device_rows(db, session_id, self._origin(db, session_id)))
        finally:
            db.close()

    def disconnect(self, session_id: str, device_id: str) -> dict[str, Any]:
        """``DELETE .../devices/:deviceId``: disconnected, row kept (the chat used it). A default moves to the most
        recently used connected device (else the most recently added one), or none is left."""
        dev = device_id.lower()
        db = self._db()
        try:
            with db:
                self._materialize(db, session_id)
                db.execute("UPDATE session_devices SET state='disconnected', is_default=0 WHERE session=? AND device_id=?",
                           (session_id, dev))
                if not self._has_default(db, session_id):
                    nxt = db.execute("SELECT device_id FROM session_devices WHERE session=? AND state='connected' "
                                     "ORDER BY COALESCE(last_used_at, 0) DESC, added_at DESC LIMIT 1", (session_id,)).fetchone()
                    self._set_default(db, session_id, nxt[0] if nxt else None)
            return devices_view(device_rows(db, session_id, self._origin(db, session_id)))
        finally:
            db.close()

    def copy_devices(self, source: str, target: str) -> None:
        """A branch of a chat starts with the chat's devices (rows, default and states as they are)."""
        db = self._db()
        try:
            with db:
                self._materialize(db, source)
                db.execute("DELETE FROM session_devices WHERE session=?", (target,))
                db.execute("INSERT INTO session_devices SELECT ?, device_id, state, added_by, added_at, last_used_at, "
                           "is_default FROM session_devices WHERE session=?", (target, source))
        finally:
            db.close()

    def use(self, session_id: str, device_id: str, *, at: float | None = None) -> bool:
        """A node tool call of this chat reached ``device_id``: stamp ``last_used_at``; a device the chat did not have yet
        is connected now (``addedBy: agent``, the default when the chat has none). A device the user disconnected stays
        disconnected (the plugin refuses those before the call). Returns whether control should hear about it (a new
        row, or the first stamp in USE_REPORT_EVERY_S)."""
        dev, now = device_id.lower(), at if at is not None else time.time()
        db = self._db()
        try:
            with db:
                self._materialize(db, session_id)
                row = db.execute("SELECT last_used_at FROM session_devices WHERE session=? AND device_id=?",
                                 (session_id, dev)).fetchone()
                if row is None:
                    self._connect(db, session_id, dev, "agent")
                db.execute("UPDATE session_devices SET last_used_at=? WHERE session=? AND device_id=?", (now, session_id, dev))
        finally:
            db.close()
        return row is None or row[0] is None or now - float(row[0]) >= USE_REPORT_EVERY_S


def sse_frame(seq: int, name: str, payload_json: str) -> bytes:
    return f"id: {seq}\nevent: {name}\ndata: {payload_json}\n\n".encode()


def cursor_from(query_after: Any, last_event_id: Any) -> int:
    """``Last-Event-ID`` wins over ``?after=``; both must be non-negative integers."""
    raw = last_event_id if last_event_id not in (None, "") else query_after
    try:
        return max(0, int(str(raw or 0).strip()))
    except ValueError:
        raise ValueError("after / Last-Event-ID must be a non-negative integer") from None


def _with_origin(db: sqlite3.Connection | None, origins: Any, session_id: str, seq: int, payload: str) -> str:
    """``run.started`` gets ``origin_device``: the device whose send started this run (live device marks on followers)."""
    try:
        at = prev = None
        if db is not None:
            row = db.execute("SELECT at FROM events WHERE session=? AND seq=?", (session_id, seq)).fetchone()
            at = float(row[0]) if row and row[0] is not None else None
            # The previous run's start: turns at or before it belong to that run, never to this one.
            row = db.execute("SELECT MAX(at) FROM events WHERE session=? AND name='run.started' AND seq<?", (session_id, seq)).fetchone()
            prev = float(row[0]) if row and row[0] is not None else None
        from .turn_origins import origin_for_started
        dev = origin_for_started(at if at is not None else time.time(), origins.for_session(session_id), after=prev)
        if not dev:
            return payload
        d = json.loads(payload)
        if not isinstance(d, dict):
            return payload
        d["origin_device"] = dev
        return json.dumps(d)
    except (sqlite3.Error, ValueError, TypeError):
        return payload


async def stream(home: Path, session_id: str, cursor: int, *, poll_s: float = POLL_S,
                 keepalive_s: float = KEEPALIVE_S) -> AsyncIterator[bytes]:
    """Replay after ``cursor``, then follow the session (it does not end at ``done``) until the client closes."""
    from .turn_origins import TurnOrigins  # late: turn_origins imports this module
    db = None
    origins = TurnOrigins(home)
    last_out = time.monotonic()
    yield b": ok\n\n"
    try:
        while True:
            if db is None:
                db = events_journal.connect(home)
            rows = events_journal.rows_after(db, session_id, cursor)
            for seq, name, payload in rows:
                cursor = int(seq)
                if name == "run.started":
                    payload = _with_origin(db, origins, session_id, cursor, payload)
                yield sse_frame(cursor, name, payload)
            if rows:
                last_out = time.monotonic()
                if len(rows) >= events_journal.PAGE_LIMIT:
                    continue
            elif time.monotonic() - last_out >= keepalive_s:
                last_out = time.monotonic()
                yield b": keepalive\n\n"
            await asyncio.sleep(poll_s)
    finally:
        if db is not None:
            db.close()


USER_TEXT_MAX = 20_000


def _user_text(content: Any) -> str:
    """Display text of a ``run.started`` ``user_message.content``: strings kept, ``text`` parts joined, image and other
    parts dropped (inline ``data:`` URLs never ride ``/state``). The ``<attachments>`` block stays: clients turn it into
    file chips. Capped: the bubble is display only, the stored transcript is the truth after the run."""
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        text = "\n".join(p["text"] for p in content
                         if isinstance(p, dict) and p.get("type") in ("text", "input_text") and isinstance(p.get("text"), str))
    else:
        text = ""
    return text[:USER_TEXT_MAX]


def state(home: Path, meta: SessionMeta, session_id: str, helper_cards: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """``helper_cards``: the open approval asks of this chat's helpers (the sidecar's ask book, swarm/asks.py). While any
    is open the chat says ``waiting_for_approval`` (SWARM.md §14.1), even when its own turn is over: every device then
    shows the needs-you state, and the cards ride ``pendingApprovals``."""
    run = events_journal.run_row(home, session_id)
    run_id, run_state, since = run if run else (None, None, 0.0)
    active = run_state in ACTIVE
    cut = None if active else events_journal.interrupted_row(home, session_id)
    # lastSeq first: while the run's run.started is not journaled yet (still queued), every row up to lastSeq belongs to
    # earlier runs, so followers may attach after it.
    last = events_journal.last_seq(home, session_id)
    start = events_journal.run_start(home, session_id, run_id) if active and run_id else None
    user = start[1].get("user_message") if start else None
    ts = start[1].get("ts") if start else None
    # Every open card of the active run, whether or not the runs table says waiting_for_approval (QA-163), plus the
    # helpers' open asks however old their run stamp is (a helper asks after the root turn ended: root-cause bug 1).
    pending = (events_journal.pending_approvals(home, session_id, run_id, since, from_seq=start[0] if start else None)
               if active and run_id else [])
    # Any open helper ask makes the chat wait (§14.1), also one stamped with the live run, which the journal already lists
    # in ``pending`` (review-instance #5): decided before the de-duplication, which only shapes pendingApprovals.
    waiting = bool(helper_cards)
    have = {c.get("request_id") for c in pending if c.get("request_id")}
    helpers = [c for c in helper_cards or [] if c.get("request_id") not in have]
    return {
        "sessionId": session_id,
        "activeRunId": run_id if active else None,
        "runState": "waiting_for_approval" if waiting else (run_state if active else "idle"),
        "pendingApprovals": pending + helpers,
        "lastSeq": last,
        "origin": meta.get(session_id),
        # A restart cut the last turn off and nothing newer ran: the chat shows the restart notice with Continue (even
        # when the process was killed and no boundary row was written). QA 2026-10-29 UX-PERM-6, resume.py.
        "interrupted": bool(cut and not (cut["run_id"] and run_id and cut["run_id"] != run_id)),
        # Why, when it was the owner's own sign-out / quit / update (stop_reason.py): the notice then says so.
        **({"interruptedReason": cut["reason"]} if cut and cut.get("reason") in stop_reason.FAILURES
           and not (cut["run_id"] and run_id and cut["run_id"] != run_id) else {}),
        "runStartSeq": start[0] if start else None,
        # timestamp = the run.started stamp: clients only match a stored user message at least this new to the run.
        "userMessage": ({"role": "user", "content": _user_text(user.get("content")),
                         "timestamp": ts if isinstance(ts, (int, float)) else None}
                        if isinstance(user, dict) else None),
    }


class SessionReporter:
    """Keeps control's session index a faithful cache of the instance (the instance alone decides which chats exist and
    what they are called).

    Sources of change: the gateway's runs table + journal (``scan``), meta writes (``touch``), the tunnel's answered
    ``DELETE`` / ``PATCH /api/sessions/:id`` and ``POST /v1/runs/:id/stop`` (``after_api``), and a periodic
    ``reconcile`` against control's index for anything done outside the tunnel (Telegram, CLI, the agent itself).

    ``post(body) -> status`` sends ``{"sessions": [...], "deleted": [...]}``. ``info(session_id)`` asks the gateway:
    ``{"gone": bool, "unlisted": bool, "title": str | None, "lastActive": epoch s | None}``, or None when it can't tell
    (keep the row, keep the last title). A chat the gateway answers 404 for is forgotten (its origin and run outcomes too) and reported as deleted,
    never as a row, so control can't resurrect it. An archived / hidden chat (``unlisted``) only leaves control's index:
    its origin and outcomes stay, so un-archiving it brings it back exactly as it was.
    ``index()`` / ``gateway_list()`` feed the reconcile. A failed post keeps everything for the next try.

    Threading: all state here lives on the event loop. sqlite work runs in worker threads: the journal read of
    ``scan`` and the queued writes of ``after_api`` / ``forget`` (``_defer``, drained before every scan and flush, in
    order, so a Stop's stamp lands before that run's outcome is recorded)."""

    DEBOUNCE_S = 1.0
    # The gateway first names a chat after its first words, then upgrades to the model's title a few seconds after
    # the turn: re-read the title this long after every run ends.
    TITLE_RECHECKS_S = (8.0, 30.0)
    RECONCILE_FIRST_S = 60.0
    RECONCILE_EVERY_S = 30 * 60.0
    RECONCILE_MIN_IDLE_MS = 120_000   # a chat younger than this may not be in the gateway list yet
    BATCH = 100

    _SESSION_PATH = re.compile(r"^/api/sessions/([^/]+)$")
    _STOP_PATH = re.compile(r"^/v1/runs/([^/]+)/stop$")
    _INTERRUPT_PATH = re.compile(r"^/v1/runs/([^/]+)/interrupt$")

    def __init__(self, home: Path, meta: SessionMeta, post: Callable[[dict[str, Any]], Awaitable[int]],
                 info: Callable[[str], Awaitable[dict[str, Any] | None]], *,
                 index: Callable[[], Awaitable[list[dict[str, Any]] | None]] | None = None,
                 gateway_list: Callable[[], Awaitable[list[dict[str, Any]] | None]] | None = None,
                 poll_s: float = 0.5, helper_waiting: Callable[[str], bool] | None = None):
        self.home, self.meta, self.post, self.info, self.poll_s = home, meta, post, info, poll_s
        # A helper's approval is open in this chat (swarm/asks.py): the row says waiting_for_approval, so control pushes
        # and every screen marks the chat, as for the chat's own approvals (SWARM.md §14.1). The ask book touches the
        # chat when an ask opens or settles.
        self.helper_waiting = helper_waiting
        self.index, self.gateway_list = index, gateway_list
        self.kick = asyncio.Event()
        self._dirty: set[str] = set()
        self._fork_of: dict[str, str] = {}   # fork -> the chat it came from, named on the fork's first report until control took it
        self._deleted: set[str] = set()
        self._rechecks: dict[str, list[float]] = {}
        self._reported_title: dict[str, str | None] = {}
        self._terminal: dict[str, tuple[str, str, float]] = {}   # sid -> (run_id, state, updated): outcome to re-record
        self._ending: dict[str, tuple[str, float]] = {}   # run_id -> (sid, monotonic deadline): a run a Stop / Send now is ending
        self._reported_active: dict[str, int] = {}
        self._io: list[Callable[[], None]] = []   # sqlite writes queued from the event loop, run off it in order
        self._run_mark = time.time() - 600   # catch up on the last few minutes after a sidecar restart
        self._next_reconcile = time.monotonic() + self.RECONCILE_FIRST_S

    # ---- inputs --------------------------------------------------------------------------------------------------
    def touch(self, session_id: str, *, title_recheck: bool = False) -> None:
        """Meta write, rename (or anything else): report this session soon.

        ``title_recheck``: the session has no run row the scan would follow (a cron job's own session), so also
        re-read its title shortly, the way ``scan`` does after a run ends: the gateway names it after its first turn."""
        if title_recheck:
            now = time.monotonic()
            self._rechecks[session_id] = [now + d for d in self.TITLE_RECHECKS_S]
        self._dirty.add(session_id)
        self.kick.set()

    def forked(self, child: str, parent: str) -> None:
        """A chat was forked from `parent`: its first report says so, so control puts it in the parent's workspace and project."""
        self._fork_of[child] = parent
        self.touch(child)

    def unlist(self, session_id: str) -> None:
        """The chat is out of the instance's list (archived / hidden): take it out of control's index, keep it here."""
        self._deleted.add(session_id)
        self._dirty.discard(session_id)
        self._rechecks.pop(session_id, None)
        self._reported_title.pop(session_id, None)
        self._reported_active.pop(session_id, None)
        self._terminal.pop(session_id, None)
        self.kick.set()

    def forget(self, session_id: str) -> None:
        """The chat is deleted on the instance: report it deleted and drop everything kept for it."""
        self.unlist(session_id)
        self._defer(lambda: self.meta.forget(session_id))
        self._defer(lambda: outcomes.forget(self.home, session_id))

    def _defer(self, write: Callable[[], None]) -> None:
        """Queues a sqlite write: never block the event loop (a locked db waits up to 5 s) or race the scan thread."""
        self._io.append(write)
        self.kick.set()

    def _run_io(self, writes: list[Callable[[], None]]) -> None:
        for w in writes:
            try:
                w()
            except sqlite3.Error as exc:
                log.warning("sessions: sqlite write failed: %s", exc)

    async def drain(self) -> None:
        """Runs the queued writes (worker thread)."""
        if self._io:
            writes, self._io = self._io, []
            await asyncio.to_thread(self._run_io, writes)

    def after_api(self, method: str, path: str, status: int) -> None:
        """Tunnel hook: the gateway answered a client request (deletes and renames bypass the sidecar otherwise)."""
        p = path.split("?", 1)[0]
        m = self._SESSION_PATH.match(p)
        if m:
            sid = unquote(m.group(1))
            if method == "DELETE" and status in (200, 202, 204, 404):   # 404: already gone
                self.forget(sid)
            elif method == "PATCH" and 200 <= status < 300:              # rename / archive / hide: re-read it
                self._deleted.discard(sid)                               # un-archive: a row again, not a delete
                self.touch(sid)
            return
        m = self._STOP_PATH.match(p)
        if m and method == "POST" and 200 <= status < 300:
            run_id, at = unquote(m.group(1)), time.time()
            self._defer(lambda: outcomes.note_stop(self.home, run_id, at))
            self._note_ending(run_id)
        m = self._INTERRUPT_PATH.match(p)
        if m and method == "POST" and 200 <= status < 300:
            run_id, at = unquote(m.group(1)), time.time()
            self._defer(lambda: outcomes.note_interrupt(self.home, run_id, at))
            self._note_ending(run_id)

    #: A run the person's Stop / Send now is ending: the session's single ``runs`` row is overwritten the moment the next
    #: message starts a run, so the scan alone could miss this run's end (its outcome then read as a plain success or "a step was
    #: interrupted"). Its own journaled events are read until it has a terminal one.
    ENDING_WINDOW_S = 60.0

    def _note_ending(self, run_id: str) -> None:
        try:
            sid = events_journal.session_of_run(self.home, run_id)
        except Exception:  # noqa: BLE001
            sid = None
        if sid:
            self._ending[run_id] = (sid, time.monotonic() + self.ENDING_WINDOW_S)

    # ---- scanning ------------------------------------------------------------------------------------------------
    def _read_runs(self) -> list[tuple[str, str, str, float]]:
        return list(events_journal.runs_since(self.home, self._run_mark))

    def _apply_runs(self, runs: list[tuple[str, str, str, float]]) -> list[tuple[str, str, str, float]]:
        """State only (event loop): marks moved sessions dirty, schedules title re-checks; returns outcomes to record."""
        now = time.monotonic()
        records: list[tuple[str, str, str, float]] = []
        for sid, rid, st, updated in runs:
            self._run_mark = max(self._run_mark, updated)
            if sid in self._deleted:
                continue
            self._dirty.add(sid)
            if st in ("completed", "failed", "cancelled"):
                self._rechecks[sid] = [now + d for d in self.TITLE_RECHECKS_S]
                # completed too: its server start / end feed "Worked for" (outcomes.timings_for)
                self._terminal[sid] = (rid, st, updated)
                records.append((sid, rid, st, updated))
        for rid, (sid, until) in list(self._ending.items()):
            if until < now or sid in self._deleted:
                self._ending.pop(rid, None)
            else:
                records.append((sid, rid, "ending", 0.0))
        for sid, due in list(self._rechecks.items()):
            if due and due[0] <= now:
                due.pop(0)
                self._dirty.add(sid)
                if sid in self._terminal:   # events journaled just after the state change land in the record too
                    records.append((sid, *self._terminal[sid]))
            if not due:
                self._rechecks.pop(sid, None)
                self._terminal.pop(sid, None)
        return records

    def _record(self, records: list[tuple[str, str, str, float]]) -> None:
        for sid, rid, st, updated in records:
            try:
                if st == "ending":   # see ENDING_WINDOW_S: the state is whatever the run's own terminal event says
                    st = outcomes.terminal_state(self.home, sid, rid)
                    if st is None:
                        continue
                    self._ending.pop(rid, None)
                    updated = None
                outcomes.record(self.home, sid, rid, st, updated=updated)
            except sqlite3.Error as exc:
                log.warning("sessions: outcome of %s not recorded: %s", rid, exc)

    def scan(self) -> None:
        """One synchronous scan (tests, tools): queued writes, journal, outcomes, all on the calling thread."""
        writes, self._io = self._io, []
        self._run_io(writes)
        self._record(self._apply_runs(self._read_runs()))

    async def scan_async(self, read: bool = True) -> None:
        """The loop's scan: sqlite in worker threads, state on the event loop. ``read=False``: the journal is unchanged
        (fsgate), so only the queued writes and the due title re-checks run."""
        await self.drain()
        records = self._apply_runs(await asyncio.to_thread(self._read_runs) if read else [])
        if records:
            await asyncio.to_thread(self._record, records)

    async def row(self, session_id: str) -> dict[str, Any] | None:
        """The session's index row, or None: deleted / unlisted on the gateway (then queued as deleted), or nothing at
        all is known about it right now (skipped)."""
        try:
            info = await self.info(session_id)
        except Exception:  # noqa: BLE001 - unknown: keep the row with its last title
            info = None
        if info and info.get("gone"):
            self.forget(session_id)
            return None
        if info and info.get("unlisted"):
            self.unlist(session_id)
            return None
        title = info.get("title") if info else self._reported_title.get(session_id)
        if isinstance(title, str) and re.match(r"\s*subagent\s*:", title, re.I):   # QA-022: a subagent's own chat is never a user chat
            self.unlist(session_id)
            return None
        run, (last_seq, last_at), origin, devices = await asyncio.to_thread(self._local_row, session_id)
        run_id, run_state, updated = run if run else (None, "idle", 0.0)
        if self.helper_waiting is not None:
            try:
                if self.helper_waiting(session_id):
                    run_state = "waiting_for_approval"
            except Exception:  # noqa: BLE001
                pass
        # The chat's real last activity: its runs / journal, or what the gateway says (chats from before the journal,
        # Telegram / cron chats). Never "now": a rename must not move an old chat to the top of every device's list.
        seen = max(updated, last_at, (info or {}).get("lastActive") or 0.0)
        last_active = int(seen * 1000) if seen else self._reported_active.get(session_id)
        if last_active is None:   # nothing known (gateway unreachable, no journal): skip; the next run / reconcile re-reports
            return None
        row = {"id": session_id, "title": title, "origin": origin,
               "runState": run_state, "runId": run_id, "lastSeq": last_seq, "lastActive": last_active,
               "devices": [{k: d[k] for k in ("deviceId", "state", "isDefault", "lastUsedAt")} for d in devices]}
        if session_id in self._fork_of:
            row["forkOf"] = self._fork_of[session_id]
        return row

    def _local_row(self, session_id: str):
        return (events_journal.run_row(self.home, session_id), events_journal.last_event(self.home, session_id),
                self.meta.get(session_id), self.meta.devices(session_id)["devices"])

    # ---- reporting -----------------------------------------------------------------------------------------------
    async def flush(self) -> bool:
        await self.drain()
        if not self._dirty and not self._deleted:
            return True
        batch = sorted(self._dirty)[:self.BATCH]
        rows: list[dict[str, Any]] = []
        for sid in batch:
            r = await self.row(sid)        # None: moved into _deleted by forget() / unlist(), or unknown (skipped)
            if r is not None:
                rows.append(r)
        gone = sorted(self._deleted)[:self.BATCH]
        body: dict[str, Any] = {}
        if rows:
            body["sessions"] = rows
        if gone:
            body["deleted"] = gone
        if not body:
            self._dirty.difference_update(batch)
            return True
        try:
            status = await self.post(body)
        except Exception as exc:  # noqa: BLE001
            log.warning("sessions: report failed: %s", exc)
            return False
        if status >= 300:
            log.warning("sessions: control answered %s", status)
            if 400 <= status < 500:   # a bad row would block every later report: drop it (the reconcile heals it)
                self._dirty.difference_update(batch)
                self._deleted.difference_update(gone)
            return False
        self._dirty.difference_update(batch)
        self._deleted.difference_update(gone)
        for r in rows:
            self._fork_of.pop(r["id"], None)
            self._reported_title[r["id"]] = r["title"]
            self._reported_active[r["id"]] = r["lastActive"]
        return True

    async def reconcile(self) -> None:
        """Heals drift between control's index and the gateway: chats deleted or renamed outside the tunnel, and rows
        written before this reporter knew about deletes. Only marks ids dirty; ``row()`` confirms each by a direct GET
        (404 / archived / hidden -> deleted), so a list difference alone never deletes anything."""
        if not (self.index and self.gateway_list):
            return
        ctl, gw = await self.index(), await self.gateway_list()
        if ctl is None or gw is None:
            return
        titles = {str(s["id"]): (s.get("title") or "").strip() for s in gw if isinstance(s, dict) and s.get("id")}
        old = time.time() * 1000 - self.RECONCILE_MIN_IDLE_MS
        for c in ctl:
            sid = c.get("id") if isinstance(c, dict) else None
            if not sid or sid in self._deleted:
                continue
            if sid not in titles:
                if (c.get("lastActive") or 0) < old:
                    self._dirty.add(sid)
            elif titles[sid] and titles[sid] != (c.get("title") or ""):
                self._dirty.add(sid)
        # Chats the gateway lists that control has never seen (written while this reporter was down, or before it
        # existed): report them, so every device's list catches up without waiting for a new run in each chat.
        known = {c.get("id") for c in ctl if isinstance(c, dict)}
        for s in gw:
            sid = str(s.get("id") or "") if isinstance(s, dict) else ""
            if sid and sid not in known and sid not in self._deleted and not unlisted_on_gateway(s):
                self._dirty.add(sid)
        if self._dirty:
            self.kick.set()

    async def loop(self) -> None:
        last_post = 0.0
        # Run rows come from the events journal: while its files are unchanged the 0.5 s tick reads nothing.
        gate = FileGate(events_journal.journal_path(self.home), max_quiet_s=30.0)
        while True:
            try:
                await self.scan_async(read=gate.due())
                if time.monotonic() >= self._next_reconcile:
                    self._next_reconcile = time.monotonic() + self.RECONCILE_EVERY_S
                    try:
                        await self.reconcile()
                    except Exception:  # noqa: BLE001
                        log.exception("sessions: reconcile failed")
                if self._dirty or self._deleted:
                    wait = self.DEBOUNCE_S - (time.monotonic() - last_post)
                    if wait > 0:
                        await asyncio.sleep(wait)
                        await self.scan_async()
                    await self.flush()
                    last_post = time.monotonic()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                log.exception("sessions: reporter tick failed")
            self.kick.clear()
            # Pending title re-checks are timers: tick at the fast interval until they are done.
            await gate.sleep(self.poll_s, busy=bool(self._rechecks or self._dirty or self._deleted or self._io), also=self.kick)


def archived_sessions(home: Path, limit: int = 100) -> list[dict[str, Any]]:
    """The person's archived chats, newest first, for the app's "Archived" section (``GET /hermes-cloud/sessions/archived``).

    Upstream's list endpoint leaves archived chats out and has no flag for them, so this reads ``state.db`` read-only
    (columns checked, so an older schema just answers ``[]``). Helper / hidden chats are never rows."""
    db = home / "state.db"
    if not db.is_file():
        return []
    limit = max(1, min(int(limit or 100), 200))
    try:
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=2.0)
    except sqlite3.Error:
        return []
    try:
        conn.execute("PRAGMA busy_timeout=2000")
        cols = {r[1] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()}
        if not {"id", "archived"} <= cols:
            return []
        want = [c for c in ("id", "title", "source", "started_at", "ended_at") if c in cols]
        where = ["archived = 1"]
        if "hidden" in cols:
            where.append("COALESCE(hidden, 0) = 0")
        if "is_internal_child" in cols:
            where.append("COALESCE(is_internal_child, 0) = 0")
        if "source" in cols:
            where.append("COALESCE(source, '') != 'subagent'")
        order = "COALESCE(ended_at, started_at) DESC" if {"ended_at", "started_at"} <= cols else "rowid DESC"
        rows = conn.execute(f"SELECT {', '.join(want)} FROM sessions WHERE {' AND '.join(where)} ORDER BY {order} LIMIT ?",
                            (limit,)).fetchall()
    except sqlite3.Error:
        return []
    finally:
        conn.close()
    out = []
    for r in rows:
        d = dict(zip(want, r))
        last = d.get("ended_at") or d.get("started_at")
        out.append({"id": str(d["id"]), "title": d.get("title") or None,
                    "last_active": float(last) if isinstance(last, (int, float)) else None, "archived": True})
    return out
