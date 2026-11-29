"""Finding what the user said before: this chat first, then memory, then the past chats (docs/MEMORY.md, "Finding").

Real-model baseline (docs/handoffs/context/BASELINE.md, scenarios cross and recall): a ticket number told in yesterday's
chat was not saved, and today's chat ran memory_tree search twice (``{"facts": []}``) and answered "I don't have a
ticket number saved"; session_search, the full-text search of every past chat, was never tried: it is deferred and no
text pointed at it. In a 66-turn chat Haiku answered "no codename saved" after a memory_tree lookup, while the
compaction summary in its own context had the codename.

Two static texts, nothing injected per turn (the cached prefix does not change between turns):
- ``memory_tree`` lookups (search, read) carry one ``note`` in their result: saved facts only; this chat and its summary
  come first; session_search finds what was said in another chat, word for word. It reaches the model where it decides
  "not found", ~50 tokens per lookup and none on other calls.
- upstream's ``session_search`` description, in Vixi's terms: when to use it (a number, id, name, date or decision said
  in an earlier chat that this chat and memory do not hold), how to query it, what comes back. Same names, types,
  enums and defaults; shorter parameter texts. It is in config_init.DEFERRED_TOOLS, but ``keep_direct`` keeps it (and
  memory_tree) in the always-visible core set (patch p42, ``tools.tool_search.VIXI_KEEP_DIRECT``): in memory mode the
  model spent ~8 tool_search calls (~4 s each) per task finding it (R3-H2), and round 3 still spent ~25% of its
  answer-phase calls on tool_search/tool_describe (R4-H1). A discovery answer with no result walks a relaxed ladder
  (word stems, then any word), holds up to 8 chats with the turns around each hit, and ``date`` filters by the chat's
  start (p42, vixi_session_args.py).
- ``RECALL_RULE`` (R4-H1), one general rule in the memory_tree note, the session_search description and vixi-memory's
  memory block: a question about the user's past, an earlier chat, what the assistant said before, or their
  memory/notes/archive/records is checked in BOTH stores before answering or abstaining; one empty result is not proof
  (round 3: 53 MemoryAgentBench answers and many LongMemEval multi-session answers came with no tool call at all).
- a chat other people read (vixi-memory's rule: a group, channel or thread, or a shared surface) never searches the
  user's other chats: memory leaves sensitive facts out there, and session_search would read every private chat. The
  call is refused with a plain reason, and the memory note there does not name it.
"""
from __future__ import annotations

import json
import logging
import os
import sqlite3
import threading
import time
from typing import Any

log = logging.getLogger("hermes_cloud.recall")

MEMORY_TOOL = "memory_tree"
LOOKUPS = ("search", "read")
# Product-general (no benchmark names or templates); vixi-memory's memory block carries the same rule.
RECALL_RULE = ("About the user's past, an earlier chat, what you said before, or their memory, notes, archive, "
               "records or what you were told before, not shown here: search memory_tree AND session_search before answering or saying it is not "
               "there; one empty result is not proof. Count, list or which/all: search 2+ word variants and combine. "
               "Read a match with its neighbouring turns; check the question's premise (place, name) against it. "
               "Infer or compute from their history instead of asking them. A saved fact's date is when it was saved, "
               "not when it happened.")
MEMORY_NOTE = ("Saved facts only. If this chat or its summary already says it, answer from that. Said in another chat "
               "and not saved here (a number, id, name, date, decision): call session_search(query=\"2-3 key words\") "
               "directly, no tool_search; try other words before saying you don't know. " + RECALL_RULE)
MEMORY_NOTE_V0 = ("Saved facts only. If this chat or its summary already says it, answer from that. Said in another chat "
                  "and not saved here (a number, id, name, date, decision): call session_search(query=\"2-3 key words\") "
                  "directly, no tool_search; it finds the exact words. Try both before saying you don't know.")
MEMORY_NOTE_SHARED = "Saved facts only. If this chat or its summary already says it, answer from that."
SESSION_SEARCH = "session_search"
SHARED_CHAT_TYPES = ("group", "channel", "thread")
SHARED_PLATFORMS = ("shared", "share", "public")
SHARED_REFUSAL = ("Other people read this chat, so the user's other chats stay private here: answer from this chat "
                  "and memory_tree, or ask.")

SESSION_SEARCH_DESCRIPTION = (
    "The user's past chats, word for word (full-text search, no model call). Use it for something said in an earlier "
    "chat that this chat, its summary and memory_tree do not hold: a ticket, order or booking number, an id, a name, a "
    "date, what was decided, what you said, where something was left. Also finds this chat's own older messages that a "
    "summary replaced. query: 2-4 distinctive words from the thing itself ('VPN ticket', 'Juniper launch'); a chat with "
    "every word ranks first, then word stems, then any word (`match` says which). Up to 8 chats, each hit with the "
    "turns around it; quote what it says, and when you point the user to that chat, write its `link` inline. More of "
    "one chat: session_id + around_message_id; session_id alone reads it; no arguments lists recent chats. "
    + RECALL_RULE)
