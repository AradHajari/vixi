"""Swarm extensions of delegate_task, gateway side (docs/SWARM.md §4, lane A2).

Upstream's delegate_task calls into here through ``tools/vixi_swarm.py`` (image patch p08); :func:`install` plugs this
module in at plugin load. Everything is fail soft: any error here leaves delegation exactly as upstream runs it.

What it does:
- per-task ``node`` / ``board_item`` / ``budget_usd`` / ``timeout_s`` and the run's title + budget (:func:`prepare`);
- **device binding**: a child bound to a device gets it as the default ``node`` of node_run / node_*_file /
  computer_use, as ``browser`` of user_browser_* when the device is a browser host, and nodes_list shows it first
  (:func:`pre_tool_call`, :func:`transform_tool_result`); an explicit argument still wins;
- **context pack** prepended to the child's first message (run + members, the parent's request and last turns, the
  device's facts, the board, how to coordinate), capped at ~3 k tokens (:func:`build_context_pack`);
- **default output schema** and **offload** of results over 16 KB to ``$HERMES_HOME/swarm/<run>/`` (§2 refs);
- **lineage** rows through lane A1's store (``hermes_cloud.swarm.store``, imported lazily; absent = no rows);
- **spend**: a run has NO budget of its own by default (owner policy 2026-11-09, QA-014): helpers draw from the plan's
  daily AI allowance as much as the task needs, and the whole chat stops at the plan limit (hermes_cloud.usage_guard;
  :func:`prepare` refuses new helpers then, plan_usage.limit_reached). Only a cap someone set on purpose (a workflow
  step's or a call's top-level ``budget_usd``, the run card's PATCH, a per-task ``budget_usd`` for one child) applies:
  the 80 % notice and, at 100 %, spawns paused for that run, running children steered to wrap up, then interrupted
  after :data:`WRAP_UP_CALLS` more tool calls (per run, never global);
- **approvals**: each child asks through its own upstream approval key (``swarm:<member>``) whose notifier puts the card
  in the ROOT chat, labelled with the child's goal (the root chat's live run when there is one, else its journal, plus a
  notice); the card is answered by request id through :func:`resolve_approval` (lane A1's control channel, which the
  sidecar also uses for the chat card's approval POST), never through the root turn's own prompt. :func:`root_session`
  lets approvals.py read the ROOT chat's mode (Auto / allow-list) for a child session.
Stdlib only.
"""
from __future__ import annotations

import contextvars
import json
import logging
import os
import re
import threading
import time
import unicodedata
import uuid
import weakref
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from . import model_tiers, plan_usage, swarm_choice
from .delegation_format import (
    STEER_NOTE_LEAD,
    _facts_label,
    result_ref,
    offload,
    _parse_json,
    _size,
    _COMPACT_PASSES,
    _shrink,
    compact_view,
    shape_result,
    envelope,
    _TITLE_MAX,
    _HEAD_MARK,
    _EMPHASIS,
    _SENTENCE,
    _one_line,
    _ROLE,
    _ROLE_NAME,
    _ROLE_NAME_SQ,
    _ROLE_END,
    _TASK_LEAD,
    _clean_line,
    _cap,
    _past_roles,
    _task_lead,
    _task_line,
    goal_title,
)

log = logging.getLogger("hermes_cloud.plugin.delegation_ext")

LARGE = 16 * 1024          # §2: bigger values never go in a row
PREVIEW = 2 * 1024
# HLP-1: the parent reads a compact view of each helper's result (≈ 900 tokens); the whole result is always a file,
# paged by board_read(member=<id>). Never above COMPACT_HARD, approvals included: upstream's delegation.max_summary_chars
# (applied after child_finished) must stay ≥ it, or a JSON view would be head+tail-cut into invalid JSON.
COMPACT_MAX = 3_500
COMPACT_HARD = 6_000
PACK_MAX_CHARS = 10_000    # ≈ 3 k tokens
REQUEST_MAX_CHARS = 2_000  # the person's request in a helper's pack (their real words: never a machine row)
RESUME_MAX_CHARS = 3_000   # the WHERE YOU LEFT OFF block of a re-dispatched helper (resume_of)
WARN_FRACTION = 0.8
WRAP_UP_CALLS = 2
RUN_BUDGET_MAX = 50.0      # bound on a cap set on purpose; a run has none by default (the plan's allowance applies)
TIMEOUT_MIN_S = 30
TIMEOUT_CAP_S = 4 * 3600
TIMEOUT_CAP_BACKGROUND_S = 24 * 3600
TICK_S = 1.0
BUDGET_REFRESH_S = 3.0
NODES_TTL_S = 30.0
ROOT_TTL_S = 60.0
MAX_TRACKED = 500
# Hard ceilings for one instance (docs/perf/user-limits.md): every chat's helpers, nested ones included, share one
# container (2 CPUs, 1.5 GiB). The plan's per-call caps stay as they are (swarm_choice.py, delegation.max_concurrent_children
# 10, depth 1/2); without this, depth 2 alone allowed 10 x 10 = 110 live helpers, more with several chats at once.
MAX_LIVE_HELPERS = 20
# A helper with no wall-clock limit of its own gets this one (upstream's child_timeout_seconds is inactivity only, so a
# helper that keeps calling tools in a loop never hit it). Same bound as an explicit foreground timeout_s.
DEFAULT_TIMEOUT_S = TIMEOUT_CAP_S

NODE_TOOLS = frozenset({"node_run", "node_read_file", "node_write_file", "node_put_file", "node_list_files", "computer_use"})
BROWSER_PREFIX = "user_browser_"
# Screen lease (hands.py §5): computer_use and the acting browser tools carry the holder's goal as a label.
BROWSER_ACTING = frozenset({"user_browser_open", "user_browser_close", "user_browser_activate", "user_browser_navigate",
                            "user_browser_click", "user_browser_type", "user_browser_press", "user_browser_select",
                            "user_browser_scroll", "user_browser_evaluate"})
SCREEN_TOOLS = frozenset({"computer_use"}) | BROWSER_ACTING

DEFAULT_OUTPUT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "status": {"type": "string", "enum": ["done", "partial", "failed", "blocked"]},
        "summary": {"type": "string", "description": (
            "The answer in at most ~800 characters: the conclusions, numbers and names the requester needs.")},
        "findings": {"type": "array", "items": {}, "description": (
            "Up to 8 key findings, one fact each in at most ~200 characters, with the figures, names and links that "
            "matter. Longer material goes in a file listed in artifacts.")},
        "artifacts": {"type": "array", "items": {"type": "object", "properties": {
            "path": {"type": "string"}, "ref": {"type": "string"}, "what": {"type": "string"}}}, "description": (
            "Files you wrote (full tables, logs, long text): path and what each holds.")},
        "next_steps": {"type": "array", "items": {"type": "string"}},
        "questions": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["status", "summary"],
}
COORDINATION = (
    "How to work with the others:\n"
    "- board_read shows the shared task list; claim an item before working on it, board_post to add items or report.\n"
    "- send_to {to, text} messages another member (member id, goal prefix, root or *); handoff passes an item on.\n"
    "- Do independent work first, then wait with wait_for_message (never terminal sleep or polling loops): "
    "from=<id> for a teammate's message (\"build ready\"); until={member_done | board_item | at} for a helper "
    "finishing, a board item or a time (add mail: {from: <id>} to also return on their message); after "
    "send_to(to=\"root\", wake=true), from=\"root\" for the answer. Each result's `unread` counts mail you have not "
    "read: board_read(include_messages=true) returns it.\n"
    "- Asked to agree something with another helper (an interface, a format): send_to it your proposal first, then "
    "wait_for_message(from=<its id>) for its reply, and settle it before you write.\n"
    "- A slow command that is your own job: run it in the foreground with a long enough timeout (or in the background, "
    "then process_manage(action=\"wait\")); never sleep or poll for it.\n"
    "- A steer from the person can arrive at any step: follow it.\n"
    "- Owner of a board item: every few steps board_post a one-line progress note on it (update {id, note}); if you "
    "are cut off, the helper that picks your work back up starts from your last note.\n"
    "- send_to(to=\"root\", wake=true) only when the main chat must decide something now.\n"
    "- ask_user only when you truly cannot go on without the user; otherwise proceed on your best assumption.\n"
    "- Return via the output schema. Put big outputs (logs, tables, files) in files and give their paths.")
# Delegate eval: helpers took a decoy over the value the request defines ("Headcount is around 33"
# over "only for the 11 people on the service desk"; an early ask over the final figure) and flagged it as a judgement
# call; the parent copied it. A quote per value makes the helper find the line that states it, and lets the parent check.
SOURCED = ("Values you take from a source (figures, names, choices): give each with the source's own line that states "
           "it, quoted. Where two lines compete (a first ask and the final figure, a company's size and the people who "
           "would use it, a passing mention and the main point), give the one the request asks for and quote both.")
WRAP_UP_TEXT = ("The spending cap set for this run is used up. Stop starting new work: within your next 2 steps return "
                "your result now (status partial if unfinished) with what you have.")
MEMBER_WRAP_UP_TEXT = ("You reached your spending cap. Stop starting new work: within your next 2 steps return your result "
                       "now (status partial if unfinished) with what you have.")
STOPPED_TEXT = ("Stopped: the spending cap is used up and this helper was asked to wrap up. Return your result now with "
                "what you have; do not call more tools.")
PAUSED_TEXT = ("The spending cap set for this run is used up, so no new helpers can start. Finish with what the helpers "
               "returned, or ask the user whether to raise or remove the cap (the run card).")


# ---------------------------------------------------------------- state
@dataclass
class Run:
    root_session: str
    turn: str = ""
    run_id: str | None = None
    title: str = ""
    budget: float | None = None     # a cap set on purpose; None = the plan's daily allowance is the only limit
    spent: float = 0.0
    warned: bool = False
    stopped: bool = False
    background: bool = True
    chat_tier: str | None = None    # the chat's model option when its turn started this run (caps the helpers: model_tiers.cap)
    last_tick: float = 0.0
    call_id: str | None = None      # the delegate_task tool call that opened it (the app's run card goes there)
    nodes: tuple[float, list[dict[str, Any]]] | None = None
    members: dict[str, "Member"] = field(default_factory=dict)
    lock: threading.RLock = field(default_factory=threading.RLock)


@dataclass
class Member:
    member_id: str
    run: Run
    goal: str
    session_id: str = ""
    parent_member: str | None = None
    node: str | None = None
    board_item: str | None = None
    budget_usd: float | None = None
    timeout_s: int | None = None
    resume_of: str | None = None
    depth: int = 1
    model: str | None = None
    tier: str | None = None         # the named model option it runs on (Smart / Fast; model_tiers.py), None = unnamed
    status: str = "queued"
    finished: bool = False
    child_ref: Any = None
    tool_count: int = 0
    wrap_up_at: int | None = None   # tool_count when the wrap-up steer was sent
    folded: float = 0.0             # cost of own children that upstream's OWN price already rolled into this child's cost
    root_key: str = ""              # the approval key the child inherited (the root turn's)
    approval_key: str = ""          # swarm:<member>: this child's own approval queue
    timer: Any = None
    tokens: list = field(default_factory=list)
    remote: str | None = None       # device id of the helper host running this member's loop (place()); None = here
    leased: bool = False            # holds a fair cloud helper slot (helper_leases.py); released in child_ended
    ident: Any = None               # upstream's _progress_identity_ref: its delegation_id names the batch (call)

    def child(self) -> Any:
        try:
            return self.child_ref() if self.child_ref is not None else None
        except Exception:  # noqa: BLE001
            return None


_LOCK = threading.RLock()
_MEMBERS: dict[str, Member] = {}
_BY_SESSION: dict[str, Member] = {}
_TURN_RUNS: dict[tuple[str, str], Run] = {}
_ROOTS: dict[str, tuple[float, str | None]] = {}
_APPROVALS: dict[str, str] = {}   # approval request_id -> the asking child's approval key (the queue it waits on)
_CARDS: dict[str, tuple[str, str]] = {}   # approval request_id -> (root chat, the card's run_id there)
_ASKS: dict[str, dict[str, str]] = {}   # approval request_id -> {run_id (swarm), member_id} of the asker (§14.1 settle events)
_CHOICES: dict[str, str] = {}   # approval request_id -> the choice another surface resolved it with (_record_choices)
_RESPONDED: set[str] = set()   # request ids resolve_approval journals itself
_ANSWERS: dict[str, dict[str, Any]] = {}   # approval key -> the person's edge-signed answer to its last ask (project_approvals)
_CALLS: dict[str, dict[str, Any]] = {}   # root session -> {call_id, budget_usd} of its delegate_task call (pre_tool_call)
_CAPPED: dict[str, int] = {}   # calling session -> helpers its last delegate_task asked stronger than the chat (result note)
_HOLDS: dict[str, tuple[Any, str]] = {}   # "<session>:<tool call id>" -> (Smart-team choice, hold key) until the call returns
_HOLD = threading.local()   # this thread's delegate_task call: its helpers are built on the thread prepare ran on
_CURRENT: contextvars.ContextVar[Member | None] = contextvars.ContextVar("vixi_swarm_member", default=None)
_NODES_CACHE: list[Any] = [0.0, None]


def _bound(d: dict) -> None:
    while len(d) > MAX_TRACKED:
        d.pop(next(iter(d)))


def _bound_set(s: set) -> None:
    while len(s) > MAX_TRACKED:
        s.pop()


def reset() -> None:
    """Tests: forget every run and member."""
    with _LOCK:
        for d in (_MEMBERS, _BY_SESSION, _TURN_RUNS, _ROOTS, _APPROVALS, _CARDS, _CALLS, _ASKS, _CHOICES, _HOLDS, _ANSWERS):
            d.clear()
        _RESPONDED.clear()
        _NODES_CACHE[:] = [0.0, None]


