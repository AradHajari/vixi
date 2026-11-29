"""Workspaces on the instance side (docs/handoffs/workspaces-contract.md B).

A workspace groups the chats of one ongoing task ("keep teaching me quantum physics"). Control owns the data and the
assignments; this module only reads and writes through the agent socket (sidecar ``time_proxy`` → control
``/internal/instance/workspaces...``), attributed to the ROOT chat session (``time_common.attribution``), so a swarm
helper reads and writes its root chat's workspace.

* Tools (toolset ``hermes_cloud``): ``workspace_view``, ``workspace_update``, ``workspace_create``, ``workspace_assign``.
  Next steps are todos in the workspace's todo list (``todo_add`` / ``todo_complete`` with that ``list_id``).
* Turn block (``pre_llm_call``, joined into the plugin's one hook after session_devices). In a workspace: its brief,
  next-up todos and earlier chats. In none: on the chat's first 2 user turns, the user's workspaces so the model can join
  one, later the recently used ones. Upstream appends it to the current user message and replays it on every later call,
  so it is injected only when the model's context does not already hold it unchanged (docs/handoffs/context/DESIGN.md
  TC-4): when no block of that kind is in the history (first turn, or a compaction or an edit removed it) or what it
  shows changed (``block_key``: ids, brief, open todos, earlier chats; never "This chat so far", which this chat's own
  messages already show). Context is cached per root session for 30 s and dropped by this module's own writes.
* Background writer (``post_llm_call``): a daemon thread, one in flight per session. In a workspace it asks a small model
  for the chat's log entry, brief additions and todo changes and writes them; in none (user turns 1-3) a router call
  assigns the chat (confidence >= 0.85), suggests a workspace (0.55-0.85) or suggests a new one (>= 0.7 with a related
  unassigned chat). Never blocks the turn, never raises into the gateway.

Stdlib only.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import time
from typing import Any, Callable

from . import context_state as cs
from .fast_model import fast_model
from . import time_common as tc

log = logging.getLogger("hermes_cloud.plugin.workspaces")

TOOLSET = "hermes_cloud"
KINDS = ("general", "learning", "jobs", "coding", "research", "personal")
# Machine rows in a chat (never the person): Vixi's own turns, upstream's async-delegation result row and the sidecar's
# merge turn after background helpers (hermes_cloud.delegation.PROMPT; title_prompt.MACHINE_PREFIXES lists the same).
INTERNAL_PREFIXES = ("[VIXI RESUME]", "[VIXI BACKGROUND]", "[VIXI WAKE]", "[ASYNC DELEGATION ",
                     "The background subagents you started have finished;", "[Message from another of your chats")
BLOCK_MAX = 2000
CACHE_TTL_S = 30.0
FETCH_TIMEOUT_S = 2.5
ROUTER_TURNS = 3          # the background router runs on user turns 1..3
BLOCK_ROUTER_TURNS = 2    # the "your workspaces" block shows on user turns 1..2
RECENT_N = 5              # later turns of a chat in none: the 5 most recently chatted workspaces, names only
ASSIGN_AT, SUGGEST_AT, NEW_AT = 0.85, 0.55, 0.7
WRITER_MODEL = "gemini-3.8-flash"
WRITER_MAX_TOKENS = 900

# limits (contract A "Limits"; control applies them too)
SUMMARY_MAX, ITEM_MAX = 800, 200
LOG_SUMMARY_MAX, LOG_ITEMS = 600, 10
TURN_DONE_ADD, TURN_FACTS_ADD, TURN_TODO_ADD, TURN_TODO_COMPLETE = 8, 6, 3, 10

SECTION_ID = "hermes-cloud.workspaces"
SECTION_TEXT = ("Workspaces group chats for one ongoing task; when present, the newest Workspace note on a user "
                "message gives its brief and next steps—continue from it without asking the user to repeat.")


# ----------------------------------------------------------------------------------------------- small helpers
def root_of(session_id: Any) -> str:
    sid = str(session_id or "").strip()
    if not sid:
        return ""
    return tc.attribution(sid).get("vixi_session") or sid


def _text(content: Any) -> str:
    """A message's text (str, or OpenAI content parts)."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(str(p.get("text") or "") for p in content if isinstance(p, dict) and p.get("type") in (None, "text"))
    return str(content or "")


def is_internal(message: Any) -> bool:
    return _text(message).lstrip().startswith(INTERNAL_PREFIXES)


def user_turns(history: Any) -> list[str]:
    """The real user messages of the chat (internal resume / background prompts left out)."""
    out = []
    for m in history or []:
        if isinstance(m, dict) and m.get("role") == "user":
            t = _text(m.get("content"))
            if not is_internal(t):
                out.append(t)
    return out


def turn_number(history: Any, user_message: Any = None) -> int:
    """1-based number of the current user turn, from the history alone (survives a gateway restart). The current
    message may or may not already be the last user message of ``history``."""
    turns = user_turns(history)
    cur = _text(user_message).strip()
    if cur and is_internal(cur):
        return len(turns)
    if cur and turns and turns[-1].strip() == cur:
        return len(turns)
    return len(turns) + (1 if cur else 0)


