"""Session event replay for every device (patches/p04, vixi_events.py).

The gateway patch journals every session-chat event to ``$HERMES_HOME/vixi-events.sqlite`` with a session-monotonic
``seq`` before delivering it. ``page`` serves ``GET /hermes-cloud/sessions/{id}/events?after=<seq>`` from that file so a
reloaded or second device replays exactly what the live stream carried.
"""
from __future__ import annotations

import json
import logging
import sqlite3
import time
from pathlib import Path
from typing import Any

from . import stop_reason

log = logging.getLogger("hermes_cloud.events")
PAGE_LIMIT = 500


def journal_path(home: Path) -> Path:
    return home / "vixi-events.sqlite"


def _connect(home: Path) -> sqlite3.Connection | None:
    path = journal_path(home)
    if not path.exists():
        return None
    db = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=5)
    try:
        db.execute("PRAGMA query_only=1")
    except Exception:
        db.close()
        raise
    return db


def page(home: Path, session_id: str, after: Any, limit: int = PAGE_LIMIT) -> dict[str, Any]:
    """Same shape as the gateway's ``vixi_events.event_page``; empty when there is no journal yet."""
    try:
        cursor = max(0, int(after or 0))
    except (TypeError, ValueError):
        raise ValueError("after must be a non-negative integer") from None
    db = _connect(home)
    rows: list[tuple[int, str, str]] = []
    if db is not None:
        try:
            rows = db.execute("SELECT seq, name, payload FROM events WHERE session=? AND seq>? ORDER BY seq LIMIT ?",
                              (session_id, cursor, limit + 1)).fetchall()
        except sqlite3.Error as exc:
            log.warning("events: journal read failed: %s", exc)
        finally:
            db.close()
    body = rows[:limit]
    return {"version": 1, "session_id": session_id,
            "events": [{"event": r[1], "data": json.loads(r[2])} for r in body],
            "cursor": body[-1][0] if body else cursor, "has_more": len(rows) > limit}


# ---- cross-device sessions (docs/handoffs/cross-device-contract.md, Sidecar) --------------------------------------
def connect(home: Path) -> sqlite3.Connection | None:
    return _connect(home)


def rows_after(db: sqlite3.Connection | None, session_id: str, cursor: int,
               limit: int = PAGE_LIMIT) -> list[tuple[int, str, str]]:
    """Raw ``(seq, name, payload_json)`` after ``cursor`` (``/stream`` serves the payload verbatim)."""
    if db is None:
        return []
    try:
        return db.execute("SELECT seq, name, payload FROM events WHERE session=? AND seq>? ORDER BY seq LIMIT ?",
                          (session_id, cursor, limit)).fetchall()
    except sqlite3.Error as exc:  # no table yet / busy: the next poll tries again
        log.debug("events: tail read failed: %s", exc)
        return []


def _query(home: Path, sql: str, args: tuple) -> list[tuple]:
    db = _connect(home)
    if db is None:
        return []
    try:
        return db.execute(sql, args).fetchall()
    except sqlite3.Error:
        return []
    finally:
        db.close()


def last_seq(home: Path, session_id: str) -> int:
    rows = _query(home, "SELECT COALESCE(MAX(seq), 0) FROM events WHERE session=?", (session_id,))
    return int(rows[0][0] or 0) if rows else 0


def run_start(home: Path, session_id: str, run_id: str) -> tuple[int, dict[str, Any]] | None:
    """``(seq, payload)`` of ``run_id``'s ``run.started`` row (the newest 20 starts of the session), or None."""
    for seq, payload in _query(home, "SELECT seq, payload FROM events WHERE session=? AND name='run.started' "
                                     "ORDER BY seq DESC LIMIT 20", (session_id,)):
        try:
            d = json.loads(payload)
        except ValueError:
            continue
        if isinstance(d, dict) and d.get("run_id") == run_id:
            return int(seq), d
    return None


