"""What the plugin does when the user interrupts a turn (owner rule 2026-11-22, docs/BACKGROUND.md "Send now, Stop").

A message the user sends while a turn runs (Send now, Stop, a steer) must stop side effects. The gateway ends the turn at
the next step boundary (images/hermes-user/patches p58 + vixi_interrupt.py); this module is the plugin's part, all of it
stdlib and overlay-shippable:

* **Guard (``pre_tool_call``).** Defence in depth: once the user interrupted the turn (upstream's per-thread interrupt bit,
  ``tools.interrupt.is_interrupted``), NO tool call starts, whatever path led to it (a worker thread that raced the flag, a
  script, a plugin tool). The model gets one factual line, never a claim that anything runs on.
* **Turn events (``subscribe``).** One place for "this turn was stopped / ended" that other plugin modules use. The
  payments module (lane ``pay-safety``) cancels the turn's open payment request here instead of hooking upstream itself::

      from . import interrupts
      interrupts.subscribe(lambda ev: ev.stopped and ev.session_id and cancel_open_payments(ev.session_id))

  A callback gets a ``TurnEvent`` and must be quick and never raise (errors are logged and swallowed):

  - ``kind="stop_requested"``: Send now (reason ``send_now``) or another stop pressed; the turn is still winding down. It
    comes from upstream's ``agent_loop_stopped`` hook (fired by ``vixi_interrupt``).
  - ``kind="turn_ended"``: upstream's ``on_session_end`` hook, fired once at the end of EVERY turn; ``reason`` is
    ``"interrupted"``, ``"failed"`` or ``"completed"`` (``stopped`` is True for the first two). A turn that ended
    ``interrupted`` is the one whose side-effect resources (open payment, pending approval) must be closed.
* **Note for the next turn (``pre_llm_call``).** The history keeps the interrupted turn exactly as it ran (real calls and
  results; planned calls that did not start carry a result that says so). When the next turn follows one the user cut off,
  ONE short factual line rides its user message (ephemeral, never stored): what happened, and that the new message comes first.
"""
from __future__ import annotations

import logging
import threading
from dataclasses import dataclass
from typing import Any, Callable

log = logging.getLogger("hermes_cloud.interrupts")

#: Result of a tool call refused because the turn was interrupted.
BLOCKED = ("Not run: the user interrupted this turn, so no further step was started. Nothing after the step that was already "
           "running has executed. Answer the user's new message.")
#: Starts of the results a planned-but-not-started call carries after an interruption (upstream's wording, then Vixi's).
_CUT_PREFIXES = ("[Tool execution cancelled", "[Tool execution skipped", "[Tool call not started: the user pressed Send now")
NOTE = ("[Note: previous turn interrupted. Recorded steps ran; skipped/not-started calls did not. "
        "Answer the new message below first; resume earlier work only if it still fits.]")


@dataclass(frozen=True)
class TurnEvent:
    kind: str            # "stop_requested" | "turn_ended"
    session_id: str
    reason: str          # stop_requested: "send_now" ...; turn_ended: "interrupted" | "failed" | "completed"
    stopped: bool        # the user (or the system) stopped it: reason interrupted / failed, or a stop request
    turn_id: str = ""
    run_id: str = ""


_lock = threading.Lock()
_subscribers: list[Callable[[TurnEvent], Any]] = []


def subscribe(callback: Callable[[TurnEvent], Any]) -> Callable[[], None]:
    """Call ``callback(TurnEvent)`` for every stop request and every turn end in this gateway. Returns an unsubscribe fn."""
    with _lock:
        if callback not in _subscribers:
            _subscribers.append(callback)

    def unsubscribe() -> None:
        with _lock:
            if callback in _subscribers:
                _subscribers.remove(callback)
    return unsubscribe


def _emit(ev: TurnEvent) -> None:
    with _lock:
        subs = list(_subscribers)
    for cb in subs:
        try:
            cb(ev)
        except Exception:  # noqa: BLE001 - one subscriber never breaks the turn's end or the others
            log.warning("turn event subscriber %s failed", getattr(cb, "__name__", cb), exc_info=True)


def on_turn_end(session_id: Any = None, turn_id: Any = None, completed: Any = None, failed: Any = None,
                interrupted: Any = None, **_: Any) -> None:
    """Hook ``on_session_end`` (upstream: once per ended turn, not for detached forks)."""
    reason = "interrupted" if interrupted else "failed" if failed else "completed"
    _emit(TurnEvent("turn_ended", str(session_id or ""), reason, reason != "completed", str(turn_id or "")))


def on_agent_loop_stopped(session_key: Any = None, session_id: Any = None, run_id: Any = None, reason: Any = None, **_: Any) -> None:
    """Hook ``agent_loop_stopped`` (fired by ``vixi_interrupt`` for Send now; ``reason="send_now"``)."""
    sid = str(session_id or session_key or "")
    _emit(TurnEvent("stop_requested", sid, str(reason or "stop"), True, run_id=str(run_id or "")))


def _interrupted() -> bool:
    try:
        from tools.interrupt import is_interrupted
        return bool(is_interrupted())
    except Exception:  # noqa: BLE001 - upstream not loaded (tests, other hosts): nothing is interrupted
        return False


def pre_tool_call(tool_name: str = "", args: Any = None, **_: Any):
    """Hook ``pre_tool_call``: refuse every call once the user interrupted this turn."""
    try:
        if _interrupted():
            return {"action": "block", "message": BLOCKED}
    except Exception:  # noqa: BLE001 - never break a tool call over this
        pass
    return None


def _text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(str(p.get("text", "")) if isinstance(p, dict) else str(p) for p in content)
    return ""


def cut_off(history: Any) -> bool:
    """True when the turn before the newest user message was cut off by the user: one of its tool results is a call that did
    not start (upstream's "[Tool execution cancelled / skipped ...]" or Vixi's Send-now "not started"). A steer's own hold
    (the call waited for the user's message and the model went on) is not an interruption."""
    if not isinstance(history, list) or len(history) < 2:
        return False
    i = len(history) - 1
    while i >= 0 and not (isinstance(history[i], dict) and history[i].get("role") == "user"):
        i -= 1                                    # the newest user message is this turn's own
    i -= 1
    while i >= 0:
        m = history[i]
        if not isinstance(m, dict):
            i -= 1
            continue
        if m.get("role") == "user" and m.get("display_kind") != "steer":
            return False                          # the previous turn's own user message: nothing cut off in between
        if m.get("role") == "tool" and _text(m.get("content")).lstrip().startswith(_CUT_PREFIXES):
            return True
        i -= 1
    return False


def pre_llm_call(session_id: Any = None, conversation_history: Any = None, is_first_turn: Any = None, **_: Any) -> dict[str, Any] | None:
    """Hook ``pre_llm_call`` (folded into the plugin's one ``_pre_llm_call``): the one-line note after a cut-off turn."""
    try:
        if cut_off(conversation_history):
            return {"context": NOTE}
    except Exception:  # noqa: BLE001
        pass
    return None


def register(ctx: Any) -> None:
    """Hooks: the guard, the two turn-event hooks. (``pre_llm_call`` goes through the plugin's single ``_pre_llm_call``.)"""
    for hook, fn in (("pre_tool_call", pre_tool_call), ("on_session_end", on_turn_end), ("agent_loop_stopped", on_agent_loop_stopped)):
        try:
            ctx.register_hook(hook, fn)
        except Exception:  # noqa: BLE001 - an upstream without the hook: the gateway's own interrupt still ends the turn
            log.debug("interrupts: hook %s not registered", hook, exc_info=True)