def _clip(s: Any, n: int) -> str:
    s = re.sub(r"\s+", " ", str(s or "")).strip()
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def _strs(v: Any, n_items: int, n_chars: int = ITEM_MAX) -> list[str]:
    """A clean list of distinct short strings (case-insensitive dedupe, order kept)."""
    if isinstance(v, str):
        v = [v]
    if not isinstance(v, list):
        return []
    out, seen = [], set()
    for x in v:
        if not isinstance(x, (str, int, float)) or isinstance(x, bool):
            continue
        s = _clip(x, n_chars)
        if s and s.lower() not in seen:
            seen.add(s.lower())
            out.append(s)
        if len(out) >= n_items:
            break
    return out


# ----------------------------------------------------------------------------------------------- context (cached)
_cache: dict[str, tuple[float, dict[str, Any] | None]] = {}
_list_cache: dict[str, tuple[float, list[dict[str, Any]] | None]] = {}
_lock = threading.Lock()


def invalidate(root: str | None = None) -> None:
    with _lock:
        if root:
            _cache.pop(root, None)
        else:
            _cache.clear()
        _list_cache.clear()


def fetch_context(root: str, *, fresh: bool = False, timeout: float = FETCH_TIMEOUT_S) -> dict[str, Any] | None:
    """``{workspace, recentUnassigned}`` for the root chat, cached 30 s; None when control is unreachable."""
    if not root:
        return None
    now = time.monotonic()
    with _lock:
        hit = _cache.get(root)
    if hit and not fresh and now - hit[0] < CACHE_TTL_S:
        return hit[1]
    try:
        st, payload = tc.call("GET", "/workspaces/context", query={"session": root}, session_id=root, timeout=timeout)
    except Exception:  # noqa: BLE001
        st, payload = 0, None
    ctx = payload if st == 200 and isinstance(payload, dict) else None
    with _lock:
        if len(_cache) > 500:
            _cache.clear()
        _cache[root] = (now, ctx)
    return ctx


def fetch_list(root: str, *, fresh: bool = False, timeout: float = FETCH_TIMEOUT_S) -> list[dict[str, Any]] | None:
    """The user's (non-archived) workspaces, cached 30 s; None when unreachable."""
    now = time.monotonic()
    with _lock:
        hit = _list_cache.get("all")
    if hit and not fresh and now - hit[0] < CACHE_TTL_S:
        return hit[1]
    try:
        st, payload = tc.call("GET", "/workspaces", session_id=root or None, timeout=timeout)
    except Exception:  # noqa: BLE001
        st, payload = 0, None
    lst = [w for w in tc.items(payload, "workspaces") if isinstance(w, dict) and w.get("id")] if st == 200 else None
    with _lock:
        _list_cache["all"] = (now, lst)
    return lst


def _ws(ctx: dict[str, Any] | None) -> dict[str, Any] | None:
    w = ctx.get("workspace") if isinstance(ctx, dict) else None
    return w if isinstance(w, dict) and w.get("id") else None


# ----------------------------------------------------------------------------------------------- turn block
def _open_todos(w: dict[str, Any]) -> list[dict[str, Any]]:
    return [t for t in w.get("todos") or [] if isinstance(t, dict) and t.get("id") and not t.get("done")]


def render_block(w: dict[str, Any], limit: int = BLOCK_MAX) -> str:
    """The in-workspace turn block (≤ ``limit`` chars; the closing instruction always survives)."""
    brief = w.get("brief") if isinstance(w.get("brief"), dict) else {}
    head = f'Workspace: "{_clip(w.get("name"), 80)}" ({w.get("kind") or "general"}'
    if str(w.get("goal") or "").strip():
        head += f"; goal: {_clip(w.get('goal'), 200)}"
    head += ")."
    parts = [head, f"Brief v{w.get('briefVersion') or 1}: {_clip(brief.get('summary'), 500) or 'empty so far'}."]
    done = _strs(brief.get("done"), 30, 120)[-8:]
    if done:
        parts.append("Done so far: " + "; ".join(done) + ".")
    facts = _strs(brief.get("facts"), 8, 120)
    if facts:
        parts.append("Facts: " + "; ".join(facts) + ".")
    list_id = w.get("todoListId")
    todos = _open_todos(w)[:12]
    if list_id or todos:
        items = "; ".join(f"[ ] {_clip(t.get('title'), 80)} (id {t['id']})" for t in todos) or "nothing yet"
        parts.append(f"Next up (todo list {list_id or 'none'}): {items}.")
    earlier = [e for e in w.get("log") or [] if isinstance(e, dict) and str(e.get("summary") or "").strip()][:3]
    if earlier:
        parts.append("Earlier chats: " + "; ".join(
            f'"{_clip(e.get("title") or "untitled", 50)}": {_clip(e.get("summary"), 200)}' for e in earlier) + ".")
    cur = w.get("current") if isinstance(w.get("current"), dict) else {}
    parts.append(f"This chat so far: {_clip(cur.get('summary'), 300) or 'none'}.")
    tail = ("Continue from here without making the user repeat themselves. When this chat finishes something or decides "
            "something lasting, call workspace_update; keep next steps as todos in that list"
            + (f" (todo_add list_id={list_id})." if list_id else "."))
    body = " ".join(parts)
    room = limit - len(tail) - 1
    if len(body) > room:
        body = body[: max(0, room - 1)].rstrip() + "…"
    return body + " " + tail


