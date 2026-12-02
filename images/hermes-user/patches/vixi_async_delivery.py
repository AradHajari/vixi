"""A background helper's result reaches a busy chat at the turn's next safe point, exactly once (patch p37).

Installed at ``agent/vixi_async_delivery.py``. Upstream delivers an async-delegation completion to an API-server chat
(every Vixi chat) only BETWEEN turns: ``gateway.wake.persist_delegation_delivery`` appends a delivery row
(``display_kind="async_delegation_complete"``) and the transcript writer refuses it while the chat's turn holds the
session turn lease ("Session has an active turn lease; refusing transcript mutation"). The watcher retries on a
4 s .. 60 s backoff, and every refusal spends one of the ledger's 8 delivery attempts, so a person who keeps chatting
never leaves a gap it hits: after ~5 minutes the row is terminally ``dropped`` and the model never sees the findings
(evals/context ``banners``; docs/handoffs/context/BASELINE.md failure 7).

Now the turn that holds the lease takes the result itself, from the durable ledger (``async_delegations`` in state.db),
at its next safe point:

- **turn start** (``at_turn_start``, right after the lease is admitted, before the person's message is stored): a
  result that finished between turns is appended to the transcript and to this turn's history, so the model answers
  the person already knowing it;
- **mid-turn** (``mid_turn``, before the next model call, only right after a tool result): appended as its own user
  row at the tail, like upstream's mid-turn /steer, and flushed at once;
- **turn end** (``at_turn_end``, in the turn's finally, still under the lease): appended after the final answer.

The gateway side (``held_for_turn``) turns the lease refusal into a refunded, non-permanent refusal (no attempt spent,
never dropped); the watcher's later retry finds the row delivered and settles. Exactly once: every path claims the
ledger row first (``claim_completion_delivery``), checks the chat's lineage for an existing delivery row (a crash
between write and acknowledgement), writes, then acknowledges; a failed write refunds the claim. The row is the one
upstream writes (same text, ``format_process_notification``, i.e. Vixi's compact summary-first helper views; same
display kind and metadata, so the sidecar, the clients and the ledger's own dedupe read it unchanged). It lives in
state.db, so every device's transcript shows it and a gateway restart replays only what was never acknowledged.
Appended at the tail only: earlier history is never rewritten (prompt cache).

``VIXI_ASYNC_DELIVERY=0`` turns the turn-side paths off (upstream's between-turn delivery stays). Fail-soft: any error
leaves the result pending in the ledger for the next safe point or the gateway's own delivery.
"""
from __future__ import annotations

import json
import logging
import os
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any, Optional

log = logging.getLogger("agent.vixi_async_delivery")

KINDS = ("async_delegation_complete", "hidden")
CLAIM_LEASE_S = 300.0                 # agent.subagents.background._CLAIM_LEASE_S
MAX_AGE_S = 48 * 3600.0               # agent.subagents.background._MAX_COMPLETION_REPLAY_AGE_S: older rows are the gateway's to drop
MAX_PER_POINT = 8                     # results taken at one safe point (the rest wait for the next one)

_LINEAGE_SQL = """WITH RECURSIVE lineage(id) AS (SELECT ? UNION
    SELECT s.parent_session_id FROM sessions s JOIN lineage l ON s.id = l.id
    JOIN sessions p ON p.id = s.parent_session_id WHERE p.end_reason = 'compression'
) SELECT id FROM lineage"""
_PENDING_SQL = """SELECT delegation_id, event_json, completed_at, dispatched_at FROM async_delegations
    WHERE delivery_state = 'pending' AND state NOT IN ('running', 'finalizing') AND event_json IS NOT NULL
      AND (delivery_claim IS NULL OR delivery_claimed_at < ?) AND origin_session_id IN ({marks})
    ORDER BY completed_at, delegation_id LIMIT ?"""
_DELIVERED_SQL = """SELECT 1 FROM messages WHERE session_id IN ({marks}) AND display_kind IN ('async_delegation_complete', 'hidden')
    AND json_extract(display_metadata, '$.delegation_id') = ?
    AND coalesce(json_extract(display_metadata, '$.delivery_notice'), '') = '' LIMIT 1"""


def enabled() -> bool:
    return os.environ.get("VIXI_ASYNC_DELIVERY", "1").strip().lower() not in ("0", "false", "off", "no")


# ------------------------------------------------------------------------------------------------ gateway side
def held_for_turn(evt: Any, session_id: str, exc: BaseException) -> bool:
    """``_self_post_api_server``: True when an async-delegation delivery was refused only because the chat's turn
    holds the lease. The caller raises a non-permanent ``WakeNotAccepted`` instead of returning a plain failure, so
    the ledger refunds the attempt (``defer``): the turn takes the result at its next safe point, and the row is never
    dropped however long the person keeps chatting."""
    if not enabled() or not isinstance(evt, dict) or evt.get("type") != "async_delegation":
        return False
    try:
        from persistence.core.errors import TurnLeaseLost
        from persistence.sqlite._state.errors import SessionTurnLeaseLostError
    except Exception:  # noqa: BLE001
        return False
    if not isinstance(exc, (TurnLeaseLost, SessionTurnLeaseLostError)):
        return False
    log.info("Async delegation %s for session %s held for the running turn (it takes it at its next safe point)",
             evt.get("delegation_id") or "?", session_id)
    return True


