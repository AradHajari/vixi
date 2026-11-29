"""p65: compaction keeps cached_system_prompt when only volatile-tail sections drifted."""
from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

PATCHES = Path(__file__).resolve().parent
if str(PATCHES) not in sys.path:
    sys.path.insert(0, str(PATCHES))

try:
    from agent import conversation_compression as cc
    from agent import system_prompt as sp_mod
except ImportError:
    pytest.skip("requires hermes-agent checkout on PYTHONPATH", allow_module_level=True)

if "Vixi p65" not in Path(cc.__file__).read_text(encoding="utf-8"):
    pytest.skip("requires patched hermes-agent (p65)", allow_module_level=True)


def test_compaction_keeps_prompt_on_volatile_only_drift(monkeypatch):
    stable = "SOUL + GUIDANCE"
    context = "PROJECT CONTEXT"
    orig_prompt = f"{stable}\n\n{context}\n\nTime when these instructions were written: 07:58"
    drifted_prompt = f"{stable}\n\n{context}\n\nTime when these instructions were written: 08:12"

    agent = SimpleNamespace(
        _retain_seeded_system_prompt=False,
        _cached_system_prompt=orig_prompt,
        _cached_system_prompt_static=stable,
        _use_prompt_caching=False,
        session_id="s1",
        tools=[{"type": "function", "function": {"name": "terminal"}}],
    )
    agent._invalidate_system_prompt = lambda: setattr(agent, "_cached_system_prompt", None)
    agent._build_system_prompt = lambda sm: drifted_prompt

    monkeypatch.setattr(cc, "_refresh_agent_tool_definitions", lambda a: None)
    monkeypatch.setattr(sp_mod, "build_system_prompt_parts",
                        lambda a, system_message=None: {"stable": stable, "context": context, "volatile": "new"})

    res = cc._rebuild_system_prompt_at_boundary(agent, "")
    assert res is orig_prompt
    assert agent._cached_system_prompt is orig_prompt


def test_compaction_rebuilds_prompt_when_stable_or_tools_changed(monkeypatch):
    stable_old = "SOUL v1"
    stable_new = "SOUL v2"
    orig_prompt = f"{stable_old}\n\nVOLATILE"
    rebuilt_prompt = f"{stable_new}\n\nVOLATILE"

    agent = SimpleNamespace(
        _retain_seeded_system_prompt=False,
        _cached_system_prompt=orig_prompt,
        _cached_system_prompt_static=stable_old,
        _use_prompt_caching=False,
        session_id="s2",
        tools=[{"type": "function", "function": {"name": "terminal"}}],
    )
    agent._invalidate_system_prompt = lambda: setattr(agent, "_cached_system_prompt", None)
    agent._build_system_prompt = lambda sm: rebuilt_prompt

    monkeypatch.setattr(cc, "_refresh_agent_tool_definitions", lambda a: None)
    monkeypatch.setattr(sp_mod, "build_system_prompt_parts",
                        lambda a, system_message=None: {"stable": stable_new, "context": "", "volatile": "VOLATILE"})

    res = cc._rebuild_system_prompt_at_boundary(agent, "")
    assert res == rebuilt_prompt
    assert agent._cached_system_prompt == rebuilt_prompt
