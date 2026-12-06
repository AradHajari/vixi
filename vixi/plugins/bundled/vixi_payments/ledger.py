"""The purchase ledger: one row per purchase and an append-only event journal.

SQLite (``plugin-data/vixi-payments/ledger.db`` in production). The journal rejects UPDATE and DELETE
with triggers, so the history the user reads cannot be rewritten by later code paths.

Statuses: ``pending`` (waiting for the user), ``approved`` (the agent may pay, until ``expires_at``),
``completed``, and the terminal ``refused`` (over a limit), ``declined`` (the user said no),
``canceled``, ``expired``, ``failed``. Pending, approved and completed purchases count against the
limits; an approval that runs out without a purchase stops counting.
"""

from __future__ import annotations

import json
import secrets
import sqlite3
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone, UTC
from typing import Any, Callable, Iterator, Optional
from contextlib import contextmanager

from .mandate import Usage

COMMITTED = ("pending", "approved", "completed")
OPEN = ("pending", "approved")
TERMINAL = ("completed", "refused", "declined", "canceled", "expired", "failed")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS purchases (
    id TEXT PRIMARY KEY,
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    status TEXT NOT NULL,
    route TEXT NOT NULL,
    merchant TEXT NOT NULL,
    domain TEXT NOT NULL,
    category TEXT NOT NULL,
    purpose TEXT NOT NULL,
    items TEXT NOT NULL DEFAULT '[]',
    amount_minor INTEGER NOT NULL,
    currency TEXT NOT NULL,
    final_minor INTEGER,
    reference TEXT,
    receipt_url TEXT,
    reason TEXT,
    expires_at REAL,
    session_id TEXT,
    details TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS purchases_created ON purchases(created_at);
CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_id TEXT NOT NULL,
    at REAL NOT NULL,
    kind TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '{}'
);
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'the payments journal is append-only'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'the payments journal is append-only'); END;
"""


@dataclass
class Purchase:
    id: str
    created_at: float
    updated_at: float
    status: str
    route: str
    merchant: str
    domain: str
    category: str
    purpose: str
    items: list
    amount_minor: int
    currency: str
    final_minor: Optional[int]
    reference: Optional[str]
    receipt_url: Optional[str]
    reason: Optional[str]
    expires_at: Optional[float]
    session_id: Optional[str]
    details: dict

    @classmethod
    def from_row(cls, row: sqlite3.Row | tuple, columns: list[str]) -> Purchase:
        data = dict(zip(columns, row))
        data["items"] = json.loads(data.get("items") or "[]")
        data["details"] = json.loads(data.get("details") or "{}")
        return cls(**data)

    @property
    def spend_minor(self) -> int:
        return self.final_minor if self.status == "completed" and self.final_minor is not None else self.amount_minor


def month_start(now: float) -> float:
    dt = datetime.fromtimestamp(now, tz=UTC)
    return datetime(dt.year, dt.month, 1, tzinfo=UTC).timestamp()


class Ledger:
    """Thread-safe ledger over one SQLite connection. ``clock`` is injectable for tests."""

    def __init__(self, connect: Callable[[], sqlite3.Connection], *, clock: Callable[[], float] = time.time):
        self._connect = connect
        self._conn: Optional[sqlite3.Connection] = None
        self._lock = threading.RLock()
        self.clock = clock

    # ---- plumbing -------------------------------------------------------------------------

    def _db(self) -> sqlite3.Connection:
        if self._conn is None:
            conn = self._connect()
            conn.executescript(_SCHEMA)
            conn.commit()
            self._conn = conn
        return self._conn

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        """One serialized write transaction: limit checks and the insert they guard see the same state."""
        with self._lock:
            db = self._db()
            db.execute("BEGIN IMMEDIATE")
            try:
                yield db
            except BaseException:
                db.rollback()
                raise
            else:
                db.commit()

    def _columns(self, cursor: sqlite3.Cursor) -> list[str]:
        return [c[0] for c in cursor.description]

    def _event(self, db: sqlite3.Connection, purchase_id: str, kind: str, detail: dict | None = None) -> None:
        db.execute("INSERT INTO events (purchase_id, at, kind, detail) VALUES (?, ?, ?, ?)",
                   (purchase_id, self.clock(), kind, json.dumps(detail or {}, sort_keys=True)))

    # ---- reads ----------------------------------------------------------------------------

    def expire_stale(self) -> None:
        now = self.clock()
        with self.transaction() as db:
            rows = db.execute("SELECT id, status FROM purchases WHERE status IN ('pending', 'approved') "
                              "AND expires_at IS NOT NULL AND expires_at <= ?", (now,)).fetchall()
            for pid, status in rows:
                db.execute("UPDATE purchases SET status = 'expired', updated_at = ?, reason = ? WHERE id = ?",
                           (now, f"The {status} purchase ran out of time before it was completed.", pid))
                self._event(db, pid, "expired", {"from": status})

    def get(self, purchase_id: str) -> Optional[Purchase]:
        with self._lock:
            cur = self._db().execute("SELECT * FROM purchases WHERE id = ?", (str(purchase_id),))
            row = cur.fetchone()
            return Purchase.from_row(row, self._columns(cur)) if row else None

    def recent(self, limit: int = 20) -> list[Purchase]:
        with self._lock:
            cur = self._db().execute("SELECT * FROM purchases ORDER BY created_at DESC, rowid DESC LIMIT ?",
                                     (max(1, min(int(limit), 500)),))
            cols = self._columns(cur)
            return [Purchase.from_row(r, cols) for r in cur.fetchall()]

    def open_purchases(self) -> list[Purchase]:
        with self._lock:
            cur = self._db().execute("SELECT * FROM purchases WHERE status IN ('pending', 'approved') "
                                     "ORDER BY created_at")
            cols = self._columns(cur)
            return [Purchase.from_row(r, cols) for r in cur.fetchall()]

    def events(self, purchase_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._db().execute("SELECT at, kind, detail FROM events WHERE purchase_id = ? ORDER BY seq",
                                      (purchase_id,)).fetchall()
        return [{"at": at, "kind": kind, "detail": json.loads(detail)} for at, kind, detail in rows]

    def usage(self, db: Optional[sqlite3.Connection] = None, *, currency: str) -> Usage:
        """This calendar month's (UTC) committed spend in *currency*."""
        db = db or self._db()
        cur = db.execute("SELECT * FROM purchases WHERE created_at >= ? AND currency = ? AND status IN "
                         "('pending', 'approved', 'completed')", (month_start(self.clock()), currency))
        cols = self._columns(cur)
        total, merchants, categories = 0, {}, {}
        for row in cur.fetchall():
            p = Purchase.from_row(row, cols)
            total += p.spend_minor
            merchants[p.domain] = merchants.get(p.domain, 0) + p.spend_minor
            categories[p.category] = categories.get(p.category, 0) + p.spend_minor
        return Usage(month_minor=total, merchant_minor=merchants, category_minor=categories)

    # ---- writes ---------------------------------------------------------------------------

    def insert(self, db: sqlite3.Connection, *, status: str, route: str, merchant: str, domain: str,
               category: str, purpose: str, items: list, amount_minor: int, currency: str,
               reason: Optional[str] = None, expires_at: Optional[float] = None,
               session_id: Optional[str] = None, details: Optional[dict] = None) -> str:
        pid = "pur_" + secrets.token_hex(8)
        now = self.clock()
        db.execute(
            "INSERT INTO purchases (id, created_at, updated_at, status, route, merchant, domain, category, purpose, "
            "items, amount_minor, currency, reason, expires_at, session_id, details) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (pid, now, now, status, route, merchant, domain, category, purpose, json.dumps(items), amount_minor,
             currency, reason, expires_at, session_id, json.dumps(details or {}, sort_keys=True)))
        self._event(db, pid, status, {"amount_minor": amount_minor, "currency": currency, "reason": reason})
        return pid

    def transition(self, purchase_id: str, *, expect: tuple[str, ...], status: str,
                   db: Optional[sqlite3.Connection] = None, **fields: Any) -> Optional[Purchase]:
        """Move a purchase from one of *expect* to *status*; ``None`` when it was not in *expect*."""
        allowed = {"final_minor", "reference", "receipt_url", "reason", "expires_at", "details"}
        unknown = set(fields) - allowed
        if unknown:
            raise ValueError(f"unknown purchase fields {sorted(unknown)}")

        def apply(conn: sqlite3.Connection) -> Optional[Purchase]:
            row = conn.execute("SELECT status FROM purchases WHERE id = ?", (purchase_id,)).fetchone()
            if row is None or row[0] not in expect:
                return None
            values = {k: (json.dumps(v, sort_keys=True) if k == "details" else v) for k, v in fields.items()}
            sets = ", ".join(["status = ?", "updated_at = ?"] + [f"{k} = ?" for k in values])
            conn.execute(f"UPDATE purchases SET {sets} WHERE id = ?",
                         (status, self.clock(), *values.values(), purchase_id))
            self._event(conn, purchase_id, status, {k: v for k, v in fields.items() if k != "details"})
            return True

        if db is not None:
            ok = apply(db)
        else:
            with self.transaction() as conn:
                ok = apply(conn)
        return self.get(purchase_id) if ok else None

    def note(self, purchase_id: str, kind: str, detail: dict | None = None) -> None:
        with self.transaction() as db:
            self._event(db, purchase_id, kind, detail)