# ---------------------------------------------------------------- lane A1's store (lazy, optional)
_UNSET = object()
_store: Any = _UNSET
_store_at = 0.0


def set_store(mod: Any) -> None:
    """Tests / the integrator: use this store module (None = none)."""
    global _store, _store_at
    _store, _store_at = mod, time.monotonic()


def store() -> Any:
    """``hermes_cloud.swarm.store`` (stdlib only; docs/SWARM.md §2). The gateway's venv has no hermes_cloud package, so the
    sidecar's copy is loaded by path. None when it is missing (lane A1 not merged): retried once a minute."""
    global _store, _store_at
    if _store is not _UNSET and (_store is not None or time.monotonic() - _store_at < 60):
        return _store
    mod = None
    try:
        from hermes_cloud.swarm import store as mod  # type: ignore[no-redef]
    except Exception:  # noqa: BLE001
        mod = None
        try:
            import glob
            import importlib.util
            for path in sorted(glob.glob(os.environ.get("HERMES_CLOUD_ROOT", "/opt/hermes-cloud") + "/venv/lib/python3*/site-packages/hermes_cloud/swarm/store.py")):
                spec = importlib.util.spec_from_file_location("vixi_swarm_store", path)
                if spec and spec.loader:
                    mod = importlib.util.module_from_spec(spec)
                    spec.loader.exec_module(mod)  # type: ignore[union-attr]
                    break
        except Exception:  # noqa: BLE001
            mod = None
    _store, _store_at = mod, time.monotonic()
    return mod


def _st(name: str, *a: Any, **kw: Any) -> Any:
    mod = store()
    fn = getattr(mod, name, None) if mod is not None else None
    if not callable(fn):
        return None
    try:
        return fn(*a, **kw)
    except Exception:  # noqa: BLE001
        log.warning("swarm store %s failed", name, exc_info=True)
        return None


# ---------------------------------------------------------------- events (swarm.notice, approvals with no live root turn)
_emitter: Callable[[str, str, dict[str, Any]], Any] | None = None


def set_emitter(fn: Callable[[str, str, dict[str, Any]], Any] | None) -> None:
    """Lane A1: ``fn(root_session_id, event_name, payload)`` puts an event on the root session's stream + journal."""
    global _emitter
    _emitter = fn


def emit(root_session: str, name: str, payload: dict[str, Any]) -> None:
    try:
        fn = _emitter or getattr(store(), "emit_event", None)
        if callable(fn):
            fn(root_session, name, payload)
            return
        _journal(root_session, name, payload)
    except Exception:  # noqa: BLE001
        log.warning("swarm event %s not delivered", name, exc_info=True)


def _journal(session: str, name: str, payload: dict[str, Any]) -> None:
    """Fallback: append to the session's event journal (p04), which every device replays."""
    try:
        from gateway.platforms import vixi_events  # gateway only
    except Exception:  # noqa: BLE001
        return
    j = vixi_events.Journal(session)
    try:
        j.append(name, {**payload, "session_id": session, "seq": j.last_seq + 1, "ts": time.time()})
    finally:
        j.close()


def notice(run: Run, text: str, level: str = "info") -> None:
    emit(run.root_session, "swarm.notice", {"run_id": run.run_id, "level": level, "text": text})
    if run.run_id:
        _st("post_message", run.run_id, "system", "root", text, kind="system")


# ---------------------------------------------------------------- helpers
def _clip(s: Any, n: int) -> str:
    s = str(s or "").strip()
    return s if len(s) <= n else s[: n - 1] + "…"


def _num(v: Any, lo: float, hi: float) -> float | None:
    if isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return min(max(f, lo), hi) if f > 0 else None


def _text(v: Any, n: int) -> str | None:
    return _clip(v, n) if isinstance(v, str) and v.strip() else None


def member_by_id(member_id: str) -> Member | None:
    return _MEMBERS.get(member_id)


def member_for(session_id: Any) -> Member | None:
    return _BY_SESSION.get(str(session_id)) if session_id else None


def root_session(session_id: Any) -> str | None:
    """The ROOT chat of a child session (in-memory first, then the store's lineage), else None."""
    if not session_id:
        return None
    sid = str(session_id)
    m = _BY_SESSION.get(sid)
    if m is not None:
        return m.run.root_session
    hit = _ROOTS.get(sid)
    now = time.monotonic()
    if hit and now - hit[0] < (ROOT_TTL_S if hit[1] else 5.0):
        return hit[1]
    root = _st("lineage_root", sid)
    root = str(root) if isinstance(root, str) and root and root != sid else None
    with _LOCK:
        _ROOTS[sid] = (now, root)
        _bound(_ROOTS)
    return root


def resolve_root(session_id: Any) -> Any:
    """``session_id`` itself unless it is a child session: then its root chat (approvals.py reads the mode there)."""
    try:
        return root_session(session_id) or session_id
    except Exception:  # noqa: BLE001
        return session_id


def _nodes(fresh: bool = False) -> list[dict[str, Any]]:
    now = time.monotonic()
    if not fresh and _NODES_CACHE[1] is not None and now - _NODES_CACHE[0] < NODES_TTL_S:
        return _NODES_CACHE[1]
    try:
        from . import client
        res = client.nodes_list() or {}
        nodes = [n for n in res.get("nodes") or [] if isinstance(n, dict)]
    except Exception:  # noqa: BLE001
        nodes = _NODES_CACHE[1] or []
    _NODES_CACHE[:] = [now, nodes]
    return nodes


def find_node(ref: str | None, nodes: list[dict[str, Any]] | None = None) -> dict[str, Any] | None:
    if not ref:
        return None
    r = ref.strip().lower()
    nodes = _nodes() if nodes is None else nodes
    for pred in (lambda n: r in (str(n.get("id", "")).lower(), str(n.get("node_id", "")).lower()),
                 lambda n: str(n.get("name", "")).lower() == r or str(n.get("host_name") or "").lower() == r,
                 lambda n: str(n.get("name", "")).lower().startswith(r)):
        hits = [n for n in nodes if pred(n)]
        if len(hits) == 1:
            return hits[0]
    return None


# ---------------------------------------------------------------- delegate_task seams (tools/vixi_swarm.py)
def prepare(parent_agent: Any, task_list: list, *, run_title: str | None = None, output_schema: Any = None) -> str | None:
    """Normalise the swarm fields, add the default output schema, find/create the run; an error string refuses."""
    parent_sid = str(getattr(parent_agent, "session_id", "") or "")
    _settle_hold(getattr(_HOLD, "v", None))   # an earlier call on this thread that never reached its result hook
    _HOLD.v = None
    parent_member = member_for(parent_sid)
    call = getattr(parent_agent, "_vixi_delegate_call", None)   # p08 inline executor: {call_id, budget_usd}
    try:
        parent_agent._vixi_delegate_call = None
    except Exception as _exc:  # noqa: BLE001
        log.debug("delegation: suppressed error: %s", _exc)
    # The sequential tool path calls _dispatch_delegate_task directly (not the inline executor p08 wraps): the call id
    # and the top-level budget_usd then come from this call's pre_tool_call (same session, just before).
    with _LOCK:
        hooked = _CALLS.pop(parent_sid, None)
    call = call if isinstance(call, dict) and call.get("call_id") else (hooked or {})
    single_with_schema = len(task_list) == 1 and output_schema is not None
    for t in task_list:
        if not isinstance(t, dict):
            continue
        # The run's title put inside a task (prod QA, Haiku): it titles the run, and the backend never sees an unknown key.
        inner_title = _text(t.pop("run_title", None), 120)
        run_title = run_title or inner_title
        t["node"] = _text(t.get("node"), 120)
        t["board_item"] = _text(t.get("board_item"), 40)
        t["resume_of"] = _text(t.get("resume_of"), 80)   # a resume turn re-dispatches an interrupted member
        t["budget_usd"] = _num(t.get("budget_usd"), 0.01, RUN_BUDGET_MAX)
        timeout = _num(t.get("timeout_s"), TIMEOUT_MIN_S, TIMEOUT_CAP_BACKGROUND_S)
        t["timeout_s"] = int(timeout) if timeout else None
        for k in ("node", "board_item", "budget_usd", "timeout_s", "resume_of"):
            if t.get(k) is None:
                t.pop(k, None)
        if t.get("output_schema") is None and not single_with_schema:
            t["output_schema"] = json.loads(json.dumps(DEFAULT_OUTPUT_SCHEMA))
    filler = filler_goal(task_list)
    if filler is not None:
        return filler
    try:
        name_tasks(task_list, parent_text=_naming_text(parent_agent, parent_member),
                   parent_name=goal_title(parent_member.goal) if parent_member is not None else "")
    except Exception:  # noqa: BLE001 - a name is cosmetic: never break delegation over it
        log.warning("helper naming failed", exc_info=True)
    if parent_member is not None:
        run = parent_member.run
    else:
        turn = str(getattr(parent_agent, "_current_turn_id", "") or "")
        key = (parent_sid, turn)
        with _LOCK:
            run = _TURN_RUNS.get(key) if turn else None
            if run is None:
                run = Run(root_session=parent_sid, turn=turn)
                if turn:
                    _TURN_RUNS[key] = run
                    _bound(_TURN_RUNS)
    live = live_helpers()
    if live + len(task_list) > MAX_LIVE_HELPERS:
        room = max(0, MAX_LIVE_HELPERS - live)
        log.info("swarm: refused %d helpers, %d already live (ceiling %d)", len(task_list), live, MAX_LIVE_HELPERS)
        return (f"Too many helpers at once: {live} are already working on this computer and the limit is "
                f"{MAX_LIVE_HELPERS}. " + (f"Start at most {room} now, or " if room else "") +
                "wait for running helpers to finish, then start the rest.")
    # The plan's daily AI allowance is used up: the whole chat stops, so no helper starts (the person's words say why).
    limit = plan_usage.limit_reached()
    if limit:
        return limit
    if run.stopped:
        return PAUSED_TEXT
    # QA-023: on Free and Plus the person picks Smart team or Full team (20 s, default Smart) before the first helper of
    # the turn; a Smart team's cap holds for every helper of the turn, nested ones included.
    hold = f"{parent_sid}:{call.get('call_id') or uuid.uuid4().hex}"
    try:
        choice = swarm_choice.gate(run.root_session, run.turn, len(task_list), top_level=parent_member is None,
                                   title=run_title)
        # The Smart-team places are held, not used, until each helper really starts (child_built): tasks the backend
        # refuses after this (an unknown key, a bad tier) give theirs back when the call returns (transform_tool_result).
        refused = swarm_choice.apply(choice, task_list, hold=hold)
    except Exception:  # noqa: BLE001 - the gate must never break delegation itself
        log.warning("swarm choice failed", exc_info=True)
        choice, refused = None, None
    if refused:
        return refused
    _cap_tiers(parent_agent, parent_member, run, task_list)
    if choice is not None:
        _HOLD.v = (choice, hold)
        with _LOCK:
            _HOLDS[hold] = (choice, hold)
            _bound(_HOLDS)
    with run.lock:
        if run_title and not run.title:
            run.title = _clip(run_title, 120)
        if call.get("call_id") and not run.call_id:
            run.call_id = str(call["call_id"])[:200]
        top = _num(call.get("budget_usd"), 0.01, RUN_BUDGET_MAX)
        if top and not run.run_id:    # a cap set on purpose for the whole run (a workflow step, the user asked for one)
            run.budget = top
        # Per-task budget_usd caps that one child only; it never makes a run budget.
        run.background = not (getattr(parent_agent, "_delegate_depth", 0) or 0) > 0 if parent_member is None else run.background
    try:
        parent_agent._vixi_swarm_run = run
    except Exception:  # noqa: BLE001
        return None
    return None


# S12 F6 (prod, Fast): the root started a second helper whose goal was the word "placeholder" (a model filling the
# required `goal` of a call it did not mean as a spawn), then had to notice and stop it. A goal that is only filler never
# starts a helper: the call is refused with what to do instead, so the model retries with the real call.
_FILLER = re.compile(
    r"^[\s<\[{(\"'`*_]*(?:placeholder|place[\s-]holder|tbd|tba|todo|to\s?do|dummy|n/?a|none|null|"
    r"nil|empty|unused|no[\s-]?op|noop|lorem ipsum.*|(?:your\s+)?(?:goal|task|description)(?:\s+here)?|"
    r"\.{2,}|…)[\s>\]})\"'`*_.!]*$", re.I)


# A goal that is only a control intent ("check status", "list helpers", "stop the helper", "wait for the helper"): the
# model meant action list/steer/stop, which needs no tasks (S12 F6, generalised beyond the filler words).
_CONTROL_GOAL = re.compile(
    r"^[\s<\[{(\"'`*_]*(?:(?:check|get|show|list|see|view|poll|monitor)\s+(?:on\s+)?(?:the\s+|my\s+|all\s+)?"
    r"(?:status|progress|helpers?|sub-?agents?|children|child|workers?|running\s+(?:helpers?|tasks?))"
    r"(?:\s+(?:status|progress))?|(?:steer|stop|cancel|kill|pause|resume|wait(?:\s+for)?|ping)\s+(?:the\s+|my\s+|all\s+)?"
    r"(?:helpers?|sub-?agents?|children|child|workers?|(?:sa|subagent)[-_]\S+)|status(?:\s+check)?|list|stop|wait)"
    r"[\s>\]})\"'`*_.!]*$", re.I)


