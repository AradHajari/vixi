"""Run outcomes: how each turn that did NOT complete normally ended, kept with the chat (contract, Sidecar ``/runs``).

The stored transcript (``/api/sessions/:id/messages``) cannot say a turn was stopped: after a Stop it holds the
assistant's ``tool_calls`` (or, when the gateway flushes them with the batch result, not even that) but no result for the killed call and no run status, so a reload rendered it as a success.
The gateway marks the run only in its run store and on the stream (``run.cancelled``, journaled for 7 days). The
reporter records each failed / cancelled run here within seconds of it ending, from that journal, and
``GET /hermes-cloud/sessions/:id/runs`` serves the records so every device renders the turn the same way.

Completed runs are recorded too (state ``completed``), only for their server start / end times: ``/runs`` serves every
run's ``timings`` (QA r5 #33: "Worked for" from client clocks counted a phone frozen in the background) while ``runs``
keeps listing only the turns that did not complete normally, as before.

States: ``cancelled`` (the user pressed Stop: a ``run.cancelled`` event, or a Stop seen through the tunnel),
``interrupted`` (the runs table says cancelled without either: the gateway restarted mid-run), ``failed`` (``run.failed``).

Table ``run_outcomes`` lives in the sidecar's own ``vixi-session-meta.sqlite`` (rollback journal, see SessionMeta).
"""
from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Any

from . import events_journal

STOP_WINDOW_S = 3.0      # a call that failed this close to the Stop was killed by it (client: STOP_WINDOW_MS)
KEEP_PER_SESSION = 200
USER_TEXT_MAX = 4000
STEPS_MAX = 20           # killed steps kept per run
STEP_ARGS_MAX = 2048     # serialised args beyond this are dropped (the row label uses the preview)
STEP_PREVIEW_MAX = 300


def _path(home: Path) -> Path:
    return home / "vixi-session-meta.sqlite"


def _db(home: Path) -> sqlite3.Connection:
    p = _path(home)
    p.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(p, timeout=5)
    try:
        db.execute("CREATE TABLE IF NOT EXISTS run_outcomes (run_id TEXT PRIMARY KEY, session TEXT, state TEXT, "
                   "user_text TEXT, started REAL, ended REAL, stop_at REAL, stopped_calls TEXT, error TEXT, stopped_steps TEXT)")
        # Instances created before the killed steps were recorded lack the column.
        cols = {c[1] for c in db.execute("PRAGMA table_info(run_outcomes)")}
        if "stopped_steps" not in cols:
            db.execute("ALTER TABLE run_outcomes ADD COLUMN stopped_steps TEXT")
        # "Send now" / a steer that ended the turn (POST /interrupt): its run.cancelled is the harness's own, not the person's Stop.
        if "interrupt_at" not in cols:
            db.execute("ALTER TABLE run_outcomes ADD COLUMN interrupt_at REAL")
        db.execute("CREATE INDEX IF NOT EXISTS run_outcomes_session ON run_outcomes (session, started)")
    except Exception:
        db.close()
        raise
    return db


def _obj(v: Any) -> Any:
    """Payload fields arrive as objects or as JSON strings (depending on the gateway's serialisation)."""
    if isinstance(v, str):
        try:
            return json.loads(v)
        except ValueError:
            return v
    return v


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(p if isinstance(p, str) else str(p.get("text") or "") if isinstance(p, dict) else "" for p in content)
    return ""


def _error(d: dict[str, Any]) -> str:
    """Same precedence as the web's ``runError``: error (string or .message), message, last message content."""
    err = _obj(d.get("error"))
    if isinstance(err, str) and err:
        return err
    if isinstance(err, dict) and isinstance(err.get("message"), str) and err["message"]:
        return err["message"]
    if isinstance(d.get("message"), str) and d["message"]:
        return d["message"]
    msgs = _obj(d.get("messages"))
    if isinstance(msgs, list):
        for m in reversed(msgs):
            if isinstance(m, dict) and isinstance(m.get("content"), str) and m["content"]:
                return m["content"]
    return "The run failed."


def _when(d: dict[str, Any], at: float) -> float:
    ts = d.get("ts")
    return float(ts) if isinstance(ts, (int, float)) and ts > 0 else at


