"""A message the user writes while Vixi works stops the plan at the next step boundary (patch p58, ``agent/vixi_steer.py``).

Upstream delivers a mid-turn steer after the CURRENT TOOL BATCH. A batch can hold many planned calls (browser clicks, a
checkout, sends), so the user's words ("did you finalize the purchase?!") reached the model only after the whole batch had
run, and the model then went on with its plan. Owner rule (2026-11-22): any message sent while a turn runs stops side
effects. This module is the one decision the tool executor asks before it starts each planned call:

* ``hold_for_steer(agent)``: True while a steer is buffered and not yet delivered. The call in flight finishes; every
  planned call after it is NOT started and gets a short factual result (``HOLD_RESULT``). The steer is then delivered
  right after those results (upstream ``apply_pending_steer_to_tool_results``: its own user row after the newest tool
  result, ``display_kind: steer``) and the next model response answers it first (the marker says so, p58).
* Nothing is dropped or rewritten: the held calls stay in the transcript as the model's own tool calls with a result that
  says they did not run, so the model can run them again if the steer does not conflict.
"""
from __future__ import annotations

import logging

log = logging.getLogger(__name__)

HOLD_RESULT = ("[Tool call not started: the user sent you a message while you were working. It follows these results. "
               "Answer it first; run this call again only if their message does not conflict with it.]")


def steer_pending(agent) -> bool:
    """True when the agent holds a steer it has not delivered yet (any ticketed or plain part)."""
    try:
        from agent.interrupt_control import _steer_parts
        return bool(_steer_parts(agent))
    except Exception:  # noqa: BLE001 - an agent stand-in without the steer buffer: nothing to hold
        try:
            return bool(getattr(agent, "_pending_steer", None))
        except Exception:  # noqa: BLE001
            return False


HALT_RESULT = ("[Tool call not started: the user pressed Send now, so this turn is being ended. Nothing after the step that "
               "was already running was executed.]")


def halt(agent, on: bool = True) -> None:
    """Send now's first act (``vixi_interrupt``): no planned call starts from now until the hard interrupt is in place.
    The route first asks a running command to hand itself to the background (up to a few seconds); without this flag the
    agent could start its NEXT planned call (a click, a payment) in that window. Cleared by the route once the interrupt
    flag itself is set (upstream's own skip of the remaining calls takes over)."""
    try:
        agent._vixi_halt_calls = bool(on)
    except Exception:  # noqa: BLE001
        pass


def hold_result(agent) -> str | None:
    """The result text for a planned call that must NOT start now (``HALT_RESULT`` or ``HOLD_RESULT``), else None."""
    if agent is None or getattr(agent, "_persist_disabled", False):
        return None
    if getattr(agent, "_vixi_halt_calls", False):
        return HALT_RESULT
    return HOLD_RESULT if steer_pending(agent) else None


def hold_for_steer(agent) -> bool:
    """Whether the next planned tool call must not start because the user's steer is waiting to be read. A hard
    interrupt is handled by upstream before this (it clears the steer buffer and skips the calls itself)."""
    if agent is None or getattr(agent, "_persist_disabled", False):
        return False
    return steer_pending(agent)


#: How long a steer's yield request stays pending when no running step takes it (a model call, a click): then it is withdrawn
#: so a later command never yields by surprise.
STEER_YIELD_S = 3.0


def yield_for_steer(agent) -> None:
    """A steer arrived (``AIAgent.steer``, p58): a foreground ``terminal`` command or the plugin's ``node_run`` hands its live
    process to the background list and returns at once, so the message is read within ~2 s instead of after a command that can
    run for minutes (owner incident 2026-11-23: a 5-minute scraping heredoc parked every message behind it). The command keeps
    running and is visible (and stoppable) in the background list; nothing planned after it starts (``hold_for_steer``)."""
    if agent is None:
        return
    try:
        import threading
        import time
        from tools.interrupt import consume_yield, request_yield
        tracker = getattr(agent, "_tool_worker_threads", None)
        lock = getattr(agent, "_tool_worker_threads_lock", None)
        if tracker is None or lock is None:
            return
        with lock:
            tids = list(tracker)
        if not tids:
            return
        for tid in tids:
            request_yield(tid)

        def withdraw() -> None:
            time.sleep(STEER_YIELD_S)
            for t in tids:
                consume_yield(t)
        threading.Thread(target=withdraw, name="vixi-steer-yield", daemon=True).start()
    except Exception:  # noqa: BLE001 - the steer itself is already buffered; a failed yield only means it waits
        log.debug("steer yield failed", exc_info=True)


def deliver(agent, text: str) -> bool:
    """A message typed while the run works (the API steer route, p61), the way upstream's ``AIAgent.redirect`` documents it
    (agent/interrupt_control.py): while the agent waits on a MODEL CALL only that request is cancelled (its unfinished output
    is dropped, what streamed stays as an assistant row, the message follows as a user row, the same turn re-asks);
    while tools run it degrades to ``steer()`` (the message follows the batch; a running terminal command is handed to the
    background list, never killed: ``yield_for_steer``). The run never ends and nothing is stopped. When the model request is
    not active at that instant (between a tool batch and the next call) ``redirect`` declines and the plain steer buffer
    delivers it before the next call."""
    redirect = getattr(agent, "redirect", None)
    if callable(redirect):
        try:
            if redirect(text):
                return True
        except Exception:  # noqa: BLE001 - fall back to the buffered steer
            log.debug("redirect failed, using steer", exc_info=True)
    return bool(agent.steer(text))


#: run_id -> the agent a steer for that run was handed to (the authority forgets the adopted agent before the terminal event).
_STEERED: dict = {}


def note_steered(run_id: str, agent) -> None:
    try:
        if len(_STEERED) > 64:
            _STEERED.clear()
        _STEERED[run_id] = agent
    except Exception:  # noqa: BLE001
        pass


def late_steer(adapter, session_id: str, result: dict, run_id: str = "") -> None:
    """Called once per turn right before its terminal event (p61): a steer the agent accepted after the turn finalizer's own
    drain (``result["pending_steer"]``) is added to it, so the client sends it as the next message instead of it sitting in
    the cached agent's buffer unread. Never raises."""
    try:
        agent = _STEERED.pop(run_id, None) if run_id else None
        if agent is None:
            authority = getattr(getattr(adapter, "gateway_runner", None), "session_authority", None)
            if authority is not None:
                agent = (getattr(authority, "adopted", {}) or {}).get(session_id, (None, None))[1]
        if agent is None:
            return
        drain = getattr(agent, "_drain_leftover_steer", None) or getattr(agent, "_drain_pending_steer", None)
        late = drain() if drain else None
        if run_id:
            agent._vixi_steer_closed = run_id   # the route now refuses further steers for this run (p61): no unread buffer
        if late and str(late).strip():
            have = str(result.get("pending_steer") or "").strip()
            result["pending_steer"] = (have + "\n" + str(late).strip()) if have else str(late).strip()
            log.info("late steer handed back as pending_steer (%d chars)", len(str(late)))
    except Exception:  # noqa: BLE001
        log.debug("late steer check failed", exc_info=True)
