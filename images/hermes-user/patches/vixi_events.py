"""Session event journal + event helpers for the session-chat stream.

Installed at gateway/platforms/vixi_events.py by images/hermes-user/patches. Observation only: it never runs a
tool or decides anything. Every event of ``/api/sessions/{id}/chat/stream`` gets a session-monotonic ``seq`` and
is written to ``$HERMES_HOME/vixi-events.sqlite`` BEFORE delivery, so a device that was not the sender (or lost
its connection) replays ``GET /hermes-cloud/sessions/{id}/events?after=<seq>`` from the sidecar, which reads the
same file. Modelled on the page-builder's runtime/recovery/pagebuilder_events.py (run-scoped) but keyed by
session, because Vixi's clients follow a session, not a run.
"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
import threading
import time
from pathlib import Path
from typing import Any

RETENTION_S = 7 * 86400
#: Exactly one of these ends every run in the journal (the gateway while alive, the sidecar supervisor otherwise).
TERMINAL_EVENTS = ("run.completed", "run.failed", "run.cancelled")
#: Stable codes of a failed run; clients map them to localized text. Plain English for the `error` field.
FAIL_MESSAGES = {
    "node_offline": "Your computer went offline.",
    "instance_restarted": "Vixi restarted while working. Press Continue to pick up where it left off.",
    "interrupted": "Vixi was interrupted before it could finish. Press Continue to pick up where it left off.",
    # The owner's own stop (sign-out, quitting the app, an update): hermes_cloud/stop_reason.py, same words (a test keeps them).
    "signed_out": "Vixi stopped because you signed out. Nothing was lost. Press Continue to pick up where it left off.",
    "app_quit": "Vixi AI was closed while working. Nothing was lost. Press Continue to pick up where it left off.",
    "app_restarted": "Vixi AI was updated and restarted while working. Press Continue to pick up where it left off.",
    "agent_error": "Something went wrong.",
    # The plan's daily AI allowance is used up (docs/BILLING.md "Plan usage limits"). The sidecar's usage guard normally
    # stops the run first with control's own words (when it resets); this covers a turn the model proxy refused itself.
    "plan_limit": ("You've used today's AI allowance on your plan, so Vixi stopped this chat and its helpers. It resets "
                   "at 00:00 UTC; upgrading gives a bigger daily allowance."),
    # docs/handoffs/context/DESIGN.md UX-2: the chat no longer fits the model even after summarizing (upstream's
    # compression_exhausted copies name /new and /compress). Clients key on the code and offer "Continue in a new chat".
    # The provider is overloaded or rate limiting (429 / 529 / 503): upstream retried and gave up. Retry is safe and offered.
    "provider_busy": "Vixi is busy right now. Give it a minute, then press Try again.",
    # Any other provider refusal the person can do nothing specific about: no provider name, no HTTP code, no CLI hints.
    "provider_error": "Vixi couldn't get an answer this time. Press Try again; if it keeps happening, start a new chat.",
    "context_full": ("This chat is too long for Vixi to keep going, even after summarizing it. Continue in a new chat: it "
                     "starts with a summary of this one, and this chat stays as it is."),
}
#: Codes of a run that ended because the process went away: clients offer Continue (resume.py), never a re-send.
RESUMABLE = ("instance_restarted", "interrupted", "signed_out", "app_quit", "app_restarted")
#: ``$HERMES_HOME/vixi-stop-reason.json`` ``{"reason", "at"}``: why the process is stopping, written by the desktop node
#: before it signals the gateway (hermes_cloud/stop_reason.py is the sidecar's reader; same file, same rules).
STOP_REASON_FILE = "vixi-stop-reason.json"
STOP_REASON_MAX_AGE_S = 12 * 3600.0
STOP_REASONS = ("signed_out", "app_quit", "app_restarted")


def stop_reason(now: float | None = None) -> str | None:
    """The owner's stop that is shutting this process down or just did (a fresh marker), else None."""
    try:
        data = json.loads((Path(os.environ.get("HERMES_HOME", "/opt/data")) / STOP_REASON_FILE).read_text(encoding="utf-8"))
        reason, at = str(data["reason"]), float(data["at"])
    except (OSError, ValueError, KeyError, TypeError):
        return None
    t = time.time() if now is None else now
    return reason if reason in STOP_REASONS and -300 <= t - at <= STOP_REASON_MAX_AGE_S else None


def clear_stop_reason() -> None:
    try:
        (Path(os.environ.get("HERMES_HOME", "/opt/data")) / STOP_REASON_FILE).unlink(missing_ok=True)
    except OSError:
        pass


#: LiteLLM's refusal of a key over its budget (``BudgetExceededError``): the plan's allowance, not a fault.
_BUDGET_EXCEEDED = "budget has been exceeded"
#: Upstream's terminal copies for a turn that no longer fits the model after every compaction attempt
#: (agent/turn_failure_copy.py context_overflow / payload_too_large / compression_disabled, agent/turn_truncation.py
#: _CONTEXT_OVERFLOW_PARTIAL_FINAL, agent/conversation_loop.py _COMPRESSION_TIMEOUT_FINAL_RESPONSE), lowercased.
_BUSY_MARKERS = ("overloaded", "http 429", "http 529", "http 503", "error code: 429", "error code: 529", "rate limit",
                 "rate_limit", "too many requests", "service unavailable")
#: Words of upstream's raw provider-error copy for a developer: CLI hints and the provider's own text. Never shown to a person.
_RAW_MARKERS = ("rejected this request", "hermes doctor", "provider said:", "start a clean session with /new",
                "switch models with /model", "litellm.", "badrequesterror", "ratelimiterror", "internalservererror")
_CONTEXT_FULL_MARKERS = ("has grown too long for", "has grown too large to send to",
                         "no longer fits the model's context window", "context compression timed out without reducing",
                         "automatic shrinking is turned off")