def filler_goal(task_list: list) -> str | None:
    """The refusal for a delegate_task call with a filler goal ("placeholder", "TBD", "…", "<goal>") or a goal that is
    only a control intent ("check status", "stop the helper"), else None. A ``resume_of`` re-dispatch may leave its goal
    empty (the resumed helper's own goal carries on)."""
    for t in task_list:
        if not isinstance(t, dict):
            continue
        goal = str(t.get("goal") or "").strip()
        if not goal and t.get("resume_of"):
            continue
        if goal and not _FILLER.match(goal) and not _CONTROL_GOAL.match(goal):
            continue
        shown = _clip(_one_line(goal), 40) or "(empty)"
        log.info("swarm: refused a filler goal %r", shown)
        return (f"No helper started: the task goal \u201c{shown}\u201d is not real work. To check, steer or stop helpers "
                "that are already running, call delegate_task with action=\"list\" | \"steer\" | \"stop\" and no tasks. "
                "To start a helper, put its real work in `goal` (and its name in `title`). Do not start helpers you do "
                "not need.")
    return None


# S12 F1 (prod, Fast): a helper read as its goal's first line ("You work in the terminal, one command at a time…")
# when the parent had a name for it ("Tidy scratch folders"). Its name is, in order: the task's `title` (schema field,
# image patch vixi_swarm.TASK_FIELDS), the role prompt's quoted name, else the one name the parent's own instructions
# gave a helper (`helper named "X"` / `sub-helper called "X"`) that is neither the parent itself nor a helper this goal
# starts. The goal then opens with `You are "X".`, so every screen (helperTitle), card label and notice (goal_title) shows
# that name, stored helpers and older apps included, and the helper itself knows it.
# Only a name right after a helper word counts: "a folder called 'scratch'", "a file named \"notes.txt\"" or "the
# branch called 'main'" name things the work touches, never the helper (round-2 verifier). Other languages rely on the
# `title` field and the quoted role name, which the model fills in the person's language.
_NAMED = re.compile(
    r"""\b(?:(?:sub[\s-]?)?(?:helper|agent|worker|teammate|assistant)s?|subagents?|child|children)\s*,?\s*"""
    r"""(?:named|called|titled)\s*:?\s*["“'‘«「]([^"“”'‘’«»「」\n]{2,60})["”'’»」]""", re.I)
TITLE_MAX_IN = 60


def _names(text: str) -> list[str]:
    out: list[str] = []
    for m in _NAMED.finditer(text or ""):
        n = _one_line(m.group(1)).strip(" .,:;")
        if n and n.lower() not in (x.lower() for x in out):
            out.append(n)
    return out


def _naming_text(parent_agent: Any, parent_member: Member | None) -> str:
    """Where the parent's names for its helpers are: a helper's own goal, else the person's request in the root chat."""
    if parent_member is not None:
        return parent_member.goal or ""
    try:
        return recent_turns(getattr(parent_agent, "_session_messages", None))[0]
    except Exception:  # noqa: BLE001
        return ""


def name_tasks(task_list: list, *, parent_text: str = "", parent_name: str = "") -> None:
    """Gives each task the name its parent meant (in place, see above); the optional ``title`` field is consumed."""
    tasks = [t for t in task_list if isinstance(t, dict)]
    titles: dict[int, str] = {}
    for i, t in enumerate(tasks):
        title = _text(t.pop("title", None), TITLE_MAX_IN)
        if title:
            titles[i] = _one_line(title).strip(" .,:;\"'“”‘’")
    known = {v.lower() for v in titles.values()}
    for t in tasks:
        known.add(goal_title(t.get("goal")).lower())
    unnamed = [i for i, t in enumerate(tasks) if i not in titles and not t.get("resume_of")
               and goal_title(t.get("goal")).lower() not in {n.lower() for n in _names(parent_text)}
               and not (_ROLE.match(str(t.get("goal") or "").lstrip()) and
                        (_ROLE_NAME.match(str(t.get("goal") or "").lstrip()) or _ROLE_NAME_SQ.match(str(t.get("goal") or "").lstrip())))]
    if len(unnamed) == 1:
        i = unnamed[0]
        own = {n.lower() for n in _names(str(tasks[i].get("goal") or ""))}   # names of the helpers THIS goal starts
        cands = [n for n in _names(parent_text) if n.lower() not in own and n.lower() != (parent_name or "").lower()
                 and n.lower() not in known]
        if len(cands) == 1:
            titles[i] = cands[0]
    for i, title in titles.items():
        goal = str(tasks[i].get("goal") or "")
        if title and goal_title(goal).lower() != title.lower() and goal_title(f'You are "{title}".') == title:
            tasks[i]["goal"] = f'You are "{title}".\n{goal}' if goal.strip() else title


def _cap_tiers(parent_agent: Any, parent_member: Member | None, run: Run, task_list: list) -> None:
    """A chat set to Fast keeps every helper on Fast (owner, 2026-11-19; model_tiers.cap): at depth 1 the chat's option is
    its own turn's model, deeper it is the run's (the turn that started it), and a pick made since then (the picker,
    mid-run) caps too. Never breaks delegation."""
    try:
        depth = int(getattr(parent_agent, "_delegate_depth", 0) or 0)
        parent_tier = model_tiers.tier_of(getattr(parent_agent, "model", None))
        if parent_member is None and not depth:
            run.chat_tier = parent_tier
        chat = run.chat_tier if parent_member is not None or not depth else parent_tier
        chat = model_tiers.weakest(chat, model_tiers.picked(run.root_session))
        n = model_tiers.cap(task_list, chat, parent_tier)
        sid = str(getattr(parent_agent, "session_id", "") or "")
        with _LOCK:
            _CAPPED.pop(sid, None)   # a note an earlier call never delivered is not this call's
            if n:
                log.info("swarm: %d helper(s) capped at %s, the chat's option", n, chat)
                _CAPPED[sid] = n
                _bound(_CAPPED)
    except Exception:  # noqa: BLE001
        log.warning("helper tier cap failed", exc_info=True)


def background_batches(run_id: str) -> list[list[tuple[str, bool]]]:
    """``run_id``'s top-level background helpers grouped by the delegate_task call that started them (upstream's
    delegation id): ``[[(member_id, finished), ...], ...]``. Each batch reports back to the chat by itself, once, when
    its last helper ends (wake_me uses this to avoid a second continuation, review #35). Helpers whose batch is not
    known are left out."""
    with _LOCK:
        ms = [m for m in _MEMBERS.values() if m.run.run_id == run_id and m.parent_member is None and m.run.background]
    out: dict[str, list[tuple[str, bool]]] = {}
    for m in ms:
        did = m.ident.get("delegation_id") if isinstance(m.ident, dict) else None
        did = did or getattr(m.child(), "_delegation_id", None)
        if did:
            out.setdefault(str(did), []).append((m.member_id, bool(m.finished)))
    return list(out.values())


def live_helpers() -> int:
    """Helpers working right now in this gateway, every chat and depth (a member whose agent object is gone counts as
    ended even if its end hook never ran)."""
    with _LOCK:
        ms = list(_MEMBERS.values())
    return sum(1 for m in ms if not m.finished and m.child() is not None)


def _settle_hold(h: Any) -> None:
    if isinstance(h, tuple) and len(h) == 2:
        with _LOCK:
            _HOLDS.pop(h[1], None)
        swarm_choice.settle(*h)


def child_built(parent_agent: Any, child: Any, task: dict) -> None:
    h = getattr(_HOLD, "v", None)
    if isinstance(h, tuple):
        swarm_choice.started(*h)   # this helper starts: it uses its Smart-team place now
    run = getattr(parent_agent, "_vixi_swarm_run", None)
    if not isinstance(run, Run) or not isinstance(task, dict):
        return
    mid = str(getattr(child, "_subagent_id", "") or f"sa-{uuid.uuid4().hex[:8]}")
    parent_member = member_for(getattr(parent_agent, "session_id", None))
    timeout = task.get("timeout_s")
    if timeout:
        timeout = min(int(timeout), TIMEOUT_CAP_BACKGROUND_S if run.background and parent_member is None else TIMEOUT_CAP_S)
    else:
        timeout = DEFAULT_TIMEOUT_S
    m = Member(member_id=mid, run=run, goal=str(task.get("goal") or ""), session_id=str(getattr(child, "session_id", "") or ""),
               parent_member=parent_member.member_id if parent_member else None, node=task.get("node"),
               board_item=task.get("board_item"), budget_usd=task.get("budget_usd"), timeout_s=timeout,
               resume_of=task.get("resume_of"),
               depth=int(getattr(child, "_delegate_depth", 1) or 1), model=getattr(child, "model", None))
    m.tier = model_tiers.tier_of(m.model)
    try:
        m.child_ref = weakref.ref(child)
    except TypeError:
        m.child_ref = (lambda c=child: c)
    with _LOCK:
        _MEMBERS[mid] = m
        _bound(_MEMBERS)
        if m.session_id:
            _BY_SESSION[m.session_id] = m
            _bound(_BY_SESSION)
    with run.lock:
        run.members[mid] = m
    ref = getattr(child, "_progress_identity_ref", None)
    if isinstance(ref, dict):
        m.ident = ref   # upstream adds "delegation_id" right after this hook (one per delegate_task call)
        ref["member_id"] = mid
        if m.node:
            ref["node"] = m.node
        if m.board_item:
            ref["board_item"] = m.board_item
    child._vixi_member = m
    _children_waiting(parent_member, mid, started=True)
    try:
        m.remote = place(m)
    except Exception:  # noqa: BLE001 - placement never breaks delegation: the helper runs here
        log.warning("helper placement failed; running here", exc_info=True)
        m.remote = None
    if m.remote:
        log.info("helper %s placed on computer %s", mid, m.remote)


# ---------------------------------------------------------------- placement (docs/handoffs/multi-device.md §2)
_HOSTS_CACHE: list[Any] = [0.0, None]
HOSTS_TTL_S = 5.0


def helper_hosts(fresh: bool = False) -> list[dict[str, Any]]:
    """Computers that can run a helper loop now (sidecar /swarm/remote/hosts)."""
    now = time.monotonic()
    if not fresh and _HOSTS_CACHE[1] is not None and now - _HOSTS_CACHE[0] < HOSTS_TTL_S:
        return _HOSTS_CACHE[1]
    try:
        from . import client
        status, res = client.call("GET", "/swarm/remote/hosts", None, timeout=3)
        hosts = [h for h in (res or {}).get("hosts") or [] if isinstance(h, dict)] if status == 200 else []
    except Exception:  # noqa: BLE001
        hosts = []
    _HOSTS_CACHE[:] = [now, hosts]
    return hosts


def place(m: Member) -> str | None:
    """Where this member's loop runs: explicit `node` naming another eligible computer -> that computer; anything
    else (no node, this computer, a phone or browser, an ineligible computer) -> here, with the device's tools bound."""
    if os.environ.get("VIXI_REMOTE_HELPERS", "1") == "0" or not m.node:
        return None
    n = find_node(m.node)
    if not n:
        return None
    for h in helper_hosts():
        if h.get("device_id") == n.get("id"):
            return None if h.get("self") else str(n["id"])
    return None


SLOT_WAIT_MAX_S = 1800.0
SLOT_POLL_S = 3.0


def wait_for_slot(m: Member, child: Any, run_id: str | None) -> None:
    """Cloud primary: take a fair helper slot from control before this helper's loop starts (contract §3). While the
    worker is full the member is `queued` with an honest step ("waiting for a free slot, 3 ahead"); it never fails for
    load. A computer primary, an old control or an unreachable one: no wait."""
    from . import client
    t0 = time.monotonic()
    shown = None
    while True:
        try:
            status, res = client.call("POST", "/swarm/remote/lease", {"member_id": m.member_id, "run_id": run_id or ""}, timeout=10)
        except Exception:  # noqa: BLE001
            return
        if status != 200 or not isinstance(res, dict) or res.get("granted"):
            m.leased = status == 200 and isinstance(res, dict) and bool(res.get("granted")) and not res.get("local")
            if shown is not None:
                _st("member_progress", m.member_id, step="Starting", status="running")   # by id: see below
            return
        if getattr(child, "is_interrupted", False) or time.monotonic() - t0 > SLOT_WAIT_MAX_S:
            return
        pos = res.get("position")
        why = "your plan's helpers are all busy" if res.get("reason") == "user_cap" else "Vixi is busy right now"
        step = f"Waiting for a free slot ({why}{f', {pos} ahead' if isinstance(pos, int) and pos > 0 else ''})"
        if step != shown:
            shown = step
            _st("member_progress", m.member_id, step=step, status="queued")   # by member id: run_id may be a local fallback
            _st("set_waiting", m.member_id, {"kind": "slot", "detail": step[len("Waiting for "):]})   # cleared at "running"
        try:
            child._last_activity_ts = time.time()      # queued, not stuck: upstream's heartbeat must not reap it
            child._last_activity_desc = "waiting for a free helper slot"
        except Exception as _exc:  # noqa: BLE001
            log.debug("delegation: suppressed error: %s", _exc)
        time.sleep(SLOT_POLL_S)


def remote_runner(child: Any) -> Any:
    """p08 seam in _ChildRun.await_child: the run_conversation replacement for a member placed on another computer."""
    m = getattr(child, "_vixi_member", None)
    if not isinstance(m, Member) or not m.remote:
        return None
    from . import remote_child
    return remote_child.run(child, m.remote)


def is_remote(child: Any) -> bool:
    """p27 seam in upstream's output-schema check: a member on another computer gets no local retry turn."""
    m = getattr(child, "_vixi_member", None)
    return isinstance(m, Member) and bool(m.remote)


