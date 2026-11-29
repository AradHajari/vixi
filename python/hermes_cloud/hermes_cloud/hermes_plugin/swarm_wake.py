"""``wake_me``: a root chat goes idle until a time or an event, then continues in the same chat (docs/SWARM.md §14.5).

Gateway side (this module, stdlib only: the gateway loads the plugin as a flat copy). The root calls ``wake_me`` and ends
its turn with one status line. The call writes one row in swarm.db's ``wakes`` table (created here, so swarm_store.py
keeps its own DDL) and marks the run's root member waiting (``Store.set_waiting``, when the store has it).

Sidecar side (``hermes_cloud/swarm/wake.py``, run by ``SwarmWatcher.scan`` in its FileGate-gated loop, no loop of its
own): when a row's condition holds and the chat is idle, it starts a continuation turn in that chat whose hidden message
opens with ``PREFIX`` (``[VIXI WAKE] <note> — <what happened>``; clients hide it like ``[VIXI RESUME]``, patch p15 stores
it as an internal row like a background notice). A busy chat (409) is retried when its turn ends.

Conditions (``on``; with a time as well, whichever comes first):
- ``member_done: [ids]``: every listed helper finished (done, failed, stopped or interrupted);
- ``board_item: {id, status}``: the item reached ``status`` (default done; failed counts too);
- ``mail: {from?}``: an unread message for the root (from that member);
- ``session_done: <chat id>``: that chat's current (or next) turn ended;
- ``process: <id>``: that background process is no longer running.
A wake with only a condition expires silently after ``EVENT_MAX_S``.

Timed wakes survive the instance sleeping: the sidecar's activity snapshot reports the next due time in
``nextCronFireAt`` (min with cron, ``next_due_at``), control wakes the instance shortly before it, and a wake already
overdue at boot fires at once.

A new turn of the person does not cancel pending wakes: they never fire while a turn runs and fire after it ends. The
root sees them at the start of each turn (``pre_llm_call``) and cancels with ``wake_me(cancel=...)`` when the person
changes course.

``send_to(to="root", wake=true)`` (swarm.py) flags the message ``meta.wake``; the sidecar starts the same kind of turn
for it when the root is idle (the mail itself reaches the turn through swarm.py's root-mail ``pre_llm_call``).
"""
from __future__ import annotations

import json
import logging
import os
import re
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import swarm_events, swarm_store
from .swarm_store import SwarmError

log = logging.getLogger("hermes_cloud.swarm")

PREFIX = "[VIXI WAKE]"
TOOL = "wake_me"
AFTER_MIN_S = 5.0
AFTER_MAX_S = 7 * 24 * 3600.0
EVENT_MAX_S = 24 * 3600.0       # a wake with only a condition: dropped (silently) after this
MAX_PENDING_PER_CHAT = 5
KEEP_S = 7 * 24 * 3600.0       # fired / cancelled rows are deleted after a week
NOTE_MAX = 500
MEMBER_DONE = ("done", "failed", "stopped", "interrupted")
PENDING = "pending"

DDL = (
    """CREATE TABLE IF NOT EXISTS wakes (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, run_id TEXT,
         note TEXT NOT NULL, due_at REAL, cond TEXT, created_at REAL NOT NULL, expires_at REAL,
         status TEXT NOT NULL DEFAULT 'pending', tries INTEGER NOT NULL DEFAULT 0, next_try REAL, first_hit REAL,
         fired_at REAL, reason TEXT, chat_run_id TEXT)""",
    "CREATE INDEX IF NOT EXISTS wakes_pending ON wakes(status, due_at)",
)


# ---------------------------------------------------------------------------------------------- table
def ensure(s: swarm_store.Store) -> sqlite3.Connection:
    """This thread's connection, with the ``wakes`` table in place (created once; a schema read otherwise)."""
    c = s.conn()
    if getattr(s, "_wakes_ready", False):
        return c
    if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wakes'").fetchone() is None:
        with s.tx() as cx:
            for stmt in DDL:
                cx.execute(stmt)
    s._wakes_ready = True   # type: ignore[attr-defined]
    return c


