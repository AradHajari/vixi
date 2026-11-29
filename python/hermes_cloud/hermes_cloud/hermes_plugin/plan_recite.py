"""Plan recitation and live state on continuations (docs/handoffs/context/DESIGN.md, TC-3).

Long tasks lose their plan: the todo_list result that holds it scrolls far back, a compaction summarizes it away, and a
wake / resume / background / helper-batch turn starts with only a machine note. Small models then skip or redo items.
This module keeps the plan in front of the model, deterministically and cache-safely (appended at the tail only):

- ``pre_llm_call`` (its own hook, so its block is the last one under the turn's message): when the chat's plan has
  open items, one line ``[Your plan] 3/7 done · now: … · next: …`` (≤ PLAN_MAX chars).
  - On a machine turn (``activity.is_machine_text``: [VIXI WAKE], [VIXI RESUME], [VIXI BACKGROUND], a helper batch, a
    workflow task) always, plus ``context_state.live_state`` for the helpers and background processes still running
    (wake-ups and Send-now turns already have their own per-turn notes).
  - On a person's turn only when the plan is out of sight: the newest todo_list result, recitation or post-compaction
    task-list snapshot is at least RECENT_MSGS messages back, and the last recitation is at least EVERY_USER_TURNS
    turns old (or says something else).
  The plan is read from the history the hook receives (the live message list: an edit or a compaction already removed
  what is gone), else from state.db (``SessionDB.get_latest_todo_result``: archived rows count, an undone result does
  not). Nothing is cached across turns, so a rewind never recites a plan from the rewound-away future.
- ``transform_tool_result`` (last in the plugin's chain): inside one long turn, every EVERY_N_RESULTS tool results
  without the plan in sight, the result gets the same line (JSON results: a ``plan_reminder`` key, so they stay
  valid JSON). todo_list results reset the count and update the turn's plan.
"""
from __future__ import annotations

import json
import logging
import threading
from typing import Any

from . import context_state

log = logging.getLogger("hermes_cloud.plan_recite")

MARKER = "[Your plan]"
PLAN_MAX = 1000
RECENT_MSGS = 12          # plan evidence this close: the model sees it, no recitation on a person's turn
EVERY_USER_TURNS = 6      # a person's turn re-recites the same plan at most this often
EVERY_N_RESULTS = 8       # mid-turn footer cadence (tool results since the plan was last in sight)
TODO_SNAPSHOT = "[Your active task list was preserved across context compression]"   # upstream todo_tool header
PINNED_LIVE = "[Live state at compaction"   # ctx-core pins live state under this header (agent/vixi_context.py)
TAIL = ("Keep it current with todo_list (merge=true): mark items done as you finish them; if the user moved on, "
        "cancel what is left.")
SESSIONS_MAX = 2000


def _is_machine(user_message: Any) -> bool:
    text = user_message if isinstance(user_message, str) else context_state.message_text({"content": user_message})
    try:
        from . import sidecar_mods
        activity = sidecar_mods.load("activity")
        if activity is None:
            raise ImportError("sidecar activity module not found")
        return activity.is_machine_text(text.lstrip())
    except Exception:  # noqa: BLE001
        return text.lstrip().startswith(("[VIXI ", "[ASYNC DELEGATION", "[Vixi automation"))


def _evidence_back(history: list[Any], todo_back: int | None) -> int | None:
    """Messages since the plan was last in the model's view: a todo_list result, a recitation, the compaction snapshot."""
    best = todo_back
    n = 0
    for msg in reversed(history):
        if not isinstance(msg, dict):
            continue
        if msg.get("role") == "user":
            text = context_state.message_text(msg)
            if MARKER in text or TODO_SNAPSHOT in text:
                best = n if best is None else min(best, n)
                break
        elif msg.get("role") == "tool" and MARKER in str(msg.get("content") or ""):
            best = n if best is None else min(best, n)
            break
        n += 1
    return best


def _pinned_recently(history: list[Any], last: int = 4) -> bool:
    """A compaction just pinned the live state (ctx-core): a machine turn does not repeat it."""
    tail = [m for m in history if isinstance(m, dict)][-last:]
    return any(PINNED_LIVE in context_state.message_text(m) for m in tail)