#: Session-stream events about the chat's context (docs/handoffs/context/DESIGN.md UX-1/UX-3). ``context.compacting``
#: ``{"phase": "start" | "done"}`` while a blocking compaction runs (p35, from the agent's status callback);
#: ``context.compacted`` ``{kind, reason, before_tokens, after_tokens, messages_removed}`` once one committed (the
#: hermes-cloud plugin's post_compaction hook, hermes_plugin/context_events.py). Clients reload the stored transcript
#: after the turn, where rows carry ``vixi_compacted`` / ``vixi_summary`` (``display_marks``).
CONTEXT_COMPACTING = "context.compacting"
CONTEXT_COMPACTED = "context.compacted"
_LOCK = threading.RLock()


def journal_path() -> Path:
    return Path(os.environ.get("HERMES_HOME", "/opt/data")) / "vixi-events.sqlite"


def _connect() -> sqlite3.Connection:
    path = journal_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=10, check_same_thread=False)
    db.execute("PRAGMA journal_mode=WAL")
    db.execute("PRAGMA synchronous=NORMAL")
    db.execute("CREATE TABLE IF NOT EXISTS events (session TEXT, seq INTEGER, name TEXT, payload TEXT, at REAL, "
               "PRIMARY KEY(session, seq))")
    db.execute("CREATE INDEX IF NOT EXISTS idx_events_at ON events(at)")
    # The sidecar's supervisor sets a flag before it stops a run, so the run ends with the supervisor's reason.
    db.execute("CREATE TABLE IF NOT EXISTS run_flags (session TEXT, run_id TEXT, code TEXT, message TEXT, "
               "PRIMARY KEY(session, run_id))")
    return db


PRUNE_INTERVAL_S = 300.0
_LAST_PRUNE_AT: float = 0.0
_LAST_PRUNE_PATH: str = ""


class Journal:
    """One per stream; ``append`` is thread-safe (the executor thread enqueues tool events)."""

    def __init__(self, session_id: str):
        global _LAST_PRUNE_AT, _LAST_PRUNE_PATH
        self.session_id = session_id
        self.db = _connect()
        now_mono = time.monotonic()
        jpath = str(journal_path())
        with _LOCK, self.db:
            if jpath != _LAST_PRUNE_PATH or _LAST_PRUNE_AT == 0.0 or (now_mono - _LAST_PRUNE_AT) >= PRUNE_INTERVAL_S:
                self.db.execute("DELETE FROM events WHERE at < ?", (time.time() - RETENTION_S,))
                _LAST_PRUNE_AT = now_mono
                _LAST_PRUNE_PATH = jpath
            row = self.db.execute("SELECT COALESCE(MAX(seq), 0) FROM events WHERE session=?", (session_id,)).fetchone()
        self.last_seq = int(row[0] or 0)

    def append(self, name: str, payload: dict[str, Any]) -> None:
        if name == "run.cancelled" and payload.get("restarted") is True and "stop_reason" not in payload:
            cause = stop_reason()   # a clean drain for the owner's sign-out / quit / update: say which (a Stop is not stamped)
            if cause:
                payload["stop_reason"] = cause
        try:
            body = json.dumps(payload, ensure_ascii=False, default=str)
        except (TypeError, ValueError):
            body = json.dumps({"seq": payload.get("seq"), "unserializable": True})
        with _LOCK, self.db:
            try:
                self.db.execute("INSERT INTO events VALUES (?, ?, ?, ?, ?)",
                                (self.session_id, int(payload["seq"]), name, body, time.time()))
            except sqlite3.IntegrityError:
                # Another writer (the sidecar supervisor ending a wedged run) took this seq: never replace its row.
                row = self.db.execute("SELECT COALESCE(MAX(seq), 0) FROM events WHERE session=?",
                                      (self.session_id,)).fetchone()
                payload["seq"] = int(row[0] or 0) + 1
                self.db.execute("INSERT INTO events VALUES (?, ?, ?, ?, ?)",
                                (self.session_id, payload["seq"], name,
                                 json.dumps(payload, ensure_ascii=False, default=str), time.time()))
            self.last_seq = max(self.last_seq, int(payload["seq"]))

    def close(self) -> None:
        try:
            self.db.close()
        except Exception:  # noqa: BLE001
            pass


# ---- run lifecycle (docs/handoffs/cross-device-contract.md, Gateway): one row per session, the sidecar reads it ----
RUN_STATES = {"queued": "running", "running": "running", "stopping": "running",
              "waiting_for_approval": "waiting_for_approval", "completed": "completed", "failed": "failed",
              "cancelled": "cancelled", "interrupted": "cancelled"}
TERMINAL = ("completed", "failed", "cancelled")
_RUNS_DB: sqlite3.Connection | None = None
_RUNS_DB_PATH: str = ""
_RUNS_DB_LOCK = threading.RLock()


def close_runs_db() -> None:
    """Close the cached runs DB handle safely (for shutdown and tests)."""
    global _RUNS_DB, _RUNS_DB_PATH
    with _RUNS_DB_LOCK:
        db = _RUNS_DB
        _RUNS_DB = None
        _RUNS_DB_PATH = ""
        if db is not None:
            try:
                db.close()
            except sqlite3.Error:
                pass


def _runs_db() -> sqlite3.Connection:
    global _RUNS_DB, _RUNS_DB_PATH
    jpath = str(journal_path())
    with _RUNS_DB_LOCK:
        if _RUNS_DB is not None and _RUNS_DB_PATH != jpath:
            try:
                _RUNS_DB.close()
            except sqlite3.Error:
                pass
            _RUNS_DB = None
        if _RUNS_DB is None:
            db = _connect()
            db.execute("CREATE TABLE IF NOT EXISTS runs (session TEXT PRIMARY KEY, run_id TEXT, state TEXT, updated REAL)")
            db.execute(INTERRUPTED_DDL)
            db.execute("CREATE TABLE IF NOT EXISTS vixi_meta (key TEXT PRIMARY KEY, value REAL)")
            _RUNS_DB = db
            _RUNS_DB_PATH = jpath
        return _RUNS_DB