def _step(cid: str, d: dict[str, Any], at: float) -> dict[str, Any]:
    """The killed step as the client draws it: name, args and preview from its ``tool.started`` event (already the
    stream's redacted payload, nothing new is read)."""
    args = _obj(d.get("args"))
    if not isinstance(args, dict) or len(json.dumps(args, default=str)) > STEP_ARGS_MAX:
        args = None
    preview = d.get("preview")
    return {"callId": cid, "name": str(d.get("tool_name") or d.get("name") or "tool"), "args": args,
            "preview": preview[:STEP_PREVIEW_MAX] if isinstance(preview, str) else None, "startedAt": int(at * 1000)}


def note_stop(home: Path, run_id: str, at: float) -> None:
    """A Stop for ``run_id`` went through the tunnel (the run's row may not exist yet)."""
    db = _db(home)
    try:
        with db:
            db.execute("INSERT INTO run_outcomes (run_id, stop_at) VALUES (?, ?) "
                       "ON CONFLICT(run_id) DO UPDATE SET stop_at = coalesce(run_outcomes.stop_at, excluded.stop_at)",
                       (run_id, at))
    finally:
        db.close()


#: A hard Stop within this long after a Send now is the client's own fallback (it stops a turn that did not yield), not the person's.
INTERRUPT_STOP_GRACE_S = 12.0


def note_interrupt(home: Path, run_id: str, at: float) -> None:
    """A Send now (``POST /v1/runs/:id/interrupt``) for ``run_id`` went through the tunnel: its ``run.cancelled`` is not a Stop."""
    db = _db(home)
    try:
        with db:
            db.execute("INSERT INTO run_outcomes (run_id, interrupt_at) VALUES (?, ?) "
                       "ON CONFLICT(run_id) DO UPDATE SET interrupt_at = coalesce(run_outcomes.interrupt_at, excluded.interrupt_at)",
                       (run_id, at))
    finally:
        db.close()


def record(home: Path, session_id: str, run_id: str, state: str, *, updated: float | None = None) -> dict[str, Any] | None:
    """Builds the outcome of a ``failed`` / ``cancelled`` / ``completed`` run from its journal events and stores it
    (idempotent). Returns the stored record, or None for other states."""
    if state not in ("failed", "cancelled", "completed") or not run_id:
        return None
    evs = events_journal.run_events(home, session_id, run_id)
    db = _db(home)
    try:
        row = db.execute("SELECT stop_at, interrupt_at FROM run_outcomes WHERE run_id=?", (run_id,)).fetchone()
        stop_at = float(row[0]) if row and row[0] is not None else None
        int_at = float(row[1]) if row and row[1] is not None else None
        user_text, started, ended, error = "", None, None, None
        terminal = None
        open_calls: dict[str, None] = {}
        started_steps: dict[str, dict[str, Any]] = {}
        failed_at: dict[str, float] = {}
        for _seq, name, d, at in evs:
            t = _when(d, at)
            if name == "run.started":
                started = t
                um = _obj(d.get("user_message"))
                user_text = _text(um.get("content")) if isinstance(um, dict) else um if isinstance(um, str) else ""
            elif name == "tool.started" and d.get("tool_call_id"):
                open_calls[str(d["tool_call_id"])] = None
                started_steps.setdefault(str(d["tool_call_id"]), _step(str(d["tool_call_id"]), d, t))
            elif name in ("tool.completed", "tool.failed") and d.get("tool_call_id"):
                cid = str(d["tool_call_id"])
                open_calls.pop(cid, None)
                if name == "tool.failed":
                    failed_at[cid] = t
                else:
                    failed_at.pop(cid, None)
            elif name in ("run.completed", "run.failed", "run.cancelled"):
                terminal, ended = name, t
                if name == "run.failed":
                    error = _error(d)
        if state == "completed":
            kind = "completed"       # times only: nothing was stopped
        elif state == "failed" or terminal == "run.failed":
            kind = "failed"
        elif terminal == "run.cancelled" or stop_at is not None:
            kind = "cancelled"
        else:
            kind = "interrupted"     # cancelled in the runs table without a Stop: the gateway restarted mid-run
        if ended is None:
            ended = updated if updated else (evs[-1][3] if evs else time.time())
        if started is None:
            started = evs[0][3] if evs else ended
        stopped: list[str] = []
        if kind not in ("failed", "completed"):
            since = (stop_at if stop_at is not None else ended - STOP_WINDOW_S)
            stopped = list(open_calls) + [c for c, t in failed_at.items() if t >= since and c not in open_calls]
        steps = [started_steps[c] for c in stopped if c in started_steps][:STEPS_MAX]
        # A Send now ended it (no Stop, or only the client's fallback Stop right after): never worded as the person's Stop.
        sent = kind == "cancelled" and int_at is not None and (stop_at is None or 0 <= stop_at - int_at <= INTERRUPT_STOP_GRACE_S)
        rec = {"run_id": run_id, "session": session_id, "state": kind, "user_text": (user_text or "")[:USER_TEXT_MAX],
               "started": started, "ended": ended, "stop_at": stop_at, "stopped_calls": json.dumps(stopped),
               "error": error, "stopped_steps": json.dumps(steps), "interrupt_at": int_at if sent else None}
        with db:
            db.execute("INSERT OR REPLACE INTO run_outcomes (run_id, session, state, user_text, started, ended, stop_at, "
                       "stopped_calls, error, stopped_steps, interrupt_at) VALUES (:run_id, :session, :state, :user_text, :started, "
                       ":ended, :stop_at, :stopped_calls, :error, :stopped_steps, :interrupt_at)", rec)
            db.execute("DELETE FROM run_outcomes WHERE session=? AND run_id NOT IN (SELECT run_id FROM run_outcomes "
                       "WHERE session=? ORDER BY started DESC LIMIT ?)", (session_id, session_id, KEEP_PER_SESSION))
            # A Stop note for a run that never got recorded (the stop came too late) must not linger forever.
            db.execute("DELETE FROM run_outcomes WHERE session IS NULL AND coalesce(stop_at, interrupt_at) < ?", (time.time() - 86400,))
        return rec
    finally:
        db.close()


