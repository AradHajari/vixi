"""Model calls carry who they are for, as LiteLLM spend-log metadata (QA-042).

The conversation-affinity header (``x-litellm-session-id``) holds the ROOT conversation for a whole delegate tree and one
shared scope for an automation's turns, so the spend log cannot tell a helper's calls from the chat's own, nor an
automation run's from a chat's: Usage showed helpers at 0 and automations under chat.

``build_api_kwargs`` (every transport) now adds ``x-litellm-spend-logs-metadata: {"vixi": {...}}`` (LiteLLM stores it in the
row's ``metadata.spend_logs_metadata``). The tags come from ``agent._vixi_spend_tags`` (the plugin sets it on every helper:
``{kind: helper, session, parent, run}``), or, for an automation's own turns, from the ``vixiauto_`` session id. Control's
usage sync reads them (services/control/src/services/usage.ts ``sessionOf``). A header the caller already set wins.
"""
from pathlib import Path

from install import edit, must_contain

FILE = "agent/chat_completion_helpers.py"

OLD = '''    kwargs = _build_api_kwargs_for_mode(agent, api_messages, tools_for_api)
    return merge_session_affinity_headers(
        kwargs,
        getattr(agent, "provider", None),
        getattr(agent, "base_url", None),
        getattr(agent, "session_id", None),
    )
'''
NEW = '''    kwargs = _build_api_kwargs_for_mode(agent, api_messages, tools_for_api)
    kwargs = merge_session_affinity_headers(
        kwargs,
        getattr(agent, "provider", None),
        getattr(agent, "base_url", None),
        getattr(agent, "session_id", None),
    )
    # Vixi p22: who this call is for, as LiteLLM spend-log metadata (QA-042).
    _vixi_tags = getattr(agent, "_vixi_spend_tags", None)
    if not _vixi_tags:
        _vixi_sid = str(getattr(agent, "session_id", "") or "")
        if _vixi_sid.startswith("vixiauto_"):
            _vixi_tags = {"kind": "automation", "session": _vixi_sid}
        elif _vixi_sid:   # perf/cost 2026-11-15: the chat's own calls are tagged too, so every row has a kind
            _vixi_tags = {"kind": "chat", "session": _vixi_sid}
    if isinstance(_vixi_tags, dict) and _vixi_tags:
        import json as _vixi_json
        _vixi_headers = dict(kwargs.get("extra_headers") or {})
        _vixi_headers.setdefault("x-litellm-spend-logs-metadata", _vixi_json.dumps({"vixi": _vixi_tags}, separators=(",", ":")))
        kwargs["extra_headers"] = _vixi_headers
    return kwargs
'''


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (OLD, NEW))]


def verify(root: Path) -> None:
    must_contain(root / FILE, "x-litellm-spend-logs-metadata", "Vixi p22")