def row_dict(r: sqlite3.Row) -> dict[str, Any]:
    try:
        cond = json.loads(r["cond"]) if r["cond"] else None
    except ValueError:
        cond = None
    return {"id": int(r["id"]), "session_id": r["session_id"], "run_id": r["run_id"], "note": r["note"],
            "due_at": r["due_at"], "cond": cond if isinstance(cond, dict) else None, "created_at": r["created_at"],
            "expires_at": r["expires_at"], "status": r["status"], "tries": int(r["tries"] or 0),
            "next_try": r["next_try"], "first_hit": r["first_hit"], "fired_at": r["fired_at"], "reason": r["reason"],
            "chat_run_id": r["chat_run_id"]}


def pending(s: swarm_store.Store, session_id: str | None = None) -> list[dict[str, Any]]:
    c = ensure(s)
    if session_id:
        rows = c.execute("SELECT * FROM wakes WHERE status=? AND session_id=? ORDER BY id", (PENDING, session_id))
    else:
        rows = c.execute("SELECT * FROM wakes WHERE status=? ORDER BY id", (PENDING,))
    return [row_dict(r) for r in rows.fetchall()]


def settle(s: swarm_store.Store, ids: list[int], status: str, *, reason: str | None = None,
           chat_run_id: str | None = None) -> None:
    if not ids:
        return
    now = time.time()
    with s.tx() as c:
        c.executemany("UPDATE wakes SET status=?, fired_at=?, reason=?, chat_run_id=? WHERE id=? AND status=?",
                      [(status, now, reason, chat_run_id, i, PENDING) for i in ids])


def settle_rows(s: swarm_store.Store, rows: list[dict[str, Any]], status: str, *, reason: str | None = None) -> None:
    """Settle these pending rows and refresh what each affected run's root member shows (it waits for the next pending
    wake, or nothing; ``set_waiting`` emits ``swarm.run``). Every path that drops a wake goes through here."""
    if not rows:
        return
    settle(s, [int(w["id"]) for w in rows], status, reason=reason)
    for run, sid in {(w.get("run_id"), w.get("session_id")) for w in rows if w.get("run_id")}:
        refresh_waiting(s, run, str(sid))


def cancel_chat(s: swarm_store.Store, session_id: str, *, run_id: str | None = None,
                reason: str = "stopped by the person") -> list[int]:
    """Cancel a chat's pending wakes (only those of ``run_id`` when given): its run or the chat was stopped, or the chat
    was deleted. Returns the ids. Never creates swarm.db."""
    if not session_id or not s.exists():
        return []
    rows = [w for w in pending(s, session_id) if run_id is None or w["run_id"] == run_id]
    settle_rows(s, rows, "cancelled", reason=reason)
    return [int(w["id"]) for w in rows]


#: The events a chat's Stop always ends (its swarm run's helpers, board and mail; its background processes, which the
#: same Stop closes): a wake on one of them is cancelled whenever it was set.
STOP_ENDS = ("member_done", "board_item", "mail", "process")


def cancel_for_stop(s: swarm_store.Store, session_id: str, turn_began: float, *,
                    reason: str = "stopped by the person") -> list[int]:
    """The chat's Stop on a turn: cancel the wakes tied to what it stopped (one set since that turn began, or one waiting
    on ``STOP_ENDS``). A time-only (or ``session_done``) wake set in an earlier turn is the person's reminder: kept, the
    root sees it in the next turn. Returns the cancelled ids. Never creates swarm.db."""
    if not session_id or not s.exists():
        return []
    rows = [w for w in pending(s, session_id)
            if float(w["created_at"] or 0) >= turn_began or any((w["cond"] or {}).get(k) is not None for k in STOP_ENDS)]
    settle_rows(s, rows, "cancelled", reason=reason)
    return [int(w["id"]) for w in rows]


