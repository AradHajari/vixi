"""hermes_plugin/context_events.py: ``context.compacted`` on the chat once a compaction committed (context DESIGN UX-1)."""
from __future__ import annotations

import pytest

from hermes_cloud.hermes_plugin import context_events


@pytest.fixture
def sent(monkeypatch):
    out: list[tuple[str, str, dict]] = []
    monkeypatch.setattr(context_events, "_sink", lambda sid, name, payload: out.append((sid, name, payload)))
    monkeypatch.setattr(context_events, "read_summary", lambda sid: None)
    return out


def test_committed_summary_goes_to_the_chat(sent):
    context_events.post_compaction(session_id="api_1_abc", old_session_id="", kind="summarize", reason="threshold",
                                   before_tokens=9010, after_tokens="2100", messages_removed=6)
    assert sent == [("api_1_abc", "context.compacted", {"kind": "summarize", "reason": "threshold", "before_tokens": 9010,
                                                        "after_tokens": 2100, "messages_removed": 6, "summary": None})]


def test_quiet_kinds_and_bad_input(sent):
    context_events.post_compaction(session_id="api_1_abc", kind="prune_tool_results", reason="threshold")
    context_events.post_compaction(session_id="", kind="summarize")
    context_events.post_compaction(session_id="api_1_abc", kind="micro_summarize", before_tokens="n/a")
    assert sent == [("api_1_abc", "context.compacted", {"kind": "micro_summarize", "reason": "", "before_tokens": None,
                                                        "after_tokens": None, "messages_removed": None, "summary": None})]


def test_never_raises(monkeypatch):
    def boom(*_a):
        raise RuntimeError("journal busy")
    monkeypatch.setattr(context_events, "_sink", boom)
    context_events.post_compaction(session_id="api_1_abc", kind="summarize")   # no exception


def test_register():
    hooks: list[tuple[str, object]] = []

    class Ctx:
        def register_hook(self, name, fn):
            hooks.append((name, fn))
    context_events.register(Ctx())
    assert hooks == [("post_compaction", context_events.post_compaction)]

    class Old:
        def register_hook(self, name, fn):
            raise ValueError(f"unknown hook {name}")
    context_events.register(Old())   # an upstream without the hook: the plugin still loads


def test_event_name_matches_the_image():
    from pathlib import Path
    src = (Path(__file__).resolve().parents[3] / "images/hermes-user/patches/vixi_events.py").read_text(encoding="utf-8")
    assert f'CONTEXT_COMPACTED = "{context_events.CONTEXT_COMPACTED}"' in src


def test_event_carries_the_new_summary_for_its_own_block():
    """Owner 2026-11-27: the compaction is its own block, not a message the person sent: the event brings its summary."""
    carrier = ("[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted; use this as background and avoid "
               "repeating it:\n## Goal\nShip the fix.\n--- END OF CONTEXT SUMMARY ---")
    rows = [{"role": "user", "content": "hi"},
            {"role": "user", "content": carrier.replace("Ship the fix.", "older")},
            {"role": "user", "content": carrier},
            {"role": "user", "content": "Continue from the compressed conversation context above."}]
    assert context_events.read_summary("s", lambda sid: rows) == {"text": "## Goal\nShip the fix.", "fallback": False}
    assert context_events.read_summary("s", lambda sid: [{"role": "user", "content": "hi"}]) is None
    assert context_events.read_summary("s", lambda sid: (_ for _ in ()).throw(RuntimeError("db"))) is None
