"""Journaled, replayable session events; a dropped client no longer kills the turn (K1 §9, C2 §5-6, D9).

``_SessionEventQueue`` stamps every payload with a per-run ``seq`` and delivers it to the one HTTP response that
started the turn; on disconnect the run was interrupted. Now the ``seq`` is session-monotonic (continues from the
journal), every event is written to the SQLite journal (gateway/platforms/vixi_events.py) before delivery, and a
disconnected reader just stops reading: the run finishes, the journal has the rest, every device of the user
replays it through the sidecar. Model: the page-builder's JournalQueue (runtime/recovery), attached to the session
queue instead of the run stream.

Cross-device sessions (docs/handoffs/cross-device-contract.md, Gateway): upstream interrupted the agent when the SSE
writer dropped (``_drain_session_stream_task_on_disconnect``); now the turn (held by ``_track_background_task``) keeps
running and Stop is only ``POST /v1/runs/:id/stop``. One active run per session: a second chat/stream answers 409
``run_active`` with the running ``run_id`` (checked with no await before the run task is claimed, so two racing
senders cannot both start). Every run status change is mirrored into the journal's ``runs`` table. Every run ends with exactly one terminal
event (``run.failed`` with a ``code`` when the gateway itself had none to send).
"""
from pathlib import Path

from install import Drift, edit, must_contain

INIT_OLD = '''        self.session_id = session_id
        self.run_id = run_id
        self.seq = 0
'''
INIT_NEW = '''        self.session_id = session_id
        self.run_id = run_id
        # Vixi (p04_session_journal.py): seq continues the session's journal so replay cursors stay monotonic.
        self.journal = _vixi_events.Journal(session_id)
        self.seq = self.journal.last_seq
'''
PAYLOAD_OLD = '''        payload.setdefault("ts", time.time())
        return name, payload
'''
PAYLOAD_NEW = '''        payload.setdefault("ts", time.time())
        self.journal.append(name, payload)  # durable before delivery (Vixi p04)
        self.seq = max(self.seq, self.journal.last_seq)  # a writer that took our seq moved the journal on
        if name in _vixi_events.TERMINAL_EVENTS:
            self.terminal = name  # the run has its one terminal event (Vixi p04)
        return name, payload
'''
DONE_OLD = "                await queue.put(_event_payload(\"done\", {}))\n                await queue.put(None)\n"
# Every run ends with exactly one terminal event. An exception ("error" only), a task cancel (nothing) or a supervisor
# stop used to leave none; clients then waited forever or took the closed stream for success.
FINISH = '''                if getattr(events, "terminal", None) is None:  # Vixi p04
                    _vixi_status = self._run_statuses.get(run_id) or {}
                    _vixi_code, _vixi_msg = _vixi_events.terminal_reason(
                        session_id, run_id, failed=_vixi_status.get("status") == "failed",
                        error=_vixi_status.get("error"))
                    await queue.put(_event_payload("run.failed", {
                        "session_id": session_id, "message_id": message_id, "code": _vixi_code,
                        "error": _vixi_msg, "retryable": True}))
                    self._set_run_status(run_id, "failed", error=_vixi_msg, last_event="run.failed")
                else:
                    _vixi_events.take_flag(session_id, run_id)
'''
DONE_NEW = FINISH + DONE_OLD + "                events.journal.close()  # Vixi p04: one connection per stream\n"
ERROR_OLD = '                await queue.put(_event_payload("error", {"message": _redact_api_error_text(exc)}))\n'
ERROR_NEW = '''                _vixi_plain = _vixi_events.raw_failure(exc)  # Vixi p04: the plan's allowance, in plain words
                await queue.put(_event_payload("error", {
                    "message": _vixi_plain[1] if _vixi_plain else _redact_api_error_text(exc),
                    "code": _vixi_plain[0] if _vixi_plain else "agent_error"}))
'''
# The sidecar supervisor stops a run whose computer is gone for good and flags why: that run ends failed(code).
TERMINAL_OLD = "                status, fields = _api_runs.terminal_run_status(result if is_dict else {})\n"
TERMINAL_NEW = TERMINAL_OLD + '''                _vixi_flag = _vixi_events.peek_flag(session_id, run_id)  # Vixi p04
                if _vixi_flag:
                    status, fields = "failed", {**fields, "code": _vixi_flag[0], "error": _vixi_flag[1], "retryable": True}
                # terminal_run_status carries no error text: the provider's words are in the result (error / reply).
                _vixi_plain = _vixi_events.raw_failure(" ".join(str(x) for x in (
                    fields.get("error"), result.get("error") if is_dict else None, final_response) if x)) \
                    if status == "failed" else _vixi_events.raw_failure(final_response)  # a raw provider error passed on as the answer
                if _vixi_plain and status != "failed":
                    status = "failed"
                if _vixi_plain:  # the proxy's 422 "Budget has been exceeded" is the plan limit, never a raw provider error
                    fields = {**fields, "code": _vixi_plain[0], "error": _vixi_plain[1], "retryable": _vixi_plain[0] in ("provider_busy", "provider_error")}
                    final_response = _vixi_plain[1]
'''