# ---- turns a restart cut off (fixes/agent-internal-text-leaks.md §3.3 B): the sidecar's resumer (hermes_cloud/resume.py)
# reads this table, resumes a fresh row, counts `attempts` and deletes rows it consumed. Only sessions with a row in
# `runs` (session-chat runs of the API server) are recorded, so messaging sessions keep upstream's own resume.
INTERRUPTED_DDL = ("CREATE TABLE IF NOT EXISTS interrupted (session TEXT PRIMARY KEY, run_id TEXT, reason TEXT, at REAL, "
                   "attempts INTEGER DEFAULT 0)")
_INTERRUPTED_UPSERT = ("ON CONFLICT(session) DO UPDATE SET run_id = excluded.run_id, reason = excluded.reason, "
                       "at = excluded.at")  # attempts is kept: a resume that is itself interrupted still counts


def note_interrupted(session_id: Any, reason: str) -> None:
    """A restart/shutdown interrupted this session's attended turn (patch p05 wraps ``owner_stop_notice``)."""
    if not session_id:
        return
    reason = stop_reason() or reason   # the owner's own stop names itself: the chat then says why (sessions.py state)
    try:
        with _LOCK, _runs_db() as db:
            db.execute("INSERT INTO interrupted (session, run_id, reason, at) SELECT session, run_id, ?, ? FROM runs "
                       "WHERE session = ? " + _INTERRUPTED_UPSERT, (str(reason), time.time(), str(session_id)))
    except Exception:  # noqa: BLE001 - observation only
        pass


def fail_run(session_id: str, run_id: str, code: str, message: str | None = None, *,
             db: sqlite3.Connection | None = None) -> bool:
    """End ``run_id`` with ``run.failed(code)`` unless the journal already holds a terminal event for it. Returns True
    when it wrote. One ``BEGIN IMMEDIATE`` transaction, ``seq = MAX+1``: safe against a second writer. The sidecar's
    ``events_journal.fail_run`` runs the same SQL (a test keeps them in step)."""
    own_db = db is None
    db = db or _runs_db()
    message = message or FAIL_MESSAGES.get(code, FAIL_MESSAGES["agent_error"])
    if own_db:
        _LOCK.acquire()
    try:
        db.execute("BEGIN IMMEDIATE")
        try:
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
                if code in RESUMABLE:
                    fields["resumable"] = True
                body = json.dumps(fields, ensure_ascii=False)
                db.execute("INSERT INTO events VALUES (?, ?, ?, ?, ?)", (session_id, seq, "run.failed", body, now))
            db.execute("UPDATE runs SET state='failed', updated=? WHERE session=? AND run_id=? AND state NOT IN (?, ?, ?)",
                       (time.time(), session_id, run_id, *TERMINAL))
            db.commit()
            return wrote
        except BaseException:
            db.rollback()
            raise
    finally:
        if own_db:
            _LOCK.release()


def set_flag(session_id: str, run_id: str, code: str, message: str) -> None:
    with _LOCK, _runs_db() as db:
        db.execute("INSERT OR REPLACE INTO run_flags VALUES (?, ?, ?, ?)", (session_id, run_id, code, message))


def peek_flag(session_id: str, run_id: str) -> tuple[str, str] | None:
    """The supervisor's reason for ending this run, if it set one (it stopped the run on purpose)."""
    try:
        with _LOCK:
            row = _runs_db().execute("SELECT code, message FROM run_flags WHERE session=? AND run_id=?",
                                     (session_id, run_id)).fetchone()
        return (row[0], row[1]) if row else None
    except Exception:  # noqa: BLE001
        return None


def take_flag(session_id: str, run_id: str) -> tuple[str, str] | None:
    flag = peek_flag(session_id, run_id)
    if flag:
        try:
            with _LOCK, _runs_db() as db:
                db.execute("DELETE FROM run_flags WHERE session=? AND run_id=?", (session_id, run_id))
        except Exception:  # noqa: BLE001
            pass
    return flag