def terminal_state(home: Path, session_id: str, run_id: str) -> str | None:
    """``completed`` / ``failed`` / ``cancelled`` from the run's own journaled terminal event, None while it has none."""
    for _seq, name, _d, _at in reversed(events_journal.run_events(home, session_id, run_id)):
        if name in ("run.completed", "run.failed", "run.cancelled"):
            return name.split(".", 1)[1]
    return None


def list_for(home: Path, session_id: str) -> list[dict[str, Any]]:
    """The session's outcomes, oldest first, as the ``/runs`` route serves them (times in epoch ms)."""
    if not _path(home).exists():
        return []
    db = _db(home)
    try:
        rows = db.execute("SELECT run_id, state, user_text, started, ended, stopped_calls, error, stopped_steps, interrupt_at FROM run_outcomes "
                          "WHERE session=? AND state IS NOT NULL AND state != 'completed' ORDER BY started", (session_id,)).fetchall()
    finally:
        db.close()
    return [{"runId": r[0], "state": r[1], "userText": r[2] or "", "startedAt": int((r[3] or 0) * 1000),
             "endedAt": int((r[4] or 0) * 1000), "stoppedCalls": json.loads(r[5] or "[]"), "error": r[6],
             "stoppedSteps": json.loads(r[7] or "[]"), **({"by": "send_now"} if r[8] is not None and r[1] == "cancelled" else {})} for r in rows]


def timings_for(home: Path, session_id: str) -> list[dict[str, Any]]:
    """Every recorded run's server start and end (epoch ms), completed ones included, oldest first: what "Worked for"
    shows after a reload or a Stop. Paired with the prompt like the outcomes (``userText`` + ``startedAt``)."""
    if not _path(home).exists():
        return []
    db = _db(home)
    try:
        rows = db.execute("SELECT run_id, state, user_text, started, ended FROM run_outcomes "
                          "WHERE session=? AND state IS NOT NULL ORDER BY started", (session_id,)).fetchall()
    finally:
        db.close()
    return [{"runId": r[0], "state": r[1], "userText": r[2] or "", "startedAt": int((r[3] or 0) * 1000),
             "endedAt": int((r[4] or 0) * 1000)} for r in rows]


def forget(home: Path, session_id: str) -> None:
    """The chat is gone: drop its outcomes."""
    if not _path(home).exists():
        return
    db = _db(home)
    try:
        with db:
            db.execute("DELETE FROM run_outcomes WHERE session=?", (session_id,))
    finally:
        db.close()


def drop_from(home: Path, session_id: str, since: float) -> int:
    """The user edited an earlier message: the turns from it on are gone, and so are their outcomes (a resend of the same
    text would otherwise pair with the old turn's "Stopped")."""
    if not _path(home).exists():
        return 0
    db = _db(home)
    try:
        with db:
            return db.execute("DELETE FROM run_outcomes WHERE session=? AND started>=?", (session_id, since)).rowcount
    finally:
        db.close()