def note_failure(s: swarm_store.Store, wake_id: int, next_try: float, first_hit: float | None, *,
                 park: bool = False) -> None:
    """A failed try: back off until ``next_try``. ``park`` (the plan's allowance is used up until ``next_try``): the
    give-up clock and the backoff start again after it, so a park never counts toward ``GIVE_UP_S``."""
    with s.tx() as c:
        if park:
            c.execute("UPDATE wakes SET tries=0, next_try=?, first_hit=NULL WHERE id=?", (next_try, wake_id))
        else:
            c.execute("UPDATE wakes SET tries=tries+1, next_try=?, first_hit=COALESCE(first_hit, ?) WHERE id=?",
                      (next_try, first_hit, wake_id))


def clear_retry(s: swarm_store.Store, ids: list[int]) -> None:
    """The event that made these wakes due no longer holds (a later turn read the mail it fired for): back to plain
    waiting, so their old retry time never reads as due and the 24 h expiry applies again."""
    if ids:
        with s.tx() as c:
            c.executemany("UPDATE wakes SET tries=0, next_try=NULL, first_hit=NULL WHERE id=? AND status=?",
                          [(i, PENDING) for i in ids])


def refresh_waiting(s: swarm_store.Store, run_id: str | None, session_id: str) -> None:
    """The run's root member shows what its next pending wake waits for (or nothing). ``set_waiting`` is lane comms'
    (``members.waiting_on``); without it this is a no-op."""
    fn = getattr(s, "set_waiting", None)
    if fn is None or not run_id:
        return
    left = [w for w in pending(s, session_id) if w["run_id"] == run_id]
    try:
        fn(run_id, "root", waiting_of(left[0]) if left else None)
    except Exception:  # noqa: BLE001 - display only
        log.debug("swarm: set_waiting for root of %s failed", run_id, exc_info=True)


def waiting_of(w: dict[str, Any]) -> dict[str, Any]:
    if w.get("cond"):
        out: dict[str, Any] = {"kind": "event", "detail": swarm_events.clip(describe(w), 200)}
        if w.get("due_at"):
            out["until"] = w["due_at"]
        return out
    return {"kind": "time", "until": w["due_at"], "detail": swarm_events.clip(w["note"], 200)}


# ---------------------------------------------------------------------------------------------- sleeping instance
# What the activity snapshot reports for control's idle decision (docs/SWARM.md §14.5, "Activity snapshot").
#: A helper waiting on one of these (``members.waiting_on.kind``, lane comms) does no work until something wakes it:
#: parked. ``children``: a parent blocked on its own helpers, which are counted themselves. Anything else is live.
PARKED_KINDS = ("time", "mail", "event", "answer", "children")
_cache: dict[str, tuple[tuple, dict[str, Any]]] = {}


def _sig(path: Path) -> tuple:
    out = []
    for sfx in ("", "-journal", "-wal"):
        try:
            st = os.stat(f"{path}{sfx}")
            out.append((st.st_mtime_ns, st.st_size, st.st_ino))
        except OSError:
            out.append(None)
    return tuple(out)


def _helpers(c: sqlite3.Connection, untils: list[float] | None = None) -> dict[str, int]:
    """Live / parked helpers of open runs; the parked ones' deadlines (``waiting_on.until``: wait_for_message's until or
    timeout, ask_user's timeout) go into ``untils``."""
    sql = ("SELECT m.status, {w} FROM members m JOIN runs r ON r.id=m.run_id WHERE m.kind='child' AND "
           "m.status IN ('queued','running','waiting') AND r.status IN ('running','waiting')")
    try:
        rows = c.execute(sql.format(w="m.waiting_on")).fetchall()
    except sqlite3.OperationalError:     # a swarm.db without the waiting_on column (before lane comms): all live
        rows = [(r[0], None) for r in c.execute(sql.format(w="NULL")).fetchall()]
    live = parked = 0
    for _status, w in rows:
        try:
            wo = (json.loads(w) or {}) if w else {}
            kind = wo.get("kind")
        except (ValueError, AttributeError):
            wo, kind = {}, None
        if kind in PARKED_KINDS:
            parked += 1
            try:
                if untils is not None and wo.get("until") is not None:
                    untils.append(float(wo["until"]))
            except (TypeError, ValueError):
                pass
        else:
            live += 1
    return {"live": live, "parked": parked}