def _ensure_run(m: Member) -> str | None:
    run = m.run
    with run.lock:
        new = run.run_id is None
        # Top-level helpers always run in the background (upstream): the run then resumes by itself after a restart.
        start = getattr(store(), "record_child_start", None)
        pos = (run.run_id, run.root_session, m.parent_member or "root", m.member_id, m.session_id, m.goal, m.node, m.depth,
               m.model, m.board_item)
        try:
            kw: dict[str, Any] = {"background": bool(run.background and m.parent_member is None)}
            if m.tier:
                kw["tier"] = m.tier
            if m.resume_of:
                kw["resume_of"] = m.resume_of
            rid = start(*pos, **kw) if callable(start) else None
        except TypeError:   # a store without the keyword (A2's original positional shape)
            rid = _st("record_child_start", *pos)
        except Exception:  # noqa: BLE001
            log.warning("swarm store record_child_start failed", exc_info=True)
            rid = None
        if isinstance(rid, str) and rid:
            run.run_id = rid
        elif run.run_id is None:
            run.run_id = f"run_{uuid.uuid4().hex[:12]}"   # no store: the id still groups the events
        if new:
            _st("set_run_meta", run.run_id, title=run.title or None, budget_usd=run.budget, call_id=run.call_id)
        elif run.call_id:   # a run opened by a swarm tool before the first delegate_task (store keeps the first id)
            _st("set_run_meta", run.run_id, call_id=run.call_id)
        return run.run_id


def child_started(child: Any, parent_agent: Any, goal: str) -> str:
    m = getattr(child, "_vixi_member", None)
    if not isinstance(m, Member):
        return goal
    # A helper must never start without its task: when the batch handed over an empty goal (a race in the Nth child),
    # fall back to the goal the member was built with.
    goal = goal if str(goal or "").strip() else m.goal
    m.session_id = m.session_id or str(getattr(child, "session_id", "") or "")
    if m.session_id:
        _BY_SESSION[m.session_id] = m
    run_id = _ensure_run(m)
    if not m.remote:
        wait_for_slot(m, child, run_id)
    m.status = "running"
    # Every model call of this helper carries these as LiteLLM spend-log metadata (images patch p22): the affinity header
    # holds the ROOT chat for the whole delegate tree, so without them its spend would read as the chat's own (QA-042).
    try:
        child._vixi_spend_tags = {"kind": "helper", "session": m.session_id, "parent": m.run.root_session, "run": run_id}
    except Exception as _exc:  # noqa: BLE001
        log.debug("delegation: suppressed error: %s", _exc)
    ref = getattr(child, "_progress_identity_ref", None)
    if isinstance(ref, dict) and run_id:
        ref["swarm_run_id"] = run_id
    _bind_approvals(m)
    m.tokens.append((_CURRENT, _CURRENT.set(m)))
    if m.timeout_s:
        t = threading.Timer(m.timeout_s, _timed_out, args=(m.member_id,))
        t.daemon = True
        t.start()
        m.timer = t
    try:
        pack = context_pack_for(m, parent_agent)
    except Exception:  # noqa: BLE001
        log.warning("swarm context pack failed", exc_info=True)
        pack = ""
    try:
        left = where_you_left_off(m) if m.resume_of else ""
    except Exception:  # noqa: BLE001
        log.warning("swarm resume context failed", exc_info=True)
        left = ""
    pack = "\n\n".join(p for p in (pack, left) if p)
    return f"{pack}\n\nYOUR TASK:\n{goal}" if pack else goal


def _status_of(entry: dict[str, Any], m: Member) -> str:
    st = str(entry.get("status") or "")
    if st == "completed":
        return "done"
    if st == "interrupted":
        # Upstream says "interrupted" for every interrupt; ours (budget wrap-up, a stopped run, the person's Stop on this
        # helper or its parent: members.stop_requested) end "stopped". Only a restart's cut-off stays "interrupted", the
        # word auto-resume and member_done wake-ups read as "picked back up" (review #20/#23).
        if m.wrap_up_at is not None or m.run.stopped or _stop_asked(m):
            return "stopped"
        return "interrupted"
    return "failed"


def _stop_asked(m: Member) -> bool:
    fn = getattr(store(), "stop_requested", None)
    if not callable(fn) or not m.run.run_id:
        return False
    try:
        return bool(fn(m.run.run_id, m.member_id))
    except Exception:  # noqa: BLE001
        return False




def _drop_missed_steer(m: Member, entry: dict[str, Any]) -> None:
    """A steer the helper never saw (it finished first) comes back from upstream in the PARENT's result: ``missed_steer``
    plus a "[steer did not land …]" line on the summary (or error). Those are the person's words to that helper, never
    meant for the parent model: taken out here, and the person is told on the run card instead (§14.4)."""
    missed = entry.pop("missed_steer", None)
    if not isinstance(missed, str) or not missed.strip():
        return
    # S12 F3: the note_steer record of words the helper never read goes too, or its parent would be told "the person
    # messaged this helper" with exactly the text §14.4 keeps from it.
    gone = _clip(_one_line(missed), STEER_NOTE_MAX)
    with _LOCK:
        steers = m.__dict__.get("_vixi_steers") or []
        keep = [x for x in steers if x.get("words") != gone and gone not in str(x.get("words") or "")
                and str(x.get("words") or "") not in gone]
        if len(keep) != len(steers):
            m.__dict__["_vixi_steers"] = keep
    for key, note in (("summary", f"[steer did not land — the subagent finished before it could be delivered: {missed}]"),
                      ("error", f" [steer did not land before the subagent stopped: {missed}]")):
        v = entry.get(key)
        if not isinstance(v, str) or "[steer did not land" not in v:
            continue
        v = v[:-len(note)] if v.endswith(note) else v[:v.rfind("[steer did not land")]
        entry[key] = v.rstrip()
    emit(m.run.root_session, "swarm.notice", {
        "run_id": m.run.run_id, "member_id": m.member_id, "level": "warn",
        "text": f"{_label(m)} finished before it saw your message “{_clip(missed, 160)}”. Send it to the main chat if "
                "it still matters."})


_KEY_TEXT = re.compile(r"(?i)\b(?:sk-[A-Za-z0-9_\-]{6,}|(?:key|token)\s*[=:]\s*[A-Za-z0-9_\-]{8,})")


def plain_text(text: Any) -> Any:
    """A helper's failure or result text without raw provider words: the model proxy's budget refusal, "custom rejected
    this request ... hermes doctor ... Provider said: HTTP 422" and the like become the same plain sentence the main chat
    shows (``vixi_events.raw_failure``), and any ``sk-`` key or ``Key=<hash>`` is cut out of what is left."""
    if not isinstance(text, str) or not text:
        return text
    try:
        from gateway.platforms import vixi_events  # gateway only
        plain = vixi_events.raw_failure(text)
        if plain and len(text) < 1500:
            return plain[1]
    except Exception as _exc:  # noqa: BLE001 - outside the gateway: redaction below still runs
        log.debug("delegation: suppressed error: %s", _exc)
    return _KEY_TEXT.sub("[key removed]", text)


def child_finished(child: Any, entry: dict[str, Any]) -> None:
    m = getattr(child, "_vixi_member", None)
    if not isinstance(m, Member) or m.finished or not isinstance(entry, dict):
        return
    for k in ("error", "summary"):
        if isinstance(entry.get(k), str):
            entry[k] = plain_text(entry[k])
    m.finished = True
    if m.timer is not None:
        m.timer.cancel()
    _drop_missed_steer(m, entry)
    run = m.run
    run_id = run.run_id or _ensure_run(m) or ""
    m.status = _status_of(entry, m)
    try:
        result = shape_result(entry, run_id, m.member_id, approvals=_answers(m))
    except Exception:  # noqa: BLE001
        log.warning("swarm result offload failed", exc_info=True)
        result = None
    result = envelope(result, m.status, entry.get("summary") or entry.get("error"))
    if m.remote:
        # It ran on another computer (its own workdir there): say which, so the parent can tell the person where.
        where = m.node or m.remote
        entry["ran_on"] = where
        if isinstance(result, dict):
            result.setdefault("ran_on", where)
    if m.status == "done" and (m.wrap_up_at is not None or run.stopped) and isinstance(result, dict) \
            and result.get("status") == "partial":
        # Steered to wrap up by the budget and it said it is unfinished: the card shows it as stopped, not done.
        m.status = "stopped"
    try:
        own = float(entry.get("cost_usd") or entry.get("_child_cost_usd") or 0.0)
    except (TypeError, ValueError):
        own = 0.0
    rolled_up = own > 0   # upstream's own price: it folds a child's own helpers into its total
    if own <= 0:   # behind the proxy upstream has no price: estimate from the child's tokens
        own, rolled_up = _cost_of(child)
    # A priced total already holds the helpers this child started (they were added to the run when they finished), so
    # only the rest is new. Token counters are the child's OWN calls: its helpers' tokens are never in them (QA-040).
    spend = max(0.0, own - m.folded) if rolled_up else max(0.0, own)
    parent = _MEMBERS.get(m.parent_member) if m.parent_member else None
    if parent is not None:
        parent.folded += own
    tokens = entry.get("tokens") if isinstance(entry.get("tokens"), dict) else {}
    _st("record_child_finish", m.member_id, m.status, _clip(entry.get("summary") or entry.get("error") or "", 2000), result,
        spend, int(tokens.get("input") or 0), int(tokens.get("output") or 0), m.tool_count)
    add_spend(run, spend)
    _release_screen(m.session_id)
    answers = _answers(m)
    # who answered this helper's cards, for its parent: facts from Vixi, not the helper's own words. A shaped result
    # carries them in its compact view already (bounded, HLP-1); a helper with no result text gets them here.
    if answers and not entry.get("result_ref"):
        entry["summary"] = with_answers(entry.get("summary"), answers)


def _answers(m: Member) -> list[str]:
    """Facts for the helper's parent about what the person did to it: the answers to its cards, then (S12 F3) the
    messages the person sent it directly from its chat, so the parent can tell where work outside the task came from."""
    return [a["text"] for a in m.__dict__.get("_vixi_answers") or []] + \
        [s["text"] for s in m.__dict__.get("_vixi_steers") or []]


STEER_NOTE_MAX = 200


def note_steer(member_id: str, text: str) -> None:
    """The person steered this helper from its chat (§14.4; the sidecar's channel ``steer``). Its parent only reads the
    helper's own report, which may not mention it (prod S12: "It also printed STEERED-OK, I didn't check where that
    came from"): the result its parent reads says so, recorded by Vixi (``approvals`` list, as for the cards)."""
    m = _MEMBERS.get(str(member_id or ""))
    words = _clip(_one_line(text), STEER_NOTE_MAX)
    if not isinstance(m, Member) or not words:
        return
    with _LOCK:
        steers = m.__dict__.setdefault("_vixi_steers", [])
        steers.append({"words": words,
                       "text": f"The person messaged this helper directly while it worked: \u201c{words}\u201d "
                               "(work it did beyond its task may come from this)."})
        del steers[:-3]


def with_answers(summary: Any, answers: list[str]) -> str:
    """The summary its parent reads (upstream's background results show only the summary) with the answers to the
    helper's cards: an ``approvals`` list in a JSON summary (the output contract), else a plain line after it."""
    text = summary if isinstance(summary, str) else ""
    try:
        data = json.loads(text)
    except ValueError:
        data = None
    if isinstance(data, dict):
        return json.dumps({**data, "approvals": answers}, ensure_ascii=False)
    note = _facts_label(answers) + " ".join(answers)
    return f"{text}\n\n{note}" if text.strip() else note


def _children_waiting(parent: Member | None, child_id: str, *, started: bool) -> None:
    """A helper's own delegate_task is foreground: it is blocked until its helpers end. Its row says so (§14.3
    ``waiting_on`` children) while any of them is alive, and it is ``running`` again after the last one."""
    if not isinstance(parent, Member):
        return
    with _LOCK:
        kids = parent.__dict__.setdefault("_vixi_kids", set())
        (kids.add if started else kids.discard)(child_id)
        n = len(kids)
    if n:
        _st("set_waiting", parent.member_id, {"kind": "children", "detail": f"{n} helper{'s' if n != 1 else ''}"},
            status="waiting")
    elif not started:
        _st("set_waiting", parent.member_id, None, status="running")


def child_ended(child: Any) -> None:
    m = getattr(child, "_vixi_member", None)
    if not isinstance(m, Member):
        return
    _children_waiting(_MEMBERS.get(m.parent_member) if m.parent_member else None, m.member_id, started=False)
    if m.leased:
        m.leased = False
        try:
            from . import client
            client.call("POST", "/swarm/remote/lease/release", {"member_id": m.member_id}, timeout=5)
        except Exception as _exc:  # noqa: BLE001 - control drops an unrenewed lease after 90 s anyway
            log.debug("delegation: suppressed error: %s", _exc)
    if not m.finished:
        child_finished(child, {"status": "failed", "summary": "", "error": "The helper ended without a result.",
                               "cost_usd": estimate_cost(child)})
    if m.approval_key:
        try:
            from tools import approval as up
            up.unregister_gateway_notify(m.approval_key)
        except Exception as _exc:  # noqa: BLE001
            log.debug("delegation: suppressed error: %s", _exc)
    while m.tokens:
        var, tok = m.tokens.pop()
        try:
            var.reset(tok)
        except Exception as _exc:  # noqa: BLE001
            log.debug("delegation: suppressed error: %s", _exc)


def _timed_out(member_id: str) -> None:
    m = _MEMBERS.get(member_id)
    if m is None or m.finished:
        return
    log.info("swarm: member %s hit its %ss wall-clock limit", member_id, m.timeout_s)
    _interrupt(m)


def _interrupt(m: Member) -> None:
    try:
        from tools.delegate_tool_registry import interrupt_subagent
        interrupt_subagent(m.member_id)
    except Exception:  # noqa: BLE001
        log.warning("swarm: interrupt %s failed", m.member_id, exc_info=True)


