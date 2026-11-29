"""Auxiliary model calls carry their task as LiteLLM spend-log metadata (perf/cost 2026-11-15).

p22 tags the agent's own calls (chat / helper / automation). Side tasks go through ``agent/auxiliary_client.py``
(``call_llm`` / ``async_call_llm``: compression summaries, titles, the vixi-memory writer, workspaces notes, approval
classifier, vision, ...), which builds its own request and never passes ``build_api_kwargs``, so their rows had no tag
and the spend report could not split them from chat. Each aux call now sends
``x-litellm-spend-logs-metadata: {"vixi": {"kind": "aux", "task": <task>}}`` unless the caller set that header.
"""
from pathlib import Path

from install import edit, must_contain

FILE = "agent/auxiliary_client.py"

SYNC_OLD = '''    try:
        with (
            scoped_runtime_main(main_runtime),
            aux_progress_hook('''
SYNC_NEW = '''    extra_headers = _vixi_aux_headers(task, extra_headers)  # Vixi p26: spend-log task tag
    try:
        with (
            scoped_runtime_main(main_runtime),
            aux_progress_hook('''

ASYNC_OLD = '''        extra_body=extra_body, reasoning_config=reasoning_config,
        extra_headers=None, api_mode=None, route_info=route_info,'''
ASYNC_NEW = '''        extra_body=extra_body, reasoning_config=reasoning_config,
        extra_headers=_vixi_aux_headers(task, None), api_mode=None, route_info=route_info,'''

HELPER_ANCHOR = '''def _stamp_latency_once(latency_info: Optional[dict[str, int]], key: str, started_at: float) -> None:'''
HELPER = '''def _vixi_aux_headers(task: str | None, headers: Optional[dict[str, str]]) -> Optional[dict[str, str]]:
    """Vixi p26: ``x-litellm-spend-logs-metadata`` naming the aux task, unless the caller already set one."""
    out = dict(headers or {})
    if not any(k.lower() == "x-litellm-spend-logs-metadata" for k in out):
        import json as _vixi_json
        out["x-litellm-spend-logs-metadata"] = _vixi_json.dumps(
            {"vixi": {"kind": "aux", "task": str(task or "call")[:64]}}, separators=(",", ":"))
    return out


''' + HELPER_ANCHOR


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (HELPER_ANCHOR, HELPER), (SYNC_OLD, SYNC_NEW), (ASYNC_OLD, ASYNC_NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, "def _vixi_aux_headers(", "extra_headers = _vixi_aux_headers(task, extra_headers)",
                 "extra_headers=_vixi_aux_headers(task, None)")
