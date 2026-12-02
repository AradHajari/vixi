"""Live task state for the model's context (docs/handoffs/context/DESIGN.md, TC-3 / TC-4 / CTX-5): shared contract.

``live_state(session_id)`` returns a short plain-text block naming what is still in flight for this chat (running
helpers, pending wakes, background processes and turns, the open plan items), or "" when nothing is. The turn-context
lane renders parts of it on continuation turns (plan_recite.py); the compactor pins it at compaction (computed at splice
time, not earlier). It is small (≤ LIVE_STATE_MAX chars), stable in order (sorted ids, list order for the plan), has
absolute UTC times only (never "in 5 min"), and carries no secrets (ids, statuses, model-written goals and notes, and
the already-redacted command line of a background process, clipped).

It reads only durable stores (swarm.db, the background-process files, state.db), never this module's in-process state,
so a second copy of the module (another import path, a patch binding) answers the same. Patches reach it through the
``hermes_cloud_context_state`` alias the plugin installs (``sys.modules``), the same pattern as ``hermes_cloud_vault``.

The rest of the module is the per-turn injection bookkeeping the plugin's hooks share:
- ``generation(session_id)``: bumped by the ``post_compaction`` hook (``on_post_compaction``);
- ``last_injection(history, marker)`` / ``still_injected(history, marker, text)``: is a block this plugin injected under
  a user message still in the model's context? The history ``pre_llm_call`` receives is the live message list (an
  edit/rewind or a compaction already removed what is gone), and every user row carries the exact bytes sent
  (``api_content``), so this is rewind-, compaction- and restart-aware without a state file.
"""
from __future__ import annotations

import json
import logging
import os
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable

log = logging.getLogger("hermes_cloud.context_state")

LIVE_STATE_MAX = 1200
GOAL_MAX = 100
NOTE_MAX = 120
COMMAND_MAX = 80
ITEM_MAX = 90
HEADER = "[Live state at {when}: still in flight in this chat (automatic, not the user's words)]"
SECTIONS = ("plan", "helpers", "wakes", "processes", "turns")
TODO_TOOLS = ("todo_list", "todo")
TOOL_CALL_BRIDGE = "tool_call"


# ----------------------------------------------------------------------------------------------- small helpers
def _clip(text: Any, n: int) -> str:
    s = " ".join(str(text or "").split())
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def iso_utc(ts: Any) -> str:
    try:
        return datetime.fromtimestamp(float(ts), timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    except (TypeError, ValueError, OverflowError, OSError):
        return ""


def _home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or "/opt/data")


def message_text(msg: Any) -> str:
    """What the model saw for one history row: the ``api_content`` sidecar (content + this turn's injected context)
    when present, else the content (a multimodal list: its text parts)."""
    if not isinstance(msg, dict):
        return ""
    api = msg.get("api_content")
    if isinstance(api, str) and api:
        return api
    content = msg.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n\n".join(str(p.get("text") or "") for p in content if isinstance(p, dict) and p.get("type") == "text")
    return ""


# ----------------------------------------------------------------------------------------------- compaction generation
_gen: dict[str, int] = {}
_gen_lock = threading.Lock()
_listeners: list[Callable[[str], None]] = []
GEN_MAX_SESSIONS = 4000


def generation(session_id: Any) -> int:
    with _gen_lock:
        return _gen.get(str(session_id or ""), 0)


def on_compaction(fn: Callable[[str], None]) -> None:
    """Call ``fn(session_id)`` after every committed compaction of a session (once per id it touched)."""
    if fn not in _listeners:
        _listeners.append(fn)


def on_post_compaction(session_id: Any = None, old_session_id: Any = None, **_: Any) -> None:
    """The ``post_compaction`` hook: the chat's earlier messages were replaced by a summary, so per-session caches of
    "already in the model's context" are stale. Both ids when the commit rotated the session."""
    ids = [s for s in dict.fromkeys((str(session_id or ""), str(old_session_id or ""))) if s]
    with _gen_lock:
        for sid in ids:
            _gen[sid] = _gen.get(sid, 0) + 1
            if len(_gen) > GEN_MAX_SESSIONS:
                _gen.pop(next(iter(_gen)))
    for sid in ids:
        for fn in list(_listeners):
            try:
                fn(sid)
            except Exception:  # noqa: BLE001 - an observer never breaks the commit
                log.debug("compaction listener failed", exc_info=True)


