"""Remote helper loops: a swarm member placed on another of the person's computers runs its conversation there
(docs/handoffs/multi-device.md §4).

One seam in ``_ChildRun.await_child``'s worker: ``vixi_swarm.remote_runner(child)`` returns a ``run_conversation``
replacement (hermes_plugin/remote_child.py) for a member ``delegation_ext.place`` put on a helper host, else None and
upstream runs the child here exactly as before. Everything around it (registry, heartbeat, steer/stop, result entry,
schema validation) is upstream's own code path.

A second seam in ``_validate_child_output_schema``: no local retry turn for a remote member. The retry is a plain
``child.run_conversation`` on this machine, which would run the helper's tools on the wrong computer and replace the
host's answer; the host's text is kept as-is (validity reported, no retry).
For a local member the retry turn gets the child's own transcript as ``conversation_history`` (upstream passed none,
so the child saw only the validation errors and answered "blocked: No task was given", QA r3 #51); a retry that comes
back empty, failed or ``blocked`` keeps the first answer, and the transcript is not doubled.
Upstream PR: none (Vixi product layer).
"""
from pathlib import Path

from install import edit, must_contain

FILE = "tools/delegate_tool_child_run.py"

RUN_OLD = '''            with child_profile_scope(child), delegated_child_context(str(getattr(child, "session_id", "") or "")):
                return child.run_conversation(
                    user_message=user_message, task_id=self.child_task_id, stream_callback=self.relay_text,
                )'''
RUN_NEW = '''            with child_profile_scope(child), delegated_child_context(str(getattr(child, "session_id", "") or "")):
                from tools import vixi_swarm as _vixi_swarm  # Vixi p27: a helper placed on another computer
                _run = _vixi_swarm.remote_runner(child) or child.run_conversation
                return _run(
                    user_message=user_message, task_id=self.child_task_id, stream_callback=self.relay_text,
                )'''

RETRY_OLD = '''    if _schema_valid or not _first_text.strip() or result.get("interrupted", False):
        return _SchemaOutcome(_output_schema, _schema_valid, _schema_errors, 0)'''
RETRY_NEW = '''    from tools import vixi_swarm as _vixi_swarm  # Vixi p27: a remote helper's retry would run here, not on its computer
    if (_schema_valid or not _first_text.strip() or result.get("interrupted", False)
            or _vixi_swarm.is_remote(child)):
        return _SchemaOutcome(_output_schema, _schema_valid, _schema_errors, 0)'''

HISTORY_OLD = '''                user_message=build_retry_message(_schema_errors), task_id=child_task_id,
                stream_callback=relay_child_text,
            )'''
HISTORY_NEW = '''                user_message=build_retry_message(_schema_errors), task_id=child_task_id,
                stream_callback=relay_child_text,
                conversation_history=_vixi_swarm.retry_history(result),  # Vixi p27: the child's own transcript
            )'''
KEEP_OLD = '''        _retry_text = _retry_result.get("final_response") or ""
        if _retry_text.strip():'''
KEEP_NEW = '''        _retry_text = _retry_result.get("final_response") or ""
        if _vixi_swarm.retry_unusable(_retry_result):  # Vixi p27: a blocked/empty retry keeps the first answer
            _retry_text = _first_text
        if _retry_text.strip():'''
MERGE_OLD = '''            result["messages"] = result["messages"] + _retry_messages'''
MERGE_NEW = '''            result["messages"] = _vixi_swarm.merge_retry_messages(result["messages"], _retry_messages)  # Vixi p27'''


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (RUN_OLD, RUN_NEW), (RETRY_OLD, RETRY_NEW), (HISTORY_OLD, HISTORY_NEW), (KEEP_OLD, KEEP_NEW),
                 (MERGE_OLD, MERGE_NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, "_vixi_swarm.remote_runner(child) or child.run_conversation", "_vixi_swarm.is_remote(child)",
                 "conversation_history=_vixi_swarm.retry_history(result)", "_vixi_swarm.retry_unusable(_retry_result)",
                 "_vixi_swarm.merge_retry_messages(")
