"""p38 (S13-B5): narration beside tool calls stays out of the answer, live and on reload.

    HERMES_AGENT_REPO=<pinned tree> python -m pytest images/hermes-user/patches/test_narration_hold.py

The replay test feeds the exact event order of the prod run that showed the bug (S13 P7, 2026-11-19: "Refs may be stale;
snapshot first." glued to the start of the answer) through the hold, around a stand-in for upstream's queue.
"""
from __future__ import annotations

import asyncio
import importlib.util
import os
import shutil
import sys
import tempfile
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from vixi_narration import NarrationHold, display_rows, is_narration  # noqa: E402

REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")


class Q:
    """Upstream's _SessionEventQueue surface: enqueue / flush, plus attributes other patches set on it."""

    def __init__(self):
        self.events = []
        self.flushed = 0

    def enqueue(self, name, payload):
        self.events.append((name, payload))

    async def flush(self):
        self.flushed += 1

    def text(self):
        return "".join(p["delta"] for n, p in self.events if n == "assistant.delta")


def _deltas(h, *parts):
    for p in parts:
        h.enqueue("assistant.delta", {"message_id": "m", "delta": p})


def test_p7_replay_the_narration_never_reaches_the_answer():
    q = Q()
    h = NarrationHold(q)
    _deltas(h, "Refs may be", " stale;", " snapshot first.")
    h.enqueue("assistant.commentary", {"message_id": "m", "text": "Refs may be stale; snapshot first.", "already_streamed": True})
    h.enqueue("tool.started", {"message_id": "m", "tool_name": "user_browser_snapshot"})
    h.enqueue("tool.completed", {"message_id": "m", "tool_name": "user_browser_snapshot"})
    h.enqueue("tool.started", {"message_id": "m", "tool_name": "user_browser_type"})
    h.enqueue("tool.completed", {"message_id": "m", "tool_name": "user_browser_type"})
    _deltas(h, "\n\nI filled in the contact form", " and didn't send it:", "\n- **Name:** Priya Test")
    asyncio.run(h.flush())
    q.enqueue("assistant.completed", {"content": "I filled in the contact form and didn't send it:\n- **Name:** Priya Test"})
    assert q.text() == "I filled in the contact form and didn't send it:\n- **Name:** Priya Test"
    com = [p for n, p in q.events if n == "assistant.commentary"]
    assert com == [{"message_id": "m", "text": "Refs may be stale; snapshot first.", "already_streamed": False}]
    assert h.dropped == ["Refs may be stale; snapshot first."]
    # order: commentary and tool rows before any answer text (clients place tool rows by text offset)
    names = [n for n, _ in q.events]
    assert names.index("tool.started") < names.index("assistant.delta")


def test_a_long_answer_streams_live_after_the_hold():
    q = Q()
    h = NarrationHold(q)
    _deltas(h, "x" * 100)
    assert q.text() == ""                       # held: could still be narration
    _deltas(h, "y" * 200)
    assert q.text() == "x" * 100 + "y" * 200    # over HOLD_CHARS: released at once
    _deltas(h, " more")
    assert q.text().endswith(" more")           # then streamed as it comes


def test_a_second_paragraph_releases_early():
    q = Q()
    h = NarrationHold(q)
    _deltas(h, "Here are the results.", "\n\nFirst")
    assert q.text() == "Here are the results.\n\nFirst"


def test_a_short_final_answer_is_released_at_flush_and_by_terminal_events():
    q = Q()
    h = NarrationHold(q)
    _deltas(h, "Done.")
    asyncio.run(h.flush())
    assert q.text() == "Done." and q.flushed == 2       # in-flight events first, then the released text
    q2 = Q()
    h2 = NarrationHold(q2)
    _deltas(h2, "Stopped.")
    h2.enqueue("assistant.completed", {"content": "Stopped."})   # p19's terminal sink enqueues it
    assert [n for n, _ in q2.events] == ["assistant.delta", "assistant.completed"]


def test_tool_started_without_commentary_still_drops_and_reports_it():
    q = Q()
    h = NarrationHold(q)
    _deltas(h, "Clicking it as asked.")
    h.enqueue("tool.started", {"message_id": "m", "tool_name": "user_browser_click"})
    assert q.text() == ""
    assert q.events[0] == ("assistant.commentary", {"message_id": "m", "text": "Clicking it as asked.", "already_streamed": False})


def test_a_helpers_tool_event_does_not_touch_the_main_text():
    q = Q()
    h = NarrationHold(q)
    _deltas(h, "Short answer")
    h.enqueue("tool.started", {"message_id": "m", "tool_name": "x", "subagent_id": "s1"})
    asyncio.run(h.flush())
    assert q.text() == "Short answer"