# ----------------------------------------------------------------------------------------------- injection bookkeeping
def last_injection(history: Any, marker: str) -> str | None:
    """The text of the newest user row in ``history`` that contains ``marker`` (None: no such row in context)."""
    if not marker:
        return None
    for msg in reversed(list(history or ())):
        if isinstance(msg, dict) and msg.get("role") == "user":
            text = message_text(msg)
            if marker in text:
                return text
    return None


def still_injected(history: Any, marker: str, text: str) -> bool:
    """``text`` (a block starting with ``marker``) is the newest such block in the model's context: injecting it
    again would only repeat it. False after a compaction or an edit removed it, or when a newer, different block with
    the same marker came after it."""
    row = last_injection(history, marker)
    if row is None or not text:
        return False
    return row.rfind(marker) == row.rfind(text) and text in row


def user_turns_since(history: Any, marker: str) -> int | None:
    """User rows after the newest one containing ``marker`` (None: no such row)."""
    n = 0
    for msg in reversed(list(history or ())):
        if isinstance(msg, dict) and msg.get("role") == "user":
            if marker in message_text(msg):
                return n
            n += 1
    return None


# ----------------------------------------------------------------------------------------------- the plan (todo_list)
def _call_names(call: Any) -> list[str]:
    fn = call.get("function") if isinstance(call, dict) else getattr(call, "function", None)
    name = fn.get("name") if isinstance(fn, dict) else getattr(fn, "name", None)
    if name != TOOL_CALL_BRIDGE:
        return [str(name or "")]
    args = fn.get("arguments") if isinstance(fn, dict) else getattr(fn, "arguments", None)
    try:
        args = json.loads(args) if isinstance(args, str) else args
    except ValueError:
        return []
    calls = args.get("calls") if isinstance(args, dict) else None
    if isinstance(calls, list):
        return [str(c.get("name") or "") for c in calls if isinstance(c, dict)]
    return [str(args.get("name") or "")] if isinstance(args, dict) else []


def _call_id(call: Any) -> str:
    return str(call.get("id") if isinstance(call, dict) else getattr(call, "id", "") or "")


def parse_plan(content: Any) -> dict[str, Any] | None:
    """``{todos, revision}`` from a todo_list result, or None."""
    if not isinstance(content, str) or '"todos"' not in content:
        return None
    try:
        data = json.loads(content)
    except ValueError:
        return None
    if not isinstance(data, dict) or not isinstance(data.get("todos"), list):
        return None
    todos = [t for t in data["todos"] if isinstance(t, dict) and str(t.get("content") or "").strip()]
    try:
        rev = int(data.get("revision") or 0)
    except (TypeError, ValueError):
        rev = 0
    return {"todos": todos, "revision": rev}


def plan_in_history(history: Any) -> tuple[dict[str, Any] | None, int | None]:
    """(the newest paired todo_list result in ``history``, how many messages back it is) or (None, None). Only a
    result whose call the nearest earlier assistant row made counts (a bare tool row never seeds the plan)."""
    rows = [m for m in (history or ()) if isinstance(m, dict)]
    for i in range(len(rows) - 1, -1, -1):
        m = rows[i]
        if m.get("role") != "tool":
            continue
        plan = parse_plan(m.get("content"))
        if plan is None:
            continue
        cid = str(m.get("tool_call_id") or "")
        for j in range(i - 1, -1, -1):
            prior = rows[j]
            if prior.get("role") == "tool":
                continue
            if prior.get("role") == "assistant" and any(
                    _call_id(c) == cid and set(_call_names(c)) & set(TODO_TOOLS) for c in prior.get("tool_calls") or ()):
                return plan, len(rows) - 1 - i
            break
    return None, None


def _session_db() -> Any:
    try:
        from hermes_state_registry import acquire  # upstream, inside the gateway
        return acquire(), True
    except Exception:  # noqa: BLE001
        pass
    from hermes_state import SessionDB  # upstream
    return SessionDB(), False


