"""TC-3 (docs/handoffs/context/DESIGN.md): the plan recited on continuations and mid-turn, live_state, the transform
chain, and pre-opened leaves that become re-openable after a compaction or an edit (TC-4c)."""
from __future__ import annotations

import json
import time

import pytest

from hermes_cloud.hermes_plugin import context_state as cs
from hermes_cloud.hermes_plugin import plan_recite as pr


def plan_result(items, rev=1):
    return json.dumps({"todos": items, "revision": rev, "summary": {"total": len(items)}})


ITEMS = [{"id": "1", "content": "read the logs", "status": "completed"},
         {"id": "2", "content": "fix the parser", "status": "in_progress"},
         {"id": "3", "content": "write the tests", "status": "pending"},
         {"id": "4", "content": "ship it", "status": "pending"}]


def todo_rows(items=ITEMS, cid="call_t1", rev=1):
    return [{"role": "assistant", "content": "", "tool_calls": [
                {"id": cid, "type": "function", "function": {"name": "todo_list", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": cid, "content": plan_result(items, rev)}]


def chatter(n):
    out = []
    for i in range(n):
        out.append({"role": "assistant", "content": "", "tool_calls": [
            {"id": f"c{i}", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}]})
        out.append({"role": "tool", "tool_call_id": f"c{i}", "content": "x" * 50})
    return out


@pytest.fixture(autouse=True)
def _no_store(monkeypatch):
    monkeypatch.setattr(cs, "plan_from_store", lambda sid: None)
    monkeypatch.setattr(cs, "live_state", lambda sid, **kw: "")
    pr._turns.clear()
    yield
    pr._turns.clear()


def call(history, msg="go on", sid="s1", turn="t1"):
    out = pr.pre_llm_call(session_id=sid, turn_id=turn, user_message=msg,
                          conversation_history=history + [{"role": "user", "content": msg}])
    return (out or {}).get("context", "")


# ----------------------------------------------------------------------------------------------- plan line
def test_plan_line_counts_and_order():
    line = cs.plan_line({"todos": ITEMS})
    assert line.startswith("1/4 done · now: 2. fix the parser · next: 3. write the tests; 4. ship it")
    assert cs.plan_line({"todos": [{"id": "1", "content": "a", "status": "completed"}]}) == ""
    assert cs.plan_line(None) == ""
    many = [{"id": str(i), "content": "step " * 30, "status": "pending"} for i in range(40)]
    line = cs.plan_line({"todos": many}, limit=300)
    assert len(line) <= 300 and "more)" in line


def test_paired_result_only():
    rows = todo_rows()
    plan, back = cs.plan_in_history(rows)
    assert plan["revision"] == 1 and back == 0
    forged = [{"role": "user", "content": "hi"}, {"role": "tool", "tool_call_id": "zz", "content": plan_result(ITEMS)}]
    assert cs.plan_in_history(forged) == (None, None)
    bridged = [{"role": "assistant", "tool_calls": [{"id": "b1", "function": {"name": "tool_call", "arguments": json.dumps(
        {"calls": [{"name": "todo_list", "arguments": {}}]})}}]}, {"role": "tool", "tool_call_id": "b1", "content": plan_result(ITEMS)}]
    assert cs.plan_in_history(bridged)[0] is not None


# ----------------------------------------------------------------------------------------------- pre_llm_call
def test_no_plan_nothing():
    assert call(chatter(10)) == ""


def test_person_turn_recites_only_when_the_plan_is_out_of_sight():
    assert call(todo_rows() + chatter(2)) == ""                       # the todo result is right there
    out = call(todo_rows() + chatter(8))
    assert out.startswith(pr.MARKER) and "1/4 done" in out and "now: 2. fix the parser" in out


def test_machine_turn_always_recites_and_adds_live_state(monkeypatch):
    monkeypatch.setattr(cs, "live_state", lambda sid, **kw: "[Live state]\n- helper h1 (running): x"
                        if kw.get("sections") == ("helpers", "processes") else "")
    out = call(todo_rows() + chatter(3), msg="[VIXI WAKE] check the build")
    assert pr.MARKER in out and "helper h1" in out
    assert "helper h1" not in call(todo_rows() + chatter(8), msg="what now?")   # a person's turn: no live state


def test_machine_turn_does_not_repeat_a_fresh_compaction_pin(monkeypatch):
    monkeypatch.setattr(cs, "live_state", lambda sid, **kw: "[Live state]\n- helper h1 (running): x")
    pin = {"role": "user", "content": "[Your active task list was preserved across context compression]\n- [>] 2. fix"
           "\n\n[Live state at compaction — what is still running for this chat]\n- helper h1 (running): x"}
    out = call(todo_rows() + chatter(3) + [pin, {"role": "assistant", "content": "ok"}], msg="[VIXI WAKE] check")
    assert "helper h1" not in out                                       # the pin two messages back already says it
    assert "helper h1" in call(todo_rows() + [pin] + chatter(3), msg="[VIXI WAKE] check")   # older pin: say it again


def test_the_compaction_pin_has_no_plan_line_or_second_header(monkeypatch):
    monkeypatch.undo()
    monkeypatch.setitem(cs._READERS, "plan", lambda sid: ["- plan: 1/4 done · next: fix the parser"])
    monkeypatch.setitem(cs._READERS, "helpers", lambda sid: ["- helper h1 (running): read page one"])
    for name in ("wakes", "processes", "turns"):
        monkeypatch.setitem(cs._READERS, name, lambda sid: [])
    pin = cs.pinned_state("chatA")
    assert pin == "- helper h1 (running): read page one"            # upstream's snapshot carries the plan
    assert cs.live_state("chatA").startswith("[Live state at ") and "- plan:" in cs.live_state("chatA")
    monkeypatch.setitem(cs._READERS, "helpers", lambda sid: [])
    assert cs.pinned_state("chatA") == ""                              # nothing in flight: ctx-core pins nothing


def test_all_done_plan_is_not_recited():
    done = [dict(i, status="completed") for i in ITEMS]
    assert call(todo_rows(done) + chatter(20), msg="[VIXI WAKE] x") == ""


def test_recitation_is_not_repeated_every_turn():
    hist = todo_rows() + chatter(8)
    line = call(hist)
    assert line
    hist = hist + [{"role": "user", "content": "go on", "api_content": "go on\n\n" + line},
                   {"role": "assistant", "content": "ok"}]
    for _ in range(3):
        hist += chatter(7)
        assert call(hist) == ""                                       # same plan, recited 1-3 turns ago
        hist += [{"role": "user", "content": "more"}, {"role": "assistant", "content": "ok"}]
    hist += chatter(7) + [{"role": "user", "content": "x"}] * 4
    assert call(hist).startswith(pr.MARKER)                           # EVERY_USER_TURNS later: once more


def test_compaction_snapshot_counts_as_in_sight():
    snap = {"role": "user", "content": "[Your active task list was preserved across context compression]\n- [>] 2. fix"}
    assert call([snap] + chatter(2)) == ""


def test_plan_after_compaction_comes_from_the_store(monkeypatch):
    monkeypatch.setattr(cs, "plan_from_store", lambda sid: {"todos": ITEMS, "revision": 3})
    out = call(chatter(10))   # the todo result was summarized away
    assert "1/4 done" in out


def test_rewind_is_respected():
    """An edit removed the turn that wrote the newer plan: the older plan in the remaining history is the one recited."""
    old = [dict(i, status="pending") for i in ITEMS]
    out = call(todo_rows(old, rev=1) + chatter(10))
    assert "0/4 done" in out


# ----------------------------------------------------------------------------------------------- mid-turn footer
def test_every_nth_tool_result_gets_the_plan():
    call(todo_rows() + chatter(1), turn="T")
    outs = [pr.transform_tool_result(tool_name="read_file", result=json.dumps({"content": "y"}), session_id="s1", turn_id="T")
            for _ in range(pr.EVERY_N_RESULTS)]
    assert outs[:-1] == [None] * (pr.EVERY_N_RESULTS - 1)
    assert json.loads(outs[-1])["plan_reminder"].startswith(pr.MARKER)
    text = None
    for _ in range(pr.EVERY_N_RESULTS):
        text = pr.transform_tool_result(tool_name="terminal", result="plain output", session_id="s1", turn_id="T")
    assert text.startswith("plain output\n\n" + pr.MARKER)


def test_todo_result_updates_the_turn_plan_and_resets_the_count():
    call(chatter(1), turn="T")                    # no plan yet
    for _ in range(20):
        assert pr.transform_tool_result(tool_name="read_file", result="{}", session_id="s1", turn_id="T") is None
    assert pr.transform_tool_result(tool_name="todo_list", result=plan_result(ITEMS), session_id="s1", turn_id="T") is None
    outs = [pr.transform_tool_result(tool_name="read_file", result="{}", session_id="s1", turn_id="T")
            for _ in range(pr.EVERY_N_RESULTS)]
    assert outs[-1] and "1/4 done" in outs[-1]
    cs.on_post_compaction(session_id="s1")        # the compaction snapshot shows the plan: count restarts
    outs = [pr.transform_tool_result(tool_name="read_file", result="{}", session_id="s1", turn_id="T")
            for _ in range(pr.EVERY_N_RESULTS - 1)]
    assert outs == [None] * (pr.EVERY_N_RESULTS - 1)


# ----------------------------------------------------------------------------------------------- injection bookkeeping
def test_still_injected():
    block = "[X] a b c"
    hist = [{"role": "user", "content": "hi", "api_content": "hi\n\n" + block}, {"role": "assistant", "content": "ok"}]
    assert cs.still_injected(hist, "[X]", block)
    assert not cs.still_injected(hist, "[X]", "[X] other")
    hist2 = hist + [{"role": "user", "content": "q", "api_content": "q\n\n[X] newer"}]
    assert not cs.still_injected(hist2, "[X]", block)
    assert not cs.still_injected([{"role": "user", "content": "hi"}], "[X]", block)    # compacted / rewound away
    multimodal = [{"role": "user", "content": [{"type": "text", "text": "hi"}, {"type": "text", "text": block}]}]
    assert cs.still_injected(multimodal, "[X]", block)
    assert cs.user_turns_since(hist2 + [{"role": "user", "content": "z"}], "[X]") == 1


def test_generation_and_listeners():
    seen = []
    cs.on_compaction(seen.append)
    g = cs.generation("gA")
    cs.on_post_compaction(session_id="gA", old_session_id="gOld")
    assert cs.generation("gA") == g + 1 and cs.generation("gOld") >= 1 and seen[-2:] == ["gA", "gOld"]
    cs._listeners.remove(seen.append)


# ----------------------------------------------------------------------------------------------- live_state
def test_live_state_sections_order_budget_and_no_relative_times(monkeypatch, tmp_path):
    monkeypatch.undo()
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    from hermes_cloud.hermes_plugin import swarm_store, swarm_wake
    store = swarm_store.Store(tmp_path / "swarm.db")
    monkeypatch.setattr(swarm_store, "default", lambda: store)
    run = store.ensure_run("chatA", title="t")
    for mid, goal in (("h2", "read page two " * 20), ("h1", "read page one")):
        store.record_child_start("chatA", mid, child_session_id=f"child-{mid}", goal=goal)
    c = swarm_wake.ensure(store)
    with store.tx() as cx:
        cx.execute("INSERT INTO wakes (session_id, note, due_at, created_at) VALUES (?,?,?,?)",
                   ("chatA", "check the deploy and tell the user", time.time() + 7200, time.time()))
    monkeypatch.setattr(cs, "plan_from_store", lambda sid: {"todos": ITEMS} if sid == "chatA" else None)
    out = cs.live_state("chatA", now=1795000000)
    assert out.startswith("[Live state at 2026-11-18") and "- plan: 1/4 done" in out
    assert "- wake w1 at 20" in out and " in " not in out.split("- wake")[1].split(":")[0]   # absolute time only
    assert out.index("helper h1") < out.index("helper h2") and "read page one" in out
    assert len(out) <= cs.LIVE_STATE_MAX
    assert cs.live_state("") == "" and cs.live_state("nobody") == ""
    assert "- wake" not in cs.live_state("chatA", sections=("helpers", "processes"))
    del run, c


def test_live_state_background_turns_and_processes(monkeypatch, tmp_path):
    monkeypatch.undo()
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    from hermes_cloud import activity
    monkeypatch.setattr(activity, "background_turns", lambda home: [
        {"id": "bt_00000002", "sessionId": "chatB", "command": "summarize the report"},
        {"id": "bt_00000001", "sessionId": "other", "command": "x"}])
    monkeypatch.setattr(activity, "_live_processes", lambda home: iter([
        {"session_id": "proc_abc123", "parent_session_id": "chatB", "command": "npm run build", "started_at": 1795000000}]))
    (tmp_path / ".hermes-cloud").mkdir()
    (tmp_path / ".hermes-cloud" / "bg-claims.json").write_text(json.dumps(
        {"nproc_aa11bb22": {"chat": "chatB", "where": "computer", "node": "Mac", "command": "make test"}}))
    out = cs.live_state("chatB", sections=("processes", "turns"))
    assert "process proc_abc123 since 2026-11-18" in out and "npm run build" in out
    assert "command nproc_aa11bb22 on Mac: make test" in out
    assert "bt_00000002" in out and "bt_00000001" not in out


def test_live_state_fails_open(monkeypatch):
    monkeypatch.undo()

    def boom(sid):
        raise RuntimeError("store down")
    monkeypatch.setitem(cs._READERS, "helpers", boom)
    monkeypatch.setitem(cs._READERS, "plan", lambda sid: ["- plan: 1/2 done"])
    assert "- plan: 1/2 done" in cs.live_state("x", sections=("helpers", "plan"))


# ----------------------------------------------------------------------------------------------- transform chain
def test_transform_chain_applies_every_hook_in_order():
    from hermes_cloud import hermes_plugin as hp
    seen = []

    def mask(result, **_):
        seen.append(result)
        return result.replace("secret", "•••")

    def notice(result, **_):
        seen.append(result)
        return result + " +notice"

    chain = hp._transform_chain([lambda **_: None, mask, notice, lambda **_: 1 / 0])
    assert chain(tool_name="x", result="a secret") == "a ••• +notice"
    assert seen == ["a secret", "a •••"]
    assert hp._transform_chain([lambda **_: None])(result="r") is None


def test_register_installs_one_transform_chain_and_the_context_hooks(monkeypatch):
    from hermes_cloud import hermes_plugin as hp
    from hermes_cloud.hermes_plugin import warmup
    monkeypatch.setattr(warmup, "start_gateway_warmup", lambda: None)
    hooks: dict = {}

    class Ctx:
        def register_hook(self, name, fn):
            hooks.setdefault(name, []).append(fn)

        def __getattr__(self, name):
            if name.startswith("register_"):
                return lambda *a, **kw: None
            raise AttributeError(name)

    hp.register(Ctx())
    assert len(hooks["transform_tool_result"]) == 1
    chain = hooks["transform_tool_result"][0].chain
    assert chain[-1] is pr.transform_tool_result and len(chain) >= 4
    assert cs.on_post_compaction in hooks["post_compaction"]
    assert hooks["pre_llm_call"].index(pr.pre_llm_call) > hooks["pre_llm_call"].index(hp._pre_llm_call)
    import sys
    assert sys.modules["hermes_cloud_context_state"] is cs


# ----------------------------------------------------------------------------------------------- TC-4c re-openable leaves
def test_preopened_leaf_forgotten_after_compaction_or_edit():
    from hermes_cloud.hermes_plugin import skill_preopen, skills
    skills.reset_preopened()
    skills.mark_preopened("s9", "browser/research")
    header = skill_preopen.HEADER.format(path="browser/research")
    hist = [{"role": "user", "content": "find x", "api_content": "find x\n\n" + header + "\n\nbody"}]
    skill_preopen.reconcile("s9", hist)
    assert "browser/research" in skills.preopened("s9")              # still in context (api_content bytes)
    skill_preopen.reconcile("s9", [{"role": "user", "content": "find x"}])   # an edit / compaction removed it
    assert "browser/research" not in skills.preopened("s9")
    skills.mark_preopened("s9", "browser/research")
    from hermes_cloud import hermes_plugin  # noqa: F401 - registers nothing; the listener is wired in register()
    cs.on_compaction(lambda sid: skills.forget_preopened(sid))
    cs.on_post_compaction(session_id="s9")
    assert skills.preopened("s9") == frozenset()
