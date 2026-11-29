"""Remote helpers' transcripts kept by the primary (hermes_plugin/swarm_transcripts.py, docs/SWARM.md §14.3)."""
from __future__ import annotations

import json

from hermes_cloud.hermes_plugin import swarm_transcripts as st


def test_append_then_read_with_after_cursors(tmp_path):
    out = st.append("run_1", "sa-1", [{"role": "user", "content": "build it"},
                                      {"role": "assistant", "content": "on it", "tool_calls": [
                                          {"id": "c1", "type": "function", "function": {"name": "terminal", "arguments": {"command": "make"}}}]},
                                      {"role": "tool", "tool_call_id": "c1", "name": "terminal", "content": "ok"}], home=tmp_path)
    assert [m["idx"] for m in out] == [1, 2, 3]
    msgs, cur, trunc = st.read("run_1", "sa-1", home=tmp_path)
    assert [m["role"] for m in msgs] == ["user", "assistant", "tool"] and cur == 3 and trunc is False
    assert msgs[1]["tool_calls"][0]["function"] == {"name": "terminal", "arguments": '{"command": "make"}'}
    assert msgs[2]["tool_call_id"] == "c1" and msgs[2]["name"] == "terminal"
    assert all(isinstance(m["timestamp"], float) for m in msgs)
    assert st.read("run_1", "sa-1", after=3, home=tmp_path) == ([], 3, False), "nothing new: cursor unchanged"
    st.append("run_1", "sa-1", [{"role": "assistant", "content": "done"}], home=tmp_path)
    msgs, cur, trunc = st.read("run_1", "sa-1", after=3, home=tmp_path)
    assert [(m["idx"], m["content"]) for m in msgs] == [(4, "done")] and cur == 4 and not trunc
    msgs, cur, _ = st.read("run_1", "sa-1", after=1, home=tmp_path)
    assert [m["idx"] for m in msgs] == [2, 3, 4] and cur == 4


def test_missing_transcript_and_non_messages(tmp_path):
    assert st.read("run_x", "nobody", home=tmp_path) == ([], 0, False)
    assert st.read("run_x", "nobody", after=7, home=tmp_path) == ([], 7, False)
    assert st.append("run_x", "sa", [{"role": "weird"}, "x", None], home=tmp_path) == []
    assert st.append("", "sa", [{"role": "user", "content": "x"}], home=tmp_path) == []
    assert not (tmp_path / "swarm").exists()


def test_last_500_kept_idx_stays_monotonic_and_gaps_say_truncated(tmp_path, monkeypatch):
    st._STATE.clear()
    for i in range(0, 1200, 100):    # 12 batches of 100: compaction runs, one write per batch
        st.append("run_2", "sa-2", [{"role": "assistant", "content": f"m{j}"} for j in range(i, i + 100)], home=tmp_path)
    path = st.path_for("run_2", "sa-2", home=tmp_path)
    lines = path.read_text().splitlines()
    assert st.KEEP <= len(lines) < st.COMPACT_AT, len(lines)
    msgs, cur, trunc = st.read("run_2", "sa-2", home=tmp_path)
    assert len(msgs) == st.KEEP and cur == 1200 and trunc is True
    assert msgs[0]["idx"] == 701 and msgs[-1]["content"] == "m1199"
    # a reader whose cursor fell behind the kept window learns it missed some
    msgs, cur, trunc = st.read("run_2", "sa-2", after=10, home=tmp_path)
    assert trunc is True and msgs[-1]["idx"] == 1200
    # a reader that kept up does not
    msgs, cur, trunc = st.read("run_2", "sa-2", after=1150, home=tmp_path)
    assert [m["idx"] for m in msgs] == list(range(1151, 1201)) and trunc is False
    # a new process (no cache) continues the numbering from the file
    st._STATE.clear()
    (row,) = st.append("run_2", "sa-2", [{"role": "user", "content": "next"}], home=tmp_path)
    assert row["idx"] == 1201


def test_half_written_last_line_is_skipped_and_read_later(tmp_path):
    st.append("run_3", "sa", [{"role": "user", "content": "a"}], home=tmp_path)
    path = st.path_for("run_3", "sa", home=tmp_path)
    with open(path, "a") as f:
        f.write('{"idx":2,"role":"assistant","content":"par')        # the writer is mid-line
    msgs, cur, _ = st.read("run_3", "sa", home=tmp_path)
    assert [m["idx"] for m in msgs] == [1] and cur == 1, "the cursor never passes an unread message"


def test_big_contents_are_clipped_and_paths_are_safe(tmp_path):
    (row,) = st.append("../run", "a/b", [{"role": "tool", "tool_call_id": "c", "content": "x" * 50_000}], home=tmp_path)
    assert len(row["content"]) == st.TOOL_RESULT_MAX
    p = st.path_for("../run", "a/b", home=tmp_path)
    assert p.parent.parent == tmp_path / "swarm" and p.name == "a_b.transcript.jsonl"
    (row,) = st.append("r", "m", [{"role": "user", "content": [{"type": "text", "text": "hi "}, {"type": "image_url"}]}],
                       home=tmp_path)
    assert row["content"] == "hi [image_url]"
    line = st.path_for("r", "m", home=tmp_path).read_text().splitlines()[0]
    assert line.startswith('{"idx":1,') and json.loads(line)["role"] == "user"


def test_home_defaults_to_hermes_home(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    st.append("run_h", "sa", [{"role": "user", "content": "x"}])
    assert (tmp_path / "swarm" / "run_h" / "sa.transcript.jsonl").exists()
    assert st.read("run_h", "sa")[1] == 1