def plan_from_store(session_id: str) -> dict[str, Any] | None:
    """The newest todo_list result of the chat from state.db: it also reads rows a compaction archived, and skips a
    result whose newest copy an edit removed (upstream SessionDB.get_latest_todo_result)."""
    if not session_id:
        return None
    try:   # v0.23.6: the storage interface (the SessionDB stand-in no longer has this read)
        from persistence_assembly import open_persistence, profile_scope
        from tools.todo_tool import MAX_TODO_RESULT_CHARS
        with open_persistence(profile_scope()) as persistence:
            return parse_plan(persistence.messages.latest_todo_result(str(session_id), max_chars=MAX_TODO_RESULT_CHARS))
    except ImportError:
        pass
    except Exception:  # noqa: BLE001
        return None
    db, shared = None, False
    try:
        db, shared = _session_db()
        return parse_plan(db.get_latest_todo_result(str(session_id)))
    except Exception:  # noqa: BLE001 - outside the gateway, or an upstream without it
        return None
    finally:
        if db is not None and shared:
            try:
                from hermes_state_registry import release
                release(db)
            except Exception:  # noqa: BLE001
                pass


def open_items(plan: dict[str, Any] | None) -> list[dict[str, Any]]:
    return [t for t in (plan or {}).get("todos") or () if t.get("status") in ("pending", "in_progress")]


def plan_line(plan: dict[str, Any] | None, limit: int = 1000) -> str:
    """'3/7 done · now: <item> · next: <items>' ('' when nothing is open). Cancelled items do not count."""
    todos = [t for t in (plan or {}).get("todos") or () if t.get("status") != "cancelled"]
    active = open_items(plan)
    if not active:
        return ""
    done = sum(1 for t in todos if t.get("status") == "completed")
    now = [t for t in active if t.get("status") == "in_progress"]
    nxt = [t for t in active if t.get("status") == "pending"]

    def item(t: dict[str, Any]) -> str:
        return f"{_clip(t.get('id'), 12)}. {_clip(t.get('content'), ITEM_MAX)}"

    out = f"{done}/{len(todos)} done"
    if now:
        out += " · now: " + "; ".join(item(t) for t in now[:2])
    shown = []
    for t in nxt:
        cand = out + " · next: " + "; ".join(item(x) for x in [*shown, t])
        if len(cand) > limit - 12:
            break
        shown.append(t)
    if shown:
        out += " · next: " + "; ".join(item(t) for t in shown)
    if len(nxt) > len(shown):
        out += f" (+{len(nxt) - len(shown)} more)"
    return out[:limit]


# ----------------------------------------------------------------------------------------------- live state sections
def _helpers(sid: str) -> list[str]:
    from . import swarm_store
    s = swarm_store.default()
    if not s.exists():
        return []
    c = s.conn()
    terminal = swarm_store.RUN_TERMINAL
    rows = c.execute(
        f"SELECT m.id, m.status, m.goal, m.node, m.step FROM members m JOIN runs r ON r.id = m.run_id "
        f"WHERE r.root_session_id = ? AND r.status NOT IN ({','.join('?' * len(terminal))}) AND m.kind != 'root' "
        f"AND m.status IN ('queued', 'running', 'waiting', 'interrupted') ORDER BY m.id",
        (sid, *terminal)).fetchall()
    out = []
    for r in rows:
        where = f" on {_clip(r['node'], 30)}" if r["node"] else ""
        out.append(f"- helper {r['id']} ({r['status']}{where}): {_clip(r['goal'], GOAL_MAX)}")
    return out


def _wakes(sid: str) -> list[str]:
    from . import swarm_store, swarm_wake
    s = swarm_store.default()
    if not s.exists():
        return []
    out = []
    for w in sorted(swarm_wake.pending(s, sid), key=lambda w: w["id"]):
        when = [swarm_wake.describe_cond(w.get("cond"))] if w.get("cond") else []
        if w.get("due_at"):
            when.append(("or at " if when else "at ") + iso_utc(w["due_at"]))
        out.append(f"- wake w{w['id']} {' '.join(x for x in when if x)}: {_clip(w.get('note'), NOTE_MAX)}")
    return out


def _read_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _activity():
    from . import sidecar_mods   # `from .. import activity` does not exist in the standalone plugin dir
    mod = sidecar_mods.load("activity")
    if mod is None:
        raise ImportError("sidecar activity module not found")
    return mod