def _steer(m: Member, text: str) -> None:
    m.wrap_up_at = m.tool_count
    try:
        from tools.delegate_tool_registry import steer_subagent
        steer_subagent(m.member_id, text)
    except Exception:  # noqa: BLE001
        log.warning("swarm: steer %s failed", m.member_id, exc_info=True)


def _release_screen(holder: str) -> None:
    if not holder:
        return
    try:
        from . import client
        client.call("POST", "/nodes/screen-release", {"holder": holder}, timeout=3.0)
    except Exception as _exc:  # noqa: BLE001 - the lease also lapses 45 s after the last call
        log.debug("delegation: suppressed error: %s", _exc)


# ---------------------------------------------------------------- spend
# USD per 1M tokens, the same table control bills from (services/control/src/services/model-costs.ts; keep in step).
# Upstream prices only providers it knows; behind our LiteLLM proxy (provider=custom) its session cost stays 0, so a run
# Google list prices (owner, 2026-11-23; same numbers as services/control model-costs.ts). Cache-write is unpublished: = input.
# Carbon steps up on 2026-12-01 UTC (CARBON_FROM_DEC). No long-prompt tier. A wrong table here silently disables a run's budget.
MODEL_PRICES = {
    "gemini-4-neon": {"input": 3.0, "output": 15.0, "cache_write": 3.0, "cache_read": 0.15},
    "gemini-4-carbon": {"input": 2.0, "output": 10.0, "cache_write": 2.0, "cache_read": 0.1},
    "gemini-3.8-flash": {"input": 0.75, "output": 3.75, "cache_write": 0.75, "cache_read": 0.075},   # introductory price through 2026-12-31 (1.5 / 7.5 / 0.15 from 2027-01-01)
}
CARBON_FROM_DEC = {"input": 4.0, "output": 20.0, "cache_write": 4.0, "cache_read": 0.2}
CARBON_STEP_UP = 1796083200.0   # 2026-12-01T00:00:00Z


def _price_key(model: Any) -> str | None:
    m = str(model or "").lower()
    for k in MODEL_PRICES:
        if k in m:
            return k
    return None


def estimate_cost(agent: Any) -> float:
    return _cost_of(agent)[0]


def _cost_of(agent: Any) -> tuple[float, bool]:
    """``(usd, rolled_up)``: the agent's spend so far. Upstream's own estimate when it has one (``rolled_up``: it includes
    the agent's own helpers), else from the agent's token counters + MODEL_PRICES (its OWN calls only; unknown model:
    priced as Sonnet, the conservative middle). Never raises."""
    try:
        own = getattr(agent, "session_estimated_cost_usd", 0.0)
        if isinstance(own, (int, float)) and own > 0:
            return float(own), True
        g = lambda k: max(0, int(getattr(agent, k, 0) or 0))  # noqa: E731
        inp, out = g("session_input_tokens"), g("session_output_tokens") or g("session_completion_tokens")
        cr, cw, calls = g("session_cache_read_tokens"), g("session_cache_write_tokens"), max(1, g("session_api_calls"))
        if not inp and not cr and not cw:
            inp = g("session_prompt_tokens")
        key = _price_key(getattr(agent, "model", None)) or "gemini-4-carbon"
        p = CARBON_FROM_DEC if key == "gemini-4-carbon" and time.time() >= CARBON_STEP_UP else MODEL_PRICES[key]
        x = p.get("long_x", 1.0) if p.get("long_over") and (inp + cr + cw) / calls > p["long_over"] else 1.0
        return x * (inp * p["input"] + out * p["output"] + cr * p["cache_read"] + cw * p["cache_write"]) / 1e6, False
    except Exception:  # noqa: BLE001
        return 0.0, False


def _child_cost(m: Member) -> float:
    c = m.child()
    if c is None:
        return 0.0
    usd, rolled_up = _cost_of(c)
    return max(0.0, usd - m.folded) if rolled_up else usd


def add_spend(run: Run, usd: float) -> dict[str, Any]:
    """Record finished spend (store first; local otherwise) and apply the 80 % / 100 % rules."""
    flags = _st("add_spend", run.run_id, usd) if run.run_id and usd else None
    with run.lock:
        run.spent += usd
        if isinstance(flags, dict):
            try:
                run.spent = float(flags.get("spent", run.spent))
                if flags.get("budget"):
                    run.budget = float(flags["budget"])
            except (TypeError, ValueError):
                pass
    return evaluate(run, run.spent, flags if isinstance(flags, dict) else None)


def _usd(x: float) -> str:
    return f"{x:.2f}" if x >= 0.1 else f"{x:.3f}"


def evaluate(run: Run, spent: float, flags: dict[str, Any] | None = None) -> dict[str, Any]:
    """The 80 % / 100 % rules of a run cap set on purpose. Without one (the default) nothing trips here: the plan's
    daily allowance is the limit, enforced for the whole chat by the sidecar (usage_guard) and the model proxy."""
    budget = run.budget if run.budget and run.budget > 0 else None
    warn = bool(flags and flags.get("warn")) or (budget is not None and spent >= WARN_FRACTION * budget)
    stop = bool(flags and flags.get("stop")) or (budget is not None and spent >= budget)
    send_warn = send_stop = False
    with run.lock:
        if warn and not run.warned:
            run.warned = send_warn = True
        if stop and not run.stopped:
            run.stopped = send_stop = True
        running = [m for m in run.members.values() if not m.finished and m.status == "running"]
    cap = f"{_usd(budget)} USD cap" if budget is not None else "spending cap"
    if send_warn:   # also when one step crossed 80 % and 100 % together: the person gets both, in order
        notice(run, f"This run has used {_usd(spent)} of the {cap} set for it.", "info")
    if send_stop:
        notice(run, f"This run reached the {cap} set for it: no new helpers start, running ones are wrapping up.", "warn")
        for m in running:
            if m.wrap_up_at is None:
                _steer(m, WRAP_UP_TEXT)
    return {"spent": spent, "budget": budget, "warn": warn, "stop": stop}


def tick(run: Run, force: bool = False) -> None:
    """Live spend (finished + running children), at most once a second per run."""
    now = time.monotonic()
    if not force and now - run.last_tick < TICK_S:
        return
    run.last_tick = now
    if run.run_id and now - getattr(run, "_budget_at", 0.0) >= BUDGET_REFRESH_S:
        # The person may change the budget on the run card (PATCH runs/<id>) while helpers work: follow the store.
        run._budget_at = now  # type: ignore[attr-defined]
        b = _st("run_budget", run.run_id)
        if isinstance(b, (int, float)) and not isinstance(b, bool) and b > 0:
            with run.lock:
                run.budget = float(b)
    with run.lock:
        live = list(run.members.values())
    current = run.spent + sum(_child_cost(m) for m in live if not m.finished)
    evaluate(run, current)
    for m in live:
        if not m.finished and m.budget_usd and m.wrap_up_at is None and _child_cost(m) >= m.budget_usd:
            _steer(m, MEMBER_WRAP_UP_TEXT)


STEP_ARGS = ("command", "query", "url", "action", "path", "goal", "text", "to", "question", "name")
PROGRESS_EVERY_S = 1.0


def step_label(tool_name: str, args: Any) -> str:
    """What a helper is doing now, for the run card ("terminal: sleep 3")."""
    detail = ""
    if isinstance(args, dict):
        for k in STEP_ARGS:
            v = args.get(k)
            if isinstance(v, str) and v.strip():
                detail = " ".join(v.split())
                break
    return _clip(f"{tool_name}: {detail}" if detail else tool_name, 160)


def progress(m: Member, tool_name: str, args: Any) -> None:
    """Live step + tool count on the member row (and a throttled swarm.run with the member): background helpers run
    after the root turn's stream closed, so this is what the app's card shows while they work."""
    now = time.monotonic()
    if now - getattr(m, "_progress_at", 0.0) < PROGRESS_EVERY_S:
        return
    m._progress_at = now  # type: ignore[attr-defined]
    if m.run.run_id:
        _st("member_progress", m.member_id, m.run.run_id, step_label(tool_name, args), m.tool_count)


def budget_gate(m: Member, tool_name: str) -> dict[str, Any] | None:
    m.tool_count += 1
    tick(m.run)
    if m.wrap_up_at is not None and m.tool_count - m.wrap_up_at > WRAP_UP_CALLS:
        _interrupt(m)
        return {"action": "block", "message": STOPPED_TEXT}
    return None


# ---------------------------------------------------------------- device binding (pre_tool_call / transform_tool_result)
def binding(m: Member, tool_name: str, args: dict[str, Any]) -> dict[str, Any]:
    """The argument changes for a bound child's call (an explicit node/browser always wins)."""
    out: dict[str, Any] = {}
    if m.node and tool_name in NODE_TOOLS and not (isinstance(args.get("node"), str) and args["node"].strip()):
        out["node"] = m.node
    if (m.node and tool_name.startswith(BROWSER_PREFIX) and not (isinstance(args.get("browser"), str) and args["browser"].strip())):
        n = find_node(m.node)
        if n is not None and n.get("browser"):
            out["browser"] = n.get("name") or n.get("id") or m.node
    if tool_name in SCREEN_TOOLS:
        out["holder_goal"] = _clip(m.goal, 120)
    return out


def control_mixup(args: Any) -> str | None:
    """S12 F6, the structural half: upstream's delegate_task treats a call without ``action`` as a spawn, so a model
    that meant to steer or stop a helper (``subagent_id`` / ``message`` set) but left ``action`` out starts a helper
    from whatever it put in ``tasks`` (the prod "placeholder" helper). Such a call is refused with the right shape."""
    if not isinstance(args, dict):
        return None
    action = str(args.get("action") or "").strip().lower()
    if action not in ("", "spawn"):
        return None
    if not (str(args.get("subagent_id") or "").strip() or str(args.get("message") or "").strip()):
        return None
    return ("No helper started: subagent_id and message are for live control. To steer a running helper call "
            "delegate_task with action=\"steer\", subagent_id and message; to stop one, action=\"stop\" and subagent_id; "
            "to see them, action=\"list\". None of these need tasks. To start a new helper, leave subagent_id and "
            "message out.")


def pre_tool_call(tool_name: str = "", session_id: str | None = None, args: Any = None, **_: Any):
    try:
        if tool_name == "delegate_task":
            mixed = control_mixup(args)
            if mixed:
                log.info("swarm: refused a spawn that carried live-control fields")
                return {"action": "block", "message": mixed}
        m = member_for(session_id)
        if m is None:
            if isinstance(args, dict) and "holder_goal" in args:   # only the plugin labels a lease
                args.pop("holder_goal", None)
            if tool_name == "delegate_task" and session_id:
                call_id = _.get("tool_call_id")
                with _LOCK:
                    _CALLS[str(session_id)] = {"call_id": str(call_id) if call_id else None,
                                               "budget_usd": args.get("budget_usd") if isinstance(args, dict) else None}
                    _bound(_CALLS)
            return None
        blocked = budget_gate(m, tool_name)
        if blocked:
            return blocked
        if tool_name == "terminal":   # a helper never waits with a sleep or polling loop (wait_guard.py)
            from . import wait_guard
            blocked = wait_guard.check(args)
            if blocked:
                return blocked
        try:
            progress(m, tool_name, args)
        except Exception as _exc:  # noqa: BLE001
            log.debug("delegation: suppressed error: %s", _exc)
        if not isinstance(args, dict):
            return None
        changes = binding(m, tool_name, args)
        if not changes:
            return None
        args.update(changes)   # later hooks (approvals: "on <node>") see the bound device too
        return {"action": "modify", "args": changes}
    except Exception:  # noqa: BLE001 - never break a tool call over the swarm layer
        return None


def _choice_note(session_id: Any, result: str) -> str | None:
    """A Smart team's cap (QA-023) and a Fast chat's cap on helpers' tier, said to the lead next to its delegate_task result."""
    with _LOCK:
        capped = _CAPPED.pop(str(session_id or ""), 0)
    if capped:
        result = _choice_note_add(result, "model_option", model_tiers.CAP_NOTE.format(n=capped))
    m = member_for(session_id)
    root = m.run.root_session if m else str(session_id or "")
    turn = m.run.turn if m else ""
    if not turn:
        with _LOCK:
            turns = [k[1] for k in _TURN_RUNS if k[0] == root]
        turn = turns[-1] if turns else ""
    note = swarm_choice.note_for(swarm_choice.lookup(root, turn))
    if not note:
        return result if capped else None
    return _choice_note_add(result, "plan_choice", note)


def _choice_note_add(result: str, key: str, note: str) -> str:
    try:
        data = json.loads(result)
    except ValueError:
        return f"{result}\n\n{note}"
    if isinstance(data, dict):
        data[key] = note
        return json.dumps(data)
    return f"{result}\n\n{note}"


RESULT_NOISE = ("tool_trace", "tokens", "route", "model", "cost_status", "api_calls")


def lean_delegate_result(result: str) -> str | None:
    """A joined delegate_task result without what only the host uses (each child's tool trace, token counts, route and
    model): the parent model reads status, summary and errors. None = unchanged."""
    try:
        data = json.loads(result)
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    changed = False
    for key in ("results", "inline_results"):
        for e in data.get(key) or []:
            if isinstance(e, dict):
                for k in RESULT_NOISE:
                    changed |= e.pop(k, None) is not None
    return json.dumps(data, ensure_ascii=False) if changed else None


