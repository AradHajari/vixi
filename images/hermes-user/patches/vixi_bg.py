"""Background processes in Vixi chats: completion / watch notices, auto-background, wait-for-pattern (patch p15).

Installed at tools/vixi_bg.py. Upstream binds every API-server turn (all of Vixi's chats) with ``async_delivery=False``,
so ``terminal(background=true, notify=...)`` drops the notify flags and tells the model to poll, and a foreground command
that outlives its timeout is killed (exit 124). This module is the seam that gives those chats the Claude Code model:

- ``claim(session)``: a background process started from a Vixi chat keeps ``notify_on_complete`` / ``watch_patterns``;
  its completion, watch-match and heartbeat events are diverted from the gateway's drain (``take``) to the hermes-cloud
  plugin (``hermes_plugin/background.py``), which delivers them to the chat that started it: appended to the next tool
  result while that chat's turn is still running, else as a new hidden turn (``BANNER``) through the sidecar.
- ``background_on_timeout()``: a foreground command still running at its timeout is handed to the process registry
  (upstream's yield-to-background path) instead of being killed; the tool returns its id at once.
- ``wait(registry, sid, args)``: ``process_manage wait`` with ``pattern`` blocks until a line containing it appears (or
  the process exits, or the timeout); ``watch(...)`` arms a watch pattern on a running process.

The work lives in the plugin, which calls :func:`install` at load. Without it (CLI, cron, a gateway without the plugin)
or when a hook raises, every function returns the value that leaves upstream exactly as it was.
"""
from __future__ import annotations

import logging
import re
import time
from typing import Any, Optional

log = logging.getLogger("tools.vixi_bg")
_IMPL: Any = None

#: Opens every notice turn the sidecar starts; the clients hide such user rows (packages/client activity.ts
#: INTERNAL_PROMPT) and p15 stores them as ``internal_notification`` rows (not the user's own words).
BANNER = "[VIXI BACKGROUND]"
#: The other automatic turns stored the same way: a root chat's wake-up (hermes_plugin/swarm_wake.py PREFIX).
OTHER_BANNERS = ("[VIXI WAKE]",)
#: Event types the plugin delivers (upstream's completion_queue vocabulary).
EVENT_TYPES = frozenset({"completion", "watch_match", "watch_disabled", "heartbeat"})
#: Longest ``process_manage wait`` with a pattern (same clamp as upstream's wait: TERMINAL_TIMEOUT, default 180 s).
PATTERN_POLL_S = 0.25

TIMEOUT_NOTE = (
    "This command was still running at its {timeout}s time limit, so it was moved to the background instead of being "
    "stopped. It keeps running as {sid}; you will get a message with its exit code and last output when it ends, even "
    "after this turn. Do NOT run it again. Carry on with other work, or end your turn with a one-line status; use "
    "process_manage wait (optionally with pattern) only if you cannot continue without its result.")
YIELD_NOTE = (
    "The user sent a message while this command was running, so it was moved to the background WITHOUT being killed "
    "and is still running as {sid}. You will get a message when it exits. Read the user's message and respond to it "
    "now; process_manage poll/log/wait reads its output.")


def install(impl: Any) -> None:
    global _IMPL
    _IMPL = impl


def _call(name: str, *args: Any, default: Any = None, **kwargs: Any) -> Any:
    fn = getattr(_IMPL, name, None) if _IMPL is not None else None
    if fn is None:
        return default
    try:
        return fn(*args, **kwargs)
    except Exception:  # noqa: BLE001 - the seam must never break upstream's terminal
        log.warning("vixi_bg.%s failed", name, exc_info=True)
        return default


def chat_id() -> str:
    """The Vixi chat the current tool call runs in ('' outside an API-server root turn)."""
    try:
        from gateway.session_context import get_session_env
        if get_session_env("HERMES_SESSION_PLATFORM", "") != "api_server":
            return ""
        from agent.delegation_context import is_delegated_child_context
        if is_delegated_child_context():
            return ""   # a helper's processes die with it; upstream's subagent rules stay
        return get_session_env("HERMES_SESSION_ID", "") or ""
    except Exception:  # noqa: BLE001
        return ""


def can_deliver() -> bool:
    """True when a completion of a process started now would reach this chat (the plugin is loaded, root API turn)."""
    return _IMPL is not None and bool(chat_id())


def claim(session: Any) -> bool:
    """Take over completion delivery for ``session`` (a ProcessSession) started from a Vixi chat. True: keep the
    notify flags, the plugin delivers; False: upstream's own path (or its 'cannot receive' note) applies."""
    if _IMPL is None:
        return False
    chat = str(getattr(session, "parent_session_id", "") or "") or chat_id()
    if not chat or not chat_id():
        return False
    return bool(_call("claim", session, chat, default=False))


def take(evt: dict) -> bool:
    """Called by the gateway's completion_queue drain for every event: True when the plugin took it (a claimed
    process), so the gateway neither injects nor drops it."""
    if _IMPL is None or not isinstance(evt, dict) or evt.get("type", "completion") not in EVENT_TYPES:
        return False
    return bool(_call("take", evt, default=False))


def background_on_timeout() -> bool:
    """Whether a foreground command that reaches its timeout here is backgrounded instead of killed."""
    return can_deliver() and bool(_call("auto_background", default=True))


