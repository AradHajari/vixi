"""TC-1 (docs/handoffs/context/DESIGN.md): the main chat's per-turn inline-read budget: delegate nudge, Fast-only spill,
per-URL counting of web_extract, never for helpers, small results or read_file (no spill loop)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from hermes_cloud.hermes_plugin import context_guard as cg


@pytest.fixture(autouse=True)
def _env(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setattr(cg, "is_helper", lambda sid: sid.startswith("child"))
    monkeypatch.setattr(cg, "is_fast", lambda sid: sid.startswith("fast"))
    cg._turns.clear()
    yield
    cg._turns.clear()


def page(i, n=9000):
    return {"url": f"https://docs.example.com/p{i}", "title": f"P{i}", "content": f"page {i} " + "x" * n}


def extract(*pages):
    return json.dumps({"results": list(pages)})


def run(tool, result, sid="main", turn="T1", call="c1", args=None):
    return cg.transform_tool_result(tool_name=tool, result=result, session_id=sid, turn_id=turn, tool_call_id=call,
                                    args=args)


def test_nudge_on_the_second_large_read_then_once_more_at_six():
    assert run("web_extract", extract(page(1))) is None
    out = json.loads(run("web_extract", extract(page(2))))
    assert out["vixi_note"].startswith("[Vixi] 2 pages read") and "one per page in one delegate_task call" in out["vixi_note"]
    assert out["results"][0]["content"].startswith("page 2")               # not shortened off Fast
    for i in range(3, 6):
        assert run("user_browser_text", "t" * 5000) is None
    assert "[Vixi] 6 pages" in run("file_inspect", "f" * 5000)
    assert run("file_inspect", "f" * 5000) is None


def test_one_multi_url_call_counts_each_page():
    out = json.loads(run("web_extract", extract(page(1), page(2), page(3))))
    assert "3 pages" in out["vixi_note"]


def test_small_results_and_other_tools_are_left_alone():
    for _ in range(5):
        assert run("web_extract", extract(page(1, n=500))) is None
    assert run("terminal", "x" * 50000) is None
    assert run("delegate_task", "x" * 50000) is None


def test_counters_reset_per_turn():
    run("web_extract", extract(page(1)), turn="A")
    assert run("web_extract", extract(page(2)), turn="B") is None


def test_helpers_read_their_own_pages():
    for i in range(6):
        assert run("web_extract", extract(page(i)), sid="child-1") is None


def test_fast_spills_past_the_budget_and_beyond_two_pages_per_call(tmp_path):
    out = json.loads(run("web_extract", extract(page(1), page(2), page(3), page(4), page(5)), sid="fast-1"))
    contents = [p["content"] for p in out["results"]]
    assert contents[0].startswith("page 1") and len(contents[0]) > 9000 and len(contents[1]) > 9000
    for c in contents[2:]:
        assert len(c) < cg.HEAD + 550 and "read_file" in c
        path = c.split("is in ")[1].split(" (read_file")[0]
        assert Path(path).read_text().startswith("page ") and len(Path(path).read_text()) > 9000
        assert str(tmp_path / "cache" / "spillover") in path
    # later in the same turn, past SPILL_AFTER: a large non-web read is shortened too
    out2 = run("user_browser_text", "B" * 30000, sid="fast-1")
    assert out2.startswith("B" * 100) and len(out2) < cg.HEAD + 750 and "[Vixi] 6 pages" in out2


def test_off_fast_nothing_is_spilled():
    out = json.loads(run("web_extract", extract(*[page(i) for i in range(5)]), sid="main"))
    assert all(len(p["content"]) > 9000 for p in out["results"])


def test_read_file_is_counted_but_never_spilled_or_nudged():
    big = json.dumps({"content": "y" * 60000})
    assert run("read_file", big, sid="fast-1") is None                     # no spill loop (upstream pins read_file)
    assert run("read_file", big, sid="fast-1") is None
    out = run("user_browser_text", "z" * 6000, sid="fast-1")                # the turn is past the budget: shortened
    assert out.startswith("z") and "read_file" in out


def test_plain_text_and_json_results_keep_their_shape():
    run("connected_api", json.dumps({"body": "q" * 5000}))
    out = run("connected_api", json.dumps({"body": "q" * 5000}))
    assert "vixi_note" in json.loads(out)
    run("user_browser_text", "t" * 5000, turn="X")
    out = run("user_browser_text", "u" * 5000, turn="X")
    assert out.startswith("u" * 10) and out.endswith("(unless the person asked you to read them yourself).")


def test_is_fast_reads_the_picker_then_the_model(monkeypatch):
    monkeypatch.undo()
    from hermes_cloud.hermes_plugin import model_tiers
    monkeypatch.setattr(model_tiers, "picked", lambda sid, home=None: "smart" if sid == "s-smart" else None)
    monkeypatch.setattr(model_tiers, "tier_of", lambda model, tiers=None: "fast" if model == "gemini-3.8-flash" else None)
    cg.pre_llm_call(session_id="s-free", model="gemini-3.8-flash")
    cg.pre_llm_call(session_id="s-smart", model="gemini-3.8-flash")
    assert cg.is_fast("s-free") and not cg.is_fast("s-smart") and not cg.is_fast("s-unknown")


def test_registered_before_the_plan_footer():
    import inspect
    from hermes_cloud import hermes_plugin as hp
    src = inspect.getsource(hp._context_hooks)
    assert src.index("context_guard.transform_tool_result") < src.index("plan_recite.transform_tool_result")


def test_the_guard_says_what_web_extract_and_the_leaves_say():
    from hermes_cloud.hermes_plugin import prompt_shape
    rule = "one per page in one delegate_task call, so their text never fills the chat; read one or two here"
    assert rule in prompt_shape.WEB_EXTRACT_MAIN_CHAT and rule in cg.NUDGE
    assert "A helper reads its own pages here." in prompt_shape.WEB_EXTRACT_MAIN_CHAT