def plan_limit_message(now: float | None = None) -> str:
    """The stop words for a turn the model proxy refused over the plan's daily budget (S7: the same answer on every
    surface). Control's own message from the sidecar's PlanUsage when it already sees the limit (the plan, when it resets,
    the plan to upgrade to); else the same shape with the next 00:00 UTC as "resets in about 3 h 6 min" (the window
    LiteLLM's 1d budget uses), never a bare "00:00 UTC" the person has to convert. Fails soft to that text."""
    try:
        # The hermes-cloud plugin's plan_usage module, under whatever name the plugin loader registered it (absent in
        # unit tests). Its fetch is the sidecar's cached PlanUsage, 10 s per process.
        mods = [m for n, m in list(sys.modules.items()) if n.rsplit(".", 1)[-1] == "plan_usage"
                and callable(getattr(m, "fetch", None)) and callable(getattr(m, "limit_reached", None))]
        u = mods[0].fetch(timeout=0.5) if mods else None
        if isinstance(u, dict) and u.get("reached") and isinstance(u.get("message"), str) and u["message"]:
            return u["message"]
    except Exception:  # noqa: BLE001
        pass
    left = 86400 - int(time.time() if now is None else now) % 86400
    mins = max(1, -(-left // 60))
    h, m = divmod(mins, 60)
    when = "a moment" if left <= 60 else "about " + (f"{h} h" + (f" {m} min" if m else "") if h else f"{m} min")
    return ("You've used today's AI allowance on your plan, so Vixi stopped this chat and its helpers. The allowance "
            "covers everything Vixi does for you: chats, research teams, automations and images. "
            f"It resets in {when}. Upgrade for a bigger daily allowance.")


def plain_failure(error: Any) -> tuple[str, str] | None:
    """``("plan_limit", plain words)`` when a provider error text is the model proxy refusing a key over its budget (the
    422 "Budget has been exceeded", also wrapped as "custom rejected this request as malformed ... Provider said:"),
    ``("context_full", plain words)`` when it is upstream's "grown too long ... /new ... /compress" copy for a chat that
    no longer fits the model, else None. Every place that turns an agent failure into a ``run.failed`` / ``error`` goes
    through this."""
    text = str(error).lower() if error else ""
    if _BUDGET_EXCEEDED in text:
        return "plan_limit", plan_limit_message()
    if any(m in text for m in _CONTEXT_FULL_MARKERS):
        return "context_full", FAIL_MESSAGES["context_full"]
    if any(m in text for m in _BUSY_MARKERS):
        return "provider_busy", FAIL_MESSAGES["provider_busy"]
    return None


def raw_failure(text: Any) -> tuple[str, str] | None:
    """Like :func:`plain_failure`, and also the catch-all for a text that is plainly a raw provider error (CLI hints,
    ``Provider said: HTTP 4xx``): ``("provider_error", plain words)``. For a reply that came back as the answer itself
    (a helper's failure the model passed on, or a failed turn's result text). None for anything else."""
    known = plain_failure(text)
    if known:
        return known
    low = str(text).lower() if text else ""
    if any(m in low for m in _RAW_MARKERS) and not any(m in low for m in _CONTEXT_FULL_MARKERS):
        return "provider_error", FAIL_MESSAGES["provider_error"]
    return None


def terminal_reason(session_id: str, run_id: str, *, failed: bool, error: str | None = None) -> tuple[str, str]:
    """``(code, message)`` for a run that is ending with no terminal event: the supervisor's flag, else an agent
    error (the redacted exception text) when the run failed, else it was interrupted. The model proxy refusing a key over
    its budget is the plan's daily allowance running out: ``plan_limit`` with plain words, never the provider text."""
    flag = take_flag(session_id, run_id)
    if flag:
        return flag
    if failed and raw_failure(error):
        return raw_failure(error)  # type: ignore[return-value]
    if failed:
        return "agent_error", error or FAIL_MESSAGES["agent_error"]
    return "interrupted", FAIL_MESSAGES["interrupted"]


def reset_stale_runs() -> None:
    """Gateway start: no run of an earlier process is alive any more. One that was still going was killed (SIGKILL,
    OOM: no settlement ran), so it is recorded as interrupted (the sidecar's resumer continues it) and ended with a
    journaled ``run.failed(instance_restarted)`` so a device following it sees it end. ``gateway_started`` tells the
    resumer which records belong to an earlier process (only those are resumed, never one written while this process
    is still draining)."""
    now = time.time()
    cause = stop_reason(now)   # the owner signed out / quit / updated: the runs it cut off say so, not "restarted"
    try:
        with _LOCK:
            db = _runs_db()
            with db:
                # ``at`` = when the run was last seen alive (its last journaled event), so a record of a run the previous
                # container lost dates from before this container started (resume.py scopes HERMES_RESUME_INTERRUPTED by it).
                db.execute("INSERT INTO interrupted (session, run_id, reason, at) SELECT session, run_id, ?, "
                           "MIN(?, COALESCE((SELECT MAX(e.at) FROM events e WHERE e.session = runs.session), updated, ?)) "
                           "FROM runs WHERE state NOT IN (?, ?, ?) " + _INTERRUPTED_UPSERT, (cause or "killed", now, now, *TERMINAL))
                db.execute("INSERT OR REPLACE INTO vixi_meta VALUES ('gateway_started', ?)", (now,))
            stale = db.execute("SELECT session, run_id FROM runs WHERE state NOT IN (?, ?, ?)", TERMINAL).fetchall()
            for session_id, run_id in stale:
                fail_run(session_id, run_id, cause or "instance_restarted", db=db)
        clear_stop_reason()   # consumed: a crash later is a crash
    except Exception:  # noqa: BLE001 - observation only
        pass


def record_run(session_id: Any, run_id: str, status: str, *, since: float | None = None) -> None:
    """Called from the adapter's ``_set_run_status`` (every status change of every run). ``updated`` moves only when
    the state (or run) changes, so it marks when the run entered its current state (the sidecar's pending approvals
    are the ``approval.request`` events journaled since then, minus the answered ones). ``since`` sets it explicitly
    (a run still waiting on an older request after another one was answered)."""
    state = RUN_STATES.get(status)
    if not session_id or not state:
        return
    try:
        with _LOCK, _runs_db() as db:
            if since is not None:
                db.execute("INSERT OR REPLACE INTO runs VALUES (?, ?, ?, ?)", (str(session_id), run_id, state, since))
                return
            db.execute(
                "INSERT INTO runs VALUES (?, ?, ?, ?) ON CONFLICT(session) DO UPDATE SET "
                "updated = CASE WHEN runs.state != excluded.state OR runs.run_id != excluded.run_id "
                "THEN excluded.updated ELSE runs.updated END, run_id = excluded.run_id, state = excluded.state "
                # a run that ended never goes back to running, and a failed one (the supervisor's verdict) stays failed
                "WHERE NOT (runs.run_id = excluded.run_id AND runs.state IN ('completed', 'failed', 'cancelled') "
                "AND (excluded.state NOT IN ('completed', 'failed', 'cancelled') OR runs.state = 'failed'))",
                (str(session_id), run_id, state, time.time()))
    except Exception:  # noqa: BLE001
        pass


def active_run(adapter: Any, session_id: str) -> str | None:
    """The run id still executing on this session in this gateway process, else None (one active run per session)."""
    runs = adapter.__dict__.setdefault("_vixi_session_runs", {})
    hit = runs.get(session_id)
    if hit is not None and not hit[1].done():
        return hit[0]
    runs.pop(session_id, None)
    return None


def claim_session(adapter: Any, session_id: str, run_id: str, task: Any, events: Any = None) -> None:
    """Claim the session for this run and keep a handle to its event queue (approval answers are journaled on it)."""
    runs = adapter.__dict__.setdefault("_vixi_session_runs", {})
    runs[session_id] = (run_id, task)
    if events is not None:
        adapter.__dict__.setdefault("_vixi_run_events", {})[run_id] = events

    def _release(_t: Any) -> None:
        if runs.get(session_id, (None,))[0] == run_id:
            runs.pop(session_id, None)
        adapter.__dict__.get("_vixi_run_events", {}).pop(run_id, None)
        adapter.__dict__.get("_vixi_pending", {}).pop(run_id, None)
    task.add_done_callback(_release)


def note_approval(adapter: Any, run_id: str, event: dict[str, Any]) -> None:
    """A session-stream approval was asked (executor thread): remember it until a device answers it."""
    pending = adapter.__dict__.setdefault("_vixi_pending", {}).setdefault(run_id, {})
    pending[str(event.get("request_id") or f"_{len(pending)}")] = time.time()


_CHOICE_ALIASES = {"approve": "once", "approved": "once", "allow": "once"}


def _via(headers: Any) -> dict[str, Any]:
    """Who answered when it was not a person: ``auto`` (the chat switched to Auto) or ``timer`` (the answer timer
    allowed it after ``X-Vixi-After`` seconds nobody answered; hermes_cloud/answer_timer.py)."""
    v = str(headers.get("X-Vixi-Via", "")).strip().lower()
    if v == "auto":
        return {"via": "auto"}
    if v == "timer":
        try:
            after = max(0, min(int(str(headers.get("X-Vixi-After", "0")).strip() or 0), 3600))
        except ValueError:
            after = 0
        return {"via": "timer", "after_s": after}
    return {}


def _pending_entry(adapter: Any, run_id: str, request_id: str) -> dict[str, Any] | None:
    """Upstream's own pending entry (its gateway approval queue) for ``request_id``, or None when nothing waits on it.
    The run's queue first (the plain branch keys it by run id), then every queue (the session-authority branch keys it
    by the session key; request ids are unique). Raises when the queues cannot be read."""
    from tools import approval as up
    keys = [k for k in (getattr(adapter, "_run_approval_sessions", {}).get(run_id),) if k]
    keys += [k for k in list(getattr(up, "_gateway_queues", {}) or {}) if k not in keys]
    for key in keys:
        for d in up.list_gateway_approvals(key) or []:
            if isinstance(d, dict) and str(d.get("request_id") or "") == request_id:
                return dict(d)
    return None


async def approval_refusal(adapter: Any, run_id: str, request: Any) -> Any:
    """Before ``POST /v1/runs/:id/approval`` resolves anything: an allow that the answer timer (``X-Vixi-Via: timer``) or
    Auto (``X-Vixi-Via: auto``) sends for a root chat's own card is re-checked on upstream's OWN pending entry for that
    request id (floors, the chat's mode and Auto allow-list: the plugin's ``delegation_ext.root_refusal``), never on the
    events journal the sidecar judged it from (the model's terminal can write that file; review-instance-fixes #0).
    Returns a 409 ``{"error": {"code": "refused", "reason"}}`` response (nothing resolved; the card waits for the person),
    or None to let the route answer. A person's answer (no ``X-Vixi-Via``), a deny and an unauthenticated call pass."""
    try:
        if not _via(request.headers):
            return None
        auth = getattr(adapter, "_check_auth", None)
        if auth is not None and auth(request):
            return None   # the route answers its own auth error
        body = await request.json()
    except Exception:  # noqa: BLE001 - unreadable: the route answers it (a bad body resolves nothing)
        return None
    body = body if isinstance(body, dict) else {}
    choice = str(body.get("choice", "")).strip().lower()
    if _CHOICE_ALIASES.get(choice, choice) == "deny":
        return None
    via = _via(request.headers).get("via")
    rid = body.get("request_id")
    why: str | None
    if not isinstance(rid, str) or not rid.strip():
        why = "unknown"   # the timer and Auto always name the card; never let them resolve "the oldest one"
    else:
        try:
            entry = _pending_entry(adapter, run_id, rid.strip())
            entry_ok = True
        except Exception:  # noqa: BLE001 - never decide for the person on data we could not read
            entry, entry_ok = None, False
        if entry_ok and entry is None:
            return None   # nothing waits on it: the route resolves nothing
        status = getattr(adapter, "_run_statuses", {}).get(run_id) or {}
        events = adapter.__dict__.get("_vixi_run_events", {}).get(run_id)
        session = str(status.get("session_id") or getattr(events, "session_id", "") or "")
        try:
            from tools import vixi_swarm
            judge = getattr(getattr(vixi_swarm, "_IMPL", None), "root_refusal", None)
        except Exception:  # noqa: BLE001
            judge = None
        try:
            why = judge(session, entry, via) if judge is not None else "unknown"
        except Exception:  # noqa: BLE001
            why = "unknown"
    if not why:
        return None
    from aiohttp import web
    return web.json_response({"error": {
        "code": "refused", "reason": str(why)[:40], "type": "invalid_request_error",
        "message": "This approval waits for the person: Vixi did not allow it automatically."}}, status=409)


async def approval_answered(adapter: Any, run_id: str, request: Any, response: Any) -> None:
    """After ``POST /v1/runs/:id/approval`` succeeded (plain or session-authority branch): journal
    ``approval.responded {request_id, choice, run_id}`` on the run's session stream and put the run back to
    ``running`` (or keep it waiting, since the oldest open request, when others are still open), so every device and
    the runs table see the answer now and not at the next tool event. An answer the agent sent because the chat switched
    to Auto carries the header ``X-Vixi-Via: auto`` (the route needs the gateway's local API key, so clients can't set
    it): it is journaled with ``via: "auto"`` and the card reads "Allowed by Auto". The answer timer sends
    ``X-Vixi-Via: timer`` + ``X-Vixi-After``: journaled ``via: "timer", after_s`` ("Approved automatically after 20 s")."""
    if getattr(response, "status", 0) != 200:
        return
    events = adapter.__dict__.get("_vixi_run_events", {}).get(run_id)
    if events is None:  # not a live session-stream run of this process
        return
    try:
        body = await request.json()  # aiohttp caches the body the handler already read
    except Exception:  # noqa: BLE001
        body = {}
    body = body if isinstance(body, dict) else {}
    raw = str(body.get("choice", "")).strip().lower()
    choice = _CHOICE_ALIASES.get(raw, raw) or None
    pending = adapter.__dict__.setdefault("_vixi_pending", {}).setdefault(run_id, {})
    try:
        via = _via(request.headers)
    except Exception:  # noqa: BLE001
        via = {}
    rid = body.get("request_id")
    if isinstance(rid, str) and rid.strip():
        answered = [rid.strip()]
    elif any(body.get(k) in (True, 1, "1", "true") for k in ("all", "resolve_all")):
        answered = list(pending) or [None]
    else:  # upstream resolves the oldest one (FIFO)
        answered = [min(pending, key=pending.get)] if pending else [None]
    for r in answered:
        if r is not None:
            pending.pop(r, None)
        events.enqueue("approval.responded", {"request_id": r, "choice": choice, "run_id": run_id, **via})
    status = getattr(adapter, "_run_statuses", {}).get(run_id) or {}
    if status.get("status") in ("completed", "failed", "cancelled", "interrupted"):
        return
    if pending:
        adapter._set_run_status(run_id, "waiting_for_approval", last_event="approval.request")
        record_run(status.get("session_id") or events.session_id, run_id, "waiting_for_approval",
                   since=min(pending.values()))
    else:
        adapter._set_run_status(run_id, "running", last_event="approval.responded")


def event_page(session_id: str, after: Any, limit: int = 500) -> dict[str, Any]:
    """Events of a session after ``seq``; the sidecar serves this shape. ``has_more`` asks for another page."""
    try:
        cursor = max(0, int(after or 0))
    except (TypeError, ValueError):
        raise ValueError("after must be a non-negative integer") from None
    db = _connect()
    try:
        rows = db.execute("SELECT seq, name, payload FROM events WHERE session=? AND seq>? ORDER BY seq LIMIT ?",
                          (session_id, cursor, limit + 1)).fetchall()
    finally:
        db.close()
    page = rows[:limit]
    return {"version": 1, "session_id": session_id,
            "events": [{"event": r[1], "data": json.loads(r[2])} for r in page],
            "cursor": page[-1][0] if page else cursor, "has_more": len(rows) > limit}


SUBAGENT_KEYS = ("goal", "task_count", "task_index", "subagent_id", "child_session_id", "delegation_id", "parent_id",
                 "depth", "model", "tool_count", "status", "summary", "duration_seconds", "input_tokens",
                 "output_tokens", "reasoning_tokens", "api_calls", "cost_usd", "files_read", "files_written",
                 # swarms (docs/SWARM.md §6; patch p08 puts them on the relay). The run is `swarm_run_id`, never `run_id`:
                 # every stream payload's `run_id` is the API run the journal replays by (events_journal.run_events).
                 "swarm_run_id", "member_id", "node", "board_item")


def subagent_fields(kwargs: dict[str, Any]) -> dict[str, Any]:
    return {k: kwargs[k] for k in SUBAGENT_KEYS if kwargs.get(k) is not None}


# ---- helpers' events and live feed (docs/SWARM.md §14.3; patch p31) ----
# The relay of EVERY helper (any depth, background or not) hands its own child's events to relay_event(); the hermes-cloud
# plugin (swarm_feed) puts them on the ROOT chat's live run or journal. They never depend on the root agent's progress
# callback: in the session-runner path that callback forwards only the root's own tool.started/completed to the chat
# stream, and a background helper outlives the root turn anyway.
SUBAGENT_EVENTS = frozenset({"subagent.start", "subagent.tool", "subagent.tool_done", "subagent.text",
                             "subagent.complete"})
#: subagent.tool_done ``preview``: the redacted result, at most this many UTF-8 bytes.
TOOL_DONE_PREVIEW_BYTES = 1024
#: The hermes-cloud plugin's ``swarm_feed`` (gateway process), installed at plugin load; None = not loaded.
_FEED: Any = None


def install_feed(impl: Any) -> None:
    global _FEED
    _FEED = impl


def feed_installed() -> bool:
    return _FEED is not None


def noop_progress(*_a: Any, **_k: Any) -> None:
    """p31: the parent callback of a helper relay whose parent has none (the relay still reports through relay_event)."""
    return None


def _feed(name: str, *args: Any) -> Any:
    fn = getattr(_FEED, name, None) if _FEED is not None else None
    if fn is None:
        return None
    try:
        return fn(*args)
    except Exception:  # noqa: BLE001 - the feed is observation; it never breaks a helper's turn
        return None


def tool_done_preview(result: Any) -> str:
    """A helper's tool result for ``subagent.tool_done``: redacted BEFORE the cut (a cut never leaves a secret's prefix),
    then at most ``TOOL_DONE_PREVIEW_BYTES`` UTF-8 bytes."""
    from agent.redact import redact_sensitive_text

    if result is None:
        return ""
    text = result if isinstance(result, str) else json.dumps(result, ensure_ascii=False, default=str)
    text = redact_sensitive_text(text[:8192], force=True)
    raw = text.encode("utf-8")
    if len(raw) <= TOOL_DONE_PREVIEW_BYTES:
        return text
    return raw[: TOOL_DONE_PREVIEW_BYTES - 3].decode("utf-8", errors="ignore") + "..."


def subagent_payload(name: str, tool_name: Any, preview: Any, args: Any, kwargs: dict[str, Any]) -> dict[str, Any] | None:
    """The stream payload of one helper event (None: not one we carry). ``depth`` is the member's depth (1 = the root
    chat's own helper, like ``members.depth``); upstream's relay counts from 0 at our pin."""
    if name not in SUBAGENT_EVENTS:
        return None
    from agent.redact import redact_sensitive_text

    fields = subagent_fields(kwargs)
    if isinstance(fields.get("depth"), int) and not isinstance(fields["depth"], bool):
        fields["depth"] = fields["depth"] + 1
    if name == "subagent.text":
        return {**fields, "delta": str(preview or "")} if preview else None
    if name == "subagent.tool_done":
        try:
            duration_ms = int(round(float(kwargs.get("duration") or 0) * 1000))
        except (TypeError, ValueError):
            duration_ms = 0
        return {"tool_name": tool_name, "tool_call_id": kwargs.get("tool_call_id"), "is_error": bool(kwargs.get("is_error")),
                "duration_ms": duration_ms, "preview": tool_done_preview(kwargs.get("result")), **fields}
    payload = {"tool_name": tool_name,
               "preview": redact_sensitive_text(str(preview), force=True) if preview is not None else None,
               "args": args if name == "subagent.tool" else None, **fields}
    if name == "subagent.tool" and kwargs.get("tool_call_id"):
        payload["tool_call_id"] = kwargs["tool_call_id"]
    return payload


def relay_event(name: str, tool_name: Any, preview: Any, args: Any, kwargs: dict[str, Any],
                parent_session: Any = None) -> bool:
    """p31: one event a helper's relay emits for its OWN child (nested children's relays report theirs). The plugin
    resolves the ROOT chat from ``parent_session`` (the delegating agent's session) and journals it there; text goes
    to the live feed only. True when the plugin took it."""
    if _FEED is None or name not in SUBAGENT_EVENTS:
        return False
    payload = subagent_payload(name, tool_name, preview, args, kwargs)
    if payload is None:
        return False
    return bool(_feed("relay", name, payload, str(parent_session or "")))


def new_turn(member_id: Any) -> None:
    """p31: a helper's new model turn starts with no tool call before it (its schema-retry turn). Its first answer is
    persisted already, so the ring of not-yet-persisted text restarts (else that answer showed twice: messages +
    ``live_text``)."""
    if member_id:
        _feed("flush", str(member_id))


def live_reply(mid: str) -> dict[str, Any]:
    """The live route's body: ``live_text`` plus its position ``live_gen`` / ``live_end`` (docs/SWARM.md §14.3)."""
    state = _feed("live_state", mid)
    if isinstance(state, dict):
        text = state.get("live_text")
        gen, end = state.get("live_gen"), state.get("live_end")
        return {"member_id": mid, "live_text": text if isinstance(text, str) and text else None,
                "live_gen": gen if isinstance(gen, int) else None, "live_end": end if isinstance(end, int) else 0}
    text = _feed("live_text", mid)   # an older plugin: no positions
    return {"member_id": mid, "live_text": text if isinstance(text, str) and text else None}


def subagent_live_handler(adapter: Any):
    """``GET /api/vixi/subagents/{member_id}/live`` (p31): a running helper's not-yet-persisted reply text from the
    feed's in-memory ring, with its position. The sidecar's transcript route reads it on demand (``live_text``,
    ``live_gen``, ``live_end``); nothing is written."""
    from aiohttp import web

    async def handle(request: "web.Request") -> "web.Response":
        auth_err = adapter._check_auth(request)
        if auth_err:
            return auth_err
        return web.json_response(live_reply(str(request.match_info.get("member_id") or "")[:200]))

    return handle


def plan_state(result: Any) -> dict[str, Any] | None:
    """A client-safe todo snapshot from a ``todo_list`` tool result (tools/todo_tool.py prints
    ``{"todos": [...], "revision": N, ...}``); mirrors tui_gateway/tool_progress._normalize_todo_state."""
    value = result
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return None
    if not isinstance(value, dict) or not isinstance(value.get("todos"), list):
        return None
    try:
        revision = max(0, int(value.get("revision") or 0))
    except (TypeError, ValueError):
        return None
    todos = [t for t in value["todos"] if isinstance(t, dict)]
    if not todos and revision == 0:
        return None
    return {"todos": todos, "revision": revision}


_LEGACY_VIEW: Any = None


def legacy_db(store: Any) -> Any:
    """The old ``SessionDB`` verbs (and row shapes) over a storage-interface handle. v0.23.6 moved the store behind
    ``persistence``; ``hermes_state._SessionDB`` still maps those verbs onto it, so this binds it to the adapter's
    handle (without opening or closing anything) and adds the verbs we use that it dropped."""
    global _LEGACY_VIEW
    if store is None:
        return None
    if _LEGACY_VIEW is None:
        import hermes_state

        class _View(hermes_state._SessionDB):
            def __init__(self, handle: Any) -> None:  # noqa: D107 - borrowed handle: never opened or closed here
                self._store, self._stack, self._reference, self._identity = handle, None, None, None
                self._lock, self._calls, self._closed, self.read_only = threading.Lock(), 0, False, False

            def get_compression_tip(self, session_id: str) -> str:
                return self._store.lineage.tip(session_id)

            def update_session_model(self, session_id: str, model: str) -> None:
                self._store.sessions.update_model(session_id, model)

            def rewind_user_turn(self, session_id: str, ordinal: int) -> Any:
                return self._store.messages.rewind_user_turn(session_id, ordinal)

            def rewrite_pruned_rows(self, session_id: str, pairs: list) -> Any:
                from agent.conversation_compression_archive import held_message
                from persistence.conversation.messages import NewMessage, PrunedRowChange
                return self._store.messages.rewrite_pruned_rows(session_id, [
                    PrunedRowChange(held_message(old), NewMessage.from_live(new), NewMessage.from_live(old))
                    for old, new in pairs])
        _LEGACY_VIEW = _View
    return _LEGACY_VIEW(store)


async def adapter_db(adapter: Any) -> Any:
    """``legacy_db`` over the API server adapter's store for this request's profile (None when it has none)."""
    return legacy_db(adapter._store_beside(await adapter._ensure_store_async()))


#: Longest progress message the stream carries (an MCP server's free text; the row shows one line).
PROGRESS_MESSAGE_MAX = 200


def tool_progress(tool_name: Any, message: Any, kwargs: dict[str, Any]) -> dict[str, Any]:
    """The ``tool.progress`` payload of a running call (upstream ``tools/context.py``: an MCP
    server's ``notifications/progress`` or a tool reporting through ``current_tool_progress()``). Built by upstream's
    own ``tool_progress_payload`` and renamed onto this stream's keys (``tool_call_id`` pairs it with the row
    ``tool.started`` opened); the message is server text, so it is redacted and capped like a result preview."""
    from agent.redact import redact_sensitive_text
    from tools.context import tool_progress_payload

    p = tool_progress_payload(tool_name, message, kwargs)
    text = p.get("message")
    if text:
        text = redact_sensitive_text(" ".join(str(text).split()), force=True)[:PROGRESS_MESSAGE_MAX]
    percent = p.get("percent")
    return {"tool_call_id": p.get("tool_id") or None, "tool_name": p.get("name") or None,
            "progress": p.get("progress"), "total": p.get("total"),
            "percent": int(percent) if isinstance(percent, (int, float)) else None, "message": text or None}


# ---- the chat's context, shown to the person (docs/handoffs/context/DESIGN.md UX-1, UX-3; patch p35) ----------------
_SUMMARY_MAX = 6000
#: Summary sections written for the model, not the person: the verbatim user messages (still shown above the
#: divider) and the recovery hint (a tool call recipe) end it; the task snapshot (the last ask, quoted for the model)
#: is dropped.
_SUMMARY_CUT = ("\n## User Messages (verbatim", "\n## Context Recovery")
_SUMMARY_DROP = "## Historical Task Snapshot"
#: Dropped too: p32's reading note for the model ("## How to read this summary", vixi_context.TRUST_HEADING).
_SUMMARY_DROPS = (_SUMMARY_DROP, "## How to read this summary")
#: The deterministic fallback's own words (agent/context_compressor.py _build_static_fallback_summary).
_FALLBACK_MARK = "deterministic fallback"


def compaction_status(kind: Any, message: Any) -> dict[str, Any] | None:
    """``context.compacting`` payload for an agent status line: ``{"phase": "start"}`` for upstream's in-progress
    compaction lines (``agent.conversation_compression.is_compaction_progress_status``: "Compacting context", the
    preflight / retry lines), ``{"phase": "done"}`` for its ``compacted`` edge, else None (every other status)."""
    kind = str(kind or "")
    if kind == "compacted":
        return {"phase": "done"}
    text = message if isinstance(message, str) else kind
    try:
        from agent.conversation_compression import is_compaction_progress_status
        started = bool(is_compaction_progress_status(text))
    except Exception:  # noqa: BLE001 - outside the tree (tests) or a renamed helper
        started = False
    # v0.23.6 marks progress lines by type (CompactionProgressText), lost on any str copy; keep the documented wording too
    started = started or kind == "compacting" or (kind == "lifecycle" and "Compacting context" in text)
    return {"phase": "start"} if started else None


def summary_text(content: Any) -> str:
    """The summary body of a compaction carrier, for the person: without the model-facing prefix, end marker, the
    carried user ask, the verbatim user messages and the recovery hint; upstream's elision markers read "…"."""
    text = content if isinstance(content, str) else ""
    if not text:
        return ""
    try:
        from agent.context_compressor import ContextCompressor
        body = ContextCompressor._strip_summary_prefix(text)
    except Exception:  # noqa: BLE001
        body = text
    # The documented shape, whatever upstream's helper left (or a reworded helper): "<prefix>:\n<body>\n--- END OF ..."
    body = body if isinstance(body, str) else text
    if "avoid repeating it:" in body:
        body = body.split("avoid repeating it:", 1)[-1]
    body = body.split("--- END OF CONTEXT SUMMARY", 1)[0]
    body = "\n" + body.strip()
    for cut in _SUMMARY_CUT:
        at = body.find(cut)
        if at >= 0:
            body = body[:at]
    import re
    for drop in _SUMMARY_DROPS:
        at = body.find("\n" + drop)
        if at >= 0:
            nxt = body.find("\n## ", at + 1)
            body = body[:at] + (body[nxt:] if nxt >= 0 else "")
    body = re.sub(r"⟪HERMES-CONTEXT-COMPRESSION:[^⟫]*⟫", "…", body)
    body = re.sub(r"\[SKILL_PRUNED:[^\]]*\]", "", body).strip()
    return body if len(body) <= _SUMMARY_MAX else body[:_SUMMARY_MAX].rstrip() + "…"


def _is_carrier(message: dict[str, Any]) -> bool:
    if message.get("_compressed_summary"):
        return True
    try:
        from agent.context_compressor import is_compaction_summary_message
        return bool(is_compaction_summary_message(message))
    except Exception:  # noqa: BLE001
        content = message.get("content")
        return isinstance(content, str) and content.lstrip().startswith("[CONTEXT COMPACTION")


def display_marks(message: Any) -> dict[str, Any]:
    """Extra keys for a stored row on ``GET /api/sessions/{id}/messages`` (read with ``include_compacted=true``):
    ``vixi_compacted: true`` for a row a compaction archived (``active`` 0: shown above the divider, no longer in the
    model's context, read-only), ``vixi_summary: {"text", "fallback"}`` on the LIVE carrier (the divider's summary;
    ``fallback`` = written without the summarizer). Archived carriers get only the flag. Compaction scaffolding rows also
    get ``vixi_compaction`` (``summary`` / ``continue``, :func:`compaction_kind`). {} for anything else."""
    if not isinstance(message, dict):
        return {}
    kind = compaction_kind(message)
    mark = {"vixi_compaction": kind} if kind else {}
    active = message.get("active")
    if active is not None and not active:
        return {"vixi_compacted": True, **mark}
    if kind != COMPACTION_SUMMARY:
        return mark
    content = message.get("content")
    return {**mark, "vixi_summary": {"text": summary_text(content),
                                     "fallback": isinstance(content, str) and _FALLBACK_MARK in content}}


#: ``vixi_compaction`` on the rows a compaction writes as USER rows although nobody typed them (owner 2026-11-27: the
#: compaction showed as a message on the person's behalf). ``summary``: the summary carrier (the live one also has
#: ``vixi_summary``); ``continue``: upstream's "Continue from the compressed conversation context above" marker.
#: Clients render the first as the compaction block, never as a bubble, and never show the second. A separate key, not
#: ``display_kind``: upstream's projection may already say ``hidden`` there. Computed on read, so old chats get it too;
#: the stored rows (what the model reads) are unchanged.
COMPACTION_SUMMARY = "summary"
COMPACTION_CONTINUE = "continue"
_CONTINUE_PREFIX = "Continue from the compressed conversation context above"


def compaction_kind(message: dict[str, Any]) -> str | None:
    """``summary`` / ``continue`` for a compaction's scaffolding row, None for anything else."""
    if message.get("role") not in ("user", "assistant"):
        return None
    if _is_carrier(message):
        return COMPACTION_SUMMARY
    content = message.get("content")
    if message.get("role") == "user" and isinstance(content, str) and content.lstrip().startswith(_CONTINUE_PREFIX):
        return COMPACTION_CONTINUE
    return None