def render_router(workspaces: list[dict[str, Any]], limit: int = BLOCK_MAX) -> str:
    """The "your workspaces" block for a chat in none (first 2 user turns)."""
    tail = ("If this message clearly continues one of them (e.g. \"keep teaching me…\", same project), call "
            "workspace_assign with its id before answering, then use its brief. If it starts a new ongoing project and "
            "the user wants that, offer workspace_create. Do not mention workspaces otherwise.")
    head = "The user's workspaces: "
    room = limit - len(tail) - len(head) - 3
    items: list[str] = []
    for w in workspaces:
        summary = _clip(w.get("summary") or w.get("goal"), 120)
        item = f'"{_clip(w.get("name"), 60)}" ({w.get("kind") or "general"}, id {w.get("id")})' + (f": {summary}" if summary else "")
        if len("; ".join(items + [item])) > room:
            break
        items.append(item)
    return head + "; ".join(items) + ". " + tail


def recent(workspaces: list[dict[str, Any]], n: int | None = None) -> list[dict[str, Any]]:
    """Most recently chatted first (control lists pinned first; recency is what matters to the model)."""
    def at(w: dict[str, Any]) -> float:
        try:
            return float(w.get("lastActiveAt") or 0)
        except (TypeError, ValueError):
            return 0.0
    out = sorted(workspaces, key=at, reverse=True)
    return out[:n] if n else out


def render_recent(workspaces: list[dict[str, Any]]) -> str:
    """Turn 3+ of a chat in none: a pointer to the user's recent workspaces, names only (no brief content)."""
    items = "; ".join(f'"{_clip(w.get("name"), 60)}" (id {w.get("id")})' for w in recent(workspaces, RECENT_N))
    return (f"The user's recently used workspaces: {items}. If the user refers to one of them, read it with "
            "workspace_view (workspace_id) before answering, and workspace_assign this chat if they are continuing it. "
            "Do not mention workspaces otherwise.")


_turn_of: dict[str, str] = {}
BLOCK_MARKER = 'Workspace: "'                                # render_block's opening
ROUTER_MARKER = "The user's workspaces: "                    # render_router's opening
RECENT_MARKER = "The user's recently used workspaces: "      # render_recent's opening
# session id -> (marker, state key, the text injected last): what this process put in the chat's context
_injected: dict[str, tuple[str, str, str]] = {}
INJECTED_MAX = 2000


def _key(*parts: Any) -> str:
    raw = json.dumps(parts, sort_keys=True, default=str, ensure_ascii=False)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()


def block_key(w: dict[str, Any]) -> str:
    """What the in-workspace block shows, from the underlying ids and state: never "This chat so far" (this chat's own
    rolling summary, rewritten every turn and redundant while the chat itself is in context)."""
    brief = w.get("brief") if isinstance(w.get("brief"), dict) else {}
    earlier = [e for e in w.get("log") or [] if isinstance(e, dict) and str(e.get("summary") or "").strip()][:3]
    return _key("block", w.get("id"), w.get("name"), w.get("kind"), w.get("goal"), w.get("todoListId"),
                w.get("briefVersion"), brief.get("summary"), _strs(brief.get("done"), 30, 120)[-8:],
                _strs(brief.get("facts"), 8, 120), [(t["id"], t.get("title")) for t in _open_todos(w)[:12]],
                [(e.get("sessionId"), e.get("title"), e.get("summary")) for e in earlier])


def router_key(workspaces: list[dict[str, Any]]) -> str:
    return _key("router", sorted((str(w.get("id")), str(w.get("name")), str(w.get("kind")),
                                  str(w.get("summary") or w.get("goal") or "")) for w in workspaces))


def recent_key(workspaces: list[dict[str, Any]]) -> str:
    return _key("recent", sorted((str(w.get("id")), str(w.get("name"))) for w in recent(workspaces, RECENT_N)))


def turn_choice(session_id: Any, user_message: Any = None, history: Any = None) -> tuple[str, str, str] | None:
    """(marker, state key, text) of this turn's block, or None (no block for this chat or turn)."""
    root = root_of(session_id)
    if not root or is_internal(user_message):
        return None
    ctx = fetch_context(root)
    w = _ws(ctx)
    if w:
        return BLOCK_MARKER, block_key(w), render_block(w)
    if ctx is None or str(session_id) != root:   # control down, or a swarm helper of a chat in no workspace
        return None
    if ctx.get("inProject"):   # a project chat is already filed: no workspace routing for it
        return None
    lst = fetch_list(root)
    if not lst:
        return None
    if turn_number(history, user_message) > BLOCK_ROUTER_TURNS:
        return RECENT_MARKER, recent_key(lst), render_recent(lst)
    return ROUTER_MARKER, router_key(lst), render_router(recent(lst))


def turn_block(session_id: Any, user_message: Any = None, history: Any = None) -> str | None:
    pick = turn_choice(session_id, user_message, history)
    return pick[2] if pick else None


def needs_injection(injected: dict[str, tuple[str, str, str]], sid: str, marker: str, key: str, history: Any) -> bool:
    """True unless the block this process injected last for ``sid`` has the same kind and state key and is still the
    newest block of that kind in the model's context (the history: a compaction or an edit removed what is gone; after a
    restart the map is empty, so it is injected once)."""
    rec = injected.get(sid)
    return not (rec and rec[0] == marker and rec[1] == key and cs.still_injected(history, marker, rec[2]))