def snapshot_info(db: Path) -> dict[str, Any]:
    """``{"next_due": epoch s | None, "retry_at": [epoch s, ...], "helpers": {"live": n, "parked": n},
    "parked_until": [epoch s, ...]}`` from this swarm.db: the earliest pending timed wake, the next tries of event-only
    wakes being retried (sorted; activity.next_fire leaves out stale ones), the active helpers of open runs split by
    whether they do work now, and the parked ones' deadlines (sorted; activity.next_fire picks the next one, review #24).
    Read-only, never creates the file; cached while the file is unchanged (the activity snapshot asks every few seconds
    while something runs)."""
    db = Path(db)
    sig = _sig(db)
    hit = _cache.get(str(db))
    if hit and hit[0] == sig:
        return hit[1]
    out: dict[str, Any] = {"next_due": None, "retry_at": [], "helpers": {"live": 0, "parked": 0}, "parked_until": []}
    if sig[0] is not None:
        try:
            c = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=1.0)
            try:
                c.execute("PRAGMA busy_timeout=1000")
                try:
                    # A wake backing off (or parked until the plan's allowance resets) is next tried at next_try, not
                    # at its past due time: reporting that would read as "due now" to control forever (review #8).
                    r = c.execute("SELECT min(max(due_at, COALESCE(next_try, 0))) FROM wakes WHERE status='pending' "
                                  "AND due_at IS NOT NULL").fetchone()
                    out["next_due"] = float(r[0]) if r and r[0] is not None else None
                    # An event-only wake has a time only while it is retried (its event held at the last check:
                    # WakeStep clears next_try once the event lapses); reported apart so a stale one can be left out.
                    out["retry_at"] = [float(x[0]) for x in c.execute(
                        "SELECT next_try FROM wakes WHERE status='pending' AND due_at IS NULL AND next_try IS NOT NULL "
                        "ORDER BY next_try").fetchall()]
                except sqlite3.OperationalError:   # no wakes table yet
                    pass
                try:
                    untils: list[float] = []
                    out["helpers"] = _helpers(c, untils)
                    out["parked_until"] = sorted(untils)
                except sqlite3.OperationalError:   # no members table yet
                    pass
            finally:
                c.close()
        except sqlite3.Error:   # busy or unreadable: report nothing rather than a guess
            return out
    _cache[str(db)] = (sig, out)
    return out


def next_due_at(db: Path) -> float | None:
    """The earliest pending timed wake in this swarm.db (epoch s), or None."""
    return snapshot_info(db)["next_due"]


