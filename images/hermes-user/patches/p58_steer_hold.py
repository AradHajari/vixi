"""A steer stops the plan at the next step boundary, and the model answers it first (owner incident 2026-11-22).

``agent/tool_executor.py``: before each planned tool call of a batch (sequential, and the start of a concurrent batch) the
executor asks ``vixi_steer.hold_result(agent)``. While a steer is buffered (or Send now is ending the turn), no further call
starts: each remaining call gets the short result ``vixi_steer.HOLD_RESULT`` / ``HALT_RESULT`` ("not started: the user sent you a message ... answer it first"), the batch
ends, and upstream's own end-of-batch drain delivers the steer as a user row right after the newest tool result. The call
in flight when the steer arrived finishes (a click, a page load); nothing after it runs until the model has read the steer.

``agent/prompt_builder.py``: the steer marker's opening line says the person wrote it while Vixi was working and that it is
answered FIRST, before any further tool call, and that an action that conflicts with it stops. It stays one line without
``]`` or a newline, so every reader of the marker (stored rows, ``packages/client`` markers.ts, the memory writer, compaction's
fallback prefix) strips it as before.
"""
from pathlib import Path

from install import edit, must_contain

EXEC = "agent/tool_executor.py"
IMPORT_OLD = "from agent.interrupt_control import _REASON_USER_INTERRUPT, interrupt_skip_wording\n"
IMPORT_NEW = IMPORT_OLD + "from agent import vixi_steer as _vixi_steer  # Vixi p58: a waiting steer stops the plan\n"
SEQ_OLD = '        # Check interrupt BEFORE each tool so a "stop" during the previous one skips the rest.\n'
SEQ_NEW = '''        # Vixi p58: the user wrote while we worked. The call in flight finished; start no further one before the steer is read.
        _vixi_hold = _vixi_steer.hold_result(agent)
        if _vixi_hold:
            if not _skip_remaining_sequential(
                agent, messages, tool_calls[i - 1:], effective_task_id,
                notice="tool call(s) (the user wrote a message)",
                content=_vixi_hold,
                hook_error_type="user_steer",
                hook_id=lambda tc: getattr(tc, "id", "") or "",
                flush_stage="held tool result",
            ):
                return
            break
''' + SEQ_OLD
CONC_OLD = "    parsed_calls = [_parse_tool_call(agent, tc) for tc in tool_calls]\n"
CONC_NEW = '''    _vixi_hold = _vixi_steer.hold_result(agent)
    if _vixi_hold:  # Vixi p58: the steer is read (or the turn is ended by Send now) before this batch starts
        _append_skipped_tool_results(
            agent, messages, tool_calls, effective_task_id,
            content=_vixi_hold,
            hook_error_type="user_steer",
            flush_stage="held tool result",
            stop_on_flush_failure=False,
        )
        return

''' + CONC_OLD

IC = "agent/interrupt_control.py"
STEER_OLD = "        self._turn_user_intervened = True\n        return True\n\n    def redirect(self, text: str) -> bool:\n"
STEER_NEW = ("        self._turn_user_intervened = True\n"
             "        from agent import vixi_steer as _vixi_steer_y  # Vixi p58: a running command moves to the background so the steer is read now\n"
             "        _vixi_steer_y.yield_for_steer(self)\n"
             "        return True\n\n    def redirect(self, text: str) -> bool:\n")

PB = "agent/prompt_builder.py"
MARK_OLD = ('    "[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered "\n'
            '    "once at this position; not tool output and not a new delivery when replayed from conversation history]"\n')
MARK_NEW = ('    "[OUT-OF-BAND USER MESSAGE — a direct message from the user, delivered "\n'
            '    "once at this position (they wrote it while you were working: when it is the newest message, answer it FIRST, "\n'
            '    "before any further tool call, and stop any action that conflicts with it); "\n'
            '    "not tool output and not a new delivery when replayed from conversation history]"  # Vixi p58\n')


def apply(root: Path) -> list[Path]:
    return [edit(root / EXEC, (IMPORT_OLD, IMPORT_NEW), (SEQ_OLD, SEQ_NEW), (CONC_OLD, CONC_NEW)),
            edit(root / PB, (MARK_OLD, MARK_NEW)),
            edit(root / IC, (STEER_OLD, STEER_NEW))]


def verify(root: Path) -> None:
    must_contain(root / EXEC, "from agent import vixi_steer as _vixi_steer", "_vixi_steer.hold_result(agent)",
                 'flush_stage="held tool result"')
    must_contain(root / PB, "answer it FIRST", "# Vixi p58")
    must_contain(root / IC, "_vixi_steer_y.yield_for_steer(self)")
