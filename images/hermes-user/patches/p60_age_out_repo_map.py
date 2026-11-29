"""p60: an old ``repo_map`` result is replaced by a one-line stub once a later assistant turn exists (sf-perf, 2026-11-23).

The map answers one question; re-sending it on every later call was the carbon bigrepo input-token regression (benchmarks:
round4/perf). ``agent/anthropic_message_convert.py::convert_messages_to_anthropic`` (the outgoing message build of the
Vixi AI provider, transport anthropic_messages) now first copies the history with every ``repo_map`` tool result that is
followed by a later assistant message replaced by ``REPO_MAP_STUB``. The stored history is untouched (a copy goes out), and
the stub is stable from then on, so the cached prefix changes once. Mirrors ``code_context.age_out_maps`` (the plugin copy,
used by the benchmark harness).
"""
from pathlib import Path

from install import edit, must_contain

FILE = "agent/anthropic_message_convert.py"
OLD_DEF = "def convert_messages_to_anthropic(\n"
NEW_DEF = '''REPO_MAP_STUB = "[repo_map result aged out: it was used already; call repo_map again if you need it]"  # Vixi p60


def _vixi_age_out_repo_maps(messages: list) -> list:
    """Vixi p60: a copy of ``messages`` whose repo_map results followed by a later assistant message are one-line stubs."""
    last_assistant = max((i for i, m in enumerate(messages) if m.get("role") == "assistant"), default=-1)
    names: dict = {}
    out = []
    for i, m in enumerate(messages):
        if m.get("role") == "assistant":
            for tc in m.get("tool_calls") or []:
                names[tc.get("id", "")] = (tc.get("function") or {}).get("name", "")
        elif (m.get("role") == "tool" and i < last_assistant and names.get(m.get("tool_call_id", "")) == "repo_map"
              and m.get("content") != REPO_MAP_STUB):
            m = {**m, "content": REPO_MAP_STUB}
        out.append(m)
    return out


def convert_messages_to_anthropic(
'''
OLD_USE = '''    system = None
    result: list[dict[str, Any]] = []
    for m in messages:
        role = m.get("role", "user")
        if role == "system":
            system = _convert_system_content(m.get("content", ""))'''
NEW_USE = '''    system = None
    result: list[dict[str, Any]] = []
    messages = _vixi_age_out_repo_maps(messages)  # Vixi p60: old repo_map results are stubs
    for m in messages:
        role = m.get("role", "user")
        if role == "system":
            system = _convert_system_content(m.get("content", ""))'''


def apply(root: Path) -> list[Path]:
    return [edit(root / FILE, (OLD_DEF, NEW_DEF), (OLD_USE, NEW_USE))]


def verify(root: Path) -> None:
    must_contain(root / FILE, "Vixi p60", "_vixi_age_out_repo_maps(messages)")
