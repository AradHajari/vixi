"""Tool-call identity + result previews + subagent/plan events on the session-chat stream (K1 §1, §10; C2 §1).

Upstream's executor already hands ``tool_call_id`` to ``tool_start_callback``/``tool_complete_callback`` but not to
``tool_progress_callback`` (the only callback the session stream registers), so ``tool.started``/``tool.completed``
carried a name and nothing else; clients paired completions by name and miscounted. Two executor seams add the id
(the runs path at v0.22.4 already reads ``kwargs["tool_call_id"]``, so this is the executor half of upstream's own
design), and ``_tool_progress`` on the session stream becomes a faithful projection: id, duration, error flag, a
redacted result preview, ``subagent.*`` with the runs path's key filter, ``plan.updated`` from ``todo_list``, and
``tool.progress`` (v0.23's relay of a running call's progress: percent + message, keyed by ``tool_call_id``; clients
tell it from the ``_reasoning`` thinking deltas by that id).
The ``reasoning.available`` echo (assistant text, not provider thinking) is dropped: ``reasoning.delta`` (p02)
carries the real thing. Upstream PR: "session-chat tool events carry tool_call_id + result preview".
"""
from pathlib import Path

from install import edit, must_contain

OLD_PROGRESS = '''        def _tool_progress(event_type: str, tool_name: str | None = None, preview: str | None = None, args=None, **kwargs) -> None:
            if event_type == "reasoning.available":
                events.enqueue("tool.progress", {"message_id": message_id, "tool_name": tool_name or "_thinking", "delta": preview or ""})
            elif event_type in {"tool.started", "tool.completed", "tool.failed"}:
                event_name = (
                    "tool.failed"
                    if event_type == "tool.completed" and kwargs.get("is_error")
                    else event_type
                )
                events.enqueue(event_name, {"message_id": message_id, "tool_name": tool_name, "preview": preview, "args": args})
'''
NEW_PROGRESS = '''        def _tool_progress(event_type: str, tool_name: str | None = None, preview: str | None = None, args=None, **kwargs) -> None:
            # Vixi (images/hermes-user/patches/p01_tool_events.py): typed, id-carrying projection of the executor's
            # progress stream. reasoning.available is an answer echo, not provider thinking: reasoning.delta carries it.
            if event_type == "tool.started":
                events.enqueue("tool.started", {
                    "message_id": message_id, "tool_call_id": kwargs.get("tool_call_id"), "tool_name": tool_name,
                    "preview": preview, "args": args, **_vixi_events.subagent_fields(kwargs)})
            elif event_type in {"tool.completed", "tool.failed"}:
                is_error = event_type == "tool.failed" or bool(kwargs.get("is_error"))
                result = kwargs.get("result")
                events.enqueue("tool.failed" if is_error else "tool.completed", {
                    "message_id": message_id, "tool_call_id": kwargs.get("tool_call_id"), "tool_name": tool_name,
                    "duration": round(float(kwargs.get("duration") or 0), 3), "is_error": is_error,
                    "preview": _api_runs._tool_completed_preview(result, redact_sensitive_text)})
                if tool_name == "todo_list" and not is_error:
                    plan = _vixi_events.plan_state(result)
                    if plan is not None:
                        events.enqueue("plan.updated", {"message_id": message_id, **plan})
            elif event_type in _vixi_events.SUBAGENT_EVENTS:
                # Every helper's relay (p31) hands its own events to the hermes-cloud plugin, which journals them on the
                # ROOT chat (any depth, after this turn ended too); enqueuing here as well would double them. Without
                # the plugin, the ones that reach this callback go on this stream (never subagent.text).
                if event_type != "subagent.text" and not _vixi_events.feed_installed():
                    payload = _vixi_events.subagent_payload(event_type, tool_name, preview, args, kwargs)
                    if payload is not None:
                        events.enqueue(event_type, {"message_id": message_id, **payload})
            elif event_type == "tool.progress":
                # Live progress of the running call (upstream v0.23 tool_progress_relay: MCP notifications/progress).
                events.enqueue("tool.progress", {"message_id": message_id, **_vixi_events.tool_progress(tool_name, preview, kwargs)})
'''
IMPORT_OLD = "from agent.redact import redact_sensitive_text\n"
IMPORT_NEW = "from agent.redact import redact_sensitive_text\nfrom gateway.platforms import vixi_events as _vixi_events\n"


def apply(root: Path) -> list[Path]:
    executor = edit(root / "agent/tool_executor.py",
                    ('"tool.started", function_name, preview, display_args)\n',
                     '"tool.started", function_name, preview, display_args, tool_call_id=tool_call_id)\n'),
                    ('"tool.completed", function_name, None, None, duration=tool_duration, is_error=is_error, result=function_result,\n',
                     '"tool.completed", function_name, None, None, duration=tool_duration, is_error=is_error, result=function_result,\n'
                     '            tool_call_id=tool_call_id,\n'))
    api = edit(root / "gateway/platforms/api_server.py", (IMPORT_OLD, IMPORT_NEW), (OLD_PROGRESS, NEW_PROGRESS))
    return [executor, api]


def verify(root: Path) -> None:
    must_contain(root / "agent/tool_executor.py", "display_args, tool_call_id=tool_call_id)", "            tool_call_id=tool_call_id,\n")
    must_contain(root / "gateway/platforms/api_server.py", '"tool_call_id": kwargs.get("tool_call_id")', '"plan.updated"',
                 "_vixi_events.subagent_fields(kwargs)",
                 "elif event_type in _vixi_events.SUBAGENT_EVENTS:", "_vixi_events.feed_installed()",
                 "_vixi_events.tool_progress(tool_name, preview, kwargs)")