SESSION_SEARCH_DESCRIPTION_V0 = (
    "The user's past chats, word for word (full-text search, no model call). Use it for something said in an earlier "
    "chat that this chat, its summary and memory_tree do not hold: a ticket, order or booking number, an id, a name, a "
    "date, what was decided, where something was left. Also finds this chat's own older messages that a summary "
    "replaced. query: 2-4 distinctive words from the thing itself ('VPN ticket', 'Juniper launch'); a chat with every "
    "word ranks first, else any word. The best match comes with the messages around it; quote what it says, and when "
    "you point the user to that chat, write its `link` inline. More of one chat: session_id + around_message_id; "
    "session_id alone reads it; no arguments lists recent chats.")
SESSION_SEARCH_PARAMS = {
    "query": "2-4 distinctive words; \"quotes\" for an exact phrase, OR to widen. Omit to list recent chats.",
    "limit": "Chats to return: search 8 (up to 10), list 10.",
    "sort": "Search only: 'newest' for where something was left, 'oldest' for how it started; omit for best match.",
    "detail": "Search only: 'adaptive' (the best chat with context, the others' matching message) or 'full'.",
    "after": "Search only: chats started on or after this (2026-06-01, or 7d / 24h / 2w ago); only when the user names a time.",
    "before": "Search only: chats started before this (date, or 7d = older than a week); only when the user names a time.",
    "exclude_session_ids": "Search only: chats already looked at (up to 20), to find others.",
    "session_id": "A chat id from a search result: alone reads that chat; with around_message_id scrolls in it.",
    "around_message_id": "Message id to centre on (match_message_id from a search result).",
    "window": "Messages on each side of around_message_id (1-20, default 5).",
    "role_filter": "Roles to search, comma-separated (default 'user,assistant'; 'tool' for tool output).",
    "profile": "Not used in Vixi: omit.",
}


def memory_note(tool_name: str = "", args: Any = None, result: Any = None, **_: Any) -> str | None:
    """``transform_tool_result``: a memory_tree search or read result gains ``note`` (MEMORY_NOTE), once. Anything
    else, an error result or a result that is not a JSON object: None (unchanged)."""
    if tool_name != MEMORY_TOOL or not isinstance(result, str):
        return None
    action = str((args or {}).get("action") or "").lower() if isinstance(args, dict) else ""
    if action not in LOOKUPS:
        return None
    try:
        body = json.loads(result)
    except ValueError:
        return None
    if not isinstance(body, dict) or body.get("ok") is False or "note" in body:
        return None
    body["note"] = MEMORY_NOTE_SHARED if shared_chat() else (MEMORY_NOTE if r4h1_on() else MEMORY_NOTE_V0)
    return json.dumps(body, ensure_ascii=False)


def shared_chat() -> bool:
    """This turn's chat is one other people read: a group, channel or thread, or a shared/public surface (the rule
    vixi-memory applies to sensitive facts), from the gateway's per-turn session variables. Unknown: not shared."""
    try:
        from gateway.session_context import get_session_env
        kind = str(get_session_env("HERMES_SESSION_CHAT_TYPE", "") or "").strip().lower()
        platform = str(get_session_env("HERMES_SESSION_PLATFORM", "") or "").strip().lower()
    except Exception:  # noqa: BLE001 - outside the gateway
        return False
    return kind in SHARED_CHAT_TYPES or platform in SHARED_PLATFORMS


def pre_tool_call(tool_name: str = "", **_: Any) -> dict | None:
    """session_search reads every chat of the account: refused in a chat other people read."""
    if tool_name == SESSION_SEARCH and shared_chat():
        return {"action": "block", "message": SHARED_REFUSAL}
    return None


# The R4-H1 changes (p42 ladder + 8 chats, always-visible recall pair, RECALL_RULE, ``date``) are behind this flag, default
# OFF: measured on the round-3 stack (docs/benchmarks/longmemeval-s/LOG.md), not on today's (history_search,
# question_search), and they enlarge the request for every user. Set VIXI_RECALL_R4H1=1 in the gateway to turn them on.
def r4h1_on() -> bool:
    return os.environ.get("VIXI_RECALL_R4H1", "").strip().lower() in ("1", "true", "yes", "on")


def _session_search_schema() -> dict | None:
    """Upstream's module-level schema (the registry keeps a reference to it), else the registry entry's."""
    try:
        from tools import session_search_tool
        schema = getattr(session_search_tool, "SESSION_SEARCH_SCHEMA", None)
        if isinstance(schema, dict) and schema.get("name") == "session_search":
            return schema
    except Exception:  # noqa: BLE001 - outside the gateway, or upstream moved it
        pass
    try:
        from tools.registry import registry
        schema = getattr(registry.get_entry("session_search"), "schema", None)
        return schema if isinstance(schema, dict) else None
    except Exception:  # noqa: BLE001
        return None