# ------------------------------------------------------------------------------------------------ turn side
def at_turn_start(agent: Any, lease: Any, history: Optional[list]) -> Optional[list]:
    """Right after the turn's lease is admitted: deliver results that finished between turns and return the history
    with their rows appended (the person's message follows them, in the store and in this turn's request)."""
    try:
        if not history or not _owns(agent, lease):
            return history
        new = _deliver(agent, "turn start", lambda sid, text, meta: _write(agent, lease, sid, text, meta))
        if not new:
            return history
        have = {_delegation_of(m) for m in history if isinstance(m, dict)}
        fresh = _conversation(agent._session_db, str(agent.session_id))
        tail = [m for m in fresh if isinstance(m, dict) and m.get("role") == "user" and m.get("display_kind") in KINDS
                and _delegation_of(m) in new and _delegation_of(m) not in have]
        return list(history) + tail
    except Exception:  # noqa: BLE001 - never break a turn; the row (if written) is read on the next turn
        log.warning("Vixi p37: turn-start delivery failed", exc_info=True)
        return history


def mid_turn(agent: Any, messages: Any) -> None:
    """Before the next model call, right after a tool result: append finished results as user rows at the tail
    (``assistant(tool_calls) -> tool -> user``, the shape upstream's mid-turn /steer uses) and flush them at once."""
    try:
        if not isinstance(messages, list) or not messages or not isinstance(messages[-1], dict):
            return
        if messages[-1].get("role") != "tool" or not _owns(agent, None):
            return
        _deliver(agent, "mid-turn", lambda sid, text, meta: _append_and_flush(agent, messages, text, meta))
    except Exception:  # noqa: BLE001
        log.warning("Vixi p37: mid-turn delivery failed", exc_info=True)


def at_turn_end(agent: Any, lease: Any) -> None:
    """In the turn's finally, still under its lease: append results that finished while it ran after its answer."""
    try:
        if _owns(agent, lease):
            _deliver(agent, "turn end", lambda sid, text, meta: _write(agent, lease, sid, text, meta))
    except Exception:  # noqa: BLE001
        log.warning("Vixi p37: turn-end delivery failed", exc_info=True)


# ------------------------------------------------------------------------------------------------ internals
def _owns(agent: Any, lease: Any) -> bool:
    """A root API-server chat turn that holds its session turn lease right now (``lease``: that one)."""
    if not enabled() or agent is None or getattr(agent, "_persist_disabled", False):
        return False
    if str(getattr(agent, "platform", "") or "") != "api_server":
        return False
    if getattr(agent, "_session_db", None) is None or not getattr(agent, "session_id", None):
        return False
    holder = getattr(agent, "_active_session_turn_lease_holder", None)
    if not holder:
        return False
    return lease is None or getattr(lease, "holder", None) == holder


def _db_path(agent: Any) -> Optional[Path]:
    """The ledger's state.db, only when it is the chat's own store (one profile scope)."""
    try:
        from persistence_assembly import profile_scope, store_location
        ledger = store_location(profile_scope())
        own_scope = getattr(agent._session_db, "scope", None)
        own = store_location(own_scope) if own_scope is not None else getattr(agent._session_db, "db_path", None)
        if ledger is None or (own is not None and Path(own).resolve() != Path(ledger).resolve()):
            return None
        return Path(ledger) if Path(ledger).exists() else None
    except Exception:  # noqa: BLE001
        return None


def _conversation(db: Any, session_id: str) -> list:
    """The chat's stored conversation as replay dicts (the storage interface, or a legacy SessionDB)."""
    messages = getattr(db, "messages", None)
    if messages is not None and hasattr(messages, "read_conversation"):
        from persistence.conversation.messages import ConversationRequest
        return [m.as_openai_message() for m in messages.read_conversation(session_id, ConversationRequest())]
    return db.get_messages_as_conversation(session_id)


def _read(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=5.0)
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


def _lineage(conn: sqlite3.Connection, session_id: str) -> list[str]:
    ids = [str(r[0]) for r in conn.execute(_LINEAGE_SQL, (session_id,)).fetchall() if r[0]]
    return ids or [session_id]


def _delegation_of(msg: Any) -> str:
    meta = msg.get("display_metadata") if isinstance(msg, dict) else None
    if not isinstance(meta, dict) or meta.get("delivery_notice"):
        return ""
    return str(meta.get("delegation_id") or "")