def run_row(home: Path, session_id: str) -> tuple[str, str, float] | None:
    """``(run_id, state, updated)`` from the gateway's ``runs`` table (patch p04), or None."""
    rows = _query(home, "SELECT run_id, state, updated FROM runs WHERE session=?", (session_id,))
    return (rows[0][0], rows[0][1], float(rows[0][2] or 0)) if rows else None


def terminal_event(home: Path, session_id: str, run_id: str) -> tuple[str, dict[str, Any]] | None:
    """``(name, payload)`` of the terminal event (``run.completed|failed|cancelled``) journaled for ``run_id``, or None."""
    rows = _query(home, "SELECT name, payload FROM events WHERE session=? AND name IN ('run.completed', 'run.failed', "
                        "'run.cancelled') AND json_extract(payload, '$.run_id')=? ORDER BY seq DESC LIMIT 1",
                  (session_id, run_id))
    if not rows:
        return None
    try:
        payload = json.loads(rows[0][1] or "{}")
    except ValueError:
        payload = {}
    return str(rows[0][0]), payload if isinstance(payload, dict) else {}


def session_of_run(home: Path, run_id: str) -> str | None:
    """The session a run belongs to (patch p04 ``runs`` table), or None."""
    rows = _query(home, "SELECT session FROM runs WHERE run_id=?", (run_id,))
    return str(rows[0][0]) if rows else None


def pending_approvals(home: Path, session_id: str, run_id: str, since: float,
                      from_seq: int | None = None) -> list[dict[str, Any]]:
    """``approval.request`` payloads of ``run_id`` that nobody answered yet (QA-163: a reload or another device must get
    the open cards back). An ``approval.responded`` / ``approval.expired`` removes a card by ``request_id``.

    With ``from_seq`` (the run's ``run.started`` row) the whole run is read, so a card still counts when the runs table
    did not move to ``waiting_for_approval`` for it (Manual / Smart / Ask cards raised by the plugin while the state row
    still says ``running``, or a state stamp newer than the card). Without it only requests journaled since the run
    entered ``waiting_for_approval`` count (an answer moves the run back to ``running``, which moves ``since``), and a
    request without a ``request_id`` is only matched by that window.

    One card per ``request_id``: the first row journaled for it (the model's terminal can append rows to this file, so a
    later copy with the same id never replaces what the gateway asked; review-instance-fixes #0)."""
    asked, answered, ids = [], set(), set()
    if from_seq is not None:
        rows = _query(home, "SELECT name, payload, at FROM events WHERE session=? AND seq>=? AND "
                            "name IN ('approval.request', 'approval.responded', 'approval.expired') ORDER BY seq",
                      (session_id, from_seq))
    else:
        rows = _query(home, "SELECT name, payload, at FROM events WHERE session=? AND at>=? AND "
                            "name IN ('approval.request', 'approval.responded', 'approval.expired') ORDER BY seq",
                      (session_id, since - 0.5))
    for name, payload, at in rows:
        try:
            d = json.loads(payload)
        except ValueError:
            continue
        if not isinstance(d, dict) or d.get("run_id") != run_id:
            continue
        if name == "approval.request":
            rid = str(d.get("request_id") or "")
            if rid and rid in ids:
                continue
            ids.add(rid)
            asked.append((d, at))
        elif d.get("request_id"):
            answered.add(d["request_id"])
    out = []
    for d, at in asked:
        rid = d.get("request_id")
        if rid:
            if rid not in answered:
                out.append(d)
        elif from_seq is None or float(at or 0) >= since - 0.5:   # no id to match an answer against: the state window decides
            out.append(d)
    return out


def session_of_card(home: Path, request_id: str, window_s: float = 86400.0) -> str | None:
    """The chat whose journal holds the ``approval.request`` with this request id (the last day), or None."""
    rows = _query(home, "SELECT session FROM events WHERE name='approval.request' AND at>=? AND "
                        "CASE WHEN json_valid(payload) THEN json_extract(payload, '$.request_id') END=? "
                        "ORDER BY rowid DESC LIMIT 1", (time.time() - window_s, request_id))
    return str(rows[0][0]) if rows else None


