"""Which device sent each user turn (FEATURES C4, QA UX-CHAT-5).

The edge stamps the signed-in device on every proxied request (``x-hermes-device``, set from the device-bound token and
never taken from the client), so the sidecar records ``(session, time, device)`` when a chat send reaches the gateway.
The pinned upstream returns no per-message metadata, so history rows are matched to turns by time:

* ``assign``: each user row takes the latest unused turn after the previous user row and at most ``skew`` seconds after
  its own timestamp (the turn row is written just before the gateway stores the message). It gets
  ``vixi_origin: {"deviceId": ...}``. Telegram / WhatsApp / scheduled rows have no turn, so they get no mark.
* ``origin_for_started``: the same lookup for the live ``run.started`` event (``origin_device`` on ``/stream``).

Rows live in the sidecar-owned ``vixi-session-meta.sqlite`` (table ``turns``; the gateway never reads it). A turn row is
kept when the gateway accepted the send and dropped when it refused it (409 ``run_active``, errors), and a deleted
chat forgets its rows. Device names are not stored: clients look them up in ``/v1/devices`` when they show the chat.
"""
from __future__ import annotations

import json
import logging
import re
import sqlite3
import time
from collections import deque
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Iterable

from .idempotency import CHAT_PATH, header
from .sessions import _UUID, meta_path

log = logging.getLogger("hermes_cloud.turn_origins")

SKEW_S = 2.0
STARTED_WINDOW_S = 120.0
MAX_PER_SESSION = 5000
SESSION_PATH = re.compile(r"^/api/sessions/([^/]+)$")
MESSAGES_PATH = re.compile(r"^/api/sessions/([^/]+)/messages$")


def _ts(v: Any) -> float | None:
    """A message timestamp (epoch seconds, epoch ms, or ISO 8601) as epoch seconds."""
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        f = float(v)
        return f / 1000.0 if f > 1e11 else f
    if isinstance(v, str) and v.strip():
        try:
            return _ts(float(v))
        except ValueError:
            pass
        try:
            return datetime.fromisoformat(v.strip().replace("Z", "+00:00")).timestamp()
        except ValueError:
            return None
    return None


def assign(rows: list[dict], turns: Iterable[tuple[float, str]], skew: float = SKEW_S) -> list[dict]:
    """Marks user rows with the device of their turn (in place; also returned). Pure.

    Each user message takes the latest unused turn after the previous user message and at most ``skew`` after its own
    time (a claimed turn that never got stored is superseded by the next one). Both lists are sorted, so one forward walk
    with a window of open turns does it in linear time: turns enter on the right as the upper bound advances, leave on
    the left once they are no newer than the previous message, and the newest one is taken from the right."""
    ordered = sorted(turns)
    users = [(t, i) for i, r in enumerate(rows) if isinstance(r, dict) and r.get("role") == "user" and (t := _ts(r.get("timestamp"))) is not None]
    users.sort()
    window: deque[tuple[float, str]] = deque()
    nxt = 0
    prev = float("-inf")
    for ts, i in users:
        while nxt < len(ordered) and ordered[nxt][0] <= ts + skew:
            window.append(ordered[nxt])
            nxt += 1
        while window and window[0][0] <= prev:
            window.popleft()
        if window:
            rows[i]["vixi_origin"] = {"deviceId": window.pop()[1]}
        prev = ts
    return rows


def origin_for_started(ts: float, turns: Iterable[tuple[float, str]], skew: float = SKEW_S,
                       after: float | None = None) -> str | None:
    """The device of the turn that started a run at ``ts``: the latest turn shortly before it and newer than ``after`` (the
    previous ``run.started`` in this chat), so a run with no send of its own (a scheduled or other-platform message, an
    internal prompt) does not borrow the turn an earlier run already used. None when there is no such turn."""
    lo = ts - STARTED_WINDOW_S
    best: tuple[float, str] | None = None
    for at, dev in turns:
        if lo <= at <= ts + skew and (after is None or at > after) and (best is None or at > best[0]):
            best = (at, dev)
    return best[1] if best else None


class _TurnClaim:
    """``accept()`` keeps the turn row; ``release()`` (until accepted) deletes it. Same contract as idempotency._Claim."""

    def __init__(self, on_accept: Callable[[], None] | None = None, on_release: Callable[[], None] | None = None) -> None:
        self._on_accept, self._on_release, self._done = on_accept, on_release, False

    def accept(self) -> None:
        if self._done:
            return
        self._done = True
        if self._on_accept:
            self._on_accept()

    def release(self) -> None:
        if self._done:
            return
        self._done = True
        if self._on_release:
            self._on_release()