def transform_tool_result(tool_name: str = "", session_id: str | None = None, result: Any = None, **_: Any):
    """nodes_list from a bound child: its device first, marked, the rest kept (it may still name another)."""
    try:
        if tool_name == "delegate_task" and isinstance(result, str):
            with _LOCK:   # the call returned: places held for helpers that never started go back before the note
                h = _HOLDS.get(f"{session_id}:{_.get('tool_call_id')}") if _.get("tool_call_id") else None
            _settle_hold(h)
            if h is not None and (getattr(_HOLD, "v", None) or (None, None))[1] == h[1]:
                _HOLD.v = None
            lean = lean_delegate_result(result)
            return _choice_note(session_id, lean or result) or lean
        if isinstance(result, str) and (APPROVED_BY_USER in result or DENIED_BY_USER in result):
            return answered_result(session_id, result)
        if tool_name != "nodes_list" or not isinstance(result, str):
            return None
        m = member_for(session_id)
        if m is None or not m.node:
            return None
        data = json.loads(result)
        nodes = data.get("nodes") if isinstance(data, dict) else None
        if not isinstance(nodes, list):
            return None
        mine = find_node(m.node, [n for n in nodes if isinstance(n, dict)])
        if mine is None:
            return None
        data["nodes"] = [mine] + [n for n in nodes if n is not mine]
        data["your_device"] = mine.get("name") or m.node
        data["note"] = (f"You are working on {data['your_device']}: node tools default to it. Use another computer only if "
                        "your task says so.")
        return json.dumps(data)
    except Exception:  # noqa: BLE001
        return None


# ---------------------------------------------------------------- context pack
def _msg_text(msg: Any) -> str:
    c = msg.get("content") if isinstance(msg, dict) else None
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return " ".join(str(p.get("text") or "") for p in c if isinstance(p, dict) and p.get("type") in ("text", None))
    return ""


_MACHINE: list[Any] = []   # [activity.is_machine_text or None], loaded once (_machine_text)
TODO_SNAPSHOT_HEADER = "[Your active task list was preserved across context compression]"   # upstream todo_tool


def _machine_text() -> Callable[[Any], bool] | None:
    """``hermes_cloud.activity.is_machine_text``, the one rule for the 'user' rows Vixi, upstream and control write (wakes,
    resumes, background notices, the merge prompt, async-delegation banners, automations, task messages). The gateway
    has no hermes_cloud package: the sidecar's activity.py (stdlib only) is loaded by path, and its lazy
    ``from .delegation import PROMPT`` is served from delegation.py's literal without importing that module."""
    if _MACHINE:
        return _MACHINE[0]
    fn = None
    try:
        from hermes_cloud.activity import is_machine_text as fn  # type: ignore[no-redef]
    except Exception:  # noqa: BLE001
        try:
            fn = _activity_by_path()
        except Exception:  # noqa: BLE001
            log.warning("activity.is_machine_text not loadable; helper packs keep machine rows", exc_info=True)
    _MACHINE.append(fn)
    return fn


def _activity_by_path() -> Callable[[Any], bool] | None:
    import ast
    import glob
    import importlib.util
    import sys
    import types
    root = os.environ.get("HERMES_CLOUD_ROOT", "/opt/hermes-cloud")
    for site in sorted(glob.glob(root + "/venv/lib/python3*/site-packages/hermes_cloud")):
        src = Path(site, "delegation.py").read_text(encoding="utf-8")
        prompt = next(ast.literal_eval(n.value) for n in ast.parse(src).body if isinstance(n, ast.Assign)
                      and any(getattr(t, "id", None) == "PROMPT" for t in n.targets))
        pkg = types.ModuleType("vixi_sidecar")
        pkg.__path__ = []   # a package, so activity's relative import resolves to the module below
        dele = types.ModuleType("vixi_sidecar.delegation")
        dele.PROMPT = prompt   # type: ignore[attr-defined]
        spec = importlib.util.spec_from_file_location("vixi_sidecar.activity", Path(site, "activity.py"))
        if spec is None or spec.loader is None:
            continue
        mod = importlib.util.module_from_spec(spec)
        sys.modules.setdefault("vixi_sidecar", pkg)
        sys.modules["vixi_sidecar.delegation"] = dele
        sys.modules[spec.name] = mod
        spec.loader.exec_module(mod)
        return mod.is_machine_text
    return None


def _person_text(m: dict[str, Any]) -> str:
    """The person's own words in a user row: '' for a row Vixi or upstream wrote (display_kind notices, machine text);
    a todo snapshot a compaction folded into the row is not their words either."""
    if m.get("display_kind"):
        return ""
    text = _msg_text(m).strip()
    fn = _machine_text()
    if fn is not None and fn(text):
        return ""
    cut = text.find(TODO_SNAPSHOT_HEADER)
    return text[:cut].rstrip() if cut >= 0 else text


def recent_turns(messages: Any, n: int = 6) -> tuple[str, list[tuple[str, str]]]:
    """(the person's last request, the last ``n`` user/assistant texts) from the parent's live messages. Rows Vixi or
    upstream wrote as 'user' ([VIXI WAKE], [VIXI RESUME], merge prompts, async-delegation banners...) are neither the
    request nor a turn: a helper started from such a turn still gets the person's real goal."""
    rows = [m for m in (messages or []) if isinstance(m, dict) and m.get("role") in ("user", "assistant")]
    texts = [(m["role"], _person_text(m) if m["role"] == "user" else _msg_text(m).strip()) for m in rows]
    texts = [(r, t) for r, t in texts if t]
    request = next((t for r, t in reversed(texts) if r == "user"), "")
    return request, texts[-n:]


def build_context_pack(*, run_id: str | None, member_id: str, members: list[dict[str, Any]], request: str = "",
                       recent: list[tuple[str, str]] | None = None, device: dict[str, Any] | None = None,
                       board: list[dict[str, Any]] | None = None, board_item: str | None = None,
                       max_chars: int = PACK_MAX_CHARS) -> str:
    """The child's run context (docs/SWARM.md §4). Sections are trimmed (board, then turns) to stay under ``max_chars``."""
    head = [f"RUN CONTEXT (run {run_id or 'new'}; you are member {member_id}"
            + (f", owner of board item {board_item}" if board_item else "") + ")"]
    team = [f"- {d.get('id')}: {_clip(d.get('goal'), 140)}" + (f" (on {d['node']})" if d.get("node") else "")
            for d in members if d.get("id") != member_id][:12]
    if team:
        head.append("Others in this run:\n" + "\n".join(team))
    if request:
        head.append("The user's request in the main chat: " + _clip(request, REQUEST_MAX_CHARS))
    dev = []
    if device:
        cs = device.get("computer_control_supported")
        dev.append(f"Your device: {device.get('name')} ({device.get('os') or device.get('platform') or 'unknown os'}, "
                   f"{'online' if device.get('online') else 'offline'}"
                   + ("" if cs is None else f", screen control {'available' if cs else 'not available'}")
                   + (", browser host" if device.get("browser") else "") + ")")
        ws = [str(w) for w in device.get("workspaces") or []][:6]
        if ws:
            dev.append("Workspace folders there: " + ", ".join(ws))
    tail = [SOURCED, COORDINATION]
    turns = [f"{r}: {_clip(t, 300)}" for r, t in (recent or [])]
    items = [f"- {b.get('id')} [{'doing' if b.get('id') == board_item else b.get('status')}] {_clip(b.get('title'), 100)}"
             + (" (YOURS)" if b.get("id") == board_item else f" (owner {b['owner']})" if b.get("owner") else "")
             for b in (board or []) if isinstance(b, dict)]
    if board_item:
        # The item is set to doing with this member as owner when it starts: without this a helper told to "claim
        # todo items" saw its own item as someone else's work in progress, claimed nothing, and the item was closed
        # with its "nothing to do" summary.
        head.append(f"Board item {board_item} is assigned to you (status doing, owner {member_id}): do it first, then "
                    f"mark it done with your output (board_post update). It is not someone else's work in progress.")

    def render(nt: int, nb: int) -> str:
        parts = list(head) + dev
        if turns[-nt:] and nt:
            parts.append("Recent turns in the main chat:\n" + "\n".join(turns[-nt:]))
        if items[:nb] and nb:
            parts.append("Board:\n" + "\n".join(items[:nb]) + (f"\n(+{len(items) - nb} more: board_read)" if len(items) > nb else ""))
        return "\n\n".join(parts + tail)

    nt, nb = len(turns), min(len(items), 30)
    text = render(nt, nb)
    while len(text) > max_chars and (nb or nt):
        if nb > 3:
            nb //= 2
        elif nt:
            nt -= 1
        else:
            nb = 0
        text = render(nt, nb)
    return text if len(text) <= max_chars else text[: max_chars - 1] + "…"


def context_pack_for(m: Member, parent_agent: Any) -> str:
    run = m.run
    with run.lock:
        members = [{"id": x.member_id, "goal": x.goal, "node": x.node} for x in run.members.values()]
    request, recent = recent_turns(getattr(parent_agent, "_session_messages", None))
    device = find_node(m.node) if m.node else None
    board: list[dict[str, Any]] = []
    snap = _st("get_run", run.run_id) if run.run_id else None
    if isinstance(snap, dict):
        board = [b for b in snap.get("board") or [] if isinstance(b, dict)]
        for x in snap.get("members") or []:
            if isinstance(x, dict) and x.get("id") and not any(d["id"] == x["id"] for d in members):
                members.append({"id": x["id"], "goal": x.get("goal"), "node": x.get("node")})
    return build_context_pack(run_id=run.run_id, member_id=m.member_id, members=members, request=request, recent=recent,
                              device=device, board=board, board_item=m.board_item)


def _child_tail(session_id: str, home: Path | None = None) -> tuple[str, str, str]:
    """(last assistant text, last tool name, last tool result) of a helper's own session in state.db, read-only."""
    import sqlite3
    path = (home or Path(os.environ.get("HERMES_HOME", "/opt/data"))) / "state.db"
    if not session_id or not path.is_file():
        return "", "", ""
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=1.0)
    try:
        rows = con.execute("SELECT role, content, tool_name FROM messages WHERE session_id=? ORDER BY id DESC LIMIT 60",
                           (session_id,)).fetchall()
    finally:
        con.close()
    said = next((str(c).strip() for r, c, _t in rows if r == "assistant" and c and str(c).strip()), "")
    tool = next(((str(t or "tool"), str(c).strip()) for r, c, t in rows if r == "tool" and c and str(c).strip()), ("", ""))
    return said, tool[0], tool[1]


def where_you_left_off(m: Member, home: Path | None = None) -> str:
    """A re-dispatched helper (``resume_of``) continues instead of starting over: its predecessor's last step, its
    board item's latest notes, its last words and last tool result (its own session in state.db) and any partial
    result. Bounded to :data:`RESUME_MAX_CHARS`; '' when nothing is known."""
    prev_id = str(m.resume_of or "")
    snap = _st("get_run", m.run.run_id) if m.run.run_id else None
    snap = snap if isinstance(snap, dict) else {}
    prev = next((x for x in snap.get("members") or [] if isinstance(x, dict) and x.get("id") == prev_id), None)
    if prev is None:
        found = _st("find_member", prev_id)
        prev = found if isinstance(found, dict) else {}
    lines: list[str] = []
    if prev.get("step"):
        lines.append(f"- Its last step: {_clip(_one_line(prev['step']), 200)}")
    item_id = prev.get("board_item") or m.board_item
    item = next((b for b in snap.get("board") or [] if isinstance(b, dict) and b.get("id") == item_id), None)
    notes = [n for n in (item or {}).get("notes") or [] if isinstance(n, dict) and n.get("text")]
    if notes:
        lines.append(f"- Board item {item_id} ({item.get('status')}), latest notes last:\n"
                     + "\n".join(f"  - {_clip(_one_line(n['text']), 300)}" for n in notes[-3:]))
    try:
        said, tool, out = _child_tail(str(prev.get("session_id") or ""), home)
    except Exception:  # noqa: BLE001 - a locked or older state.db: go on with what the store knows
        said, tool, out = "", "", ""
    if said:
        lines.append(f"- Its last words: {_clip(said, 1000)}")
    if out:
        lines.append(f"- Its last tool result ({tool}), end: …{out[-500:]}")
    if prev.get("summary"):
        lines.append(f"- Its partial result: {_clip(prev['summary'], 500)} (whole: board_read(member=\"{prev_id}\"))")
    if not lines:
        return ""
    text = (f"WHERE YOU LEFT OFF: you continue helper {prev_id}, which was cut off before it finished "
            f"({prev.get('status') or 'interrupted'}). Pick up from here; check the files it already wrote and do not "
            "redo finished steps.\n" + "\n".join(lines))
    return text if len(text) <= RESUME_MAX_CHARS else text[: RESUME_MAX_CHARS - 1] + "…"


# ---------------------------------------------------------------- approvals: a child's asks go to the ROOT chat
# A helper's ask waits on the helper's own upstream queue (``swarm:<member>``). Its card is the helper's, in the root chat,
# and it has ONE answer route: :func:`resolve_approval` by request id (lane A1's swarm channel; the sidecar also routes a
# chat card's ``POST /v1/runs/<id>/approval`` there). It never goes through the root turn's own notifier: the session
# authority registers that prompt fenced to the root turn's generation and checks it against the ROOT queue, so the next
# snapshot dropped it (every tap a 409 "expired", QA-012), and a helper keeps asking after the root turn ended anyway.
def _label(m: Member) -> str:
    node = _clip(_one_line(m.node), 60) if m.node else ""
    return f"Helper “{goal_title(m.goal)}”" + (f" on {node}" if node else "")


def _live_run(session_id: str) -> str | None:
    """The root chat's live session-stream run (patch p09), or None."""
    try:
        from . import swarm_events
        return swarm_events.live_run(session_id)
    except Exception:  # noqa: BLE001
        return None