def render(plan: dict[str, Any] | None) -> str:
    line = context_state.plan_line(plan, limit=PLAN_MAX - len(MARKER) - len(TAIL) - 4)
    return f"{MARKER} {line}. {TAIL}" if line else ""


# ----------------------------------------------------------------------------------------------- per-turn state
class _Turn:
    __slots__ = ("turn", "plan", "since")

    def __init__(self, turn: str, plan: dict[str, Any] | None) -> None:
        self.turn, self.plan, self.since = turn, plan, 0


_turns: dict[str, _Turn] = {}
_lock = threading.Lock()


def _set_turn(sid: str, turn: str, plan: dict[str, Any] | None) -> None:
    with _lock:
        _turns.pop(sid, None)
        _turns[sid] = _Turn(turn, plan)
        while len(_turns) > SESSIONS_MAX:
            _turns.pop(next(iter(_turns)))


def _compacted(sid: str) -> None:
    """A compaction folded the open items into the chat (upstream's task-list snapshot): the footer count restarts. The
    turn's plan stays (the store did not change)."""
    with _lock:
        t = _turns.get(sid)
        if t is not None:
            t.since = 0


# ----------------------------------------------------------------------------------------------- hooks
def plan_for(session_id: str, history: list[Any]) -> tuple[dict[str, Any] | None, int | None]:
    plan, back = context_state.plan_in_history(history)
    if plan is None and session_id:
        plan = context_state.plan_from_store(session_id)
    return plan, back


def pre_llm_call(session_id: Any = None, turn_id: Any = None, user_message: Any = None, conversation_history: Any = None,
                 **_: Any) -> dict[str, str] | None:
    try:
        sid = str(session_id or "")
        if not sid:
            return None
        history = [m for m in (conversation_history or ()) if isinstance(m, dict)]
        plan, todo_back = plan_for(sid, history)
        _set_turn(sid, str(turn_id or ""), plan)
        machine = _is_machine(user_message)
        parts: list[str] = []
        line = render(plan)
        if line:
            back = _evidence_back(history, todo_back)
            if machine:
                if back is None or back >= 2:
                    parts.append(line)
            elif back is None or back >= RECENT_MSGS:
                turns = context_state.user_turns_since(history, MARKER)
                if turns is None or turns >= EVERY_USER_TURNS or not context_state.still_injected(history, MARKER, line):
                    parts.append(line)
        if machine and not _pinned_recently(history):
            live = context_state.live_state(sid, sections=("helpers", "processes"))
            if live:
                parts.append(live)
        if parts:
            with _lock:
                t = _turns.get(sid)
                if t is not None and line in parts:
                    t.since = 0
        return {"context": "\n".join(parts)} if parts else None
    except Exception:  # noqa: BLE001 - never break a turn over a recitation
        log.debug("plan recitation failed", exc_info=True)
        return None


def transform_tool_result(tool_name: str = "", result: Any = None, session_id: str = "", turn_id: str = "",
                          **_: Any) -> str | None:
    """The mid-turn footer (see the module docstring). None = leave the result as is."""
    try:
        sid = str(session_id or "")
        if not sid or not isinstance(result, str):
            return None
        with _lock:
            t = _turns.get(sid)
            if t is None or (turn_id and t.turn and t.turn != str(turn_id)):
                t = _Turn(str(turn_id or ""), None)
                _turns[sid] = t
            if tool_name in context_state.TODO_TOOLS:
                plan = context_state.parse_plan(result)
                if plan is not None:
                    t.plan = plan
                t.since = 0
                return None
            t.since += 1
            if t.since < EVERY_N_RESULTS or t.plan is None:
                return None
            line = render(t.plan)
            if not line:
                return None
            t.since = 0
        try:
            data = json.loads(result)
        except ValueError:
            data = None
        if isinstance(data, dict) and "plan_reminder" not in data:
            data["plan_reminder"] = line
            return json.dumps(data, ensure_ascii=False)
        return f"{result}\n\n{line}"
    except Exception:  # noqa: BLE001
        return None


context_state.on_compaction(_compacted)