def remember(injected: dict[str, tuple[str, str, str]], sid: str, marker: str, key: str, text: str) -> None:
    injected.pop(sid, None)
    injected[sid] = (marker, key, text)
    while len(injected) > INJECTED_MAX:
        injected.pop(next(iter(injected)))


def pre_llm_call(session_id: Any = None, turn_id: Any = None, user_message: Any = None, conversation_history: Any = None,
                 **_: Any) -> dict[str, str] | None:
    """Once per turn id: the workspace block, when the model's context does not already hold it unchanged (module doc).
    Joined into the plugin's one ``pre_llm_call``."""
    try:
        sid, tid = str(session_id or ""), str(turn_id or "")
        if tid and _turn_of.get(sid) == tid:
            return None
        _turn_of[sid] = tid
        if len(_turn_of) > 2000:
            _turn_of.clear()
            _turn_of[sid] = tid
        pick = turn_choice(session_id, user_message, conversation_history)
        if not pick or not pick[2]:
            return None
        marker, key, text = pick
        if not needs_injection(_injected, sid, marker, key, conversation_history):
            return None
        remember(_injected, sid, marker, key, text)
        return {"context": text}
    except Exception:  # noqa: BLE001 - never break the gateway
        return None


# ----------------------------------------------------------------------------------------------- tools
SCHEMAS: dict[str, dict[str, Any]] = {
    "workspace_view": {
        "name": "workspace_view",
        "description": ("Read a workspace (a group of the user's chats about one ongoing task): its brief, next-up todos "
                        "and, with include_log, what each chat did. Default: this chat's workspace; in none, the list of "
                        "the user's workspaces."),
        "parameters": {"type": "object", "properties": {
            "workspace_id": {"type": "string", "description": "A workspace id (default: this chat's)."},
            "include_log": {"type": "boolean", "description": "Also return the per-chat log."},
        }},
    },
    "workspace_update": {
        "name": "workspace_update",
        "description": ("Update this chat's workspace brief when something is finished or decided for good: a new "
                        "summary of where things stand, finished items, lasting facts (preferences, level, constraints). "
                        "Next steps are todos in the workspace's list, not here."),
        "parameters": {"type": "object", "properties": {
            "summary": {"type": "string", "description": "Where things stand now, ≤800 chars (replaces the old one)."},
            "done_add": {"type": "array", "items": {"type": "string"}, "maxItems": 10, "description": "Finished items."},
            "facts_add": {"type": "array", "items": {"type": "string"}, "maxItems": 10, "description": "Lasting facts."},
            "facts_remove": {"type": "array", "items": {"type": "string"}, "maxItems": 10,
                             "description": "Facts that are no longer true (exact text)."},
        }},
    },
    "workspace_create": {
        "name": "workspace_create",
        "description": ("Create a workspace for a new ongoing task the user wants to keep coming back to (a course, a job "
                        "hunt, a project) and, by default, move this chat into it. Only when the user wants one."),
        "parameters": {"type": "object", "properties": {
            "name": {"type": "string", "description": "Short name, e.g. 'Quantum physics'."},
            "kind": {"type": "string", "enum": list(KINDS)},
            "emoji": {"type": "string", "description": "One emoji."},
            "goal": {"type": "string", "description": "What the user wants to achieve, one sentence."},
            "move_this_chat": {"type": "boolean", "description": "Default true."},
        }, "required": ["name"]},
    },
    "workspace_assign": {
        "name": "workspace_assign",
        "description": ("Put this chat in a workspace (workspace_id from the workspaces list) when the user's message "
                        "clearly continues it; null takes it out. A chat the user placed themselves is not moved."),
        "parameters": {"type": "object", "properties": {
            "workspace_id": {"type": ["string", "null"], "description": "Workspace id, or null to remove this chat."},
        }, "required": ["workspace_id"]},
    },
}
NAMES = tuple(SCHEMAS)


def _summary(w: Any) -> dict[str, Any]:
    if not isinstance(w, dict):
        return {}
    return tc.drop_none({"id": w.get("id"), "name": w.get("name"), "emoji": w.get("emoji"), "kind": w.get("kind"),
                         "status": w.get("status") if w.get("status") not in (None, "active") else None,
                         "goal": _clip(w.get("goal"), 200) or None, "summary": _clip(w.get("summary"), 200) or None,
                         "chats": w.get("sessionCount"), "openTodos": w.get("openTodos")})


def _detail(w: Any, include_log: bool) -> dict[str, Any]:
    if not isinstance(w, dict):
        return {}
    brief = w.get("brief") if isinstance(w.get("brief"), dict) else {}
    out = _summary(w)
    out.update(tc.drop_none({
        "todoListId": w.get("todoListId"), "briefVersion": w.get("briefVersion"),
        "brief": {"summary": _clip(brief.get("summary"), SUMMARY_MAX), "done": _strs(brief.get("done"), 30, 120)[-12:],
                  "facts": _strs(brief.get("facts"), 20, 120)},
        "nextUp": [{"id": t.get("id"), "title": _clip(t.get("title"), 120)} for t in _open_todos(w)[:15]],
    }))
    if include_log:
        out["log"] = [tc.drop_none({"sessionId": e.get("sessionId"), "title": _clip(e.get("title"), 60) or None,
                                    "summary": _clip(e.get("summary"), 240), "next": _strs(e.get("next"), 3, 100) or None})
                      for e in (w.get("log") or [])[:8] if isinstance(e, dict)]
    return out


