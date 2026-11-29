"""HLP-1 (docs/handoffs/context/DESIGN.md): every helper's whole result is a file; its parent reads a compact view
(valid JSON for a structured answer, ≤ COMPACT_MAX, never above COMPACT_HARD with the approvals list) that says where
the whole result is; nested joined results lose the host-only fields; a member_done wake carries the compact result."""
from __future__ import annotations

import json

import pytest

from hermes_cloud.hermes_plugin import delegation_ext as dx, swarm_a2, swarm_events, swarm_store as ss
from hermes_cloud.swarm import wake

from test_delegation_ext import Agent, Child, FakeStore, _spawn, env  # noqa: F401 - the shared fixture


def _big(n_findings=30, each=1200, summary_len=5000, **extra) -> dict:
    return {"status": "done", "summary": "Linear Standard is $8/seat/month billed yearly. " * (summary_len // 48),
            "findings": [f"finding {i}: " + "detail with $ figures and names " * (each // 32) for i in range(n_findings)],
            "artifacts": [{"path": f"/opt/data/work/table{i}.md", "what": "full table " * 40} for i in range(12)],
            "next_steps": [f"step {i} " * 50 for i in range(9)], "questions": [], **extra}


def _finish(env, summary: str, answers=None, tag="z"):
    parent, (c,) = _spawn([{"goal": "Read the pricing page"}], tag=tag)
    dx.child_started(c, parent, "Read the pricing page")
    entry = {"status": "completed", "summary": summary, "cost_usd": 0.0}
    result = dx.shape_result(entry, "run_aaaaaaaaaaaa", c._vixi_member.member_id, env.tmp, approvals=answers)
    return entry, result, c._vixi_member.member_id


def test_a_small_result_is_kept_whole_and_still_saved(env):
    small = json.dumps({"status": "done", "summary": "Asana Starter is $10.99/seat", "findings": ["a", "b"]})
    entry, result, mid = _finish(env, small)
    assert entry["summary"] == small and result == json.loads(small)
    assert entry["result_ref"] == f"swarm/run_aaaaaaaaaaaa/{mid}.result.txt"
    assert (env.tmp / entry["result_ref"]).read_text() == small


@pytest.mark.parametrize("size", [3_000, 40_000])
def test_a_large_structured_result_becomes_a_valid_compact_json_view(env, size):
    data = _big(summary_len=size // 4, each=size // 30)
    summary = json.dumps(data)
    entry, result, mid = _finish(env, summary)
    view = json.loads(entry["summary"])   # always valid JSON, whatever was cut
    assert len(entry["summary"].encode()) <= dx.COMPACT_MAX
    assert view["status"] == "done" and view["summary"].startswith("Linear Standard is $8/seat")
    assert view["findings"][0].startswith("finding 0:") and 3 <= len(view["findings"]) <= 12
    assert f'board_read(member="{mid}")' in view["full_result"] and str(env.tmp) in view["full_result"]
    assert "cut from this view" in view["omitted"]
    assert (env.tmp / entry["result_ref"]).read_text() == summary   # the whole result, byte for byte
    if len(summary) > dx.LARGE:
        assert result["ref"] == entry["result_ref"] and result["status"] == "done"


def test_the_people_s_answers_to_a_helpers_cards_are_always_in_the_view(env):
    answers = [f"The person denied `rm -rf /tmp/x{i}` on their screen, so it did not run." for i in range(9)]
    entry, _, _ = _finish(env, json.dumps(_big()), answers=answers)
    view = json.loads(entry["summary"])
    assert view["approvals"] == answers[-6:] and len(entry["summary"].encode()) <= dx.COMPACT_HARD
    small, _, _ = _finish(env, json.dumps({"status": "done", "summary": "ok"}), answers=answers[:1], tag="y")
    assert json.loads(small["summary"])["approvals"] == answers[:1]
    text, _, _ = _finish(env, "plain answer " * 2000, answers=answers[:2], tag="x")
    assert text["summary"].rstrip().endswith(answers[1]) and "Approvals (recorded by Vixi" in text["summary"]


def test_a_plain_text_result_keeps_its_opening_and_its_outcome(env):
    body = "\n".join(f"line {i}: notes about the docs page" for i in range(2000)) + "\nCONCLUSION: use plan B"
    entry, result, mid = _finish(env, body)
    s = entry["summary"]
    assert len(s.encode()) <= dx.COMPACT_MAX and s.startswith("line 0:") and s.endswith("CONCLUSION: use plan B")
    assert f'board_read(member="{mid}")' in s and "characters omitted" in s and result["ref"] == entry["result_ref"]


def test_pathological_structures_stay_valid_and_bounded(env):
    data = {f"key{i}": [{"deep": {"deeper": {"deepest": ["x" * 500] * 50}}}] * 30 for i in range(200)}
    data["status"], data["summary"] = "partial", "s" * 9000
    entry, _, _ = _finish(env, json.dumps(data), answers=["The person allowed `ls` once."])
    view = json.loads(entry["summary"])
    assert len(entry["summary"].encode()) <= dx.COMPACT_HARD and view["status"] == "partial"
    assert view["approvals"] == ["The person allowed `ls` once."] and "full_result" in view


def test_the_view_survives_upstreams_summary_cap_untouched(env):
    """Upstream trims summaries over delegation.max_summary_chars head+tail AFTER child_finished: at any cap ≥
    COMPACT_HARD the compact view passes as is (no second spill, no broken JSON)."""
    for data in (_big(), _big(n_findings=200, each=3000, summary_len=50_000)):
        entry, _, _ = _finish(env, json.dumps(data), answers=["x" * 400] * 8)
        assert len(entry["summary"]) <= dx.COMPACT_HARD <= 6_000
        json.loads(entry["summary"])


def test_child_finished_offloads_every_result_and_records_the_view(env):
    parent, (c0,) = _spawn([{"goal": "Read Jira pricing"}])
    dx.child_started(c0, parent, "Read Jira pricing")
    summary = json.dumps(_big())
    entry = {"status": "completed", "summary": summary, "cost_usd": 0.0}
    dx.child_finished(c0, entry)
    fin = [c for c in env.store.calls if c[0] == "finish"][0]
    assert entry["result_ref"].endswith("sa-0-abcd.result.txt") and len(fin[3]) <= 2000
    assert json.loads(entry["summary"])["full_result"]


def test_nested_joined_results_drop_host_only_fields(env):
    joined = {"results": [{"task_index": 0, "status": "completed", "summary": "ok", "tool_trace": [{"tool": "x"}] * 50,
                           "tokens": {"input": 1, "output": 2}, "route": {"backend": "default"}, "model": "m",
                           "cost_status": "estimated", "api_calls": 7, "duration_seconds": 3.2, "cost_usd": 0.01}],
              "total_duration_seconds": 3.3}
    lean = json.loads(dx.transform_tool_result("delegate_task", "sess-x", json.dumps(joined)))
    assert lean["results"][0] == {"task_index": 0, "status": "completed", "summary": "ok", "duration_seconds": 3.2,
                                  "cost_usd": 0.01}
    assert dx.transform_tool_result("delegate_task", "sess-x", json.dumps({"status": "dispatched"})) is None
    assert dx.lean_delegate_result("not json") is None


def test_the_store_row_points_at_every_helpers_result_file(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    s = ss.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(lambda *a: None))
    monkeypatch.setattr(swarm_a2, "_s", lambda: s)
    rid = swarm_a2.record_child_start(None, "root1", "root", "sa-0", "c0", "goal", None, 1, "m", None)
    dx.offload(rid, "sa-0", "whole result", tmp_path)
    swarm_a2.record_child_finish("sa-0", "done", '{"status": "done", "summary": "ok"}', {"status": "done"}, 0.0)
    assert s.get_member(rid, "sa-0")["result_ref"] == dx.result_ref(rid, "sa-0")


def test_a_member_done_wake_carries_the_compact_result_and_where_the_rest_is():
    view = json.dumps({"status": "done", "summary": "Asana Starter $10.99/seat. " * 40, "findings": ["x"] * 8})
    line = wake._result_line({"id": "sa-1", "summary": view})
    assert line.startswith("Asana Starter $10.99/seat.") and line.endswith('(whole result: board_read(member="sa-1"))')
    assert 590 <= len(line.split(" (whole result")[0]) <= 600
    clipped = wake._result_line({"id": "sa-2", "summary": view[:700]})   # the row keeps 2,000 chars of it
    assert clipped.startswith("Asana Starter $10.99/seat.") and '"findings"' not in clipped
    assert wake._result_line({"id": "sa-3", "summary": "plain words"}).startswith("plain words (whole result")


def test_child_finished_puts_the_persons_answers_in_the_bounded_view_once(env):
    """lane prod-fixes' answers (who allowed or denied a helper's cards) ride in the compact view itself: a large result
    keeps them within COMPACT_HARD, and with_answers does not append a second, unbounded copy."""
    parent, (c0,) = _spawn([{"goal": "Tidy the old build"}])
    dx.child_started(c0, parent, "Tidy the old build")
    said = [f"The person denied `rm -rf /tmp/old{i}` on their screen, so it did not run." for i in range(3)]
    c0._vixi_member._vixi_answers = [{"text": t} for t in said]
    entry = {"status": "completed", "summary": json.dumps(_big()), "cost_usd": 0.0}
    dx.child_finished(c0, entry)
    view = json.loads(entry["summary"])
    assert view["approvals"] == said and len(entry["summary"].encode()) <= dx.COMPACT_HARD
    assert entry["summary"].count(said[0]) == 1 and "Approvals (recorded by Vixi" not in entry["summary"]