def card_outcome(home: Path, session_id: str, request_id: str) -> dict[str, dict[str, Any] | None]:
    """One approval card's journal record: ``{"card": approval.request, "answer": approval.responded, "expired":
    approval.expired}`` payloads (each None when absent). Who answered (``via``) and how long it waited ride along."""
    out: dict[str, dict[str, Any] | None] = {"card": None, "answer": None, "expired": None}
    keys = {"approval.request": "card", "approval.responded": "answer", "approval.expired": "expired"}
    for name, payload in _query(home, "SELECT name, payload FROM events WHERE session=? AND name IN "
                                      "('approval.request', 'approval.responded', 'approval.expired') "
                                      "AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.request_id') END=? "
                                      "ORDER BY seq",
                                (session_id, request_id)):
        try:
            d = json.loads(payload)
        except ValueError:
            continue
        if isinstance(d, dict) and out[keys[name]] is None:
            out[keys[name]] = d
    return out


SESSION_CARDS_MAX = 200


def session_cards(home: Path, session_id: str, limit: int = SESSION_CARDS_MAX) -> list[dict[str, Any]]:
    """Every approval card this chat's journal holds (its newest ``limit``, in the order they were asked), each with how
    it ended: ``{"card": approval.request, "at": seconds, "answer": approval.responded | None, "expired": bool}``.

    ``GET /hermes-cloud/sessions/{id}/approvals``: a reloaded chat (or another device) puts the answered cards back in the
    turns that raised them; the stored transcript does not carry them. One card per ``request_id`` (the first request row,
    as ``pending_approvals``); a request without an id has nothing to settle it and is left out."""
    cards: dict[str, dict[str, Any]] = {}
    for name, payload, at in _query(home, "SELECT name, payload, at FROM events WHERE session=? AND name IN "
                                          "('approval.request', 'approval.responded', 'approval.expired') ORDER BY seq",
                                    (session_id,)):
        try:
            d = json.loads(payload)
        except ValueError:
            continue
        rid = str(d.get("request_id") or "") if isinstance(d, dict) else ""
        if not rid:
            continue
        if name == "approval.request":
            cards.setdefault(rid, {"card": d, "at": float(at or 0), "answer": None, "expired": False})
        elif rid in cards and cards[rid]["answer"] is None and not cards[rid]["expired"]:
            if name == "approval.responded":
                cards[rid]["answer"] = d
            else:
                cards[rid]["expired"] = True
    return list(cards.values())[-max(0, int(limit)):] if limit else []


def waiting_sessions(home: Path) -> list[str]:
    """Sessions whose run is waiting for an approval (patch p04 ``runs`` table)."""
    return [r[0] for r in _query(home, "SELECT session FROM runs WHERE state='waiting_for_approval'", ())]


def runs_since(home: Path, updated: float) -> list[tuple[str, str, str, float]]:
    """``(session, run_id, state, updated)`` rows that moved after ``updated``."""
    return [(r[0], r[1], r[2], float(r[3] or 0)) for r in
            _query(home, "SELECT session, run_id, state, updated FROM runs WHERE updated>?", (updated,))]


def last_event(home: Path, session_id: str) -> tuple[int, float]:
    """(last seq, its journal time) of a session; (0, 0.0) without events."""
    rows = _query(home, "SELECT seq, at FROM events WHERE session=? ORDER BY seq DESC LIMIT 1", (session_id,))
    return (int(rows[0][0]), float(rows[0][1] or 0)) if rows else (0, 0.0)


# ---- turns a restart cut off (gateway patch p05 + vixi_events.note_interrupted / reset_stale_runs) -----------------
# The gateway owns `events` and `runs`; the sidecar's resumer (resume.py) only reads and consumes `interrupted`, with a
# short-lived writable connection on the same WAL file.
def interrupted_rows(home: Path) -> list[dict[str, Any]]:
    """``{session, run_id, reason, at, attempts}`` of every recorded interruption (empty without a journal/table)."""
    return [{"session": r[0], "run_id": r[1], "reason": r[2], "at": float(r[3] or 0), "attempts": int(r[4] or 0)}
            for r in _query(home, "SELECT session, run_id, reason, at, attempts FROM interrupted ORDER BY at", ())]


