"""Send now moves the whole running turn to the background (QA-019; ``gateway/platforms/vixi_detach.py``).

Seams:
- ``gateway/run_turn_runner.py``: the turn's ``agent.run_conversation`` goes through ``vixi_detach.run_conversation``,
  which runs it on its own thread so the interrupt route can detach it from the session FIFO (it keeps running).
- ``gateway/platforms/api_server.py`` ``_run_and_signal``: a detached run hands its own stream sinks to the background
  turn, ends this request's stream with ``run.backgrounded`` (the session is free for the next message), and keeps
  its journal open until the background turn writes the run's real terminal event.
- ``GET /api/sessions/{id}/messages``: rows of background turns are spliced into their place (start order).
- ``agent/turn_facade_lease.py`` ``admit_durable_turn_lease``: the admitted session turn lease is kept on the agent
  (``_vixi_turn_lease``), so a detach hands it back (``vixi_detach.release_turn_lease``) and the next message is admitted
  at once instead of waiting in ``acquire_session_turn_lease`` until the background turn ends.
"""
from pathlib import Path

from install import edit, must_contain

RUN_OLD = "                    result = agent.run_conversation(api_message, **kwargs)\n"
RUN_NEW = ("                    from gateway.platforms.vixi_detach import run_conversation as _vixi_run  # Vixi p19: Send now\n"
           "                    result = _vixi_run(agent, api_message, kwargs, session_id=ctx.session_id or \"\",\n"
           "                                       session_key=session_key, runner=self._runner)\n")

IMPORT_OLD = "from gateway.platforms import vixi_interrupt as _vixi_interrupt\n"   # added by p16
IMPORT_NEW = IMPORT_OLD + "from gateway.platforms import vixi_detach as _vixi_detach\n"
FLUSH_OLD = '''                    approval_session_key=run_id, **ctx["run_kwargs"])
                await events.flush()
'''
FLUSH_NEW = FLUSH_OLD + '''                _vixi_bt = _vixi_detach.detached_run(run_id)  # Vixi p19: Send now moved this turn to the background
                if _vixi_bt is not None:
                    _vixi_detach.adopt_stream(run_id, message_id, {
                        "delta": _delta, "reasoning": _reasoning, "tool_progress": _tool_progress,
                        "commentary": _commentary,
                        "terminal": _vixi_detach.terminal_sink(events, session_id, message_id)}, events)
                    if getattr(events, "terminal", None) is None:  # still running (else it already ended the run)
                        await queue.put(_event_payload("run.backgrounded", {
                            "session_id": session_id, "message_id": message_id, "background_turn": _vixi_bt.id,
                            **({"pending_steer": _vixi_bt.pending_steer} if _vixi_bt.pending_steer else {})}))
                        events.terminal = "run.backgrounded"
                    self._set_run_status(run_id, "completed", session_id=session_id, last_event="run.backgrounded")
                    return
'''
CLOSE_OLD = "                events.journal.close()  # Vixi p04: one connection per stream\n"
CLOSE_NEW = ("                if _vixi_detach.detached_run(run_id) is None:  # Vixi p19: a background turn closes it at its end\n"
             "                    events.journal.close()  # Vixi p04: one connection per stream\n")
LEASE_OLD = "    agent._active_session_turn_lease_ttl_seconds = LEASE_TTL_SECONDS\n"
LEASE_NEW = LEASE_OLD + "    agent._vixi_turn_lease = lease  # Vixi p19: Send now hands it back when the turn moves to the background\n"
ROWS_OLD = '            "data": [self._message_response(m.as_wire_row()) for m in messages],\n'
ROWS_NEW = ('            "data": _vixi_detach.response_rows(self._message_response, resolved_id,\n'
            '                                               [m.as_wire_row() for m in messages]),'
            '  # Vixi p19: background turns in place\n')


def apply(root: Path) -> list[Path]:
    return [edit(root / "gateway/run_turn_runner.py", (RUN_OLD, RUN_NEW)),
            edit(root / "gateway/platforms/api_server.py", (IMPORT_OLD, IMPORT_NEW), (FLUSH_OLD, FLUSH_NEW),
                 (CLOSE_OLD, CLOSE_NEW), (ROWS_OLD, ROWS_NEW)),
            edit(root / "agent/turn_facade_lease.py", (LEASE_OLD, LEASE_NEW))]


def verify(root: Path) -> None:
    must_contain(root / "gateway/run_turn_runner.py", "from gateway.platforms.vixi_detach import run_conversation as _vixi_run")
    must_contain(root / "gateway/platforms/api_server.py", "from gateway.platforms import vixi_detach as _vixi_detach\n",
                 '"run.backgrounded"', "_vixi_detach.detached_run(run_id) is None", "_vixi_detach.response_rows(")
    must_contain(root / "agent/turn_facade_lease.py", "    agent._vixi_turn_lease = lease  # Vixi p19")
