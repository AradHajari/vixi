"""Short narration beside tool calls never reaches the answer (S13-B5; ``gateway/platforms/vixi_narration.py``).

Seams in ``gateway/platforms/api_server.py``:
- the ``error`` branch of ``_run_and_signal`` releases held text first (``await events.flush()``), so a short answer or
  narration never lands after the error card (verifier, round 2; ``assistant.completed`` and p19's ``run.backgrounded``
  already follow a flush);
- the session chat stream's event queue is wrapped in ``vixi_narration.NarrationHold`` right after it is made, so every
  sink (``_delta``, ``_commentary``, ``_tool_progress``, p19's adopted sinks and terminal sink) goes through it;
- ``GET /api/sessions/{id}/messages`` rows pass through ``vixi_narration.display_rows`` (after p19's splice).

Upstream PR: "session chat: keep tool-call commentary out of the streamed answer".
"""
from pathlib import Path

from install import edit, must_contain

FILE = "gateway/platforms/api_server.py"
QUEUE_OLD = '''        events = _SessionEventQueue(session_id, run_id)
        queue, _event_payload = events.queue, events.payload
'''
QUEUE_NEW = QUEUE_OLD + '''        from gateway.platforms.vixi_narration import NarrationHold as _VixiNarrationHold  # Vixi p38: narration is not the answer
        events = _VixiNarrationHold(events)
'''
ROWS_OLD = ('            "data": _vixi_detach.response_rows(self._message_response, resolved_id,\n'
            '                                               [m.as_wire_row() for m in messages]),')
ROWS_NEW = ('            "data": __import__("gateway.platforms.vixi_narration", fromlist=["x"]).display_rows(  # Vixi p38\n'
            '                _vixi_detach.response_rows(self._message_response, resolved_id,\n'
            '                                           [m.as_wire_row() for m in messages])),')

# p04 rewrote upstream's error line (its ERROR_NEW); patches apply in order, so p38 sees p04's text.
ERROR_OLD = "                _vixi_plain = _vixi_events.raw_failure(exc)  # Vixi p04: the plan's allowance, in plain words\n"
ERROR_NEW = "                await events.flush()  # Vixi p38: held text goes out before the error, as it used to\n" + ERROR_OLD


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (QUEUE_OLD, QUEUE_NEW), (ROWS_OLD, ROWS_NEW), (ERROR_OLD, ERROR_NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, "events = _VixiNarrationHold(events)", ".display_rows(  # Vixi p38",
                 "await events.flush()  # Vixi p38: held text goes out before the error")
