"""A chat set to Fast keeps every helper on Fast (owner, 2026-11-19; hermes_plugin/model_tiers.cap + delegation_ext.prepare,
docs/SWARM.md §4 "Model per helper"): the model asking `tier: "smart"` in a Fast chat put nearly all of its spend on the
strongest model. Depth 1 and 2, a helper on another computer, a resume re-dispatch, a chat switched mid-run; a Smart chat
keeps the model's choice."""
from __future__ import annotations

import json

from hermes_cloud.hermes_plugin import delegation_ext as dx, model_tiers, remote_child
from tests.test_delegation_ext import Agent, Child, env  # noqa: F401  (fixture + stand-ins)
from tests.test_model_tiers import CFG, TIERS, provider  # noqa: F401  (fixture)

SMART, FAST = TIERS["smart"], TIERS["fast"]


def _tiers(monkeypatch):
    monkeypatch.setattr(model_tiers, "_delegation_config", lambda: {"backends": {"vixi": {"tiers": TIERS}}})


def _root(sid: str, model: str, turn: str = "t1") -> Agent:
    a = Agent(sid, turn=turn)
    a.model = model
    return a


def _build(parent, tasks, prov, tag):
    """What core does after prepare: route each task (the vixi backend), build the child on that model, child_built."""
    kids = []
    for i, t in enumerate(tasks):
        route = prov.route_task({"goal": t["goal"], "index": i, **({"tier": t["tier"]} if t.get("tier") else {})}, CFG)
        c = Child(f"{tag}-{i}", f"sa-{tag}-{i}", depth=parent._delegate_depth + 1)
        c.model = route.get("model") or parent.model   # no model in the route = the parent's own (core's default route)
        dx.child_built(parent, c, t)
        kids.append(c)
    return kids


def _note(session_id: str) -> str | None:
    out = dx.transform_tool_result(tool_name="delegate_task", session_id=session_id, result=json.dumps({"status": "ok"}))
    return json.loads(out).get("model_option") if out else None


# ---------------------------------------------------------------- the rule itself
def test_cap_rule():
    tasks = [{"goal": "a", "tier": "smart"}, {"goal": "b", "tier": "fast"}, {"goal": "c"}]
    assert model_tiers.cap(tasks, "fast", "fast", TIERS) == 1
    assert [t.get("tier") for t in tasks] == ["fast", "fast", None]   # an omitted tier on a Fast parent stays omitted
    smart = [{"goal": "a", "tier": "smart"}, {"goal": "b", "tier": "fast"}, {"goal": "c"}]
    assert model_tiers.cap(smart, "smart", "smart", TIERS) == 0 and smart[0]["tier"] == "smart"   # Smart chat: as asked
    assert model_tiers.cap([{"goal": "a", "tier": "smart"}], None, None, TIERS) == 0     # a chat on no named option
    free = [{"goal": "a", "tier": "fast"}]
    assert model_tiers.cap(free, "fast", "fast", {"fast": FAST}) == 0                   # Free: nothing stronger
    # A helper still on Smart (started before the chat was switched) whose child omits tier would inherit Smart.
    inherit = [{"goal": "a"}]
    assert model_tiers.cap(inherit, "fast", "smart", TIERS) == 1 and inherit[0]["tier"] == "fast"
    assert model_tiers.weakest("smart", "fast") == "fast" and model_tiers.weakest(None, "smart") == "smart"
    assert model_tiers.weakest(None, "other") is None


def test_schema_says_a_fast_chat_keeps_its_helpers_on_fast(provider):
    p, _ = provider
    assert "a chat set to fast keeps every helper on fast" in p.task_parameters(CFG)["tier"]["description"]
    free = {"backends": {"vixi": {"tiers": {"fast": FAST}}}}
    assert "keeps every helper" not in p.task_parameters(free)["tier"]["description"]
    assert p.task_parameters(CFG) == p.task_parameters(CFG)   # still deterministic per config (cached prompt prefix)


def test_picked_reads_the_chats_pick(tmp_path):
    d = tmp_path / ".hermes-cloud"
    d.mkdir()
    (d / "model_choices.json").write_text(json.dumps({"chat-1": {"tier": "fast", "model": FAST}}))
    assert model_tiers.picked("chat-1", tmp_path) == "fast"
    assert model_tiers.picked("chat-2", tmp_path) is None and model_tiers.picked("", tmp_path) is None
    (d / "model_choices.json").write_text("not json")
    assert model_tiers.picked("chat-1", tmp_path) is None


# ---------------------------------------------------------------- through delegate_task's seams
def test_depth_1_fast_chat_runs_a_smart_ask_on_fast_and_says_so(env, monkeypatch, provider):
    _tiers(monkeypatch)
    prov, _ = provider
    root = _root("fast-chat", FAST)
    tasks = [{"goal": "Write the parser", "tier": "smart"}, {"goal": "Write the tests"}]
    assert dx.prepare(root, tasks) is None
    assert tasks[0]["tier"] == "fast" and "tier" not in tasks[1]
    kids = _build(root, tasks, prov, "k")
    assert [c.model for c in kids] == [FAST, FAST]
    assert [c._vixi_member.tier for c in kids] == ["fast", "fast"]       # the card shows what it really runs on
    note = _note("fast-chat")
    assert note and "set to Fast" in note and "1 helper" in note and "claude" not in note.lower()
    assert _note("fast-chat") is None                                    # said once, next to that call's result


