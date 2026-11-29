"""``context.compacted`` on the chat's session stream (docs/handoffs/context/DESIGN.md UX-1; context-ux lane).

Upstream fires the ``post_compaction`` plugin hook once per COMMITTED compaction, on every path (the agent's
preflight / mid-turn compaction, the overflow recovery, a manual compress), with the chat's session id. This hook puts
one ``context.compacted`` event on that chat: on its live run's stream while a turn runs (the devices following the
turn see it at once), else in its journal (a device that opens the chat later replays it). Clients take it as "the
stored transcript changed": they reload it after the turn, where the archived rows and the divider's summary are
marked (image patch p35, ``vixi_events.display_marks``). ``context.compacting`` (the "Summarizing…" line while it
runs) comes from p35, not from here.

Payload: ``kind`` (summarize / micro_summarize / prune_tool_results / provider_native), ``reason`` (what triggered
it), ``before_tokens`` / ``after_tokens`` / ``messages_removed`` (ints or null), and (owner 2026-11-27: the compaction
is its own block in the chat, never a message on the person's behalf) ``summary``: ``{"text", "fallback"}`` of the live
carrier the compaction just wrote (the same text as the stored row's ``vixi_summary``), or null when it cannot be read.
"""
from __future__ import annotations

import logging
from typing import Any, Callable

from . import swarm_events

log = logging.getLogger("hermes_cloud.context_events")

#: Same name as ``vixi_events.CONTEXT_COMPACTED`` in the image (images/hermes-user/patches/vixi_events.py).
CONTEXT_COMPACTED = "context.compacted"
#: Compactions that change what the person sees (a summary carrier and archived rows). A tool-result prune only
#: shortens old tool outputs in place: nothing to show.
SHOWN_KINDS = frozenset({"summarize", "micro_summarize", "provider_native"})

Sink = Callable[[str, str, dict[str, Any]], None]
_sink: Sink = swarm_events.default_sink


def _int(v: Any) -> int | None:
    try:
        return int(v) if v is not None else None
    except (TypeError, ValueError):
        return None


def payload(*, kind: Any = None, reason: Any = None, before_tokens: Any = None, after_tokens: Any = None,
            messages_removed: Any = None, **_: Any) -> dict[str, Any]:
    return {"kind": str(kind or "summarize"), "reason": str(reason or ""), "before_tokens": _int(before_tokens),
            "after_tokens": _int(after_tokens), "messages_removed": _int(messages_removed)}


SUMMARY_MAX = 6000
_CARRIER_PREFIXES = ("[CONTEXT COMPACTION", "[CONTEXT SUMMARY]")


def _carrier_text(row: Any) -> str:
    if not isinstance(row, dict) or row.get("role") not in ("user", "assistant"):
        return ""
    c = row.get("content")
    return c if isinstance(c, str) and c.lstrip().startswith(_CARRIER_PREFIXES) else ""


def _summary_text(text: str) -> str:
    try:  # the image's own reader (the same text GET /messages serves as vixi_summary)
        from gateway.platforms import vixi_events
        return vixi_events.summary_text(text)
    except Exception:  # noqa: BLE001 - outside the image: the documented shape
        body = text.split("avoid repeating it:", 1)[-1].split("--- END OF CONTEXT SUMMARY", 1)[0].strip()
        return body if len(body) <= SUMMARY_MAX else body[:SUMMARY_MAX].rstrip() + "…"


def read_summary(sid: str, rows: Callable[[str], Any] | None = None) -> dict[str, Any] | None:
    """``{"text", "fallback"}`` of the chat's newest live compaction carrier (state.db), None when there is none."""
    try:
        if rows is None:
            from .context_state import _session_db
            db, shared = _session_db()
            try:
                msgs = db.get_messages(sid)
            finally:
                if shared:
                    try:
                        from hermes_state_registry import release
                        release(db)
                    except Exception:  # noqa: BLE001
                        pass
        else:
            msgs = rows(sid)
        for row in reversed(list(msgs or ())):
            text = _carrier_text(row)
            if text:
                body = _summary_text(text)
                return {"text": body, "fallback": "deterministic fallback" in text} if body else None
    except Exception:  # noqa: BLE001 - the event still goes out without it
        log.debug("compaction summary of %s not read", sid[:8], exc_info=True)
    return None


def post_compaction(*, session_id: str = "", old_session_id: str = "", kind: Any = None, **kw: Any) -> None:
    """The ``post_compaction`` hook. Observer only: never raises into the compactor."""
    sid = str(session_id or "")
    if not sid or (kind is not None and str(kind) not in SHOWN_KINDS):
        return
    try:
        _sink(sid, CONTEXT_COMPACTED, {**payload(kind=kind, **kw), "summary": read_summary(sid)})
    except Exception:  # noqa: BLE001
        log.debug("context.compacted for %s was not delivered", sid[:8], exc_info=True)


def register(ctx: Any) -> None:
    """One line in the plugin's register(): never raises (an upstream without the hook loads the plugin as before)."""
    try:
        ctx.register_hook("post_compaction", post_compaction)
    except Exception:  # noqa: BLE001
        log.debug("post_compaction hook not registered", exc_info=True)