DATE_PARAM = {"type": "string", "description": "Search only: chats started on this day (2026-06-01) or month (2026-06); "
               "none that day -> all dates, said so. Only when the user names a date."}


def shape_session_search() -> bool:
    """Vixi's description and shorter parameter texts on upstream's session_search schema, in place (static per image,
    so the cached tools block stays one variant), plus ``date`` (p42 maps it to after/before). An unknown shape is left
    as it is."""
    schema = _session_search_schema()
    props = ((schema or {}).get("parameters") or {}).get("properties")
    if not isinstance(props, dict) or "query" not in props:
        return False
    on = r4h1_on()
    schema["description"] = SESSION_SEARCH_DESCRIPTION if on else SESSION_SEARCH_DESCRIPTION_V0
    for key, text in SESSION_SEARCH_PARAMS.items():
        if key == "limit" and not on:
            text = "Chats to return: search 3 (up to 10), list 10."
        spec = props.get(key)
        if isinstance(spec, dict) and isinstance(spec.get("description"), str):
            spec["description"] = text
    if on and "after" in props and "date" not in props:   # only where upstream filters by the chat's start
        props["date"] = dict(DATE_PARAM)
    return True


# ---------------------------------------------------------------------- p42: session_search direct once there is history
HISTORY_RECHECK_S = 15.0
_HIDDEN_SOURCES = ("tool", "subagent", "kanban", "cron")
_history = {"seen": False, "checked": 0.0}
_history_lock = threading.Lock()


def _state_db() -> str:
    try:
        from hermes_constants import get_hermes_home
        return str(get_hermes_home() / "state.db")
    except Exception:  # noqa: BLE001 - outside the gateway
        return os.path.join(os.environ.get("HERMES_HOME", "/opt/data"), "state.db")


def has_past_chats(path: str | None = None) -> bool:
    """True once the account has at least two chats with a user message (this one and a past one). Sticky (history
    never goes away within a process), re-checked at most every HISTORY_RECHECK_S while false; read-only, ~1 ms."""
    if _history["seen"]:
        return True
    now = time.monotonic()
    with _history_lock:
        if _history["seen"] or now - _history["checked"] < HISTORY_RECHECK_S:
            return _history["seen"]
        _history["checked"] = now
    db = path or _state_db()
    if not os.path.exists(db):
        return False
    try:
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=1.0)
        try:
            marks = ",".join("?" * len(_HIDDEN_SOURCES))
            n = conn.execute(
                "SELECT COUNT(*) FROM (SELECT m.session_id FROM messages m JOIN sessions s ON s.id = m.session_id "
                f"WHERE m.role = 'user' AND COALESCE(s.source, '') NOT IN ({marks}) GROUP BY m.session_id LIMIT 2)",
                _HIDDEN_SOURCES).fetchone()[0]
        finally:
            conn.close()
    except Exception:  # noqa: BLE001 - unreadable or a different schema: stay deferred
        return False
    if n >= 2:
        _history["seen"] = True
    return _history["seen"]


CORE_RECALL = frozenset((SESSION_SEARCH, MEMORY_TOOL))


def keep_direct() -> frozenset:
    """Deferred tools kept in the request (tool_search.VIXI_KEEP_DIRECT, patch p42): the recall pair is always
    visible, never deferred (R4-H1). A deferred session_search cost a tool_search round trip per lookup and the
    agent often answered "not saved" from memory_tree alone. ``has_past_chats`` stays for callers that need it.
    Empty (nothing kept direct) unless VIXI_RECALL_R4H1 is on."""
    return CORE_RECALL if r4h1_on() else frozenset()


def apply_keep_direct() -> bool:
    try:
        from tools import tool_search
        if hasattr(tool_search, "VIXI_KEEP_DIRECT"):
            tool_search.VIXI_KEEP_DIRECT = keep_direct
            return True
    except Exception:  # noqa: BLE001 - outside the gateway, or an image without p42
        pass
    return False


def register(ctx: Any) -> None:
    """The memory_tree lookup note (transform_tool_result), the shared-chat guard (pre_tool_call) and the
    session_search texts. Never raises."""
    for hook, fn in (("transform_tool_result", memory_note), ("pre_tool_call", pre_tool_call)):
        try:
            ctx.register_hook(hook, fn)
        except Exception:  # noqa: BLE001 - an upstream without the hook: the rest still applies
            log.warning("recall hook %s not registered", hook, exc_info=True)
    try:
        shape_session_search()
    except Exception:  # noqa: BLE001
        log.warning("session_search texts not applied", exc_info=True)
    apply_keep_direct()