def _pending(agent: Any) -> tuple[list[tuple[str, dict]], list[str], Optional[Path]]:
    """``([(delegation_id, event)], lineage, db path)`` of finished, unclaimed results dispatched from this chat."""
    path = _db_path(agent)
    if path is None:
        return [], [], None
    try:
        conn = _read(path)
    except sqlite3.Error:
        return [], [], None
    try:
        lineage = _lineage(conn, str(agent.session_id))
        marks = ",".join("?" * len(lineage))
        rows = conn.execute(_PENDING_SQL.format(marks=marks),
                            (time.time() - CLAIM_LEASE_S, *lineage, MAX_PER_POINT)).fetchall()
    except sqlite3.Error:   # no ledger table yet (no helper ever ran here), or the store is busy: next safe point
        return [], [], None
    finally:
        conn.close()
    now, out = time.time(), []
    for delegation_id, payload, completed_at, dispatched_at in rows:
        if (completed_at or dispatched_at) and now - float(completed_at or dispatched_at) > MAX_AGE_S:
            continue
        try:
            evt = json.loads(payload)
        except (TypeError, ValueError):
            continue
        if isinstance(evt, dict) and evt.get("type") == "async_delegation" and not evt.get("task_failure_notice"):
            out.append((str(delegation_id), evt))
    return out, lineage, path


def _already_in_chat(path: Path, lineage: list[str], delegation_id: str) -> bool:
    conn = _read(path)
    try:
        marks = ",".join("?" * len(lineage))
        return conn.execute(_DELIVERED_SQL.format(marks=marks), (*lineage, delegation_id)).fetchone() is not None
    finally:
        conn.close()


def _row(evt: dict) -> Optional[tuple[str, dict]]:
    """``(text, display metadata)`` exactly as the gateway's api_server delivery writes them."""
    from agent.subagents.redaction import redact_completion_event
    from agent.completion_notices.rendering import format_process_notification, should_surface_notification
    evt = redact_completion_event(evt)
    if not should_surface_notification(evt):
        return None     # the gateway settles suppressed noise itself
    text = format_process_notification(evt)
    if not text:
        return None
    from gateway.wake import _delegation_display_metadata
    return text, _delegation_display_metadata(evt)


def _deliver(agent: Any, where: str, write) -> set[str]:
    """Claim, dedupe, write, acknowledge every pending result of this chat. Returns the ids newly written."""
    pending, lineage, path = _pending(agent)
    if not pending or path is None:
        return set()
    from agent.subagents import background as ad
    written: set[str] = set()
    for delegation_id, evt in pending:
        claim_id = f"vixi-turn:{os.getpid()}:{uuid.uuid4().hex}"
        try:
            if not ad.claim_completion_delivery(delegation_id, claim_id):
                continue    # another consumer (the gateway, another turn) holds or settled it
        except Exception:  # noqa: BLE001
            log.debug("Vixi p37: claim of %s failed", delegation_id, exc_info=True)
            continue
        settle = ad.defer_completion_delivery
        try:
            if _already_in_chat(path, lineage, delegation_id):
                settle = ad.complete_completion_delivery     # written before a crash, never acknowledged
                continue
            built = _row(evt)
            if built is None:
                continue
            text, meta = built
            if write(str(agent.session_id), text, meta):
                settle = ad.complete_completion_delivery
                written.add(delegation_id)
                log.info("Vixi p37: async delegation %s delivered to session %s at %s (%d chars)",
                         delegation_id, agent.session_id, where, len(text))
        except Exception:  # noqa: BLE001
            log.warning("Vixi p37: delivering %s at %s failed; it stays pending", delegation_id, where, exc_info=True)
        finally:
            try:
                settle(delegation_id, claim_id)
            except Exception:  # noqa: BLE001 - an unsettled claim expires after CLAIM_LEASE_S; the dedupe check holds
                log.warning("Vixi p37: settling %s failed", delegation_id, exc_info=True)
    return written


def _write(agent: Any, lease: Any, session_id: str, text: str, meta: dict) -> bool:
    """Append the delivery row under the turn's own lease (the writer's lineage dedupe runs in the same txn)."""
    db = agent._session_db
    lineage = getattr(db, "lineage", None)
    try:
        resolved = lineage.resolve_resume_target(session_id) if lineage is not None else db.resolve_resume_session_id(session_id)
        session_id = str(resolved or session_id)
    except Exception:  # noqa: BLE001
        pass
    from persistence.conversation.messages import DelegationDelivery
    db.messages.append_delegation_delivery(session_id, DelegationDelivery(text, meta), turn_lease_holder=lease.holder)
    return True


def _append_and_flush(agent: Any, messages: list, text: str, meta: dict) -> bool:
    """Mid-turn: a new user row at the tail, persisted by the turn's own flush (its lease, its uids) right now."""
    from agent.context_compressor import _DB_PERSISTED_MARKER
    kind = "hidden" if meta.get("presentation_suppressed") else "async_delegation_complete"
    row = {"role": "user", "content": text, "display_kind": kind, "display_metadata": dict(meta)}
    messages.append(row)
    try:
        agent._flush_messages_to_session_db(messages)
    except Exception:  # noqa: BLE001
        log.debug("Vixi p37: mid-turn flush raised", exc_info=True)
    if row.get(_DB_PERSISTED_MARKER):
        return True
    # Not stored: take it back out (the model has not seen it yet) and leave it pending for the next safe point.
    for i in range(len(messages) - 1, -1, -1):
        if messages[i] is row:
            del messages[i]
            break
    return False