def interrupted_row(home: Path, session_id: str) -> dict[str, Any] | None:
    rows = _query(home, "SELECT session, run_id, reason, at, attempts FROM interrupted WHERE session=?", (session_id,))
    return ({"session": rows[0][0], "run_id": rows[0][1], "reason": rows[0][2], "at": float(rows[0][3] or 0),
             "attempts": int(rows[0][4] or 0)} if rows else None)


def _write(home: Path, sql: str, args: tuple) -> bool:
    path = journal_path(home)
    if not path.exists():
        return False
    try:
        db = sqlite3.connect(path, timeout=5)
    except sqlite3.Error:
        return False
    try:
        with db:
            db.execute(sql, args)
        return True
    except sqlite3.Error as exc:
        log.warning("events: interrupted write failed: %s", exc)
        return False
    finally:
        db.close()
RUN_EVENTS = ("run.started", "tool.started", "tool.completed", "tool.failed", "run.completed", "run.failed", "run.cancelled")


def run_events(home: Path, session_id: str, run_id: str) -> list[tuple[int, str, dict[str, Any], float]]:
    """``(seq, name, payload, at)`` of one run's lifecycle and tool events, in order (run outcomes, outcomes.py)."""
    out = []
    for seq, name, payload, at in _query(home, "SELECT seq, name, payload, at FROM events WHERE session=? AND name IN "
                                               f"({', '.join('?' * len(RUN_EVENTS))}) ORDER BY seq",
                                         (session_id, *RUN_EVENTS)):
        try:
            d = json.loads(payload)
        except ValueError:
            continue
        if isinstance(d, dict) and d.get("run_id") == run_id:
            out.append((int(seq), name, d, float(at or 0)))
    return out


# ---- run supervisor (run_supervisor.py): end runs the gateway can no longer end ------------------------------------
TERMINAL_EVENTS = ("run.completed", "run.failed", "run.cancelled")
ACTIVE = ("queued", "running", "waiting_for_approval")


def _rw(home: Path) -> sqlite3.Connection | None:
    path = journal_path(home)
    if not path.exists():
        return None
    db = sqlite3.connect(path, timeout=10)
    try:
        db.execute("CREATE TABLE IF NOT EXISTS run_flags (session TEXT, run_id TEXT, code TEXT, message TEXT, "
                   "PRIMARY KEY(session, run_id))")
    except Exception:
        db.close()
        raise
    return db


def active_runs(home: Path) -> list[tuple[str, str, str, float]]:
    """``(session, run_id, state, updated)`` of every run the journal still shows as running."""
    marks = ",".join("?" * len(ACTIVE))
    return [(r[0], r[1], r[2], float(r[3] or 0)) for r in
            _query(home, f"SELECT session, run_id, state, updated FROM runs WHERE state IN ({marks})", ACTIVE)]


def run_started_at(home: Path, session_id: str, run_id: str) -> float | None:
    """When the journal first saw an event of this run (its ``run.started``); None when it has none."""
    rows = _query(home, "SELECT MIN(at) FROM events WHERE session=? AND json_extract(payload, '$.run_id')=?",
                  (session_id, run_id))
    return float(rows[0][0]) if rows and rows[0][0] is not None else None


def run_progress(home: Path, session_id: str, run_id: str) -> tuple[float | None, bool]:
    """``(last_progress_at, tool_open)`` of one run: the journal time of its latest event that is not model reasoning
    (a tool step, answer text, an approval, ...; None without one) and whether a tool call is still running (more
    ``tool.started`` than ``tool.completed|failed``: a long command is not a stalled model)."""
    rows = _query(home, "SELECT MAX(CASE WHEN name NOT LIKE 'reasoning.%' THEN at END), SUM(name='tool.started'), "
                        "SUM(name IN ('tool.completed', 'tool.failed')) FROM events WHERE session=? AND "
                        "json_extract(payload, '$.run_id')=?", (session_id, run_id))
    if not rows or rows[0][0] is None:
        return None, False
    return float(rows[0][0]), int(rows[0][1] or 0) > int(rows[0][2] or 0)