def test_long_interim_progress_text_is_kept_as_before():
    q = Q()
    h = NarrationHold(q)
    long = "I'm comparing three vendors. " * 12
    _deltas(h, long)
    h.enqueue("assistant.commentary", {"message_id": "m", "text": long, "already_streamed": True})
    assert q.text() == long.lstrip() and h.dropped == []
    assert [p["already_streamed"] for n, p in q.events if n == "assistant.commentary"] == [True]


def test_attributes_go_to_the_queue():
    q = Q()
    h = NarrationHold(q)
    h.terminal = "run.backgrounded"
    h.journal = "j"
    assert q.terminal == "run.backgrounded" and h.journal == "j"


def test_history_rows_hide_narration_of_tool_call_rows_only():
    rows = [{"role": "user", "content": "go"},
            {"role": "assistant", "content": "Refs may be stale; snapshot first.", "tool_calls": [{"id": "1"}]},
            {"role": "tool", "content": "{}"},
            {"role": "assistant", "content": "Done.", "tool_calls": None},
            {"role": "assistant", "content": "A\n\nB", "tool_calls": [{"id": "2"}]}]
    out = display_rows(rows)
    assert out[1]["content"] == "" and out[1]["vixi_narration"] == "Refs may be stale; snapshot first."
    assert out[3]["content"] == "Done." and out[4]["content"] == "A\n\nB"
    assert rows[1]["content"].startswith("Refs")          # the stored row is untouched
    assert is_narration("x" * 240) and not is_narration("x" * 241)


@pytest.mark.skipif(not (REPO / "gateway/platforms/api_server.py").is_file(), reason="hermes-agent tree not available")
def test_p38_applies_on_the_pinned_tree_and_the_stream_uses_the_hold():
    import install
    work = Path(tempfile.mkdtemp(prefix="vixi-p38-"))
    try:
        for rel in install.PATCHED:
            (work / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(REPO / rel, work / rel)
        for name, rel in install.MODULES.items():
            (work / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(HERE / name, work / rel)
        for mod_path in sorted(HERE.glob("p[0-9][0-9]_*.py")):
            spec = importlib.util.spec_from_file_location(mod_path.stem, mod_path)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)  # type: ignore[union-attr]
            mod.apply(work)
            mod.verify(work)
        src = (work / "gateway/platforms/api_server.py").read_text()
        wrap = src.index("events = _VixiNarrationHold(events)")
        assert wrap < src.index("def _delta(delta: str) -> None:", wrap)       # every sink closes over the hold
        compile(src, "api_server.py", "exec")
        assert (work / "gateway/platforms/vixi_narration.py").is_file()
        # Verifier (round 2): every terminal frame put straight on the raw queue follows a flush of the hold, so held
        # text never lands after it: the error branch (added here), p19's run.backgrounded and assistant.completed.
        run = src[src.index("async def _run_and_signal() -> None:", wrap):]
        err = run.index('_event_payload("error", {')
        assert run.rindex("await events.flush()", 0, err) > run.rindex("except Exception as exc:", 0, err)
        for frame in ('_event_payload("run.backgrounded"', '_event_payload("assistant.completed"'):
            at = run.index(frame)
            assert run.rindex("await events.flush()", 0, at) > run.rindex("_run_agent(", 0, at)
    finally:
        shutil.rmtree(work, ignore_errors=True)


class ThreadQ(Q):
    """Like upstream's queue: a worker thread's enqueue is in flight until flush(); the loop thread's lands at once."""

    def __init__(self):
        super().__init__()
        self.pending = []

    def enqueue(self, name, payload):
        import threading
        (self.events if threading.current_thread() is threading.main_thread() else self.pending).append((name, payload))

    async def flush(self):
        self.flushed += 1
        self.events.extend(self.pending)
        self.pending.clear()


def test_flush_lets_in_flight_worker_events_land_before_the_released_text():
    """Verifier (round 2): flush() released held text from the loop thread before in-flight worker events landed, so
    the text could pass a tool.completed in the live queue while its seq/journal order stayed after it."""
    import threading
    q = ThreadQ()
    h = NarrationHold(q)

    def worker():
        h.enqueue("tool.completed", {"message_id": "m", "tool_name": "web_search"})
        _deltas(h, "It is 14 C in Toronto.")           # short: held
    t = threading.Thread(target=worker)
    t.start()
    t.join()
    asyncio.run(h.flush())
    names = [n for n, _ in q.events]
    assert names == ["tool.completed", "assistant.delta"] and q.text() == "It is 14 C in Toronto."
