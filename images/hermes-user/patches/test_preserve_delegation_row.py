"""p66: persisted async_delegation_complete rows are not mutated in-place by _merge_consecutive_users."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

PATCHES = Path(__file__).resolve().parent
if str(PATCHES) not in sys.path:
    sys.path.insert(0, str(PATCHES))

try:
    from agent import agent_runtime_helpers as arh
except ImportError:
    pytest.skip("requires hermes-agent checkout on PYTHONPATH", allow_module_level=True)

if "Vixi p66" not in Path(arh.__file__).read_text(encoding="utf-8"):
    pytest.skip("requires patched hermes-agent (p66)", allow_module_level=True)


def test_async_delegation_complete_not_mutated_in_place():
    msgs = [
        {"role": "user", "content": "start helpers"},
        {"role": "assistant", "content": "Started helpers."},
        {
            "role": "user",
            "content": "[ASYNC DELEGATION BATCH COMPLETE — deleg_1]\nresult",
            "display_kind": "async_delegation_complete",
            "api_content": "[ASYNC DELEGATION BATCH COMPLETE — deleg_1]\nresult",
        },
        {"role": "user", "content": "The background subagents you started have finished."},
    ]
    out, repairs = arh._merge_consecutive_users(msgs)
    assert repairs == 0
    assert len(out) == 4
    assert out[2]["display_kind"] == "async_delegation_complete"
    assert out[2]["api_content"] == "[ASYNC DELEGATION BATCH COMPLETE — deleg_1]\nresult"


def test_ordinary_consecutive_users_still_merge():
    msgs = [
        {"role": "user", "content": "first"},
        {"role": "user", "content": "second"},
    ]
    out, repairs = arh._merge_consecutive_users(msgs)
    assert repairs == 1
    assert len(out) == 1
    assert out[0]["content"] == "first\n\nsecond"