def has_terminal(home: Path, session_id: str, run_id: str) -> bool:
    marks = ",".join("?" * len(TERMINAL_EVENTS))
    return bool(_query(home, f"SELECT 1 FROM events WHERE session=? AND name IN ({marks}) AND "
                             "json_extract(payload, '$.run_id')=? LIMIT 1", (session_id, *TERMINAL_EVENTS, run_id)))


def fail_run(home: Path, session_id: str, run_id: str, code: str, message: str) -> bool:
    """Journal ``run.failed(code)`` for a run with no terminal event; True when it wrote. Same SQL as the gateway's
    ``vixi_events.fail_run`` (tests keep them in step): one ``BEGIN IMMEDIATE``, ``seq = MAX+1``."""
    db = _rw(home)
    if db is None:
        return False
    try:
        db.execute("BEGIN IMMEDIATE")
        marks = ",".join("?" * len(TERMINAL_EVENTS))
        done = db.execute(f"SELECT 1 FROM events WHERE session=? AND name IN ({marks}) AND "
                          "json_extract(payload, '$.run_id')=? LIMIT 1", (session_id, *TERMINAL_EVENTS, run_id)).fetchone()
        wrote = done is None
        if wrote:
            seq = int(db.execute("SELECT COALESCE(MAX(seq), 0) FROM events WHERE session=?",
                                 (session_id,)).fetchone()[0] or 0) + 1
            now = time.time()
            fields = {"session_id": session_id, "run_id": run_id, "seq": seq, "ts": now, "code": code,
                      "error": message, "retryable": True}
            if code in stop_reason.RESUMABLE:   # the process went away: the chat's Continue picks the turn up (resume.py)
                fields["resumable"] = True
            body = json.dumps(fields, ensure_ascii=False)
            db.execute("INSERT INTO events VALUES (?, ?, ?, ?, ?)", (session_id, seq, "run.failed", body, now))
        db.execute("UPDATE runs SET state='failed', updated=? WHERE session=? AND run_id=? AND state NOT IN "
                   "('completed', 'failed', 'cancelled')", (time.time(), session_id, run_id))
        db.commit()
        return wrote
    except sqlite3.Error as exc:
        log.warning("events: fail_run failed: %s", exc)
        return False
    finally:
        db.close()


def bump_interrupted(home: Path, session_id: str) -> bool:
    return _write(home, "UPDATE interrupted SET attempts = attempts + 1 WHERE session=?", (session_id,))


def drop_interrupted(home: Path, session_id: str, at: float | None = None) -> bool:
    """Deletes a consumed record; with ``at``, only if it was not re-recorded since (the resumed run was cut off too)."""
    if at is None:
        return _write(home, "DELETE FROM interrupted WHERE session=?", (session_id,))
    return _write(home, "DELETE FROM interrupted WHERE session=? AND at=?", (session_id, at))


def gateway_started(home: Path) -> float:
    """When the current gateway process reset the runs of the previous one (vixi_events.reset_stale_runs); 0 if never."""
    rows = _query(home, "SELECT value FROM vixi_meta WHERE key='gateway_started'", ())
    return float(rows[0][0] or 0) if rows else 0.0
def set_flag(home: Path, session_id: str, run_id: str, code: str, message: str) -> None:
    """Tell the gateway why the supervisor is about to stop this run (it then ends ``failed(code)``, not cancelled)."""
    db = _rw(home)
    if db is None:
        return
    try:
        with db:
            db.execute("INSERT OR REPLACE INTO run_flags VALUES (?, ?, ?, ?)", (session_id, run_id, code, message))
    except sqlite3.Error as exc:
        log.warning("events: set_flag failed: %s", exc)
    finally:
        db.close()
