"""The DLP log: what was found, where and what was done, never the matched text.

One row per finding event in ``plugin-data/vixi-dlp/dlp.db``. A value the model request carries on
every call of a session (the whole history is resent) is logged once per session, by fingerprint.
"""

from __future__ import annotations

import sqlite3
import threading
import time
from collections import Counter
from typing import Callable, Iterable, Optional

SURFACES: tuple[str, ...] = ("message", "model", "tool_call")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS hit (
    id INTEGER PRIMARY KEY,
    at REAL NOT NULL,
    surface TEXT NOT NULL,
    kind TEXT NOT NULL,
    action TEXT NOT NULL,
    count INTEGER NOT NULL,
    session_id TEXT NOT NULL DEFAULT '',
    tool TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS hit_at ON hit(at);
"""

_SEEN_PER_SESSION = 2000


class AuditLog:
    def __init__(self, connect: Callable[[], sqlite3.Connection], *, clock: Callable[[], float] = time.time):
        self._connect = connect
        self._clock = clock
        self._db: Optional[sqlite3.Connection] = None
        self._lock = threading.Lock()
        self._seen: dict[str, set] = {}

    def _conn(self) -> sqlite3.Connection:
        if self._db is None:
            self._db = self._connect()
            self._db.executescript(_SCHEMA)
        return self._db

    def record(self, surface: str, hits: Counter, actions: dict, *, session_id: str = "", tool: str = "") -> None:
        if not hits:
            return
        now = self._clock()
        with self._lock:
            db = self._conn()
            with db:
                db.executemany(
                    "INSERT INTO hit (at, surface, kind, action, count, session_id, tool) VALUES (?,?,?,?,?,?,?)",
                    [(now, surface, kind, actions.get(kind, "allow"), int(n), session_id, tool)
                     for kind, n in sorted(hits.items()) if n])

    def record_new(self, surface: str, fingerprints: Iterable[tuple[str, str]], actions: dict, *,
                   session_id: str = "") -> None:
        """Record only the values this session has not logged yet (model requests resend history)."""
        with self._lock:
            seen = self._seen.setdefault(session_id, set())
            fresh = [(k, fp) for k, fp in fingerprints if (k, fp) not in seen]
            if len(seen) > _SEEN_PER_SESSION:
                seen.clear()
            seen.update(fresh)
        self.record(surface, Counter(k for k, _ in fresh), actions, session_id=session_id)

    def summary(self, *, days: int = 7) -> list[tuple[str, str, str, int]]:
        """``(surface, kind, action, total)`` over the last ``days``, largest first."""
        since = self._clock() - days * 86400
        with self._lock:
            rows = self._conn().execute(
                "SELECT surface, kind, action, SUM(count) FROM hit WHERE at >= ? "
                "GROUP BY surface, kind, action ORDER BY SUM(count) DESC, surface, kind", (since,)).fetchall()
        return [(s, k, a, int(n)) for s, k, a, n in rows]