def _path(m: Member) -> list[dict[str, Any]]:
    """The asker's place in the tree (SWARM.md §14.1): ``[{member_id, goal, node}]`` from the root chat's direct helper
    down to ``m`` (the asker last). Built from the in-memory parent chain; a parent this process no longer tracks ends it."""
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    cur: Member | None = m
    while cur is not None and cur.member_id not in seen and len(out) < 16:
        seen.add(cur.member_id)
        out.append({"member_id": cur.member_id, "goal": _clip(_one_line(cur.goal), 200),
                    "node": _clip(_one_line(cur.node), 60) if cur.node else cur.node})
        parent = cur.parent_member
        cur = _MEMBERS.get(parent) if parent and parent != "root" else None
    out.reverse()
    return out


def _last_api_run(session_id: str) -> str | None:
    """The root chat's latest API run (patch p04 ``runs`` table): a card stamped with it stays answerable through
    ``POST /v1/runs/<id>/approval`` after the turn ended (the sidecar maps run -> session there). None outside the gateway."""
    try:
        from gateway.platforms import vixi_events  # type: ignore[import-not-found]
        with vixi_events._LOCK:
            row = vixi_events._runs_db().execute("SELECT run_id FROM runs WHERE session=?", (session_id,)).fetchone()
        return str(row[0]) if row and row[0] else None
    except Exception:  # noqa: BLE001
        return None


def _card_run_id(m: Member) -> str:
    """The run a helper's card is stamped with on the root chat: the live turn's, else the chat's last API run (both
    resolve to the chat), else ``swarm:<run>``. Never the inherited approval key: after the root turn that is a session
    key (``agent:main:api_server:dm:<sid>``) no route resolves (root-cause bug 3)."""
    return _live_run(m.run.root_session) or _last_api_run(m.run.root_session) or f"swarm:{m.run.run_id}"


def _set_waiting(m: Member, waiting_on: dict[str, Any] | None) -> None:
    """``members.waiting_on`` (lane comms' ``set_waiting``; absent on an older store: nothing)."""
    mod = store()
    fn = getattr(mod, "set_waiting", None) if mod is not None else None
    if fn is None:
        try:
            fn = getattr(mod.default(), "set_waiting", None) if mod is not None and hasattr(mod, "default") else None
        except Exception:  # noqa: BLE001
            fn = None
    if callable(fn):
        try:
            fn(m.run.run_id, m.member_id, waiting_on)
        except Exception:  # noqa: BLE001
            log.debug("set_waiting failed", exc_info=True)


def _labelled(m: Any, raw: str) -> str:
    """A helper card's description: its label, then what it asked. A plugin ask's ``[[vixi-ask:<key>]]`` marker stays on
    the FIRST line (the clients and modes.parse_ask read only that line, so a marker inside a command is never taken),
    otherwise a helper's Auto card lost its key and showed the raw marker after the label."""
    from . import modes
    key, body = modes.parse_ask(raw)
    text = f"{_label(m)}: {body}".strip()
    return modes.ask_message(key, text) if key else text


def notify_root(m: Member, data: dict[str, Any]) -> None:
    """Upstream's approval notifier for a child's own key: the card shows in the root chat, labelled with the helper
    that asks and its path in the tree (a helper's helper's ask arrives already labelled and is passed up as it is).

    The person is told, never the main agent (root-cause bug 2): the card plus a ``swarm.notice`` on the root chat; the
    sidecar's ask book turns the journaled card into the account event ``swarm_ask`` (push) and the chat's
    ``waiting_for_approval`` state (badge, tab, desktop notice)."""
    rid = str(data.get("request_id") or "")
    asked = isinstance(data.get("swarm"), dict)
    if rid:
        with _LOCK:
            _APPROVALS.setdefault(rid, m.approval_key)   # the asker's key (the first notifier): the queue it waits on
            _bound(_APPROVALS)
    if asked:
        labelled = data
    else:
        path = _path(m)
        try:
            from . import approvals as _ap
            sens = _ap.sensitivity(str(data.get("tool_name") or ""), str(data.get("command") or ""),
                                   str(data.get("description") or ""), str(data.get("pattern_key") or ""))
        except Exception:  # noqa: BLE001
            sens = {}
        raw = str(data.get("description") or "")
        if rid:
            _ask_commands(m)[rid] = _ask_command(data, raw)
        from . import modes   # a protected write's live card says what it is (the ask book's headline) from the start
        labelled = {
            **data, **{k: v for k, v in sens.items() if k not in data},
            "what": (modes.card_what(data) if modes.protected_write(data) else None) or _clip(data.get("description") or data.get("command") or "", 300) or None,
            "description": _labelled(m, raw),
            # the description as the helper asked it: floors and Auto read this one, never the label (modes.unlabelled)
            "swarm": {"run_id": m.run.run_id, "member_id": m.member_id, "goal": _clip(_one_line(m.goal), 200),
                      "node": _clip(_one_line(m.node), 60) if m.node else m.node, "raw_description": _redact(raw),
                      "child_session_id": m.session_id, "path": path, "depth": max(1, len(path)) if path else m.depth,
                      "parent_id": m.parent_member if m.parent_member and m.parent_member != "root" else None}}
        # the headline every screen shows, before and after the answer (prod QA: the raw "delete in root path" replaced
        # "Delete /tmp/x" once the card settled): the structured approvalWhat the live card and GET asks have
        labelled["what"] = _card_what(labelled, labelled.get("what"))
        _set_waiting(m, {"kind": "approval", "detail": _clip(data.get("command") or data.get("description") or "", 200)})
    if m.root_key.startswith("swarm:"):   # this helper is itself a helper's: its parent's notifier shows the card
        try:
            from tools import approval as up
            parent = up._gateway_notify_cbs.get(m.root_key)
        except Exception:  # noqa: BLE001
            parent = None
        if parent is not None:
            parent(labelled)   # the card is emitted (and its settle observed) once, by the top helper's notifier
            return
    run_id = _card_run_id(m)
    try:
        from gateway.platforms.api_server import _approval_request_event
        event = _approval_request_event(run_id, labelled)
    except Exception:  # noqa: BLE001 - outside the gateway
        event = {"event": "approval.request", "run_id": run_id, **labelled,
                 "choices": ["once", "session", "deny"] if labelled.get("allow_session", True) else ["once", "deny"]}
    sw = labelled.get("swarm") if isinstance(labelled.get("swarm"), dict) else {}
    if rid:
        with _LOCK:
            _CARDS[rid] = (m.run.root_session, run_id)
            _ASKS[rid] = {"run_id": str(sw.get("run_id") or m.run.run_id), "member_id": str(sw.get("member_id") or m.member_id)}
            _bound(_CARDS)
            _bound(_ASKS)
        _observe(_APPROVALS.get(rid, m.approval_key), rid, _MEMBERS.get(str(sw.get("member_id") or "")) or m)
    emit(m.run.root_session, "approval.request", event)
    asker = _MEMBERS.get(str(sw.get("member_id") or ""))   # the helper that asks (for a nested ask: not m)
    who = _label(asker) if asker else f"Helper “{goal_title(sw.get('goal') or m.goal)}”" + (
        f" on {_clip(_one_line(sw.get('node')), 60)}" if sw.get("node") else "")
    # A notice for the person only (swarm.notice keeps it on the run card); never a mailbox row to the main agent.
    emit(m.run.root_session, "swarm.notice", {"run_id": m.run.run_id, "level": "warn",
                                              "text": f"{who} is waiting for your approval."})


def _redact(text: str) -> str:
    """Upstream's egress redaction of an approval's command / description (#48456), for the copies we add."""
    try:
        from gateway.run import _redact_approval_command  # type: ignore[import-not-found]
        return str(_redact_approval_command(text))
    except Exception:  # noqa: BLE001 - outside the gateway
        return text


def _swarm_ref(rid: str) -> dict[str, Any]:
    return dict(_ASKS.get(rid) or {})


def _observe(key: str, rid: str, m: "Member | None" = None) -> None:
    """When the helper stops waiting, however that happened, every device's card says so: ``approval.responded`` for an
    answer that did not come through :func:`resolve_approval` (which journals its own), ``approval.expired`` for a
    timeout, an interrupt or the helper's end. The asker's ``waiting_on`` clears."""
    def settled(reason: str) -> None:
        if m is not None:
            _set_waiting(m, None)
        with _LOCK:
            if rid in _RESPONDED:
                _RESPONDED.discard(rid)
                return
        if reason != "resolved":
            _note_answer(m, rid, None, None, reason=str(reason or "no answer"))
        card = _CARDS.get(rid)
        if not card:
            return
        ref = _swarm_ref(rid)
        if reason == "resolved":
            choice = _CHOICES.pop(rid, None)
            if choice in ("once", "session", "always", "deny"):
                _note_answer(m, rid, choice, None)
                emit(card[0], "approval.responded", {"request_id": rid, "choice": "session" if choice == "always" else choice,
                                                     "run_id": card[1], **({"swarm": ref} if ref else {})})
            return
        emit(card[0], "approval.expired", {"request_id": rid, "run_id": card[1], "reason": str(reason or ""),
                                           **({"swarm": ref} if ref else {})})
    try:
        from tools import approval as up
        up.observe_gateway_settle(key, rid, settled)
    except Exception as _exc:  # noqa: BLE001 - an upstream without settle observers: the card stays until a tap says it is gone
        log.debug("delegation: suppressed error: %s", _exc)


def _record_choices() -> None:
    """Wrap upstream's ``resolve_gateway_approval`` once so an answer to a helper's queue that does not come through
    :func:`resolve_approval` (any other surface) still journals what was chosen (``_observe`` reads it)."""
    try:
        from tools import approval as up
    except Exception:  # noqa: BLE001
        return
    orig = getattr(up, "resolve_gateway_approval", None)
    if orig is None or getattr(orig, "_vixi_choices", False):
        return

    def resolve_gateway_approval(session_key: str, choice: str, *a: Any, **kw: Any) -> int:
        if str(session_key).startswith("swarm:"):
            rid = kw.get("request_id")
            try:
                with up._lock:
                    queue = list(up._gateway_queues.get(session_key, []))
                ids = [rid] if rid else ([e.data.get("request_id") for e in queue] if kw.get("resolve_all") or (a and a[0])
                                         else [queue[0].data.get("request_id")] if queue else [])
                with _LOCK:
                    for i in ids:
                        if i:
                            _CHOICES[str(i)] = str(choice)
                    _bound(_CHOICES)
            except Exception as _exc:  # noqa: BLE001
                log.debug("delegation: suppressed error: %s", _exc)
        return orig(session_key, choice, *a, **kw)

    resolve_gateway_approval._vixi_choices = True  # type: ignore[attr-defined]
    up.resolve_gateway_approval = resolve_gateway_approval


def _deny_notifier(reason: str) -> Callable[[dict[str, Any]], None]:
    def notify(_data: dict[str, Any]) -> None:
        raise RuntimeError(reason)   # upstream: notify_failed -> the ask is denied (fail closed)
    return notify


def _bind_approvals(m: Member) -> None:
    """Give the child its own approval key whose notifier is :func:`notify_root` (upstream then waits on it as for any
    gateway approval: silence is a deny after approvals.timeout). If that cannot be set up, the child gets a key whose
    asks are denied: never the root turn's key (its asks would show as the root's own card, or come back to the child
    model as a pending result)."""
    try:
        from tools import approval as up
        from tools import approval_context as actx
    except Exception:  # noqa: BLE001 - outside the gateway
        return
    _record_choices()
    m.root_key = actx.get_current_session_key(default="") or ""
    try:
        m.approval_key = f"swarm:{m.member_id}"
        up.register_gateway_notify(m.approval_key, lambda data, _m=m: notify_root(_m, data))
    except Exception:  # noqa: BLE001
        log.error("swarm: approvals for helper %s could not be routed; its asks are denied", m.member_id, exc_info=True)
        m.approval_key = f"swarm-denied:{m.member_id}"
        try:
            up.register_gateway_notify(m.approval_key, _deny_notifier("approval routing unavailable"))
        except Exception as _exc:  # noqa: BLE001
            log.debug("delegation: suppressed error: %s", _exc)
    m.tokens.append((actx._approval_session_key, actx.set_current_session_key(m.approval_key)))


def approval_callback(member: "Member | None" = None):
    """Replacement for upstream's subagent auto-deny: ask the root chat and wait (timeout -> deny). ``member``: a helper
    whose loop runs on another computer (remote_child asks for it from its own thread)."""
    m = member or _CURRENT.get()
    if m is None or not m.approval_key:
        return None

    seen = threading.local()   # the person's words on the last decline, read back by ask.feedback() on the same thread

    def ask(command: str, description: str, **kw: Any) -> str:
        seen.reason = ""
        seen.answer = None
        if not m.approval_key.startswith("swarm:"):
            return "deny"
        try:
            from tools import approval as up
            data = {"command": command, "description": description, "pattern_key": kw.get("pattern_key") or "",
                    "pattern_keys": list(kw.get("pattern_keys") or [kw.get("pattern_key") or ""]),
                    "allow_permanent": False, "allow_session": kw.get("allow_session") is not False}  # once/deny only when upstream says
            with _LOCK:
                _ANSWERS.pop(m.approval_key, None)
            d = up._await_gateway_decision(m.approval_key, lambda dd: notify_root(m, dd), data)
            choice = d.get("choice") if isinstance(d, dict) and d.get("resolved") else None
            if isinstance(d, dict) and isinstance(d.get("reason"), str):
                seen.reason = d["reason"][:2000]
            with _LOCK:
                seen.answer = _ANSWERS.pop(m.approval_key, None) if choice == "session" else None
            return choice if choice in ("once", "session", "always") else "deny"
        except Exception:  # noqa: BLE001 - fail closed
            return "deny"
    ask.feedback = lambda: getattr(seen, "reason", "") or ""  # type: ignore[attr-defined]
    ask.answer = lambda: getattr(seen, "answer", None)  # type: ignore[attr-defined]
    return ask