def _processes(sid: str) -> list[str]:
    activity = _activity()
    home = _home()
    claims = _read_json(home / ".hermes-cloud" / "bg-claims.json", {})
    claims = claims if isinstance(claims, dict) else {}
    mine = {str(k) for k, v in claims.items() if isinstance(v, dict) and v.get("chat") == sid}
    rows: dict[str, str] = {}
    for e in activity._live_processes(home):   # noqa: SLF001 - the same read the activity reporter makes
        pid = str(e.get("session_id") or e.get("pid") or "")
        if pid and (pid in mine or str(e.get("parent_session_id") or "") == sid):
            since = iso_utc(activity.parse_ts(e.get("started_at")) or 0)
            rows[pid] = f"- process {pid}{' since ' + since if since else ''}: {_clip(e.get('command'), COMMAND_MAX)}"
    for k, v in claims.items():   # commands moved to the background on the user's own computer (node_run)
        if isinstance(v, dict) and v.get("chat") == sid and v.get("where") == "computer" and str(k) not in rows:
            node = f" on {_clip(v.get('node'), 30)}" if v.get("node") else " on the user's computer"
            rows[str(k)] = f"- command {k}{node}: {_clip(v.get('command'), COMMAND_MAX)}"
    return [rows[k] for k in sorted(rows)]


def _turns(sid: str) -> list[str]:
    activity = _activity()
    out = []
    for t in sorted(activity.background_turns(_home()), key=lambda t: str(t.get("id"))):
        if str(t.get("sessionId") or "") == sid:
            out.append(f"- background turn {t['id']} (Send now): the user had asked \"{_clip(t.get('command'), GOAL_MAX)}\"")
    return out


def _plan(sid: str) -> list[str]:
    line = plan_line(plan_from_store(sid), limit=400)
    return [f"- plan: {line}"] if line else []


_READERS: dict[str, Callable[[str], list[str]]] = {
    "plan": _plan, "helpers": _helpers, "wakes": _wakes, "processes": _processes, "turns": _turns}


def _fit(lines: list[str], room: int) -> list[str]:
    out: list[str] = []
    for i, ln in enumerate(lines):
        more = len(lines) - i - 1
        tail = f"- … +{more} more" if more else ""
        if sum(len(x) + 1 for x in out) + len(ln) + 1 + (len(tail) + 1 if tail else 0) > room:
            out.append(f"- … +{len(lines) - i} more")
            break
        out.append(ln)
    return out


def live_state(session_id: str, *, sections: Iterable[str] = SECTIONS, now: float | None = None,
               header: bool = True) -> str:
    """What is still in flight for this chat ("" when nothing is). Fail-open: a section that cannot be read is left
    out. ``sections`` picks among plan, helpers, wakes, processes, turns (a continuation turn already gets wakes and
    background turns from their own per-turn notes)."""
    sid = str(session_id or "").strip()
    if not sid:
        return ""
    lines: list[str] = []
    for name in SECTIONS:
        if name not in tuple(sections):
            continue
        try:
            lines.extend(_READERS[name](sid))
        except Exception:  # noqa: BLE001 - outside the gateway, a store that is not there yet
            log.debug("live_state: %s unreadable", name, exc_info=True)
    if not lines:
        return ""
    head = HEADER.format(when=iso_utc(time.time() if now is None else now)) if header else ""
    body = _fit(lines, LIVE_STATE_MAX - len(head) - 1)
    return "\n".join([head, *body] if head else body)[:LIVE_STATE_MAX]


PIN_SECTIONS = ("helpers", "wakes", "processes", "turns")
PIN_MAX = 1450   # ctx-core clips the pinned live state at 1,500 chars (vixi_context.LIVE_MAX_CHARS)


def _work_so_far(session_id: str) -> str:
    try:
        from . import work_progress
        return work_progress.pinned_lines(session_id)
    except Exception:  # noqa: BLE001 - never break a compaction over the progress block
        log.debug("work progress unreadable", exc_info=True)
        return ""


def pinned_state(session_id: str) -> str:
    """The live state a compaction pins (ctx-core's ``vixi_context.with_live_state``, bound as ``live_state`` in
    __init__.py). The pin sits under its own "[Live state at compaction …]" header, right after upstream's task-list
    snapshot, so this leaves out the plan line and the header that would repeat them.

    A long reading job adds its work so far (work_progress.pinned_lines, computed from the files now) under its own
    "[Your work so far …]" header, last: the files the chat wrote are what it continues from. With nothing in flight
    the block starts with that header, and ctx-core then pins it without the live-state header."""
    work = _work_so_far(session_id)
    live = live_state(session_id, sections=PIN_SECTIONS, header=False)
    if work and live and len(live) + len(work) + 2 > PIN_MAX:
        room = PIN_MAX - len(work) - 2   # the work block is whole or not at all; in-flight lines give way
        live = "\n".join(_fit(live.split("\n"), room))[:room] if room >= 80 else ""
    return "\n\n".join(x for x in (live, work) if x)[:PIN_MAX]
