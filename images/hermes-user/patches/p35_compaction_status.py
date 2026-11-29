"""The chat's context, shown to the person (docs/handoffs/context/DESIGN.md UX-1, UX-3; context-ux lane).

Upstream compacts a long chat in place: older rows are archived (``active=0``, ``compacted=1``) and a summary carrier
row holds what the model keeps of them. The API server says nothing about it on the session stream, and its default
history read returns only the live tail, so on every device the earlier messages vanished after a compaction and the
turn just went quiet while the summarizer ran.

Seams (``gateway/platforms/api_server.py``):

1. ``_handle_session_chat_stream``: the agent's ``status_callback`` (upstream feeds it to the OpenAI-compatible routes
   only) goes to the session stream as ``context.compacting`` ``{"phase": "start" | "done"}`` while a compaction runs
   (``vixi_events.compaction_status``: upstream's "Compacting context" lines and its ``compacted`` edge; every other
   status line stays off the stream). The session-runner path hands it to its API observers like the other sinks.
2. ``_message_response``: each stored row read by ``GET /api/sessions/{id}/messages`` carries
   ``vixi_events.display_marks``: ``vixi_compacted`` on rows a compaction archived (clients now read with
   ``include_compacted=true``, so they stay in the chat, above a divider) and ``vixi_summary`` ``{text, fallback}``
   on the live carrier (what the divider opens to). Computed before upstream's projection strips the carrier.

The plain "this chat is full" failure (UX-2) rides on ``vixi_events.plain_failure`` (p04 calls it on every failed
terminal): upstream's "/new ... /compress" copies become ``code: "context_full"`` with Vixi's words. The fact that a
compaction committed (``context.compacted``) comes from the hermes-cloud plugin's ``post_compaction`` hook.
Upstream PR: "api_server: compaction progress on the session stream; compaction marks on display reads".
"""
from pathlib import Path

from install import edit, must_contain

API = "gateway/platforms/api_server.py"

STATUS_DEF_OLD = "        approval_notify = self._register_session_stream_approval(run_id, events, message_id)\n"
STATUS_DEF_NEW = '''        def _vixi_context_status(kind, message=None) -> None:
            # Vixi p35: a blocking compaction runs (the summarizer can take a while): "Summarizing…" on every device.
            _vixi_ctx = _vixi_events.compaction_status(kind, message)
            if _vixi_ctx is not None:
                events.enqueue(_vixi_events.CONTEXT_COMPACTING, {"message_id": message_id, **_vixi_ctx})

''' + STATUS_DEF_OLD

STATUS_ARG_OLD = '''                    active_run_id=run_id, approval_notify_callback=approval_notify,
                    approval_session_key=run_id, **ctx["run_kwargs"])
'''
STATUS_ARG_NEW = '''                    active_run_id=run_id, approval_notify_callback=approval_notify,
                    status_callback=_vixi_context_status,  # Vixi p35
                    approval_session_key=run_id, **ctx["run_kwargs"])
'''

MARKS_OLD = '''        message = _project_client_message(message)
        safe_keys = (
            "id", "session_id", "role", "content", "tool_call_id", "tool_calls", "tool_name",
            "timestamp", "token_count", "finish_reason", "reasoning", "reasoning_content",
            "display_kind")
        return {key: message.get(key) for key in safe_keys if key in message}
'''
MARKS_NEW = '''        marks = _vixi_events.display_marks(message)  # Vixi p35: archived rows / the live summary, before projection
        message = _project_client_message(message)
        safe_keys = (
            "id", "session_id", "role", "content", "tool_call_id", "tool_calls", "tool_name",
            "timestamp", "token_count", "finish_reason", "reasoning", "reasoning_content",
            "display_kind")
        return {**{key: message.get(key) for key in safe_keys if key in message}, **marks}
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / API, (STATUS_DEF_OLD, STATUS_DEF_NEW), (STATUS_ARG_OLD, STATUS_ARG_NEW), (MARKS_OLD, MARKS_NEW))]


def verify(root: Path) -> None:
    must_contain(root / API, "def _vixi_context_status(kind, message=None) -> None:", "status_callback=_vixi_context_status,  # Vixi p35",
                 "_vixi_events.CONTEXT_COMPACTING", "marks = _vixi_events.display_marks(message)",
                 "if key in message}, **marks}")
    text = (root / API).read_text(encoding="utf-8")
    start = text.index("    async def _handle_session_chat_stream(")
    handler = text[start:text.index("\n    async def ", start + 10)]
    # (a new name: p04's finally block assigns _vixi_status inside _run_and_signal, which would make it a local there)
    if "status_callback=_vixi_context_status" not in handler or "def _vixi_context_status(" not in handler:
        from install import Drift
        raise Drift("p35: the status sink is not inside _handle_session_chat_stream")