def yield_note(result: dict) -> Optional[str]:
    """The note for a foreground command handed to the background (timeout or a mid-command user message)."""
    sid = str(result.get("yielded_session_id") or "")
    if result.get("vixi_timed_out"):
        return TIMEOUT_NOTE.format(timeout=result.get("vixi_timed_out"), sid=sid)
    if _IMPL is not None and chat_id():
        return YIELD_NOTE.format(sid=sid)
    return None


def is_notice(text: Any) -> bool:
    return isinstance(text, str) and text.lstrip().startswith((BANNER, *OTHER_BANNERS))


# ------------------------------------------------------------------ process_manage extensions (wait pattern, watch)
def _matches(pattern: str, line: str) -> bool:
    if pattern in line:
        return True
    if any(c in pattern for c in "|^$[]()*+?\\"):
        try:
            return re.search(pattern, line) is not None
        except re.error:
            return False
    return False


def _first_match(text: str, pattern: str) -> Optional[str]:
    for line in (text or "").splitlines():
        if _matches(pattern, line):
            return line.rstrip()[:500]
    return None


def _tail(text: str, lines: int = 20, chars: int = 1500) -> str:
    out = "\n".join((text or "").splitlines()[-lines:])
    return out[-chars:]


def wait(registry: Any, session_id: str, args: dict) -> dict:
    """``process_manage wait``; with ``pattern``: block until a line containing it is printed (already printed counts),
    the process exits, the user interrupts, or the timeout (clamped like upstream's wait)."""
    pattern = args.get("pattern") if isinstance(args, dict) else None
    if not isinstance(pattern, str) or not pattern.strip():
        return registry.wait(session_id, timeout=args.get("timeout"))
    import os
    try:
        max_timeout = int(os.getenv("TERMINAL_TIMEOUT", "180"))
    except (TypeError, ValueError):
        max_timeout = 180
    timeout = args.get("timeout")
    if timeout is not None:
        try:
            timeout = int(timeout)
        except (TypeError, ValueError):
            return {"status": "error", "error": f"timeout must be a number of seconds (got {timeout!r})"}
        if timeout <= 0:
            return {"status": "error", "error": f"timeout must be positive (got {timeout})"}
    effective = min(timeout or max_timeout, max_timeout)
    session = registry.get(session_id)
    if session is None:
        return registry.wait(session_id, timeout=1)   # upstream's not_found shape
    from tools.interrupt import is_interrupted
    deadline = time.monotonic() + effective
    while True:
        text = getattr(session, "output_buffer", "") or ""
        line = _first_match(text, pattern)
        if line is not None:
            return {"status": "matched", "session_id": session.id, "pattern": pattern, "line": line,
                    "running": not session.exited, "exit_code": session.exit_code if session.exited else None,
                    "output": _tail(text),
                    "note": "The pattern appeared. The process is " + ("still running." if not session.exited else "done.")}
        if session.exited:
            res = registry.wait(session.id, timeout=5)
            if isinstance(res, dict):
                res["pattern_matched"] = False
                res["note"] = f"The process ended without printing a line containing {pattern!r}."
            return res
        if is_interrupted():
            return {"status": "interrupted", "session_id": session.id, "output": _tail(text),
                    "note": "User sent a new message -- wait interrupted; the process is still running."}
        if time.monotonic() >= deadline:
            note = (f"No line containing {pattern!r} after {effective}s; the process is still running and you will be "
                    "told when it exits. Do other work instead of waiting again.")
            if timeout and timeout > max_timeout:
                note = f"Requested wait of {timeout}s was clamped to {max_timeout}s. " + note
            return {"status": "timeout", "session_id": session.id, "pattern": pattern, "running": True,
                    "output": _tail(text), "note": note}
        time.sleep(PATTERN_POLL_S)
        session = registry.get(session.id) or session


def watch(registry: Any, session_id: str, args: dict) -> dict:
    """``process_manage watch``: notify this chat when a running process prints a line containing ``pattern``."""
    pattern = args.get("pattern") if isinstance(args, dict) else None
    if not isinstance(pattern, str) or not pattern.strip():
        return {"error": "watch needs pattern: the text of the line to be told about (e.g. 'ready on port')."}
    session = registry.get(session_id)
    if session is None:
        return {"error": f"no process {session_id!r}; process_manage list shows them."}
    if session.exited:
        line = _first_match(getattr(session, "output_buffer", "") or "", pattern)
        return {"status": "exited", "session_id": session.id, "exit_code": session.exit_code, "matched_line": line,
                "note": "The process already ended; nothing to watch."}
    if not can_deliver():
        return {"error": "watch is only available in a chat that can receive notices; use process_manage wait with pattern."}
    already = _first_match(getattr(session, "output_buffer", "") or "", pattern)
    pats = list(getattr(session, "watch_patterns", None) or [])
    if pattern not in pats:
        pats.append(pattern)
    session.watch_patterns = pats   # the reader thread reads the list on every chunk
    session._watch_disabled = False
    claim(session)
    out = {"status": "watching", "session_id": session.id, "watch_patterns": pats,
           "note": "You will get a message when a new line contains it. Keep working meanwhile."}
    if already is not None:
        out["already_printed"] = already
        out["note"] = "That line was already printed (already_printed); you will also be told about new ones."
    return out