GUARD_OLD = '''        message_id = f"msg_{uuid.uuid4().hex}"
        run_id = f"run_{uuid.uuid4().hex}"
        events = _SessionEventQueue(session_id, run_id)
'''
GUARD_NEW = '''        # Vixi p04: one active run per session; no await from here to claim_session, so racing senders cannot both start.
        _vixi_running = _vixi_events.active_run(self, session_id)
        if _vixi_running is not None:
            return web.json_response({"error": {
                "code": "run_active", "type": "invalid_request_error", "run_id": _vixi_running,
                "message": "This chat is already running; follow it or stop it before sending another message."}},
                status=409)
''' + GUARD_OLD
CLAIM_OLD = "        task = asyncio.create_task(_run_and_signal())\n        self._track_background_task(task)\n"
CLAIM_NEW = CLAIM_OLD + "        _vixi_events.claim_session(self, session_id, run_id, task, events)  # Vixi p04\n"
# Approval answers (either /v1/runs/:id/approval branch: plain resolve_gateway_approval or the session authority's
# respond_run) never reached the session stream: other devices kept showing the card and the runs table stayed
# waiting_for_approval until the next tool event. Track the asks, journal `approval.responded`, reset the run state.
NOTE_OLD = '            events.enqueue("approval.request", event)  # executor thread -> loop hop inside\n'
NOTE_NEW = '            _vixi_events.note_approval(self, run_id, event)  # Vixi p04\n' + NOTE_OLD
APPROVAL_OLD = '    _handle_run_approval = _run_route_delegate("_handle_run_approval")\n'
APPROVAL_NEW = '''    _vixi_handle_run_approval = _run_route_delegate("_handle_run_approval")

    async def _handle_run_approval(self, request: web.Request) -> web.StreamResponse:
        # Vixi p04: journal the answer on the run's session stream (approval.responded) and reset the run state. A timer /
        # Auto allow is re-checked on upstream's own pending entry first (refused: 409, nothing resolved).
        refused = await _vixi_events.approval_refusal(self, request.match_info.get("run_id", ""), request)
        if refused is not None:
            return refused
        response = await self._vixi_handle_run_approval(request)
        with suppress(Exception):
            await _vixi_events.approval_answered(self, request.match_info.get("run_id", ""), request, response)
        return response
'''
DISCONNECT_OLD = '''        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError, OSError):
            await self._drain_session_stream_task_on_disconnect(
                run_id, task, interrupt_message="SSE client disconnected", shield_wait=False)
            logger.info("Session SSE client disconnected; interrupted live run %s", run_id)
        except asyncio.CancelledError:
            await self._drain_session_stream_task_on_disconnect(
                run_id, task, interrupt_message="SSE task cancelled", shield_wait=True)
            logger.info("Session SSE task cancelled; drained live run %s", run_id)
            raise
'''
DISCONNECT_NEW = '''        except (ConnectionResetError, ConnectionAbortedError, BrokenPipeError, OSError):
            # Vixi p04: the run belongs to the session, not to this socket; it keeps running (journal + /stream).
            logger.info("Session SSE client disconnected; run %s continues", run_id)
        except asyncio.CancelledError:
            logger.info("Session SSE task cancelled; run %s continues", run_id)
            raise
'''
STATUS_OLD = '''    def _set_run_status(self, run_id: str, status: str, **fields: Any) -> dict[str, Any]:
        return _api_runs._set_run_status(self, run_id, status, **fields)
'''
STATUS_NEW = '''    def _set_run_status(self, run_id: str, status: str, **fields: Any) -> dict[str, Any]:
        current = _api_runs._set_run_status(self, run_id, status, **fields)
        _vixi_events.record_run(current.get("session_id"), run_id, status)  # Vixi p04: runs table
        return current
'''
SWEEP_OLD = "            self._track_background_task(asyncio.create_task(self._sweep_orphaned_runs()))\n"
SWEEP_NEW = "            _vixi_events.reset_stale_runs()  # Vixi p04: runs of an earlier process are over\n" + SWEEP_OLD


def apply(root: Path) -> list[Path]:
    return [edit(root / "gateway/platforms/api_server.py", (INIT_OLD, INIT_NEW), (PAYLOAD_OLD, PAYLOAD_NEW),
                 (DONE_OLD, DONE_NEW), (GUARD_OLD, GUARD_NEW), (CLAIM_OLD, CLAIM_NEW),
                 (DISCONNECT_OLD, DISCONNECT_NEW), (STATUS_OLD, STATUS_NEW), (SWEEP_OLD, SWEEP_NEW),
                 (NOTE_OLD, NOTE_NEW), (APPROVAL_OLD, APPROVAL_NEW), (ERROR_OLD, ERROR_NEW),
                 (TERMINAL_OLD, TERMINAL_NEW))]


def verify(root: Path) -> None:
    path = root / "gateway/platforms/api_server.py"
    must_contain(path, "self.journal = _vixi_events.Journal(session_id)", "self.journal.append(name, payload)",
                 "events.journal.close()", '"code": "run_active"', "_vixi_events.claim_session(self, session_id, run_id, task, events)",
                 "run %s continues", "_vixi_events.record_run(", "_vixi_events.reset_stale_runs()",
                 "_vixi_events.note_approval(self, run_id, event)", "await _vixi_events.approval_answered(",
                 "await _vixi_events.approval_refusal(",
                 "if getattr(events, \"terminal\", None) is None:", "self.terminal = name",
                 "_vixi_events.terminal_reason(", "_vixi_events.peek_flag(session_id, run_id)", "_vixi_events.raw_failure(")
    text = path.read_text(encoding="utf-8")
    start = text.index("    async def _handle_session_chat_stream(")
    handler = text[start:text.index("    def _register_session_stream_approval(", start)]
    if "_drain_session_stream_task_on_disconnect" in handler:
        raise Drift("session chat stream still interrupts the run on disconnect")