def knows_approval(request_id: str) -> bool:
    """This gateway process raised (and still tracks) that helper ask. False after a restart: nobody waits on it."""
    return bool(_APPROVALS.get(str(request_id)))


def _queue_entry(key: str, rid: str) -> dict[str, Any] | None:
    """Upstream's own data for one pending ask (its gateway queue), unlabelled; None when it no longer waits."""
    from tools import approval as up
    for d in up.list_gateway_approvals(key) or []:
        if isinstance(d, dict) and str(d.get("request_id") or "") == rid:
            return dict(d)
    return None


def unattended_refusal(request_id: str, via: str | None) -> str | None:
    """Why this gateway must not let the answer timer (``via: "timer"``) or Auto (``via: "auto"``) allow a helper's ask,
    or None (review-instance #0). Decided on data this process holds, never on the events journal (the model's terminal
    can write that file): upstream's own queue entry for the request id, the helper's label (money words in its goal),
    the root chat, and that chat's mode / Auto allow-list from the sidecar.

    ``timer``: a floor (``modes.timer_floor``: money, org, guardian, password, delete) or an automation chat
    (``unattended``). ``auto``: ``"auto"`` unless the root chat is on Auto and Auto runs this card
    (``modes.card_auto_runs``). An entry that cannot be read is refused (``"unknown"``); an ask this process does not
    wait on is not refused here (:func:`resolve_approval` resolves nothing for it)."""
    if via not in ("timer", "auto"):
        return None
    rid = str(request_id)
    key = _APPROVALS.get(rid)
    if not key:
        return None
    try:
        entry = _queue_entry(key, rid)
    except Exception:  # noqa: BLE001 - never decide for the person on data we could not read
        return "unknown"
    if entry is None:
        return None
    card = _CARDS.get(rid)
    root = str(card[0]) if card else ""
    asker = _MEMBERS.get(str((_ASKS.get(rid) or {}).get("member_id") or ""))
    raw = str(entry.get("description") or "")
    judged = {**entry, "description": _labelled(asker, raw) if asker else raw, "swarm": {"raw_description": raw}}
    return _judge(judged, root, via)


def _judge(card: dict[str, Any], root: str, via: str, *, smart: bool = False) -> str | None:
    """The gateway's verdict on a timer / Auto allow of ``card`` (upstream's own queue entry) in chat ``root``: None, or
    why it must wait for the person. ``smart``: an Auto-labelled allow may also be a switch to Smart settling the card
    (``PermissionSync.release``), which Smart would have run (``modes.card_smart_runs``)."""
    from . import modes
    if modes.protected_write(card):
        return "instructions"   # upstream's always-ask guard: only the person answers, whatever the via or mode
    if via == "timer":
        if not root or root.startswith(modes.UNATTENDED_PREFIX):
            return "unattended"
        return modes.timer_floor(card)
    try:
        from . import approvals as _ap
        st = _ap._state(root) if root else None
        mode = _ap._effective(st)
    except Exception:  # noqa: BLE001
        st, mode = None, None
    if smart and mode == "smart" and modes.card_smart_runs(card):
        return None
    allow = (st or {}).get("autoAllow")
    if mode != "auto" or not isinstance(allow, list) or not modes.card_auto_runs(card, [str(x) for x in allow]):
        return "auto"
    return None


def root_refusal(session_id: str, entry: dict[str, Any] | None, via: str | None) -> str | None:
    """Why the gateway must not let the answer timer / Auto allow a ROOT chat's own card (``POST /v1/runs/<id>/approval``
    with ``X-Vixi-Via``; patch p04 ``vixi_events.approval_refusal``), or None (review-instance-fixes #0: the helper rule,
    for the main chat). ``entry``: upstream's own pending entry for that request id (never the events journal, which the
    model's terminal can write); None = it could not be read (refused ``"unknown"``)."""
    if via not in ("timer", "auto"):
        return None
    if not isinstance(entry, dict):
        return "unknown"
    return _judge(dict(entry), str(session_id or ""), via, smart=True)


def resolve_approval(request_id: str, choice: str, reason: str | None = None, *, via: str | None = None,
                     after_s: int | None = None, answer: dict[str, Any] | None = None) -> int:
    """Answer a helper's ask by request id (lane A1's control channel, ``POST /hermes-cloud/swarm/runs/<id>/approvals``,
    which the sidecar also uses for a chat card's ``POST /v1/runs/<id>/approval``). The answer is journaled on the root
    chat as ``approval.responded`` (``via``: ``timer`` / ``auto`` when nobody tapped), so every device's card shows it.
    An allow ``via`` timer / Auto that :func:`unattended_refusal` refuses resolves nothing (the card keeps waiting)."""
    rid = str(request_id)
    key = _APPROVALS.get(rid)
    if not key or choice not in ("once", "session", "deny"):
        return 0
    if choice != "deny":
        why = unattended_refusal(rid, via)
        if why:
            log.warning("swarm: refused a %s answer to helper ask %s (%s)", via, rid[:12], why)
            return 0
    with _LOCK:
        _RESPONDED.add(rid)   # this path journals the answer itself; the settle observer must not repeat it
        _bound_set(_RESPONDED)
        if answer and answer.get("requestId") == rid:
            _ANSWERS[key] = answer   # the person's signed answer: read back by ask.answer() (project_approvals.remember)
            _bound(_ANSWERS)
        else:
            _ANSWERS.pop(key, None)
    try:
        from tools import approval as up
        n = int(up.resolve_gateway_approval(key, choice, reason=reason, request_id=rid) or 0)
    except Exception:  # noqa: BLE001
        n = 0
    if not n:
        with _LOCK:
            _RESPONDED.discard(rid)
            _ANSWERS.pop(key, None)
        return 0
    _note_answer(_MEMBERS.get(str((_ASKS.get(rid) or {}).get("member_id") or "")), rid, choice, via)
    card = _CARDS.get(rid)
    if card:
        extra: dict[str, Any] = {"via": via} if via in ("timer", "auto") else {}
        if via == "timer" and isinstance(after_s, int) and not isinstance(after_s, bool):
            extra["after_s"] = after_s
        ref = _swarm_ref(rid)
        emit(card[0], "approval.responded", {"request_id": rid, "choice": choice, "run_id": card[1], **extra,
                                             **({"swarm": ref} if ref else {})})
    return n


# ---------------------------------------------------------------- who answered a helper's card, in plain words
# Prod QA (6d83105): after the person denied a helper's command, Vixi told them it "can't tell whether you declined it":
# the main chat never sees the card. Each answer is said plainly where the models read it: the helper's own tool result
# (upstream says "approved by the user" for a timer or Auto allow too) and the helper's result its parent gets.
_DECIDERS = {"timer": "the answer-for-me timer", "auto": "Auto mode"}
APPROVED_BY_USER = "was approved by the user"
DENIED_BY_USER = "denied by user"


def _ask_commands(m: Member) -> dict[str, str]:
    with _LOCK:
        d = m.__dict__.setdefault("_vixi_ask_cmds", {})
        _bound(d)
    return d


def _ask_command(data: dict[str, Any], raw: str) -> str:
    try:
        from . import modes
        cmd = modes.real_command({**data, "description": raw})
    except Exception:  # noqa: BLE001
        cmd = ""
    return _clip(_one_line(cmd or data.get("command") or raw), 160)


def answer_text(command: str, choice: str | None, via: str | None, reason: str | None = None) -> str:
    """One sentence: who answered the card for ``command`` and what happened."""
    what = f"`{command}`" if command else "the action"
    if choice is None:
        if reason in (None, "", "timeout", "no answer"):
            return f"Nobody answered the request to run {what} in time, so it did not run."
        return f"The request to run {what} ended without an answer ({reason}), so it did not run."
    who = _DECIDERS.get(via or "")
    if choice == "deny":
        return (f"{who[0].upper() + who[1:]} denied {what}, so it did not run." if who
                else f"The person denied {what} on their screen, so it did not run.")
    if who == _DECIDERS["timer"]:
        return f"The answer-for-me timer allowed {what}: the person did not answer in time."
    if who:
        return f"Auto mode allowed {what} without asking the person."
    return f"The person allowed {what}" + (" for this chat." if choice in ("session", "always") else " once.")


def _note_answer(m: Member | None, rid: str, choice: str | None, via: str | None, *, reason: str | None = None) -> None:
    if not isinstance(m, Member):
        return
    cmd = _ask_commands(m).pop(rid, "")
    with _LOCK:
        answers = m.__dict__.setdefault("_vixi_answers", [])
        answers.append({"request_id": rid, "choice": choice, "via": via if via in _DECIDERS else None,
                        "text": answer_text(cmd, choice, via, reason), "told": False})
        del answers[:-20]


def answered_result(session_id: Any, result: str) -> str | None:
    """A helper's tool result after its card was answered, saying who decided when upstream's words are wrong ("approved
    by the user" for the timer or Auto); None = leave it."""
    m = member_for(session_id)
    allowed, denied = APPROVED_BY_USER in result, DENIED_BY_USER in result
    if m is None or not (allowed or denied):
        return None
    with _LOCK:
        a = next((x for x in m.__dict__.get("_vixi_answers") or []
                  if not x["told"] and x["choice"] is not None and (x["choice"] == "deny") == denied), None)
        if a is None:
            return None
        a["told"] = True
    who = _DECIDERS.get(a["via"] or "")
    if not who:
        return None   # the person answered: upstream's words are right
    if denied:
        return result.replace(DENIED_BY_USER, f"denied automatically by {who} (not by the person)", 1)
    tail = "the person did not answer in time" if a["via"] == "timer" else "the person was not asked"
    return result.replace(APPROVED_BY_USER, f"was allowed automatically by {who} ({tail})", 1)


def _card_what(card: dict[str, Any], plain: Any) -> Any:
    """A helper card's headline as the live card shapes it (modes.card_what = protocol approvalWhat: {id, target?}),
    else ``plain`` (its text, as before)."""
    try:
        from . import modes
        return modes.card_what(card) or plain
    except Exception:  # noqa: BLE001
        return plain


def pending_approvals(root_session_id: str) -> list[dict[str, Any]]:
    """The children's open asks under one root chat (replay-safe copies), for the run card / A1's GET runs/<id>: who
    asks and where it sits in the tree (§14.1), the chat run the card is stamped with, and what the card shows."""
    out: list[dict[str, Any]] = []
    try:
        from tools import approval as up
        for m in list(_MEMBERS.values()):
            if m.run.root_session == root_session_id and m.approval_key and not m.finished:
                for d in up.list_gateway_approvals(m.approval_key):
                    path = _path(m)
                    rid = str(d.get("request_id") or "")
                    card = _CARDS.get(rid)
                    from . import modes
                    try:
                        from . import approvals as _ap
                        sens = _ap.sensitivity(str(d.get("tool_name") or ""), str(d.get("command") or ""),
                                               str(d.get("description") or ""), str(d.get("pattern_key") or ""))
                    except Exception:  # noqa: BLE001
                        sens = {}
                    out.append({**d, "member_id": m.member_id, "goal": _clip(m.goal, 200), "node": m.node,
                                "swarm_run_id": m.run.run_id, "child_session_id": m.session_id,
                                "path": path, "depth": max(1, len(path)) if path else m.depth,
                                "parent_id": m.parent_member if m.parent_member and m.parent_member != "root" else None,
                                "chat_run_id": card[1] if card else None,
                                "generation": d.get("execution_generation") if isinstance(d.get("execution_generation"), int) else None,
                                "sensitive": bool(d.get("sensitive", sens.get("sensitive", False))),
                                "what": _card_what(d, _clip(d.get("description") or d.get("command") or "", 300) or None)})
    except Exception as _exc:  # noqa: BLE001
        log.debug("delegation: suppressed error: %s", _exc)
    return out


def auto_allowed(session_id: Any, tool_name: str, need: dict[str, Any]) -> None:
    """approvals.py: an Auto chat ran a helper's risky call without a card (the same Auto rules as the root's own calls).
    The person sees what ran: a ``swarm.notice`` on the root chat (never a mailbox row for the main agent)."""
    try:
        m = _BY_SESSION.get(str(session_id or ""))
        if m is None or not need:
            return
        what = "; ".join(_clip(v, 120).rstrip(".") for v in need.values() if v) or tool_name
        emit(m.run.root_session, "swarm.notice", {"run_id": m.run.run_id, "level": "info",
                                                  "text": f"{_label(m)}: Auto allowed {what}."})
    except Exception as _exc:  # noqa: BLE001 - observation only
        log.debug("delegation: suppressed error: %s", _exc)


# ---------------------------------------------------------------- plugin load
def install() -> bool:
    try:
        from tools import vixi_swarm
    except Exception:  # noqa: BLE001 - an image without p08: nothing to plug into
        return False
    import sys
    vixi_swarm.install(sys.modules[__name__])
    return True


def register(ctx: Any) -> None:
    """Plugin load: plug into p08, bind devices + gate spend before approvals.py sees a call, label nodes_list."""
    try:
        install()
    except Exception as _exc:  # noqa: BLE001
        log.debug("delegation: suppressed error: %s", _exc)
    for hook, fn in (("pre_tool_call", pre_tool_call), ("transform_tool_result", transform_tool_result)):
        try:
            ctx.register_hook(hook, fn)
        except Exception as _exc:  # noqa: BLE001
            log.debug("delegation: suppressed error: %s", _exc)
