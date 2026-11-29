"""Answer style check (hermes_plugin/answer_style.py): one restructure turn for a wall of text, never for good answers."""
from __future__ import annotations

import pytest

from hermes_cloud.hermes_plugin import answer_style as st

WALL = " ".join(["word"] * 150)


@pytest.fixture(autouse=True)
def _on(monkeypatch):
    st._nudged.clear()
    monkeypatch.setenv("VIXI_ANSWER_STYLE", "1")
    yield
    st._nudged.clear()


def test_long_paragraph_is_flagged_once_per_turn():
    st.pre_llm_call(session_id="s")
    out = st.pre_verify(session_id="s", attempt=0, final_response=WALL)
    assert out and out["action"] == "continue" and "150 words" in out["message"]
    assert st.pre_verify(session_id="s", attempt=1, final_response=WALL) is None
    st.pre_llm_call(session_id="s")                                   # a new turn resets it
    assert st.pre_verify(session_id="s", attempt=0, final_response=WALL)


def test_good_answers_pass():
    short = "The answer is 42.\n\nIt comes from the table below."
    structured = "## Options\n\n" + "\n\n".join(f"- **A{i}**: " + "short reason " * 10 for i in range(12))
    code = "Run this:\n\n```bash\n" + "echo hi\n" * 200 + "```"
    table = "Compare:\n\n" + "\n".join("| a | b | c |" for _ in range(80))
    for t in (short, structured, code, table, None, ""):
        assert st.problem(t) == "", t


def test_many_short_paragraphs_with_no_structure_is_flagged_when_long():
    text = "\n\n".join("One short idea here. Another one follows." for _ in range(40))
    assert "no headings" in st.problem(text)


def test_off_by_default_and_for_short_replies(monkeypatch):
    monkeypatch.setenv("VIXI_ANSWER_STYLE", "0")
    assert st.pre_verify(session_id="s", attempt=0, final_response=WALL) is None
    monkeypatch.setenv("VIXI_ANSWER_STYLE", "1")
    assert st.pre_verify(session_id="s", attempt=0, final_response="ok " * 20) is None
    assert st.pre_verify(session_id="s", attempt=5, final_response=WALL) is None