# ---------------------------------------------------------------------------------------------- describing
def _iso(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _in(secs: float) -> str:
    secs = max(0, int(round(secs)))
    if secs < 90:
        return f"{secs} s"
    if secs < 5400:
        return f"{round(secs / 60)} min"
    if secs < 172800:
        return f"{secs / 3600:.1f} h".replace(".0 h", " h")
    return f"{round(secs / 86400)} days"


def describe_cond(cond: dict[str, Any] | None) -> str:
    if not cond:
        return ""
    if cond.get("member_done"):
        ids = list(cond["member_done"])
        return ("when helper " + ids[0] if len(ids) == 1 else "when helpers " + ", ".join(ids)) + " finish" + \
            ("es" if len(ids) == 1 else "")
    if cond.get("board_item"):
        b = cond["board_item"]
        return f"when board item {b.get('id')} is {b.get('status') or 'done'}"
    if "mail" in cond:
        frm = (cond.get("mail") or {}).get("from")
        return f"when a message from {frm} arrives" if frm else "when a message for you arrives"
    if cond.get("session_done"):
        return f"when chat {cond['session_done']} finishes its turn"
    if cond.get("process"):
        return f"when process {cond['process']} ends"
    return ""


def describe(w: dict[str, Any], now: float | None = None) -> str:
    now = time.time() if now is None else now
    parts = []
    if w.get("cond"):
        parts.append(describe_cond(w["cond"]))
    if w.get("due_at"):
        t = f"at {_iso(w['due_at'])} (in {_in(w['due_at'] - now)})"
        parts.append(("or " + t) if parts else t)
    return " ".join(parts)


# ---------------------------------------------------------------------------------------------- the tool
SCHEMA: dict[str, Any] = {
    "name": TOOL,
    "description": (
        "Main chat only: continue THIS chat later instead of waiting in the turn. Give a time (after_s or at) and/or "
        "one event (on); with both, whichever is first. Then END YOUR TURN with one status line: you get a turn here "
        "with your note and what happened, even after Vixi slept, with this chat's history and plan intact. The tool "
        "for 'remind yourself to come back in 2 hours and finish the rest' (an automation runs in a new chat without "
        "them; automations are for the user's own reminders and recurring tasks). Background helpers and terminal(background, notify) "
        "report back here by themselves: no wake_me for those. Helpers use wait_for_message."),
    "parameters": {"type": "object", "properties": {
        "note": {"type": "string", "description": "What to do when woken."},
        "after_s": {"type": "number", "minimum": AFTER_MIN_S, "maximum": AFTER_MAX_S},
        "at": {"type": "string", "description": "ISO 8601 with offset."},
        "on": {"type": "object", "properties": {
            "member_done": {"type": "array", "items": {"type": "string"}, "description": (
                "Helper ids: all finished. Only to act on some helpers before the rest of their batch ends.")},
            "board_item": {"type": "object", "properties": {
                "id": {"type": "string"}, "status": {"type": "string", "enum": list(swarm_store.BOARD_STATUSES)}},
                "required": ["id"]},
            "mail": {"type": "object", "properties": {"from": {"type": "string"}}},
            "session_done": {"type": "string", "description": "Another chat's id: its turn ended."},
            "process": {"type": "string", "description": "Background process id (started without notify): it ended."}}},
        "cancel": {"type": "string", "description": "w<id> or all: remove pending wake-ups instead."}}},
}


def _parse_at(v: Any) -> float:
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return float(v)
    if not isinstance(v, str) or not v.strip():
        raise SwarmError("invalid", "at must be an ISO 8601 time, e.g. 2026-11-20T09:00:00+01:00.")
    s = v.strip().replace("Z", "+00:00").replace("z", "+00:00")
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        raise SwarmError("invalid", f"Could not read the time {v!r}.",
                         "Use ISO 8601 with an offset, e.g. 2026-11-20T09:00:00+01:00.") from None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.timestamp()


def _ids(v: Any) -> list[str]:
    if isinstance(v, str):
        v = [v]
    if not isinstance(v, list):
        return []
    return [str(x).strip() for x in v if isinstance(x, (str, int)) and str(x).strip()][:20]


def _cond(on: Any, run_id: str | None, root_session: str, s: swarm_store.Store) -> dict[str, Any] | None:
    if on in (None, {}, ""):
        return None
    if not isinstance(on, dict):
        raise SwarmError("invalid", "on must be an object, e.g. {\"member_done\": [\"sa_1\"]}.")
    keys = [k for k in ("member_done", "board_item", "mail", "session_done", "process") if on.get(k) not in (None, "", [])]
    if len(keys) != 1:
        raise SwarmError("invalid", "Give exactly one event in on: member_done, board_item, mail, session_done or process.",
                         "Several things to wait for: call wake_me once per thing.")
    k = keys[0]

    def need_run() -> str:
        if not run_id:
            raise SwarmError("no_run", "There are no helpers or board in this chat yet.",
                             "Wait for a time instead, or start helpers with delegate_task first.")
        return run_id

    if k == "member_done":
        run = need_run()
        ids = _ids(on["member_done"])
        if not ids:
            raise SwarmError("invalid", "member_done needs helper member ids.")
        out = []
        for i in ids:
            mid = s.resolve_to(run, i, caller="root")
            if mid in swarm_store.SPECIAL_TO or mid.startswith(("session:", "teammate:")):
                raise SwarmError("invalid", f"{i} is not a helper.")
            out.append(mid)
        out = list(dict.fromkeys(out))
        # A background batch reports back by itself (upstream's [ASYNC DELEGATION BATCH COMPLETE] row, then the merge
        # turn): a wake over the whole rest of one would be a second, racing continuation (review #35).
        touched = [b for b in _batches(run) if set(out) & {i for i, _ in b}]
        whole = [b for b in touched if {i for i, done in b if not done} <= set(out)]
        if whole:
            names = ", ".join(i for b in whole for i, _ in b)
            raise SwarmError("reports_back_by_itself",
                             f"{names} {'is a whole background batch' if len(whole) == 1 else 'are whole background batches'}"
                             ": the results come back to this chat by themselves when the last one ends, and you get a "
                             "turn then.",
                             "Do not wake_me for that: end your turn now with one status line. member_done is only for "
                             "acting on some helpers before the rest of their batch ends.")
        cond: dict[str, Any] = {"member_done": out}
        if touched:   # WakeStep drops the wake when these batches end together with it (their own turn follows)
            cond["batches"] = [[i for i, _ in b] for b in touched]
        return cond
    if k == "board_item":
        run = need_run()
        b = on["board_item"] if isinstance(on["board_item"], dict) else {"id": on["board_item"]}
        iid, status = str(b.get("id") or "").strip(), str(b.get("status") or "done")
        if status not in swarm_store.BOARD_STATUSES:
            raise SwarmError("invalid", f"status must be one of {', '.join(swarm_store.BOARD_STATUSES)}.")
        if not iid or s.get_item(run, iid) is None:
            raise SwarmError("not_found", f"No board item {iid!r} in this run.", "board_read lists the items.")
        return {"board_item": {"id": iid, "status": status}}
    if k == "mail":
        run = need_run()
        m = on["mail"] if isinstance(on["mail"], dict) else {}
        frm = str(m.get("from") or "").strip()
        return {"mail": {"from": s.resolve_to(run, frm, caller="root")} if frm else {}}
    if k == "session_done":
        sid = str(on["session_done"]).strip()
        if not sid or "/" in sid:
            raise SwarmError("invalid", "session_done needs a chat id from sessions_list.")
        if sid == root_session:
            raise SwarmError("invalid", "That is this chat.")
        return {"session_done": sid}
    proc = str(on["process"]).strip()
    if not proc:
        raise SwarmError("invalid", "process needs a background process id.")
    try:
        from tools.process_registry import process_registry  # type: ignore[import-not-found]
        sess = process_registry.get(proc)
        if sess is None:
            raise SwarmError("not_found", f"No background process {proc!r}.", "process_manage list shows them.")
        if getattr(sess, "notify_on_complete", False) is True:   # it reports back by itself when it ends (review #35)
            raise SwarmError("reports_back_by_itself",
                             f"{proc} was started with notify: its exit code and output come back to this chat by "
                             "themselves when it ends, and you get a turn then.",
                             "Do not wake_me for it: end your turn now with one status line.")
    except ImportError:   # outside the gateway
        pass
    return {"process": proc}


def _batches(run_id: str) -> list[list[tuple[str, bool]]]:
    """This run's background helpers by the delegate_task call that started them: ``[[(member_id, finished), ...]]``
    (delegation_ext, gateway only; empty elsewhere or after a restart)."""
    try:
        from . import delegation_ext
        return delegation_ext.background_batches(run_id)
    except Exception:  # noqa: BLE001 - never blocks a wake-up
        return []


def _cancel(p: dict[str, Any], c: Any, s: swarm_store.Store) -> dict[str, Any]:
    raw = str(p.get("cancel") or "").strip().lower()
    rows = pending(s, c.root_session_id)
    if raw in ("all", "*"):
        ids = [w["id"] for w in rows]
    else:
        try:
            wid = int(raw.lstrip("w"))
        except ValueError:
            raise SwarmError("invalid", "cancel takes a wake id (w12) or all.") from None
        ids = [w["id"] for w in rows if w["id"] == wid]
        if not ids:
            raise SwarmError("not_found", f"No pending wake-up {raw} in this chat.",
                             "Pending: " + ("; ".join(f"w{w['id']} {describe(w)}" for w in rows) or "none"))
    settle(s, ids, "cancelled", reason="cancelled by the chat")
    for run in {w["run_id"] for w in rows if w["id"] in ids}:
        refresh_waiting(s, run, c.root_session_id)
    return {"ok": True, "cancelled": [f"w{i}" for i in ids]}


def wake_me(p: dict[str, Any], c: Any, s: swarm_store.Store) -> dict[str, Any]:
    if not c.is_root:
        raise SwarmError("helpers_wait", "Only the main chat uses wake_me; helpers use wait_for_message.",
                         "wait_for_message(from=<id>) waits for a teammate's message; until={member_done | "
                         "board_item | at} for a helper finishing, a board item or a time.")
    if p.get("cancel"):
        return _cancel(p, c, s)
    note = swarm_events.clip(" ".join(str(p.get("note") or "").split()), NOTE_MAX)
    if not note:
        raise SwarmError("invalid", "Give a note: what to do when woken.")
    now = time.time()
    due: float | None = None
    if p.get("after_s") not in (None, "") and p.get("at") not in (None, ""):
        raise SwarmError("invalid", "Give after_s or at, not both.")
    if p.get("after_s") not in (None, ""):
        try:
            after = float(p["after_s"])
        except (TypeError, ValueError):
            raise SwarmError("invalid", "after_s must be a number of seconds.") from None
        due = now + max(AFTER_MIN_S, min(after, AFTER_MAX_S))
    elif p.get("at") not in (None, ""):
        due = _parse_at(p["at"])
        if due < now - 60:
            raise SwarmError("invalid", f"{_iso(due)} has already passed (now {_iso(now)}).")
        if due > now + AFTER_MAX_S:
            raise SwarmError("invalid", "Wake-ups go at most 7 days ahead.", "For later or recurring work: automation_create.")
        due = max(due, now)
    cond = _cond(p.get("on"), c.run_id, c.root_session_id, s)
    if due is None and cond is None:
        raise SwarmError("invalid", "Say when: after_s, at, or an event in on.")
    rows = pending(s, c.root_session_id)
    if len(rows) >= MAX_PENDING_PER_CHAT:
        raise SwarmError("too_many", f"This chat already has {len(rows)} wake-ups pending.",
                         "Cancel one first (wake_me cancel=w<id>): " + "; ".join(f"w{w['id']} {describe(w)}" for w in rows))
    expires = None if due is not None else now + EVENT_MAX_S
    with s.tx() as cx:
        cur = cx.execute("INSERT INTO wakes (session_id, run_id, note, due_at, cond, created_at, expires_at) "
                         "VALUES (?,?,?,?,?,?,?)",
                         (c.root_session_id, c.run_id, note, due, json.dumps(cond) if cond else None, now, expires))
        wid = int(cur.lastrowid)
        cx.execute("DELETE FROM wakes WHERE status!=? AND created_at<?", (PENDING, now - KEEP_S))
    w = {"id": wid, "note": note, "due_at": due, "cond": cond, "run_id": c.run_id}
    refresh_waiting(s, c.run_id, c.root_session_id)
    out: dict[str, Any] = {"ok": True, "wake_id": f"w{wid}", "when": describe(w, now)}
    if due is not None:
        out["due_at"] = _iso(due)
    if expires is not None:
        out["expires"] = "Dropped if it has not happened within 24 h."
    out["next"] = ("End your turn now with one short status line for the person (what you are waiting for). You will "
                   "be woken in this chat with a [VIXI WAKE] message when it fires; do not wait or poll meanwhile.")
    return out


def call(params: dict[str, Any] | None, *, store: swarm_store.Store | None = None, **kwargs: Any) -> dict[str, Any]:
    from . import swarm
    s = store or swarm_store.default()
    try:
        c = swarm.resolve_caller(kwargs, create=False, store=s)
        return wake_me(dict(params or {}), c, s)
    except SwarmError as e:
        return e.payload()
    except Exception as exc:  # noqa: BLE001 - swarm.db trouble must never break the turn
        log.warning("swarm: wake_me failed: %s: %s", type(exc).__name__, exc)
        return {"ok": False, "error": {"code": "swarm_unavailable", "message": "Wake-ups are unavailable right now.",
                                       "hint": "Tell the person what is left and end your turn."}}


def _handler(params, **kwargs):
    return json.dumps(call(params, **kwargs), ensure_ascii=False, default=str)


# ---------------------------------------------------------------------------------------------- turn context
PENDING_HEADER = "[Wake-ups pending in this chat"
_PENDING_LINE = re.compile(r"- w(\d+) ")


def _row_text(row: Any) -> str:
    """A history row's user text plus what hooks appended to it (``api_content``): str or content parts."""
    out = []
    for key in ("content", "api_content"):
        v = row.get(key)
        if isinstance(v, str):
            out.append(v)
        elif isinstance(v, list):
            out += [str(p.get("text") or "") if isinstance(p, dict) else str(p) for p in v]
    return "\n".join(out)


def _last_listed(history: list[Any]) -> set[int] | None:
    """The wake ids of the newest pending-list block still in the conversation (None: no block there). Ids, never the
    rendered lines: those carry relative times that change every turn."""
    for row in reversed(history):
        if not isinstance(row, dict) or row.get("role", "user") != "user":
            continue
        text = _row_text(row)
        at = text.rfind(PENDING_HEADER)
        if at < 0:
            continue
        ids: set[int] = set()
        for line in text[at:].splitlines()[1:]:
            got = _PENDING_LINE.match(line)
            if not got:
                break
            ids.add(int(got.group(1)))
        return ids
    return None


def pre_llm_call(session_id=None, conversation_history=None, **_: Any) -> dict[str, Any] | None:
    """The root sees its pending wake-ups (so it can cancel them when the person changes course), once per change: the
    context is appended to the turn's user message and replayed with it, so the list is injected again only when the
    pending ids differ from the newest list still in the history (a compaction or a rewind that dropped it re-injects).
    Never creates swarm.db; fail-soft."""
    if not session_id:
        return None
    try:
        s = swarm_store.default()
        if not s.exists() or s.member_for_session(str(session_id)):
            return None
        rows = pending(s, str(session_id))
    except Exception:  # noqa: BLE001
        return None
    if not rows:
        return None
    if isinstance(conversation_history, list):
        try:
            if _last_listed(conversation_history) == {int(w["id"]) for w in rows}:
                return None
        except Exception:  # noqa: BLE001 - an odd history row: list them as before
            pass
    now = time.time()
    lines = [f"- w{w['id']} {describe(w, now)}: {swarm_events.clip(w['note'], 160)}" for w in rows]
    return {"context": PENDING_HEADER + ' (wake_me); cancel any made moot with wake_me(cancel="w<id>")]\n' + "\n".join(lines)}


def register(ctx: Any) -> None:
    from . import eager, swarm
    ctx.register_tool(name=TOOL, toolset=swarm.TOOLSET, schema=SCHEMA, handler=_handler)
    # Eager: a root must see it to end a turn instead of waiting in it (named only in prose, models do not route).
    eager.apply((TOOL,))
    try:
        ctx.register_hook("pre_llm_call", pre_llm_call)
    except Exception:  # noqa: BLE001
        pass