class TurnOrigins:
    def __init__(self, home: Path, *, now: Callable[[], float] = time.time) -> None:
        self.path = meta_path(home)
        self.now = now

    def _db(self) -> sqlite3.Connection:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        # Rollback journal, not WAL (as SessionMeta): the gateway opens this file read-only.
        db = sqlite3.connect(self.path, timeout=5)
        try:
            db.execute("CREATE TABLE IF NOT EXISTS turns (session TEXT NOT NULL, at REAL NOT NULL, device TEXT NOT NULL, PRIMARY KEY(session, at))")
        except Exception:
            db.close()
            raise
        return db

    # ------------------------------------------------------------------ store
    def begin(self, session: str, device: str | None) -> _TurnClaim | None:
        """Records a turn about to reach the gateway. None when there is no valid device id (nothing recorded)."""
        if not session or not isinstance(device, str) or not _UUID.match(device):
            return None
        dev = device.lower()
        try:
            db = self._db()
            try:
                with db:
                    at = self.now()
                    # Same session and timestamp (two sends in one clock tick): nudge so both rows survive.
                    while db.execute("SELECT 1 FROM turns WHERE session=? AND at=?", (session, at)).fetchone():
                        at += 1e-6
                    db.execute("INSERT INTO turns VALUES (?, ?, ?)", (session, at, dev))
                    db.execute(
                        "DELETE FROM turns WHERE session=? AND at NOT IN (SELECT at FROM turns WHERE session=? ORDER BY at DESC LIMIT ?)",
                        (session, session, MAX_PER_SESSION))
            finally:
                db.close()
        except sqlite3.Error as exc:
            log.warning("turn origins: could not record a turn: %s", exc)
            return None
        return _TurnClaim(on_release=lambda: self._drop(session, at))

    def _drop(self, session: str, at: float) -> None:
        try:
            db = self._db()
            try:
                with db:
                    db.execute("DELETE FROM turns WHERE session=? AND at=?", (session, at))
            finally:
                db.close()
        except sqlite3.Error as exc:
            log.warning("turn origins: could not drop a turn: %s", exc)

    def for_session(self, session: str) -> list[tuple[float, str]]:
        if not self.path.exists():
            return []
        try:
            db = self._db()
            try:
                return [(float(a), str(d)) for a, d in db.execute("SELECT at, device FROM turns WHERE session=? ORDER BY at", (session,))]
            finally:
                db.close()
        except sqlite3.Error:
            return []

    def forget(self, session: str) -> None:
        if not self.path.exists():
            return
        try:
            db = self._db()
            try:
                with db:
                    db.execute("DELETE FROM turns WHERE session=?", (session,))
            finally:
                db.close()
        except sqlite3.Error as exc:
            log.warning("turn origins: could not forget %s: %s", session, exc)

    # ------------------------------------------------------------------ tunnel hooks
    def claim_for_request(self, method: str, path: str, headers: dict | None) -> _TurnClaim | None:
        """Tunnel hook: a chat send records its turn; deleting a chat forgets its turns once the gateway agreed."""
        m_up = method.upper()
        p = path.split("?", 1)[0].rstrip("/")
        if m_up == "POST":
            m = CHAT_PATH.match(p)
            return self.begin(m.group(1), header(headers, "x-hermes-device")) if m else None
        if m_up == "DELETE":
            m = SESSION_PATH.match(p)
            if m:
                sid = m.group(1)
                return _TurnClaim(on_accept=lambda: self.forget(sid))
        return None

    def messages_filter(self, method: str, path: str) -> Callable[[bytes], bytes] | None:
        """Tunnel hook: ``GET /api/sessions/:id/messages`` gets ``vixi_origin`` on user rows. Anything odd: the original bytes."""
        if method.upper() != "GET":
            return None
        m = MESSAGES_PATH.match(path.split("?", 1)[0].rstrip("/"))
        if not m:
            return None
        sid = m.group(1)

        def apply(raw: bytes) -> bytes:
            turns = self.for_session(sid)
            if not turns:
                return raw
            data = json.loads(raw)
            rows = data if isinstance(data, list) else next(
                (data[k] for k in ("data", "messages", "items") if isinstance(data, dict) and isinstance(data.get(k), list)), None)
            if rows is None:
                return raw
            assign(rows, turns)
            return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
        return apply