def test_smart_chat_keeps_the_models_choice_at_every_depth(env, monkeypatch, provider):
    _tiers(monkeypatch)
    prov, _ = provider
    root = _root("smart-chat", SMART)
    tasks = [{"goal": "Hard analysis", "tier": "smart"}, {"goal": "Look up prices", "tier": "fast"}]
    assert dx.prepare(root, tasks) is None
    assert [t["tier"] for t in tasks] == ["smart", "fast"]
    smart_kid, fast_kid = _build(root, tasks, prov, "s")
    assert (smart_kid.model, fast_kid.model) == (SMART, FAST)
    # A Fast helper of a Smart chat may still start a Smart helper (today's choice).
    deeper = [{"goal": "Review the hard part", "tier": "smart"}]
    assert dx.prepare(fast_kid, deeper) is None and deeper[0]["tier"] == "smart"
    assert _note("smart-chat") is None and _note(fast_kid.session_id) is None


def test_depth_2_helpers_of_a_fast_chat_stay_on_fast(env, monkeypatch, provider):
    _tiers(monkeypatch)
    prov, _ = provider
    root = _root("fast-chat-2", FAST)
    top = [{"goal": "Lead the build", "tier": "smart"}]
    assert dx.prepare(root, top) is None
    (lead,) = _build(root, top, prov, "lead")
    assert lead.model == FAST
    grand = [{"goal": "Write module A", "tier": "smart"}, {"goal": "Write module B"}]
    assert dx.prepare(lead, grand) is None
    assert grand[0]["tier"] == "fast" and "tier" not in grand[1]
    kids = _build(lead, grand, prov, "g")
    assert [c.model for c in kids] == [FAST, FAST] and [c._vixi_member.tier for c in kids] == ["fast", "fast"]
    assert [c._vixi_member.depth for c in kids] == [2, 2]
    assert "1 helper" in (_note(lead.session_id) or "")


def test_switched_to_fast_mid_run_caps_the_helpers_started_from_then_on(env, monkeypatch, provider):
    """A run started in a Smart turn; the person switches the chat to Fast while its helpers work: a helper they start
    afterwards runs on Fast, even one that leaves tier out under a parent still on Smart."""
    _tiers(monkeypatch)
    prov, _ = provider
    root = _root("switch-chat", SMART)
    top = [{"goal": "Lead the work", "tier": "smart"}]
    assert dx.prepare(root, top) is None
    (lead,) = _build(root, top, prov, "sw")
    assert lead.model == SMART
    d = env.tmp / ".hermes-cloud"
    d.mkdir(exist_ok=True)
    (d / "model_choices.json").write_text(json.dumps({"switch-chat": {"tier": "fast", "model": FAST}}))
    grand = [{"goal": "Part one", "tier": "smart"}, {"goal": "Part two"}]
    assert dx.prepare(lead, grand) is None
    assert [t["tier"] for t in grand] == ["fast", "fast"]
    assert [c.model for c in _build(lead, grand, prov, "sw2")] == [FAST, FAST]


def test_a_helper_on_another_computer_runs_the_capped_model(env, monkeypatch, provider):
    """The host runs the model the primary routed (remote_child.spec_for sends the child's model), so the cap holds there."""
    _tiers(monkeypatch)
    prov, _ = provider
    root = _root("fast-chat-remote", FAST)
    tasks = [{"goal": "Build it on the Mac", "node": "Mac", "tier": "smart"}]
    assert dx.prepare(root, tasks) is None and tasks[0]["tier"] == "fast"
    (kid,) = _build(root, tasks, prov, "r")
    kid._vixi_member.remote = "dev-mac"
    spec = remote_child.spec_for(kid, "Build it on the Mac")
    assert spec["model"] == FAST and kid._vixi_member.tier == "fast"


def test_resume_redispatch_in_a_fast_chat_stays_on_fast(env, monkeypatch, provider):
    """After a restart the resume turn re-dispatches interrupted helpers (resume_of): a new root turn, capped the same."""
    _tiers(monkeypatch)
    prov, _ = provider
    first = _root("fast-chat-resume", FAST, turn="t1")
    assert dx.prepare(first, [{"goal": "Long job", "tier": "smart"}]) is None
    _note("fast-chat-resume")
    resumed = _root("fast-chat-resume", FAST, turn="t2")
    tasks = [{"goal": "Long job", "tier": "smart", "resume_of": "sa-old-1"}]
    assert dx.prepare(resumed, tasks) is None
    assert tasks[0]["tier"] == "fast" and tasks[0]["resume_of"] == "sa-old-1"
    (kid,) = _build(resumed, tasks, prov, "re")
    assert kid.model == FAST and kid._vixi_member.resume_of == "sa-old-1" and kid._vixi_member.tier == "fast"


def test_the_cap_never_breaks_delegation(env, monkeypatch):
    monkeypatch.setattr(model_tiers, "cap", lambda *a, **kw: (_ for _ in ()).throw(RuntimeError("boom")))
    tasks = [{"goal": "Anything", "tier": "smart"}]
    assert dx.prepare(_root("any-chat", FAST), tasks) is None and tasks[0]["tier"] == "smart"


def test_a_plan_choice_note_and_the_cap_note_both_reach_the_lead(env, monkeypatch):
    _tiers(monkeypatch)
    monkeypatch.setattr(dx.swarm_choice, "note_for", lambda ch: "[Plan choice] at most 4 helpers")
    root = _root("both-chat", FAST)
    assert dx.prepare(root, [{"goal": "Code it", "tier": "smart"}]) is None
    out = json.loads(dx.transform_tool_result(tool_name="delegate_task", session_id="both-chat",
                                              result=json.dumps({"status": "ok"})))
    assert out["plan_choice"].startswith("[Plan choice]") and "set to Fast" in out["model_option"]
    text = dx.transform_tool_result(tool_name="delegate_task", session_id="x", result="plain")
    assert text == "plain\n\n[Plan choice] at most 4 helpers"