def _need_session(sid: Any) -> str:
    root = root_of(sid)
    if not root:
        raise tc.ToolArgError("this tool needs a chat session")
    return root


def _current(root: str) -> dict[str, Any] | None:
    return _ws(fetch_context(root, fresh=True, timeout=10.0))


def _view(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    include_log = bool(p.get("include_log"))
    wid = tc.text(p.get("workspace_id"), "workspace_id", 80)
    root = root_of(sid)
    if not wid and root:
        cur = _current(root)
        wid = cur.get("id") if cur else None
    if wid:
        st, payload = tc.call("GET", f"/workspaces/{tc.seg(wid)}", session_id=sid)
        if (err := tc.from_response(st, payload)) is not None:
            return err
        return {"ok": True, "thisChat": bool(not p.get("workspace_id")) or None,
                "workspace": _detail(tc.entity(payload, "workspace"), include_log)}
    st, payload = tc.call("GET", "/workspaces", session_id=sid)
    if (err := tc.from_response(st, payload)) is not None:
        return err
    lst = [_summary(w) for w in tc.items(payload, "workspaces")]
    res: dict[str, Any] = {"ok": True, "thisChat": None, "workspaces": lst,
                           "note": "This chat is in no workspace." + ("" if lst else " The user has none yet.")}
    return res


def _update(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    root = _need_session(sid)
    body = tc.drop_none({
        "summary": tc.text(p.get("summary"), "summary", SUMMARY_MAX),
        "doneAdd": _strs(p.get("done_add"), 10) or None, "factsAdd": _strs(p.get("facts_add"), 10) or None,
        "factsRemove": _strs(p.get("facts_remove"), 10) or None,
    })
    if not body:
        raise tc.ToolArgError("nothing to update", "Pass summary, done_add, facts_add or facts_remove.")
    w = _current(root)
    if not w:
        return tc.error("no_workspace", "This chat is in no workspace.",
                        "workspace_assign(workspace_id) or workspace_create(name) first, if the user wants one.")
    st, payload = tc.call("PATCH", f"/workspaces/{tc.seg(w['id'])}/brief", body, session_id=sid)
    invalidate(root)
    if (err := tc.from_response(st, payload)) is not None:
        return err
    ws = tc.entity(payload, "workspace")
    return {"ok": True, "updated": True, "workspace": {"id": w["id"], "name": w.get("name"),
                                                       "briefVersion": ws.get("briefVersion") if isinstance(ws, dict) else None}}


def _create(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    name = tc.text(p.get("name"), "name", 80, required=True)
    move = p.get("move_this_chat") if isinstance(p.get("move_this_chat"), bool) else True
    root = root_of(sid)
    body = tc.drop_none({"name": name, "emoji": tc.text(p.get("emoji"), "emoji", 16),
                         "kind": tc.enum(p.get("kind"), "kind", KINDS), "goal": tc.text(p.get("goal"), "goal", 500),
                         "sessionIds": [root] if move and root else None})
    st, payload = tc.call("POST", "/workspaces", body, session_id=sid)
    invalidate(root or None)
    if (err := tc.from_response(st, payload)) is not None:
        return err
    w = tc.entity(payload, "workspace")
    return {"ok": True, "created": True, "movedThisChat": bool(move and root),
            "workspace": _detail(w, False) if isinstance(w, dict) else {}}


def _assign(p: dict[str, Any], sid: Any) -> dict[str, Any]:
    root = _need_session(sid)
    if "workspace_id" not in p:
        raise tc.ToolArgError("workspace_id is required (null removes this chat from its workspace)")
    wid = tc.text(p.get("workspace_id"), "workspace_id", 80)
    st, payload = tc.call("POST", f"/sessions/{tc.seg(root)}/workspace", {"workspaceId": wid, "addedBy": "agent"},
                          session_id=sid)
    invalidate(root)
    if st == 409 and isinstance(payload, dict) and (payload.get("error") or {}).get("code") == "user_choice":
        return tc.error("user_choice", "The user placed this chat themselves; it stays where it is.",
                        "Do not move it; carry on in this chat.")
    if (err := tc.from_response(st, payload)) is not None:
        return err
    ws = payload.get("workspace") if isinstance(payload, dict) else None
    res: dict[str, Any] = {"ok": True, "workspace": tc.drop_none({"id": ws.get("id"), "name": ws.get("name"),
                                                                 "emoji": ws.get("emoji")}) if isinstance(ws, dict) else None}
    if isinstance(ws, dict):
        w = _current(root)
        if w:
            res["block"] = render_block(w, 1500)
    return res


HANDLERS = {"workspace_view": _view, "workspace_update": _update, "workspace_create": _create, "workspace_assign": _assign}


def handler(name: str):
    fn = HANDLERS[name]

    def h(params, **kwargs):
        return tc.run(fn, params, kwargs)
    return h


# ----------------------------------------------------------------------------------------------- background writer
WRITER_SYSTEM = (
    "You keep the notes of a workspace: a group of chats about one ongoing task. Read the workspace state and the latest "
    "turn of one chat and reply with ONLY a JSON object, no prose:\n"
    '{"log":{"summary":"1-3 sentences: what this chat has achieved so far and where it stands","done":["..."],'
    '"next":["..."]},"brief":{"summary":"new overall summary or null if unchanged","done_add":["finished items"],'
    '"facts_add":["lasting facts: preferences, level, constraints, decisions"]},'
    '"todos":{"add":[{"title":"a concrete next step"}],"complete":["id of an open todo this turn finished"]}}\n'
    "Rules: the log covers this whole chat, not only the latest turn. Add to the brief only what is finished or decided "
    "for good; leave lists empty otherwise. At most 3 new todos, only real next steps not already listed. Short items "
    "(under 20 words). Never invent progress.")

ROUTER_SYSTEM = (
    "You file a new chat into the user's workspaces (groups of chats about one ongoing task). Reply with ONLY a JSON "
    'object: {"workspace_id": "<id of the workspace this chat continues, or null>", "confidence": 0.0-1.0, '
    '"new_name": "<short name for a NEW ongoing project, or null>", "new_emoji": "<one emoji or null>", '
    '"related_session_ids": ["ids of the earlier unfiled chats that belong to that new project"]}\n'
    "High confidence (>= 0.85) only when the chat clearly continues that workspace (same subject or project, e.g. "
    "\"keep teaching me...\"). Suggest a new project only for an ongoing multi-chat task with related earlier chats; "
    "one-off questions get workspace_id null and new_name null.")

_inflight: set[str] = set()
_router_done: dict[str, set[str]] = {}
_state_lock = threading.Lock()

Complete = Callable[[str, str, str], str]
_complete_override: Complete | None = None   # tests


def llm_complete(system: str, user: str, task: str) -> str:
    """One small call on the instance's model route: Haiku first, the default auxiliary model on any error."""
    if _complete_override is not None:
        return _complete_override(system, user, task)
    from agent.auxiliary_client import call_llm, extract_content_or_reasoning  # type: ignore  # noqa: PLC0415
    messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    try:   # no temperature: the chat model on Bedrock rejects it
        resp = call_llm(task=task, model=fast_model(WRITER_MODEL), messages=messages, max_tokens=WRITER_MAX_TOKENS)
    except Exception:  # noqa: BLE001
        resp = call_llm(task=task, messages=messages, max_tokens=WRITER_MAX_TOKENS)
    return extract_content_or_reasoning(resp) or ""


def parse_json(text: Any) -> dict[str, Any] | None:
    """The first JSON object in a model reply (code fences and chatter around it tolerated)."""
    s = str(text or "").strip()
    if not s:
        return None
    s = re.sub(r"^```(?:json)?\s*|\s*```$", "", s, flags=re.I)
    try:
        v = json.loads(s)
        return v if isinstance(v, dict) else None
    except ValueError:
        pass
    dec = json.JSONDecoder()
    start = s.find("{")
    while start != -1:
        try:
            v, _ = dec.raw_decode(s, start)
            if isinstance(v, dict):
                return v
        except ValueError:
            pass
        start = s.find("{", start + 1)
    return None


def parse_writer(text: Any, w: dict[str, Any]) -> dict[str, Any]:
    """``{log|None, brief|None, todo_add[], todo_complete[]}`` from the writer reply, cleaned and limited."""
    data = parse_json(text) or {}
    out: dict[str, Any] = {"log": None, "brief": None, "todo_add": [], "todo_complete": []}
    lg = data.get("log") if isinstance(data.get("log"), dict) else {}
    summary = _clip(lg.get("summary"), LOG_SUMMARY_MAX) if isinstance(lg.get("summary"), str) else ""
    if summary:
        out["log"] = {"summary": summary, "done": _strs(lg.get("done"), LOG_ITEMS), "next": _strs(lg.get("next"), LOG_ITEMS)}
    br = data.get("brief") if isinstance(data.get("brief"), dict) else {}
    old = w.get("brief") if isinstance(w.get("brief"), dict) else {}
    have_done = {s.lower() for s in _strs(old.get("done"), 100, 1000)}
    have_facts = {s.lower() for s in _strs(old.get("facts"), 100, 1000)}
    brief = tc.drop_none({
        "summary": _clip(br.get("summary"), SUMMARY_MAX) if isinstance(br.get("summary"), str) and br["summary"].strip()
        and br["summary"].strip().lower() not in ("null", "unchanged") else None,
        "doneAdd": [s for s in _strs(br.get("done_add"), TURN_DONE_ADD) if s.lower() not in have_done] or None,
        "factsAdd": [s for s in _strs(br.get("facts_add"), TURN_FACTS_ADD) if s.lower() not in have_facts] or None,
    })
    if brief.get("summary") and brief["summary"] == _clip(old.get("summary"), SUMMARY_MAX):
        brief.pop("summary")
    out["brief"] = brief or None
    td = data.get("todos") if isinstance(data.get("todos"), dict) else {}
    open_ = _open_todos(w)
    titles = {_clip(t.get("title"), 500).lower() for t in open_}
    adds = td.get("add") if isinstance(td.get("add"), list) else []
    for a in adds:
        title = _clip(a.get("title") if isinstance(a, dict) else a, 300) if isinstance(a, (dict, str)) else ""
        if title and title.lower() not in titles:
            titles.add(title.lower())
            out["todo_add"].append(title)
        if len(out["todo_add"]) >= TURN_TODO_ADD:
            break
    open_ids = {str(t["id"]) for t in open_}
    comp = td.get("complete") if isinstance(td.get("complete"), list) else []
    out["todo_complete"] = list(dict.fromkeys(str(c) for c in comp if str(c) in open_ids))[:TURN_TODO_COMPLETE]
    return out


def parse_router(text: Any, workspaces: list[dict[str, Any]], unassigned: list[dict[str, Any]]) -> dict[str, Any]:
    data = parse_json(text) or {}
    ids = {str(w.get("id")) for w in workspaces if isinstance(w, dict)}
    un_ids = {str(u.get("sessionId")) for u in unassigned if isinstance(u, dict)}
    try:
        conf = float(data.get("confidence") or 0)
    except (TypeError, ValueError):
        conf = 0.0
    conf = min(1.0, max(0.0, conf))
    wid = str(data.get("workspace_id")) if data.get("workspace_id") not in (None, "", "null") else None
    related = data.get("related_session_ids") if isinstance(data.get("related_session_ids"), list) else []
    return {"workspace_id": wid if wid in ids else None, "confidence": conf,
            "new_name": _clip(data.get("new_name"), 80) if isinstance(data.get("new_name"), str) and
            data["new_name"].strip().lower() not in ("", "null") else None,
            "new_emoji": _clip(data.get("new_emoji"), 16) if isinstance(data.get("new_emoji"), str) and
            data["new_emoji"].strip().lower() not in ("", "null") else None,
            "related": list(dict.fromkeys(str(s) for s in related if str(s) in un_ids))[:20]}


def decide(r: dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
    """Router thresholds: ("assign"|"suggest"|"new", body) or None."""
    conf = float(r.get("confidence") or 0)
    if r.get("workspace_id"):
        if conf >= ASSIGN_AT:
            return "assign", {"workspaceId": r["workspace_id"], "addedBy": "auto"}
        if conf >= SUGGEST_AT:
            return "suggest", {"workspaceId": r["workspace_id"], "confidence": round(conf, 3)}
        return None
    if r.get("new_name") and r.get("related") and conf >= NEW_AT:
        return "new", tc.drop_none({"newName": r["new_name"], "newEmoji": r.get("new_emoji"),
                                    "relatedSessionIds": r["related"], "confidence": round(conf, 3)})
    return None


def _called_tool(history: Any, names: tuple[str, ...]) -> bool:
    """Whether the model called one of ``names`` after the last real user message of ``history``."""
    msgs = [m for m in history or [] if isinstance(m, dict)]
    last_user = max((i for i, m in enumerate(msgs) if m.get("role") == "user" and not is_internal(m.get("content"))),
                    default=-1)
    for m in msgs[last_user + 1:]:
        for tcall in m.get("tool_calls") or []:
            fn = tcall.get("function") if isinstance(tcall, dict) else getattr(tcall, "function", None)
            name = fn.get("name") if isinstance(fn, dict) else getattr(fn, "name", None)
            if name in names:
                return True
        if m.get("role") == "tool" and m.get("name") in names:
            return True
    return False


def _writer_input(w: dict[str, Any], user_message: str, reply: str) -> str:
    brief = w.get("brief") if isinstance(w.get("brief"), dict) else {}
    state = {"name": w.get("name"), "kind": w.get("kind"), "goal": w.get("goal"),
             "brief": {"summary": _clip(brief.get("summary"), SUMMARY_MAX), "done": _strs(brief.get("done"), 30, 120)[-12:],
                       "facts": _strs(brief.get("facts"), 20, 120)},
             "open_todos": [{"id": t.get("id"), "title": _clip(t.get("title"), 120)} for t in _open_todos(w)[:12]],
             "this_chat_log_so_far": (w.get("current") or {}).get("summary") if isinstance(w.get("current"), dict) else None}
    return ("Workspace state:\n" + json.dumps(state, ensure_ascii=False) + "\n\nLatest turn of this chat:\nUser: "
            + _clip(user_message, 3000) + "\nAssistant: " + _clip(reply, 5000))


def run_writer(root: str, w: dict[str, Any], user_message: str, reply: str,
               complete: Complete | None = None, log_only: bool = False) -> dict[str, Any]:
    """One writer call and its writes; returns what was written (for logs and tests). ``log_only``: the model already
    called workspace_update this turn, so only this chat's log entry is written (its brief/todo edits are not redone)."""
    text = (complete or llm_complete)(WRITER_SYSTEM, _writer_input(w, user_message, reply), "workspace_writer")
    plan = parse_writer(text, w)
    wid = tc.seg(w["id"])
    done: dict[str, Any] = {"log": False, "brief": False, "added": 0, "completed": 0}
    if plan["log"]:
        st, _ = tc.call("PUT", f"/workspaces/{wid}/log/{tc.seg(root)}", plan["log"], session_id=root)
        done["log"] = 200 <= st < 300
    if log_only:
        invalidate(root)
        return done
    if plan["brief"]:
        st, _ = tc.call("PATCH", f"/workspaces/{wid}/brief", plan["brief"], session_id=root)
        done["brief"] = 200 <= st < 300
    list_id = w.get("todoListId")
    if list_id:
        for title in plan["todo_add"]:
            st, _ = tc.call("POST", "/todos", {"title": title, "listId": str(list_id)}, session_id=root)
            done["added"] += 1 if 200 <= st < 300 else 0
    for tid in plan["todo_complete"]:
        st, _ = tc.call("PATCH", f"/todos/{tc.seg(tid)}", {"done": True}, session_id=root)
        done["completed"] += 1 if 200 <= st < 300 else 0
    invalidate(root)
    return done


def _router_input(workspaces: list[dict[str, Any]], unassigned: list[dict[str, Any]], turns: list[str], reply: str) -> str:
    ws = [{"id": w.get("id"), "name": w.get("name"), "kind": w.get("kind"), "goal": _clip(w.get("goal"), 160),
           "summary": _clip(w.get("summary"), 200)} for w in workspaces[:50]]
    un = [{"id": u.get("sessionId"), "title": _clip(u.get("title"), 100)} for u in unassigned[:8]]
    return ("Workspaces:\n" + json.dumps(ws, ensure_ascii=False) + "\n\nEarlier chats in no workspace:\n"
            + json.dumps(un, ensure_ascii=False) + "\n\nThis chat so far (user messages):\n"
            + "\n".join("- " + _clip(t, 600) for t in turns[-3:]) + "\nAssistant's latest reply: " + _clip(reply, 1200))


def run_router(root: str, ctx: dict[str, Any], turns: list[str], reply: str,
               complete: Complete | None = None) -> tuple[str, dict[str, Any]] | None:
    """One router call; applies the outcome (once per session per outcome kind). Returns the decision."""
    workspaces = fetch_list(root, fresh=True, timeout=10.0) or []
    unassigned = [u for u in ctx.get("recentUnassigned") or [] if isinstance(u, dict) and u.get("sessionId")]
    if not workspaces and not unassigned:
        return None
    text = (complete or llm_complete)(ROUTER_SYSTEM, _router_input(workspaces, unassigned, turns, reply), "workspace_router")
    d = decide(parse_router(text, workspaces, unassigned))
    if d is None:
        return None
    kind, body = d
    with _state_lock:
        seen = _router_done.setdefault(root, set())
        if kind in seen or "assign" in seen:
            return None
        seen.add(kind)
        if len(_router_done) > 2000:
            _router_done.clear()
    if kind == "assign":
        tc.call("POST", f"/sessions/{tc.seg(root)}/workspace", body, session_id=root)
        invalidate(root)
    else:
        tc.call("POST", "/workspace-suggestions", {"sessionId": root, **body}, session_id=root)
    return d


def background(root: str, user_message: str, reply: str, history: Any, complete: Complete | None = None) -> Any:
    """The writer or the router for one finished turn (runs on a daemon thread)."""
    ctx = fetch_context(root, fresh=True, timeout=10.0)
    if ctx is None:
        return None
    w = _ws(ctx)
    if w:
        return ("writer", run_writer(root, w, user_message, reply, complete,
                                     log_only=_called_tool(history, ("workspace_update",))))
    if ctx.get("inProject"):   # filed in a project: never compute a workspace suggestion
        return None
    turns = user_turns(history)
    if not turns or len(turns) > ROUTER_TURNS:
        return None
    return ("router", run_router(root, ctx, turns, reply, complete))


def should_run(session_id: Any, user_message: Any, reply: Any, history: Any) -> bool:
    if not session_id or is_internal(user_message):
        return False
    if len(_text(user_message).strip()) < 12 and len(_text(reply).strip()) < 200:
        return False   # trivial turn ("thanks" / "ok")
    return True


def post_llm_call(session_id: Any = None, turn_id: Any = None, user_message: Any = None, assistant_response: Any = None,
                  conversation_history: Any = None, **_: Any) -> None:
    """Once per turn: start the writer/router thread (one in flight per session). Never blocks or raises."""
    try:
        if not should_run(session_id, user_message, assistant_response, conversation_history):
            return None
        sid = str(session_id)
        root = root_of(sid)
        if not root:
            return None
        if root != sid:
            return None   # a swarm helper's turn: the root chat's own turns keep the notes
        with _state_lock:
            if root in _inflight:
                return None
            _inflight.add(root)
        msg, reply, hist = _text(user_message), _text(assistant_response), list(conversation_history or [])

        def work() -> None:
            try:
                res = background(root, msg, reply, hist)
                if res:
                    log.info("workspaces: %s %s for %s", res[0], res[1], root)
            except Exception as exc:  # noqa: BLE001
                log.warning("workspaces background failed: %s: %s", type(exc).__name__, exc)
            finally:
                with _state_lock:
                    _inflight.discard(root)

        threading.Thread(target=work, name="vixi-workspace-writer", daemon=True).start()
    except Exception:  # noqa: BLE001
        pass
    return None


# ----------------------------------------------------------------------------------------------- registration
def section(session_info: Any = None) -> str:
    del session_info
    return SECTION_TEXT


def register(ctx) -> None:
    for name, schema in SCHEMAS.items():
        ctx.register_tool(name=name, toolset=TOOLSET, schema=schema, handler=handler(name))
    try:
        ctx.register_hook("post_llm_call", post_llm_call)
    except Exception:  # noqa: BLE001 - older gateways: the model's own workspace_update still works
        pass
    register_section = getattr(ctx, "register_system_prompt_section", None)
    if callable(register_section):
        try:
            register_section(SECTION_ID, section, position="after_memory", max_chars=len(SECTION_TEXT) + 50)
        except Exception:  # noqa: BLE001
            pass
    # Workspace tools are deferred (config_init.DEFERRED_TOOLS) and named in eager.NAMED_TOOLS.
