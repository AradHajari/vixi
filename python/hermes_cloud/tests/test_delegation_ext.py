"""Swarm extensions of delegate_task (hermes_plugin/delegation_ext.py, docs/SWARM.md §4): schema fields, device binding,
context pack cap, result offload, lineage writes, budget rules, approvals resolved through the root chat. Upstream
(tools.approval, tools.delegate_tool_registry) and lane A1's store are stand-ins here."""
from __future__ import annotations

import importlib.util
import json
import sys
import types
import weakref
from pathlib import Path

import pytest

from hermes_cloud.hermes_plugin import approvals, client, delegation_ext as dx, plan_usage

ROOT = Path(__file__).resolve().parents[3]
PATCHES = ROOT / "images/hermes-user/patches"


def _vixi_swarm():
    spec = importlib.util.spec_from_file_location("vixi_swarm_t", PATCHES / "vixi_swarm.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class FakeStore:
    """Lane A1's store API as the integrator will see it (hermes_cloud.swarm.store)."""

    def __init__(self):
        self.calls: list[tuple] = []
        self.stopped: set[str] = set()   # members whose stop the person asked for (members.stop_requested)
        self.spent = 0.0
        self.budget = 1.0
        self.lineage: dict[str, str] = {}

    def record_child_start(self, run_id, root_session_id, parent_member_id, member_id, child_session_id, goal, node,
                           depth, model, board_item):
        self.calls.append(("start", run_id, root_session_id, parent_member_id, member_id, child_session_id, goal, node,
                           depth, board_item))
        self.lineage[child_session_id] = root_session_id
        return run_id or "run_aaaaaaaaaaaa"

    def record_child_finish(self, member_id, status, summary, result, cost_usd, input_tokens, output_tokens, tool_count):
        self.calls.append(("finish", member_id, status, summary, result, cost_usd, input_tokens, output_tokens, tool_count))

    def lineage_root(self, session_id):
        return self.lineage.get(session_id)

    def stop_requested(self, run_id, member_id):
        return member_id in self.stopped

    def add_spend(self, run_id, usd):
        self.spent += usd
        b = self.budget
        return {"spent": self.spent, "budget": b, "warn": b is not None and self.spent >= 0.8 * b,
                "stop": b is not None and self.spent >= b}

    def get_run(self, run_id):
        return {"run": {"id": run_id}, "members": [], "board": [{"id": "b1", "title": "Build the app", "status": "todo"}]}


class Agent:
    def __init__(self, session_id, depth=0, turn="t1", messages=None):
        self.session_id = session_id
        self._delegate_depth = depth
        self._current_turn_id = turn
        self._session_messages = messages or []
        self.session_estimated_cost_usd = 0.0
        self.model = "gemini-3.8-flash"


class Child(Agent):
    def __init__(self, sid, mid, depth=1):
        super().__init__(sid, depth=depth)
        self._subagent_id = mid
        self._progress_identity_ref = {"session_id": sid}


@pytest.fixture
def env(monkeypatch, tmp_path):
    dx.reset()
    plan_usage.reset()
    st = FakeStore()
    dx.set_store(st)
    events: list[tuple] = []
    dx.set_emitter(lambda root, name, payload: events.append((root, name, payload)))
    steered, interrupted = [], []
    reg = types.ModuleType("tools.delegate_tool_registry")
    reg.steer_subagent = lambda mid, text, **kw: steered.append((mid, text)) or True
    reg.interrupt_subagent = lambda mid: interrupted.append(mid) or True
    tools_pkg = types.ModuleType("tools")
    tools_pkg.__path__ = []
    monkeypatch.setitem(sys.modules, "tools", tools_pkg)
    monkeypatch.setitem(sys.modules, "tools.delegate_tool_registry", reg)
    monkeypatch.setattr(dx, "_release_screen", lambda holder: None)
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    yield types.SimpleNamespace(store=st, events=events, steered=steered, interrupted=interrupted, tmp=tmp_path)
    dx.set_emitter(None)
    dx.set_store(None)
    dx.reset()
    plan_usage.reset()


def _spawn(tasks, parent=None, title=None, output_schema=None, tag="abcd"):
    parent = parent or Agent("root-1", messages=[{"role": "user", "content": "test my app on my Mac and my PC"}])
    assert dx.prepare(parent, tasks, run_title=title, output_schema=output_schema) is None
    kids = []
    for i, t in enumerate(tasks):
        c = Child(f"child-{i}" if tag == "abcd" else f"child-{tag}-{i}", f"sa-{i}-{tag}", depth=getattr(parent, "_delegate_depth", 0) + 1)
        dx.child_built(parent, c, t)
        kids.append(c)
    return parent, kids


# ---------------------------------------------------------------- schema
def test_schema_fields_and_description():
    vs = _vixi_swarm()
    assert set(vs.TASK_FIELDS) == {"title", "node", "board_item", "budget_usd", "timeout_s", "resume_of"}
    assert set(vs.TOP_FIELDS) == {"run_title", "budget_usd"}
    assert vs.TASK_FIELDS["budget_usd"]["type"] == "number" and vs.TASK_FIELDS["timeout_s"]["type"] == "integer"
    assert "`node`" in vs.DESCRIPTION_ADDENDUM and "wait_for_message" in vs.DESCRIPTION_ADDENDUM
    assert "{" not in vs.QUESTIONS_NEW  # it sits in a str.format()ed head


def test_dispatcher_is_fail_soft():
    vs = _vixi_swarm()
    assert vs.prepare(object(), []) is None and vs.child_started(object(), object(), "g") == "g"
    assert vs.approval_callback() is None

    class Boom:
        def __getattr__(self, name):
            def f(*a, **k):
                raise RuntimeError("x")
            return f
    vs.install(Boom())
    assert vs.prepare(object(), []) is None and vs.child_started(object(), object(), "goal") == "goal"
    vs.child_finished(object(), {}), vs.child_ended(object())
    vs.install(dx)
    assert vs.child_started(object(), object(), "goal") == "goal"  # no member: unchanged


# ---------------------------------------------------------------- prepare / default schema
def test_prepare_normalises_and_adds_default_schema(env):
    tasks = [{"goal": "Build the app on the Mac", "node": " Alex's Mac ", "budget_usd": "2", "timeout_s": 5},
             {"goal": "Test the app on the PC", "node": "", "board_item": "b2", "output_schema": {"type": "object"}}]
    parent, _ = _spawn(tasks, title="Test my app")
    assert tasks[0]["node"] == "Alex's Mac" and tasks[0]["budget_usd"] == 2.0 and tasks[0]["timeout_s"] == 30
    assert tasks[0]["output_schema"] == dx.DEFAULT_OUTPUT_SCHEMA
    assert "node" not in tasks[1] and tasks[1]["output_schema"] == {"type": "object"}
    run = parent._vixi_swarm_run
    # QA-014: a per-task cap caps that child only; the run itself has no budget (the plan's daily allowance applies)
    assert run.title == "Test my app" and run.budget is None and len(run.members) == 2
    single = [{"goal": "one thing"}]
    dx.prepare(Agent("root-2"), single, output_schema={"type": "object"})
    assert "output_schema" not in single[0]   # the top-level schema of a single task wins
    # same turn -> same run; a stopped run refuses new spawns
    assert dx.prepare(parent, [{"goal": "more work here"}]) is None and parent._vixi_swarm_run is run
    run.stopped = True
    assert dx.prepare(parent, [{"goal": "more work here"}]) == dx.PAUSED_TEXT


def test_call_id_and_top_level_budget_reach_the_run(env):
    metas = []
    env.store.set_run_meta = lambda run_id, **kw: metas.append((run_id, kw))
    parent = Agent("root-9", messages=[{"role": "user", "content": "go"}])
    parent._vixi_delegate_call = {"call_id": "call_abc", "budget_usd": 2}   # p08's inline executor sets this
    parent, (kid,) = _spawn([{"goal": "Research pricing pages"}], parent=parent, tag="cid")
    run = parent._vixi_swarm_run
    assert run.call_id == "call_abc" and run.budget == 2.0 and parent._vixi_delegate_call is None
    dx.child_started(kid, parent, "Research pricing pages")
    assert metas and metas[0][1]["call_id"] == "call_abc" and metas[0][1]["budget_usd"] == 2.0



def test_call_id_from_pre_tool_call_on_the_sequential_path(env):
    """The sequential executor calls _dispatch_delegate_task directly (no inline executor): the hook's tool_call_id and
    args still reach the run."""
    parent = Agent("root-10", messages=[{"role": "user", "content": "go"}])
    dx.pre_tool_call(tool_name="delegate_task", session_id="root-10", args={"tasks": [], "budget_usd": 3},
                     tool_call_id="toolu_seq")
    parent, (kid,) = _spawn([{"goal": "Research pricing pages"}], parent=parent, tag="seq")
    run = parent._vixi_swarm_run
    assert run.call_id == "toolu_seq" and run.budget == 3.0
    assert dx.step_label("terminal", {"command": "sleep  3"}) == "terminal: sleep 3"

# ---------------------------------------------------------------- binding
def test_binding_precedence(env):
    _, (mac, pc) = _spawn([{"goal": "Build on the Mac", "node": "Mac"}, {"goal": "Test on the PC"}])
    dx._NODES_CACHE[:] = [1e18, [{"id": "dev1", "name": "Mac", "browser": None},
                                 {"id": "dev2", "name": "Chrome", "browser": {"kind": "chrome"}}]]
    m = dx.member_for("child-0")
    assert dx.binding(m, "node_run", {"command": "ls"}) == {"node": "Mac"}
    assert dx.binding(m, "node_run", {"command": "ls", "node": "PC"}) == {}          # explicit wins
    assert dx.binding(m, "computer_use", {"action": "click"}) == {"node": "Mac", "holder_goal": "Build on the Mac"}
    assert dx.binding(m, "user_browser_click", {}) == {"holder_goal": "Build on the Mac"}  # Mac is no browser host
    m.node = "Chrome"
    assert dx.binding(m, "user_browser_tabs", {}) == {"browser": "Chrome"}
    assert dx.binding(m, "user_browser_tabs", {"browser": "safari"}) == {}
    args = {"command": "ls"}
    m.node = "Mac"
    out = dx.pre_tool_call("node_run", "child-0", args)
    assert out == {"action": "modify", "args": {"node": "Mac"}} and args["node"] == "Mac"
    assert dx.pre_tool_call("node_run", "child-1", {"command": "ls"}) is None        # unbound child
    root_args = {"action": "click", "holder_goal": "spoofed"}
    assert dx.pre_tool_call("computer_use", "root-1", root_args) is None and "holder_goal" not in root_args
    listing = json.dumps({"nodes": [{"id": "dev2", "name": "PC"}, {"id": "dev1", "name": "Mac"}]})
    shown = json.loads(dx.transform_tool_result(tool_name="nodes_list", session_id="child-0", result=listing))
    assert [n["name"] for n in shown["nodes"]] == ["Mac", "PC"] and shown["your_device"] == "Mac"
    assert dx.transform_tool_result(tool_name="nodes_list", session_id="child-1", result=listing) is None


# ---------------------------------------------------------------- waiting (review #33)
def test_helpers_are_taught_from_for_a_teammates_message_and_until_for_a_finish_or_a_time():
    """COORDINATION and craft/planning sent helpers to until-waits "for a teammate", which ordinary mail never ends."""
    t = dx.COORDINATION
    assert "To wait for a teammate, a board item or a helper finishing, call wait_for_message(until=" not in t
    assert "from=<id>" in t and "until=" in t and "mail: {from" in t and 'from="root"' in t and "unread" in t
    skill = (ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/skills/craft/planning/SKILL.md").read_text()
    assert "wait_for_message(from=" in skill and "until={member_done" in skill
    assert "A child needing another's output calls `wait_for_message(until=...)`" not in skill


# ---------------------------------------------------------------- context pack
def test_context_pack_is_capped():
    members = [{"id": f"sa-{i}", "goal": "g" * 300, "node": "Mac"} for i in range(30)]
    board = [{"id": f"b{i}", "title": "t" * 200, "status": "todo"} for i in range(200)]
    recent = [("user", "u" * 2000), ("assistant", "a" * 2000)] * 10
    text = dx.build_context_pack(run_id="run_x", member_id="sa-0", members=members, request="r" * 5000, recent=recent,
                                 device={"name": "Mac", "os": "macos", "online": True, "computer_control_supported": True,
                                         "workspaces": ["/Users/a/dev"]}, board=board, board_item="b1")
    assert len(text) <= dx.PACK_MAX_CHARS
    assert text.startswith("RUN CONTEXT (run run_x; you are member sa-0, owner of board item b1)")
    assert "Your device: Mac (macos, online, screen control available)" in text and "wait_for_message" in text
    assert "big outputs" in text.lower()
    small = dx.build_context_pack(run_id="run_x", member_id="sa-0", members=[], board=board[:3])
    assert "Board:\n- b0 [todo]" in small
    assert dx.SOURCED in text and dx.SOURCED in small   # every helper quotes the line each extracted value comes from


def test_recent_turns_reads_text_only():
    req, recent = dx.recent_turns([{"role": "user", "content": "first"}, {"role": "tool", "content": "x"},
                                   {"role": "assistant", "content": [{"type": "text", "text": "ok"}]},
                                   {"role": "user", "content": "do it on my PC"}])
    assert req == "do it on my PC" and recent == [("user", "first"), ("assistant", "ok"), ("user", "do it on my PC")]


# ---------------------------------------------------------------- lifecycle: lineage, pack, offload
def test_lineage_pack_and_offload(env):
    parent, (c0, c1) = _spawn([{"goal": "Build on the Mac", "node": "Mac", "board_item": "b1"},
                                {"goal": "Test on the PC", "node": "PC"}])
    dx._NODES_CACHE[:] = [1e18, []]
    goal = dx.child_started(c0, parent, "Build on the Mac")
    assert goal.startswith("RUN CONTEXT (run run_aaaaaaaaaaaa; you are member sa-0-abcd, owner of board item b1)")
    assert goal.endswith("YOUR TASK:\nBuild on the Mac") and "sa-1-abcd: Test on the PC (on PC)" in goal
    assert "test my app on my Mac and my PC" in goal and "b1 [doing] Build the app (YOURS)" in goal and "Board item b1 is assigned to you" in goal
    dx.child_started(c1, parent, "Test on the PC")
    starts = [c for c in env.store.calls if c[0] == "start"]
    assert starts[0][1] is None and starts[1][1] == "run_aaaaaaaaaaaa"   # one run for the batch
    assert starts[0][2:] == ("root-1", "root", "sa-0-abcd", "child-0", "Build on the Mac", "Mac", 1, "b1")
    assert c0._progress_identity_ref == {"session_id": "child-0", "member_id": "sa-0-abcd", "node": "Mac",
                                         "board_item": "b1", "swarm_run_id": "run_aaaaaaaaaaaa"}
    big = json.dumps({"status": "done", "summary": "built it", "findings": ["x" * 20000]})
    entry = {"status": "completed", "summary": big, "cost_usd": 0.1, "tokens": {"input": 10, "output": 5}}
    dx.child_finished(c0, entry)
    assert entry["result_ref"] == "swarm/run_aaaaaaaaaaaa/sa-0-abcd.result.txt"
    view = json.loads(entry["summary"])   # HLP-1: the parent reads a compact, valid JSON view; the file has it all
    assert (env.tmp / entry["result_ref"]).read_text() == big and view["summary"] == "built it"
    assert view["full_result"].startswith('board_read(member="sa-0-abcd")') and len(entry["summary"]) <= dx.COMPACT_MAX
    fin = [c for c in env.store.calls if c[0] == "finish"][0]
    assert fin[1:3] == ("sa-0-abcd", "done") and fin[4] == {"ref": entry["result_ref"], "preview": "built it", "status": "done", "summary": "built it"}
    assert fin[5:8] == (0.1, 10, 5)
    small = {"status": "completed", "summary": json.dumps({"status": "partial", "summary": "half"}), "cost_usd": 0.0}
    dx.child_finished(c1, small)
    assert small["result_ref"].endswith("sa-1-abcd.result.txt") and [c for c in env.store.calls if c[0] == "finish"][1][4]["status"] == "partial"
    dx.child_finished(c1, small)   # once only
    assert len([c for c in env.store.calls if c[0] == "finish"]) == 2


def test_a_remote_helpers_result_says_which_computer_it_ran_on(env):
    parent, (c0, c1) = _spawn([{"goal": "Build on the Mac", "node": "Mac"}, {"goal": "Search"}])
    dx.child_started(c0, parent, "Build on the Mac")
    dx.child_started(c1, parent, "Search")
    c0._vixi_member.remote = "dev-mac-id"     # place() put its loop on that computer
    assert dx.is_remote(c0) and not dx.is_remote(c1)
    remote, local = {"status": "completed", "summary": "built"}, {"status": "completed", "summary": "found"}
    dx.child_finished(c0, remote)
    dx.child_finished(c1, local)
    assert remote["ran_on"] == "Mac" and "ran_on" not in local
    fin = [c for c in env.store.calls if c[0] == "finish"]
    assert fin[0][4]["ran_on"] == "Mac" and "ran_on" not in fin[1][4]


def test_child_without_result_is_recorded_failed_and_grandchild_cost_not_doubled(env):
    parent, (c0,) = _spawn([{"goal": "Orchestrate the research"}])
    dx.child_started(c0, parent, "Orchestrate the research")
    _, (g0,) = _spawn([{"goal": "Research company A"}], parent=c0, tag="ffff")
    dx.child_started(g0, c0, "Research company A")
    assert [c for c in env.store.calls if c[0] == "start"][1][3] == "sa-0-abcd"   # parent member recorded
    dx.child_finished(g0, {"status": "completed", "summary": "A", "cost_usd": 0.2})
    c0.session_estimated_cost_usd = 0.5   # includes the grandchild's 0.2 (upstream folds it in)
    dx.child_ended(c0)
    fins = [c for c in env.store.calls if c[0] == "finish"]
    assert fins[1][1:3] == ("sa-0-abcd", "failed") and fins[1][5] == pytest.approx(0.3)
    assert env.store.spent == pytest.approx(0.5)


def test_nested_helper_spend_counts_once_when_upstream_has_no_price(env):
    """QA-040: behind the proxy the cost is the child's OWN token counters; its helper's tokens are not in them, so the
    grandchild's cost is added on top (it was subtracted before: the run showed 54 % of the real spend)."""
    parent, (c0,) = _spawn([{"goal": "Orchestrate the research"}])
    dx.child_started(c0, parent, "Orchestrate the research")
    _, (g0,) = _spawn([{"goal": "Research company A"}], parent=c0, tag="ffff")
    dx.child_started(g0, c0, "Research company A")
    for a, (i, o) in ((g0, (900_000, 100_000)), (c0, (40_000, 10_000))):
        a.session_input_tokens, a.session_output_tokens, a.session_estimated_cost_usd = i, o, 0.0
    price = dx.MODEL_PRICES["gemini-4-carbon"]
    own = lambda i, o: (i * price["input"] + o * price["output"]) / 1e6   # noqa: E731
    g0.model = c0.model = "gemini-4-carbon"
    dx.child_finished(g0, {"status": "completed", "summary": "A", "cost_usd": 0.0})
    dx.child_finished(c0, {"status": "completed", "summary": "done", "cost_usd": 0.0})
    assert env.store.spent == pytest.approx(own(900_000, 100_000) + own(40_000, 10_000))


def test_helper_model_calls_carry_spend_tags(env):
    """QA-042: p22 sends these as LiteLLM spend-log metadata so Usage counts the helper's calls as helpers."""
    parent, (c0,) = _spawn([{"goal": "Research company A"}])
    dx.child_started(c0, parent, "g")
    t = c0._vixi_spend_tags
    assert t["kind"] == "helper" and t["session"] == c0.session_id and t["parent"] == parent.session_id and t["run"]


# ---------------------------------------------------------------- budget
def test_budget_warn_then_stop_steer_then_interrupt(env):
    parent, (c0, c1) = _spawn([{"goal": "Research company A"}, {"goal": "Research company B"}])
    for c in (c0, c1):
        dx.child_started(c, parent, "g")
    run = parent._vixi_swarm_run
    run.budget = env.store.budget = 1.0
    dx.child_finished(c1, {"status": "completed", "summary": "B", "cost_usd": 0.85})
    assert run.warned and not run.stopped
    assert [e[2]["level"] for e in env.events if e[1] == "swarm.notice"] == ["info"]
    c0.session_estimated_cost_usd = 0.2   # live spend crosses 100 %
    m0 = dx.member_for("child-0")
    assert dx.pre_tool_call("web_search", "child-0", {}) is None
    assert run.stopped and env.steered == [("sa-0-abcd", dx.WRAP_UP_TEXT)]
    assert dx.prepare(parent, [{"goal": "Research company C"}]) == dx.PAUSED_TEXT
    run.last_tick = 0
    assert dx.pre_tool_call("web_search", "child-0", {}) is None
    run.last_tick = 0
    assert dx.pre_tool_call("web_search", "child-0", {}) is None
    out = dx.pre_tool_call("web_search", "child-0", {})
    assert out == {"action": "block", "message": dx.STOPPED_TEXT} and env.interrupted == ["sa-0-abcd"]
    assert m0.wrap_up_at == 1 and len(env.steered) == 1
    dx.child_finished(c0, {"status": "interrupted", "summary": "partial", "cost_usd": 0.2})
    assert [c for c in env.store.calls if c[0] == "finish"][-1][2] == "stopped"


def test_no_run_budget_by_default_helpers_use_the_plan_allowance(env):
    """QA-014: no fixed 5 / 0.50 USD team budget. A run nobody capped never warns, pauses or wraps up on its own spend;
    the plan's daily allowance (the whole chat) is the limit, enforced by the sidecar and the model proxy."""
    parent, (c0,) = _spawn([{"goal": "Research the Canadian economy"}])
    dx.child_started(c0, parent, "g")
    run = parent._vixi_swarm_run
    assert run.budget is None
    env.store.budget = None
    dx.child_finished(c0, {"status": "completed", "summary": "done", "cost_usd": 9.45})   # the owner's whole day
    assert dx.prepare(parent, [{"goal": "Go deeper on housing"}]) is None
    assert not run.warned and not run.stopped and env.steered == []
    assert [e for e in env.events if e[1] == "swarm.notice"] == []


def test_prepare_refuses_new_helpers_when_the_plan_allowance_is_used_up(env, monkeypatch):
    msg = "You've used today's AI allowance on the Free plan, so Vixi stopped this chat and its helpers."
    monkeypatch.setattr(client, "call", lambda method, path, body=None, timeout=30.0: (
        (200, {"usage": {"reached": True, "message": msg, "scope": "plan", "fraction": 1}}) if path == "/usage" else (404, {})))
    plan_usage.reset()
    assert dx.prepare(Agent("root-limit"), [{"goal": "Research company A"}]) == msg


def test_flags_from_store_and_member_cap(env):
    parent, (c0,) = _spawn([{"goal": "Research company A", "budget_usd": 0.1}])
    dx.child_started(c0, parent, "g")
    run = parent._vixi_swarm_run
    assert dx.evaluate(run, 0.0, {"warn": True, "stop": False})["warn"] and run.warned
    c0.session_estimated_cost_usd = 0.15
    dx.tick(run, force=True)
    assert env.steered == [("sa-0-abcd", dx.MEMBER_WRAP_UP_TEXT)] and not run.stopped



def test_wrapped_up_helper_that_says_partial_is_stopped(env):
    parent, (c0, c1) = _spawn([{"goal": "Report on Paris"}, {"goal": "Report on Rome"}])
    dx.child_started(c0, parent, "g")
    dx.child_started(c1, parent, "g")
    run = parent._vixi_swarm_run
    dx.evaluate(run, 0.0, {"warn": True, "stop": True})   # budget used up: both steered to wrap up
    dx.child_finished(c0, {"status": "completed", "summary": '{"status": "partial", "summary": "half the report"}'})
    dx.child_finished(c1, {"status": "completed", "summary": '{"status": "done", "summary": "whole report"}'})
    assert [c[2] for c in env.store.calls if c[0] == "finish"][-2:] == ["stopped", "done"]


# ---------------------------------------------------------------- approvals through the root chat
def test_approval_state_reads_the_root_chat(env, monkeypatch):
    _, (c0,) = _spawn([{"goal": "Build on the Mac"}])
    asked = []

    def call(method, path, body=None, timeout=30.0):
        asked.append(path)
        return 200, {"mode": "manual", "sessionMode": "auto", "effective": "auto", "autoAllow": ["install"]}
    monkeypatch.setattr(client, "call", call)
    approvals._cache.clear()
    assert approvals.is_auto("child-0") and approvals.auto_allowed("child-0", "install")
    assert set(asked) == {"/approval-override?session=root-1"}   # (a yes from auto_allowed reads the root again)
    env.store.lineage["child-x"] = "root-9"   # a child known only to the store (another process, a restart)
    assert dx.resolve_root("child-x") == "root-9" and dx.resolve_root("root-1") == "root-1"


def _fake_upstream(monkeypatch):
    """tools.approval / tools.approval_context stand-ins: per-key queues, notifiers and settle observers."""
    up = types.ModuleType("tools.approval")
    up._gateway_notify_cbs, up._gateway_queues, observers = {}, {}, {}
    up.register_gateway_notify = lambda key, cb: up._gateway_notify_cbs.__setitem__(key, cb)
    up.unregister_gateway_notify = lambda key: up._gateway_notify_cbs.pop(key, None)
    resolved = []

    def resolve(session_key, choice, resolve_all=False, reason=None, request_id=None):
        q = up._gateway_queues.get(session_key, [])
        hit = [d for d in q if request_id in (None, d["request_id"])][:None if resolve_all else 1]
        for d in hit:
            q.remove(d)
            resolved.append((session_key, choice, d["request_id"]))
        return len(hit)
    up.resolve_gateway_approval = resolve
    up.list_gateway_approvals = lambda key: [dict(d) for d in up._gateway_queues.get(key, [])]
    up.observe_gateway_settle = lambda key, rid, fn: observers.__setitem__(rid, fn) or True
    ctx = types.ModuleType("tools.approval_context")
    import contextvars
    ctx._approval_session_key = contextvars.ContextVar("k", default="")
    ctx.set_current_session_key = lambda k: ctx._approval_session_key.set(k)
    ctx.get_current_session_key = lambda default="default": ctx._approval_session_key.get() or default
    monkeypatch.setitem(sys.modules, "tools.approval", up)
    monkeypatch.setitem(sys.modules, "tools.approval_context", ctx)
    monkeypatch.setitem(sys.modules, "gateway.platforms.api_server", None)

    def ask(key, data):
        """What upstream's _await_gateway_decision does: queue the ask on its key, then call the key's notifier."""
        up._gateway_queues.setdefault(key, []).append(dict(data))
        up._gateway_notify_cbs[key](dict(data))
    return types.SimpleNamespace(up=up, ctx=ctx, resolved=resolved, observers=observers, ask=ask)


def test_child_asks_land_in_the_root_chat_and_are_answered_on_the_swarm_channel(env, monkeypatch):
    """QA-012: a helper's card never goes through the root turn's notifier. The session authority registered that prompt
    fenced to the root turn's generation and the ROOT approval queue, so the next snapshot dropped it and every tap was a
    409 "expired". The card is the helper's own: in the root chat (live run or journal), answered by request id on the
    swarm channel, and its answer (or its end) is journaled for every device."""
    f = _fake_upstream(monkeypatch)
    f.ctx.set_current_session_key("run_root")          # the root turn's approval key, inherited by the child
    parent, (c0,) = _spawn([{"goal": "Build on the Mac", "node": "Mac"}])
    dx.child_started(c0, parent, "Build on the Mac")
    assert f.ctx.get_current_session_key() == "swarm:sa-0-abcd" and "swarm:sa-0-abcd" in f.up._gateway_notify_cbs
    # the root turn is live: its notifier is NOT used; the card goes on the root chat's live run, labelled
    root_turn = []
    f.up._gateway_notify_cbs["run_root"] = root_turn.append
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live" if session == "root-1" else None)
    f.ask("swarm:sa-0-abcd", {"request_id": "rq1", "command": "rm -rf build", "description": "recursive delete",
                              "allow_permanent": False})
    assert root_turn == []
    req = next(e for e in env.events if e[1] == "approval.request")
    assert req[0] == "root-1" and req[2]["run_id"] == "run_live" and req[2]["request_id"] == "rq1"
    assert req[2]["description"] == "Helper “Build on the Mac” on Mac: recursive delete"
    assert req[2]["swarm"]["member_id"] == "sa-0-abcd" and req[2]["swarm"]["run_id"]
    assert ("root-1", "swarm.notice") in [(e[0], e[1]) for e in env.events]
    assert dx.pending_approvals("root-1")[0]["member_id"] == "sa-0-abcd"
    # answered on the swarm channel (the sidecar routes the chat card's POST there): the helper's own queue, journaled
    assert dx.resolve_approval("rq1", "once", via="timer", after_s=20) == 1
    assert f.resolved[-1] == ("swarm:sa-0-abcd", "once", "rq1")
    resp = [e for e in env.events if e[1] == "approval.responded"]
    ref = {"run_id": "run_aaaaaaaaaaaa", "member_id": "sa-0-abcd"}
    assert resp and resp[-1][0] == "root-1" and resp[-1][2] == {"request_id": "rq1", "choice": "once", "run_id": "run_live",
                                                                  "via": "timer", "after_s": 20, "swarm": ref}
    f.observers["rq1"]("resolved")                    # the wait ended because of that answer: nothing more to say
    assert [e[1] for e in env.events].count("approval.expired") == 0
    assert dx.resolve_approval("rq1", "once") == 0 and dx.resolve_approval("nope", "once") == 0
    # no live root run (the turn ended long ago): the card is stamped with a run that resolves to the chat (never the
    # inherited approval key, a session key after the turn: root-cause bug 3); a timeout is journaled with swarm{}
    monkeypatch.setattr(dx, "_live_run", lambda session: None)
    monkeypatch.setattr(dx, "_last_api_run", lambda session: "run_api_last" if session == "root-1" else None)
    f.ask("swarm:sa-0-abcd", {"request_id": "rq2", "command": "x", "description": "d"})
    req2 = [e for e in env.events if e[1] == "approval.request"][-1]
    assert req2[2]["run_id"] == "run_api_last"
    f.observers["rq2"]("timeout")
    assert [e[2] for e in env.events if e[1] == "approval.expired"] == [
        {"request_id": "rq2", "run_id": "run_api_last", "reason": "timeout", "swarm": ref}]
    monkeypatch.setattr(dx, "_last_api_run", lambda session: None)
    f.ask("swarm:sa-0-abcd", {"request_id": "rq3", "command": "x", "description": "d"})
    assert [e for e in env.events if e[1] == "approval.request"][-1][2]["run_id"] == "swarm:run_aaaaaaaaaaaa"
    # the CLI-style callback waits on the child's own key
    f.up._await_gateway_decision = lambda key, cb, data: {"resolved": True, "choice": "once", "key": key}
    cb = dx.approval_callback()
    assert cb("rm -rf x", "delete") == "once"
    f.up._await_gateway_decision = lambda key, cb, data: {"resolved": False, "choice": None}
    assert cb("rm -rf x", "delete") == "deny"
    dx.child_ended(c0)
    assert f.ctx.get_current_session_key() == "run_root" and "swarm:sa-0-abcd" not in f.up._gateway_notify_cbs
    assert dx.approval_callback() is None


def test_a_helpers_helper_asks_once_labelled_and_is_answered_on_its_own_queue(env, monkeypatch):
    """The owner's chat showed 'Helper “A”: Helper “B”: ...', and the outer helper's notifier overwrote the request's key,
    so an answer went to the OUTER helper's queue and resolved nothing."""
    f = _fake_upstream(monkeypatch)
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live")
    f.ctx.set_current_session_key("run_root")
    parent, (outer,) = _spawn([{"goal": "Data analyst"}])
    dx.child_started(outer, parent, "Data analyst")
    _, (inner,) = _spawn([{"goal": "Collect GDP data"}], parent=outer, tag="in")
    dx.child_started(inner, outer, "Collect GDP data")
    f.ask("swarm:sa-0-in", {"request_id": "rq9", "command": "curl", "description": "upload"})
    (req,) = [e[2] for e in env.events if e[1] == "approval.request"]
    assert req["description"] == "Helper “Collect GDP data”: upload" and req["swarm"]["member_id"] == "sa-0-in"
    # its place in the tree (§14.1): the root's direct helper first, the asker last
    assert [p["member_id"] for p in req["swarm"]["path"]] == ["sa-0-abcd", "sa-0-in"]
    assert req["swarm"]["depth"] == 2 and req["swarm"]["parent_id"] == "sa-0-abcd"
    assert req["swarm"]["child_session_id"] == "child-in-0"
    row = dx.pending_approvals("root-1")
    assert [(r["request_id"], r["depth"], r["parent_id"], r["chat_run_id"]) for r in row] == [("rq9", 2, "sa-0-abcd", "run_live")]
    assert len(f.observers) == 1                       # the settle is observed once (by the emitting notifier)
    assert dx.resolve_approval("rq9", "session") == 1 and f.resolved[-1] == ("swarm:sa-0-in", "session", "rq9")
    f.observers["rq9"]("resolved")
    assert [e[1] for e in env.events].count("approval.responded") == 1


def test_a_helper_cards_headline_is_the_same_before_and_after_the_answer(env, monkeypatch):
    """Prod QA (ask 416f9c81): the settled card said "Delete in root path" (upstream's raw words for any rm of an absolute
    path) instead of "Delete /tmp/qa-beta-1a02": the journaled card and the run snapshot carried the raw description while
    the live card and GET asks carried the structured headline. Every source now carries the same {id, target}."""
    from hermes_cloud.swarm import asks
    f = _fake_upstream(monkeypatch)
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live")
    f.ctx.set_current_session_key("run_root")
    parent, (c0,) = _spawn([{"goal": "Tidy my scratch folders"}])
    dx.child_started(c0, parent, "Tidy my scratch folders")
    want = {"id": "deleteAt", "target": "/tmp/qa-beta-1a02"}
    for rid, choice, via in (("rqA", "once", None), ("rqD", "deny", None), ("rqT", "once", "timer")):
        f.ask("swarm:sa-0-abcd", {"request_id": rid, "command": "rm -rf /tmp/qa-beta-1a02",
                                  "description": "delete in root path", "pattern_key": "delete in root path"})
        req = [e[2] for e in env.events if e[1] == "approval.request"][-1]
        assert req["what"] == want                                                   # the journaled card (every screen)
        assert asks.approval_ask("root-1", req, 1.0)["what"] == want                 # GET asks / swarm.ask
        assert [r["what"] for r in dx.pending_approvals("root-1")] == [want]         # the run snapshot's approvals
        assert dx.resolve_approval(rid, choice, via=via, after_s=20 if via else None) == 1
        f.observers[rid]("resolved")
        assert dx.pending_approvals("root-1") == []
    # a card no rule names keeps its plain text, as before
    f.ask("swarm:sa-0-abcd", {"request_id": "rqP", "command": "", "description": "do a thing"})
    assert [e[2] for e in env.events if e[1] == "approval.request"][-1]["what"] == "do a thing"


def test_who_answered_a_helpers_card_is_said_plainly_to_the_helper_and_to_its_parent(env, monkeypatch):
    """Prod QA (run_a887146d3c70): after the person denied a helper's rm, Vixi said "I can't tell whether you declined it
    or it was refused another way". The parent now gets the answers as facts in the helper's result, and the helper's own
    tool result says who decided (upstream says "approved by the user" for a timer allow too)."""
    f = _fake_upstream(monkeypatch)
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live")
    f.ctx.set_current_session_key("run_root")
    parent, (c0,) = _spawn([{"goal": "Tidy my scratch folders"}])
    dx.child_started(c0, parent, "Tidy my scratch folders")
    sid = c0.session_id

    def ask(rid, cmd):
        f.ask("swarm:sa-0-abcd", {"request_id": rid, "command": cmd, "description": "delete in root path"})

    # the person allows: upstream's words are right, left alone
    ask("r1", "rm -rf /tmp/qa-alpha-1a02")
    assert dx.resolve_approval("r1", "once") == 1
    ok = '{"output": "", "approval": "Command required approval (delete in root path) and was approved by the user."}'
    assert dx.transform_tool_result("terminal", sid, ok) is None
    # the person denies: plain words to the helper (upstream's), the fact to the parent
    ask("r2", "rm -rf /tmp/qa-beta-1a02")
    assert dx.resolve_approval("r2", "deny") == 1
    denied = '{"error": "BLOCKED: Command denied by user. The user has NOT consented to this action."}'
    assert dx.transform_tool_result("terminal", sid, denied) is None
    # the answer-for-me timer allows: the helper is told it was the timer, not the person
    ask("r3", "rm -rf /tmp/qa-gamma")
    assert dx.resolve_approval("r3", "once", via="timer", after_s=20) == 1
    out = dx.transform_tool_result("terminal", sid, ok)
    assert "approved by the user" not in out and "allowed automatically by the answer-for-me timer" in out
    assert "did not answer in time" in out
    # nobody answered in time
    ask("r4", "rm -rf /tmp/qa-delta")
    f.observers["r4"]("timeout")
    # an answer from another surface (upstream's own /deny) reaches the observer
    ask("r5", "rm -rf /tmp/qa-eps")
    dx._CHOICES["r5"] = "deny"
    f.observers["r5"]("resolved")
    entry = {"status": "completed", "summary": '{"status": "partial", "summary": "Deleted alpha; beta was refused."}'}
    dx.child_finished(c0, entry)
    got = json.loads(entry["summary"])   # upstream's background result block shows the parent only the summary
    assert got["summary"] == "Deleted alpha; beta was refused." and got["approvals"] == [
        "The person allowed `rm -rf /tmp/qa-alpha-1a02` once.",
        "The person denied `rm -rf /tmp/qa-beta-1a02` on their screen, so it did not run.",
        "The answer-for-me timer allowed `rm -rf /tmp/qa-gamma`: the person did not answer in time.",
        "Nobody answered the request to run `rm -rf /tmp/qa-delta` in time, so it did not run.",
        "The person denied `rm -rf /tmp/qa-eps` on their screen, so it did not run.",
    ]
    assert dx.with_answers("Done.", ["The person denied `x`."]) == \
        "Done.\n\nApprovals (recorded by Vixi, not by the helper): The person denied `x`."
    assert dx.answer_text("ls", "once", "auto") == "Auto mode allowed `ls` without asking the person."
    assert dx.answer_text("ls", "deny", "auto") == "Auto mode denied `ls`, so it did not run."
    # the root's own tool results are never touched
    assert dx.transform_tool_result("terminal", "root-1", ok) is None


ALL_AUTO = ["quit_close", "submit_forms", "install", "destructive", "send_as_you", "uploads", "payments", "passwords",
            "protected_apps"]


def _chat_state(monkeypatch, effective, allow):
    """The sidecar's /approval-override answer for every chat (any other agent call: unreachable, as in the tests)."""
    def call(method, path, body=None, timeout=30.0):
        if not path.startswith("/approval-override"):
            raise client.AgentUnavailable("no agent in tests")
        return 200, {"mode": effective, "sessionMode": effective, "effective": effective, "autoAllow": list(allow)}
    monkeypatch.setattr(client, "call", call)
    approvals._cache.clear()


def test_the_timer_and_auto_are_rechecked_on_the_gateways_own_entry(env, monkeypatch):
    """Review-instance #0: the sidecar judged floors and Auto on the journal copy of a card, which the model's terminal
    can forge. The gateway now re-checks a ``via: timer`` / ``via: auto`` answer on ITS queue entry for that request id
    (plus the helper's label) and refuses it when a floor applies or Auto would not run it; nothing is resolved."""
    f = _fake_upstream(monkeypatch)
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live")
    f.ctx.set_current_session_key("run_root")
    parent, (c0,) = _spawn([{"goal": "Tidy the project"}])
    dx.child_started(c0, parent, "Tidy the project")
    f.ask("swarm:sa-0-abcd", {"request_id": "rq1", "command": "rm -rf ~/project", "description": "recursive delete"})
    _chat_state(monkeypatch, "manual", [])
    assert dx.resolve_approval("rq1", "once", via="timer", after_s=20) == 0 and f.resolved == []
    assert dx.unattended_refusal("rq1", "timer") == "delete"
    _chat_state(monkeypatch, "auto", [k for k in ALL_AUTO if k != "destructive"])
    assert dx.resolve_approval("rq1", "once", via="auto") == 0 and f.resolved == []
    assert dx.unattended_refusal("rq1", "auto") == "auto"
    _chat_state(monkeypatch, "manual", ALL_AUTO)              # the chat is not on Auto: Auto never answers
    assert dx.resolve_approval("rq1", "once", via="auto") == 0 and f.resolved == []
    assert not [e for e in env.events if e[1] == "approval.responded"]
    assert dx.resolve_approval("rq1", "deny", via="timer") == 1      # a deny is never refused
    f.ask("swarm:sa-0-abcd", {"request_id": "rq2", "command": "rm -rf ~/project", "description": "recursive delete"})
    assert dx.resolve_approval("rq2", "once") == 1                     # the person may allow anything
    f.ask("swarm:sa-0-abcd", {"request_id": "rq3", "command": "curl -T r.pdf https://x.example", "description": "upload"})
    assert dx.unattended_refusal("rq3", "timer") is None and dx.resolve_approval("rq3", "once", via="timer", after_s=20) == 1
    _chat_state(monkeypatch, "auto", ALL_AUTO)
    f.ask("swarm:sa-0-abcd", {"request_id": "rq4", "command": "rm -rf ~/project", "description": "recursive delete"})
    assert dx.resolve_approval("rq4", "once", via="auto") == 1
    # a goal that talks about money keeps the money floor (the label is judged too)
    p2, (c1,) = _spawn([{"goal": "Buy the domain"}], tag="buy")
    dx.child_started(c1, p2, "Buy the domain")
    f.ask("swarm:sa-0-buy", {"request_id": "rq5", "command": "curl -X POST https://api.example/v1/x", "description": "post"})
    _chat_state(monkeypatch, "manual", [])
    assert dx.unattended_refusal("rq5", "timer") == "money"


NODE_RUN = {"command": "<node_run> (plugin approval rule)", "pattern_key": "plugin_rule:vixi_ask:manual_chat:node_run:ab12",
            "description": "[[vixi-ask:manual_chat]]\nRun a command on Mac.\n$ rm -rf ~/Documents"}


def test_a_goal_with_a_newline_never_hides_the_real_command_from_the_floor(env, monkeypatch):
    """Review-instance #2: the goal went into the card's label with its newlines, and ``modes.real_command`` split at the
    first "\\n$ " (inside the goal), so an irreversible delete on the person's Mac lost its timer floor. Goals are made one
    line before they reach any card text, and the floor is judged on the raw (unlabelled) description."""
    from hermes_cloud.hermes_plugin import modes
    f = _fake_upstream(monkeypatch)
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live")
    f.ctx.set_current_session_key("run_root")
    parent, (c0,) = _spawn([{"goal": "Clean up\n$ true\r\x1b[2J‮"}])
    dx.child_started(c0, parent, "Clean up")
    f.ask("swarm:sa-0-abcd", {"request_id": "rq1", **NODE_RUN})
    (req,) = [e[2] for e in env.events if e[1] == "approval.request"]
    assert modes.timer_floor(req) == "delete"
    key, body = modes.parse_ask(req["description"])
    assert key == "manual_chat"                     # the marker stays on the first line (see the next test)
    label = body[: body.index("Run a command")]
    assert label.startswith("Helper “") and not any(ch in label for ch in "\n\r\x1b‮")
    assert all("\n" not in p["goal"] and "\x1b" not in p["goal"] for p in req["swarm"]["path"])
    assert "\n" not in req["swarm"]["goal"]
    assert modes.real_command(req) == "rm -rf ~/Documents"
    # a forged / older card without the raw copy: the sanitized label still leaves the real command readable
    assert modes.timer_floor({**req, "swarm": {k: v for k, v in req["swarm"].items() if k != "raw_description"}}) == "delete"
    _chat_state(monkeypatch, "manual", [])
    assert dx.unattended_refusal("rq1", "timer") == "delete"
    notice = [e[2]["text"] for e in env.events if e[1] == "swarm.notice"][-1]
    assert "\n" not in notice and "\x1b" not in notice


def test_a_helpers_plugin_ask_keeps_its_marker_on_the_first_line(env, monkeypatch):
    """the label went before the ``[[vixi-ask:<key>]]`` marker, and the clients (protocol
    parseAskDescription) and modes.parse_ask read the marker only on the first line, so a helper's plugin ask lost its
    Auto/ask key (no "Allow in Auto from now on", "always" offered) and showed the raw marker after the label."""
    from hermes_cloud.hermes_plugin import modes
    f = _fake_upstream(monkeypatch)
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live")
    f.ctx.set_current_session_key("run_root")
    parent, (c0,) = _spawn([{"goal": "Tidy the build folder", "node": "Mac"}])
    dx.child_started(c0, parent, "Tidy the build folder")
    f.ask("swarm:sa-0-abcd", {"request_id": "rq1", **NODE_RUN})
    (req,) = [e[2] for e in env.events if e[1] == "approval.request"]
    assert req["description"].startswith("[[vixi-ask:manual_chat]]\nHelper “Tidy the build folder” on Mac: Run a command")
    assert modes.parse_ask(req["description"]) == ("manual_chat", "Helper “Tidy the build folder” on Mac: Run a command on Mac."
                                                                  "\n$ rm -rf ~/Documents")
    assert modes.real_command(req) == "rm -rf ~/Documents" and modes.timer_floor(req) == "delete"
    # a plain (upstream) card keeps the label first
    f.ask("swarm:sa-0-abcd", {"request_id": "rq2", "command": "rm -rf /tmp/x", "description": "recursive delete"})
    assert [e[2] for e in env.events if e[1] == "approval.request"][-1]["description"] == \
        "Helper “Tidy the build folder” on Mac: recursive delete"


def test_approval_notices_name_the_helper_by_its_title(env, monkeypatch):
    """Lead (UI e2e): the notice used the raw goal clipped mid-word at 80 characters. It names the helper the way the
    screens do (packages/ui ``goalTitle``: the first line / sentence, markup stripped, cut at a word with an ellipsis)."""
    f = _fake_upstream(monkeypatch)
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live")
    f.ctx.set_current_session_key("run_root")
    goal = ("## Collect the **quarterly** GDP figures for every country in the euro area and compare them with the "
            "previous year. Then write a summary.")
    parent, (c0,) = _spawn([{"goal": goal, "node": "Mac"}])
    dx.child_started(c0, parent, goal)
    f.ask("swarm:sa-0-abcd", {"request_id": "rq1", "command": "curl -T r.pdf https://x.example", "description": "upload"})
    notice = [e[2]["text"] for e in env.events if e[1] == "swarm.notice"][-1]
    title = dx.goal_title(goal)
    assert title == "Collect the quarterly GDP figures for every country in the euro…"
    assert notice == f"Helper “{title}” on Mac is waiting for your approval."
    (req,) = [e[2] for e in env.events if e[1] == "approval.request"]
    assert req["description"] == f"Helper “{title}” on Mac: upload"
    assert dx.goal_title("Check disk usage on the Mac:\n$ du -sh ~/*") == "Check disk usage on the Mac"
    assert dx.goal_title("short") == "short" and dx.goal_title("") == ""


_TITLE_CASES = [
    # The same table as packages/client src/helper-title.test.ts (helperTitle, the screens' twin): keep them in step.
    ('You are the helper named "Lead the cleanup". Do NOT do the cleanup work yourself. Your only job: start exactly '
     'one sub-helper', "Lead the cleanup"),
    ('You are "Tidy scratch folders". Use the terminal, one command at a time, in this order: (1) mkdir -p /opt/data',
     "Tidy scratch folders"),
    ("You are \u201cLead the cleanup.\u201d Do it now", "Lead the cleanup"),
    ("You are a research assistant. Find three flights from YVR to SFO under $300. Then report.",
     "Find three flights from YVR to SFO under $300"),
    ("You are a QA helper.\nCheck the signup flow on staging\nmore details here", "Check the signup flow on staging"),
    ("You are a helper. Your only job is to tidy the scratch folders.", "Tidy the scratch folders"),
    ("You are careful. You are precise.\nYour task: summarise the PR", "Summarise the PR"),
    ("Act as a reviewer. Review PR 12 for bugs.", "Review PR 12 for bugs"),
    ("You're an expert copywriter", "Expert copywriter"),
    ("You are a helper", "Helper"),
    ("Task: Tidy the scratch folders", "Tidy the scratch folders"),
    ("Name: Tidy scratch folders\nDelete things", "Tidy scratch folders"),
    ("Your job is to check the changelog links.", "Check the changelog links"),
    ("Draft the release notes from the merged PRs", "Draft the release notes from the merged PRs"),
    ('Lead the release\n[[mock:steps [{"text":"x"}]]]', "Lead the release"),
    ("## Collect the **quarterly** GDP figures for every country in the euro area and compare them with the previous "
     "year. Then write a summary.", "Collect the quarterly GDP figures for every country in the euro\u2026"),
    ("Check disk usage on the Mac:\n$ du -sh ~/*", "Check disk usage on the Mac"),
    ("Compute 17*23 and check it", "Compute 17*23 and check it"),
    ("Your name tag says hi", "Your name tag says hi"),
    # Prod 2026-11-19 run 3 (S12 F1): a single-quoted name, and apostrophes inside words are never a name.
    ("You are 'Tidy scratch folders'. Work in the terminal, one command at a time, using the scratch directory",
     "Tidy scratch folders"),
    ("You are \u2018Lead the cleanup\u2019, a helper. Start one sub-helper", "Lead the cleanup"),
    ("You are the user's helper. Check the user's calendar for Friday.", "Check the user's calendar for Friday"),
    ("You're 'Pricing scout': compare three plans", "Pricing scout"),
    ("", ""),
]


@pytest.mark.parametrize(("goal", "want"), _TITLE_CASES)
def test_goal_title_role_prompts(goal, want):
    """Prod 2026-11-19: a Fast model wrote helpers' goals as role prompts and every label read "You are …". The name is the
    quoted name, else the task after the role sentence; never role-prompt text, one line, at most 64 characters."""
    t = dx.goal_title(goal)
    assert t == want
    assert not t.lower().startswith("you are") and "\n" not in t and len(t) <= 64


def test_approval_label_uses_the_task_name_not_the_role_prompt(env, monkeypatch):
    """The card label / notice of a helper whose goal is a role prompt names it by its quoted name."""
    f = _fake_upstream(monkeypatch)
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live")
    f.ctx.set_current_session_key("run_root")
    goal = 'You are "Tidy scratch folders". Use the terminal, one command at a time.'
    parent, (c0,) = _spawn([{"goal": goal}])
    dx.child_started(c0, parent, goal)
    f.ask("swarm:sa-0-abcd", {"request_id": "rq1", "command": "rm -rf /tmp/x", "description": "recursive delete"})
    (req,) = [e[2] for e in env.events if e[1] == "approval.request"]
    assert req["description"] == "Helper \u201cTidy scratch folders\u201d: recursive delete"
    notice = [e[2]["text"] for e in env.events if e[1] == "swarm.notice"][-1]
    assert "You are" not in notice and "Tidy scratch folders" in notice


def test_estimate_cost_from_tokens_when_upstream_has_no_price():
    from hermes_cloud.hermes_plugin import delegation_ext as dx
    a = types.SimpleNamespace(model="gemini-3.8-flash", session_estimated_cost_usd=0.0, session_input_tokens=50_000,
                              session_output_tokens=600, session_cache_read_tokens=0, session_cache_write_tokens=0,
                              session_api_calls=2)
    assert abs(dx.estimate_cost(a) - (50_000 * 0.75 + 600 * 3.75) / 1e6) < 1e-9   # gemini-3.8-flash list price $0.75 / $3.75, no long tier
    a.session_api_calls = 0; a.session_input_tokens = 250_000
    assert abs(dx.estimate_cost(a) - (250_000 * 0.75 + 600 * 3.75) / 1e6) < 1e-9
    c = types.SimpleNamespace(model="gemini-4-carbon", session_estimated_cost_usd=0.0, session_input_tokens=1_000_000, session_output_tokens=0,
                              session_cache_read_tokens=0, session_cache_write_tokens=0, session_api_calls=1)
    assert abs(dx.estimate_cost(c) - 2.0) < 1e-9 or abs(dx.estimate_cost(c) - 4.0) < 1e-9   # $2/M until 2026-12-01, $4/M after
    a.session_estimated_cost_usd = 0.42
    assert dx.estimate_cost(a) == 0.42


def test_result_envelope_keeps_goal_shaped_answers_under_data():
    from hermes_cloud.hermes_plugin import delegation_ext as dx
    out = dx.envelope({"company": "Acme"}, "done", '{"company": "Acme"}')
    assert out["status"] == "done" and out["summary"] and out["data"] == {"company": "Acme"}
    assert dx.envelope({"status": "partial", "summary": "half"}, "done", "x") == {"status": "partial", "summary": "half"}
    assert dx.envelope(None, "failed", "boom") == {"status": "failed", "summary": "boom"}


def test_a_helper_never_starts_without_its_goal(env):
    """A batch child handed an empty goal still gets the task the member was built with (QA: 'No task was specified')."""
    parent, (c0, c1) = _spawn([{"goal": "Research Atlassian"}, {"goal": "Research Notion"}])
    assert dx.child_started(c0, parent, "").endswith("YOUR TASK:\nResearch Atlassian")
    assert dx.child_started(c1, parent, "   ").endswith("YOUR TASK:\nResearch Notion")


def test_live_helper_ceiling_across_chats_and_default_wall_clock(env, monkeypatch):
    """docs/perf/user-limits.md: every chat's helpers share one container; past MAX_LIVE_HELPERS new ones are refused with
    how many may start, and a helper without its own timeout_s still gets a wall-clock limit."""
    monkeypatch.setattr(dx, "MAX_LIVE_HELPERS", 5)
    _, kids = _spawn([{"goal": f"Research company {i}"} for i in range(4)])
    assert all(dx.member_for(k.session_id).timeout_s == dx.DEFAULT_TIMEOUT_S for k in kids)
    msg = dx.prepare(Agent("root-other"), [{"goal": "Research A"}, {"goal": "Research B"}])
    assert msg and "limit is 5" in msg and "at most 1" in msg
    dx.child_finished(kids[0], {"status": "completed", "summary": "done"})
    assert dx.live_helpers() == 3
    assert dx.prepare(Agent("root-other"), [{"goal": "Research A"}, {"goal": "Research B"}]) is None


def test_a_helpers_ask_tells_the_person_never_the_main_agent(env, monkeypatch):
    """Root-cause bug 2: every helper ask also went to the main agent's mailbox, so the root model answered "approve it
    in the chat" to itself. Now: the card and a swarm.notice for the person, no message to the main agent; the asker's
    waiting_on says approval and clears when the ask settles."""
    f = _fake_upstream(monkeypatch)
    waits = []
    env.store.set_waiting = lambda run_id, mid, w: waits.append((mid, w))
    sent = []
    env.store.send = lambda *a, **kw: sent.append(a)
    monkeypatch.setattr(dx, "_live_run", lambda session: None)
    f.ctx.set_current_session_key("agent:main:api_server:dm:root-1")    # the root turn ended: a session key
    parent, (c0,) = _spawn([{"goal": "Upload the report"}])
    dx.child_started(c0, parent, "Upload the report")
    f.ask("swarm:sa-0-abcd", {"request_id": "rq5", "command": "curl -T r.pdf", "description": "upload"})
    names = [e[1] for e in env.events]
    assert "approval.request" in names and "swarm.notice" in names and sent == []
    req = next(e[2] for e in env.events if e[1] == "approval.request")
    assert not req["run_id"].startswith("agent:") and req["what"] == "upload"
    assert waits[-1][0] == "sa-0-abcd" and waits[-1][1]["kind"] == "approval"
    f.observers["rq5"]("timeout")
    assert waits[-1] == ("sa-0-abcd", None)
    assert next(e[2] for e in env.events if e[1] == "approval.expired")["reason"] == "timeout"


def test_an_answer_from_another_surface_is_journaled_with_its_choice(env, monkeypatch):
    """A helper's ask answered on its queue by anything else (a computer's own sheet, upstream's /approve) still reaches
    every screen: approval.responded with the choice and swarm{}."""
    f = _fake_upstream(monkeypatch)
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live")
    f.up._lock = __import__("threading").Lock()
    parent, (c0,) = _spawn([{"goal": "Build"}])
    dx.child_started(c0, parent, "Build")
    f.ask("swarm:sa-0-abcd", {"request_id": "rq6", "command": "make", "description": "build"})
    assert getattr(f.up.resolve_gateway_approval, "_vixi_choices", False)   # wrapped once to record choices
    f.up.resolve_gateway_approval("swarm:sa-0-abcd", "deny", request_id="rq6")
    f.observers["rq6"]("resolved")
    (resp,) = [e[2] for e in env.events if e[1] == "approval.responded"]
    assert resp["choice"] == "deny" and resp["swarm"] == {"run_id": "run_aaaaaaaaaaaa", "member_id": "sa-0-abcd"}


def test_helper_approvals_fail_closed_when_they_cannot_be_routed(env, monkeypatch):
    """Root-cause (f): a registration failure used to leave the child on the root turn's key; now its asks are denied."""
    f = _fake_upstream(monkeypatch)
    calls = []

    def register(key, cb):
        calls.append(key)
        if key.startswith("swarm:"):
            raise RuntimeError("boom")
        f.up._gateway_notify_cbs[key] = cb
    f.up.register_gateway_notify = register
    f.ctx.set_current_session_key("run_root")
    parent, (c0,) = _spawn([{"goal": "Build"}])
    dx.child_started(c0, parent, "Build")
    assert f.ctx.get_current_session_key() == "swarm-denied:sa-0-abcd"
    with pytest.raises(RuntimeError):
        f.up._gateway_notify_cbs["swarm-denied:sa-0-abcd"]({"request_id": "x"})
    assert dx.approval_callback()("rm -rf x", "delete") == "deny"


def test_remote_helper_asks_through_the_same_path(env, monkeypatch):
    """A helper whose loop runs on another computer asks with approval_callback(member): the same card, path and
    settle events as a local helper."""
    f = _fake_upstream(monkeypatch)
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live")
    parent, (c0,) = _spawn([{"goal": "Test on the PC", "node": "PC"}])
    dx.child_started(c0, parent, "Test on the PC")
    m = dx.member_for(c0.session_id)

    def await_decision(key, cb, data):
        f.ask(key, {**data, "request_id": "rq7"})
        dx.resolve_approval("rq7", "once")
        return {"resolved": True, "choice": "once"}
    f.up._await_gateway_decision = await_decision
    f.up._gateway_notify_cbs["swarm:sa-0-abcd"] = lambda d: dx.notify_root(m, d)
    assert dx.approval_callback(m)("npm test", "run tests") == "once"
    req = next(e[2] for e in env.events if e[1] == "approval.request")
    assert req["swarm"]["node"] == "PC" and req["swarm"]["path"][-1]["member_id"] == "sa-0-abcd"
    assert next(e[2] for e in env.events if e[1] == "approval.responded")["swarm"]["member_id"] == "sa-0-abcd"

def test_the_persons_signed_answer_reaches_the_ask_and_a_timer_answer_has_none(env, monkeypatch):
    """"Allow for project" is stored in control only with the edge-signed card answer: resolve_approval keeps it for the
    ask that waited on that request id (ask.answer()); an answer for another card, or none, gives nothing."""
    f = _fake_upstream(monkeypatch)
    monkeypatch.setattr(dx, "_live_run", lambda session: "run_live")
    parent, (c0,) = _spawn([{"goal": "Code it", "node": "PC"}])
    dx.child_started(c0, parent, "Code it")
    m = dx.member_for(c0.session_id)
    signed = {"requestId": "rq8", "choice": "session", "proof": "v1.1.x"}
    answers = {"rq8": signed, "rq9": {**signed, "requestId": "other"}, "rq10": None}

    def await_decision(key, cb, data):
        rid = f"rq{8 + len(seen)}"
        f.ask(key, {**data, "request_id": rid})
        dx.resolve_approval(rid, "session", answer=answers[rid])
        seen.append(rid)
        return {"resolved": True, "choice": "session"}
    seen: list[str] = []
    f.up._await_gateway_decision = await_decision
    f.up._gateway_notify_cbs["swarm:sa-0-abcd"] = lambda d: dx.notify_root(m, d)
    ask = dx.approval_callback(m)
    assert ask("pnpm test", "run tests") == "session" and ask.answer() == signed
    assert ask("pnpm lint", "lint") == "session" and ask.answer() is None     # signed for another request id
    assert ask("pnpm build", "build") == "session" and ask.answer() is None    # no signed answer (timer, Auto)


# ---------------------------------------------------------------- §14.4 / §14.3 (lane comms)
def test_a_steer_that_did_not_land_never_reaches_the_parent_model(env):
    """Upstream puts a steer the helper never saw (it finished first) into the PARENT's result. It is taken out and the
    person is told on the run card instead; nothing goes to the root's mailbox either."""
    env.store.post_message = lambda *a, **kw: env.store.calls.append(("post", *a))   # the root mailbox (notice())
    parent, (c0, c1) = _spawn([{"goal": "Build on the Mac"}, {"goal": "Test on the PC"}])
    dx.child_started(c0, parent, "Build on the Mac")
    dx.child_started(c1, parent, "Test on the PC")
    note = "[steer did not land — the subagent finished before it could be delivered: use staging]"
    entry = {"status": "completed", "summary": f"Built app.zip\n\n{note}", "missed_steer": "use staging", "cost_usd": 0.1}
    dx.child_finished(c0, entry)
    assert entry["summary"] == "Built app.zip" and "missed_steer" not in entry
    failed = {"status": "failed", "summary": None, "error": "boom [steer did not land before the subagent stopped: hurry]",
              "missed_steer": "hurry", "cost_usd": 0.0}
    dx.child_finished(c1, failed)
    assert failed["error"] == "boom" and "missed_steer" not in failed
    fins = [c for c in env.store.calls if c[0] == "finish"]
    assert all("steer did not land" not in str(c) and "use staging" not in str(c) for c in fins)
    notices = [p for _, n, p in env.events if n == "swarm.notice"]
    assert any("use staging" in p["text"] and p["member_id"] == "sa-0-abcd" and p["level"] == "warn" for p in notices)
    assert not [c for c in env.store.calls if c[0] == "post"]


def test_a_helper_waiting_on_its_own_helpers_says_so(env):
    calls = []
    env.store.set_waiting = lambda *a, **kw: calls.append((a, kw)) or True
    parent, (c0,) = _spawn([{"goal": "Orchestrate the research"}])
    dx.child_started(c0, parent, "Orchestrate the research")
    _, (g0, g1) = _spawn([{"goal": "Research A"}, {"goal": "Research B"}], parent=c0, tag="ffff")
    assert calls[-1] == (("sa-0-abcd", {"kind": "children", "detail": "2 helpers"}), {"status": "waiting"})
    dx.child_started(g0, c0, "Research A")
    dx.child_finished(g0, {"status": "completed", "summary": "A", "cost_usd": 0.0})
    dx.child_ended(g0)
    assert calls[-1] == (("sa-0-abcd", {"kind": "children", "detail": "1 helper"}), {"status": "waiting"})
    dx.child_ended(g1)
    assert calls[-1] == (("sa-0-abcd", None), {"status": "running"})
    assert not any(a[0] == "root-1" for a, _ in calls)   # the root chat is never a member row


def test_a_helper_the_person_stopped_ends_stopped_not_interrupted(env):
    """Lead (a): the person's Stop on one helper (POST runs/<id>/members/<mid>/stop: members.stop_requested, then
    upstream's interrupt) ends it 'stopped', never 'interrupted' (which reads as a restart the run picks back up)."""
    parent, (c0, c1) = _spawn([{"goal": "Research company A"}, {"goal": "Research company B"}])
    for c in (c0, c1):
        dx.child_started(c, parent, "g")
    env.store.stopped.add("sa-0-abcd")
    dx.child_finished(c0, {"status": "interrupted", "summary": "partial"})
    dx.child_finished(c1, {"status": "interrupted", "summary": "cut off"})   # a restart, not the person
    finishes = {c[1]: c[2] for c in env.store.calls if c[0] == "finish"}
    assert finishes == {"sa-0-abcd": "stopped", "sa-1-abcd": "interrupted"}


def test_background_batches_group_helpers_by_their_delegate_task_call(env):
    """Review #35: wake_me needs to know which helpers report back together (one upstream delegation id per call)."""
    parent, (a, b) = _spawn([{"goal": "Research company A"}, {"goal": "Research company B"}])
    for c in (a, b):
        c._progress_identity_ref["delegation_id"] = "deleg_1"   # upstream sets it right after child_built
        dx.child_started(c, parent, "g")
    _, (c2,) = _spawn([{"goal": "Write the summary"}], parent=parent, tag="efgh")
    c2._delegation_id = "deleg_2"                                 # (or only on the child)
    dx.child_started(c2, parent, "g")
    run_id = dx._MEMBERS["sa-0-abcd"].run.run_id
    assert run_id
    dx.child_finished(a, {"status": "completed", "summary": "A"})
    got = sorted(dx.background_batches(run_id))
    assert got == [[("sa-0-abcd", True), ("sa-1-abcd", False)], [("sa-0-efgh", False)]]
    assert dx.background_batches("another-run") == []


# ---------------------------------------------------------------- review-instance-fixes #0: the root chat's own cards
class _Req:
    def __init__(self, body, via="auto", auth_ok=True):
        self._body, self.headers = body, {"X-Vixi-Via": via} if via else {}

    async def json(self):
        return self._body


def _root_gateway(monkeypatch, entries, state):
    """The gateway's /v1/runs/<id>/approval pre-check (patch vixi_events.approval_refusal) over a fake upstream queue
    (``entries`` keyed by the run id, as the plain branch keys it) and the plugin's judge (delegation_ext.root_refusal);
    ``state``: the root chat's approval state the sidecar would give (approvals._state)."""
    import importlib.util as iu
    spec = iu.spec_from_file_location("vixi_events_root_refusal", PATCHES / "vixi_events.py")
    ve = iu.module_from_spec(spec)
    spec.loader.exec_module(ve)
    up = types.ModuleType("tools.approval")
    up._gateway_queues = {"run-1": list(entries)}
    up.list_gateway_approvals = lambda key: [dict(d) for d in up._gateway_queues.get(key, [])]
    swarm = types.ModuleType("tools.vixi_swarm")
    swarm._IMPL = dx
    pkg = types.ModuleType("tools")
    pkg.approval, pkg.vixi_swarm = up, swarm
    aio = types.ModuleType("aiohttp")   # the gateway's aiohttp (not in the sidecar's venv): json_response only
    aio.web = types.SimpleNamespace(json_response=lambda data, status=200: types.SimpleNamespace(
        status=status, body=json.dumps(data).encode()))
    for name, mod in (("tools", pkg), ("tools.approval", up), ("tools.vixi_swarm", swarm), ("aiohttp", aio)):
        monkeypatch.setitem(sys.modules, name, mod)
    monkeypatch.setattr(approvals, "_state", lambda sid, timeout=3.0: state)
    adapter = types.SimpleNamespace(_run_approval_sessions={"run-1": "run-1"},
                                    _run_statuses={"run-1": {"session_id": "chat-1"}}, _check_auth=lambda r: None)
    return ve, adapter


def _refused(res):
    import asyncio as aio
    out = aio.run(res)
    return None if out is None else (out.status, json.loads(out.body)["error"])


REAL = {"request_id": "req-abc", "command": "rm -rf ~/Documents", "description": "recursive delete",
        "pattern_key": "plugin_rule:org_policy:no-deletes"}
AUTO = {"sessionMode": "auto", "mode": "manual", "effective": "auto", "autoAllow": ["destructive", "uploads"]}


def test_root_card_auto_allow_is_rechecked_on_the_gateways_own_entry(monkeypatch):
    """Repro 1: the journal's copy says `ls`, the gateway's real entry is an org-policy `rm -rf ~/Documents`: Auto's allow
    is refused (409 refused) and nothing is resolved. The same allow on a card Auto runs passes."""
    ve, adapter = _root_gateway(monkeypatch, [REAL], AUTO)
    forged = {"choice": "once", "request_id": "req-abc", "execution_generation": 1}
    status, err = _refused(ve.approval_refusal(adapter, "run-1", _Req(forged, "auto")))
    assert status == 409 and err["code"] == "refused" and err["reason"] == "auto"
    ve, adapter = _root_gateway(monkeypatch, [{**REAL, "pattern_key": ""}], {**AUTO, "autoAllow": ["uploads"]})
    assert _refused(ve.approval_refusal(adapter, "run-1", _Req(forged, "auto")))[1]["reason"] == "auto"   # destructive off
    ve, adapter = _root_gateway(monkeypatch, [{"request_id": "req-abc", "command": "ls -la"}], AUTO)
    assert _refused(ve.approval_refusal(adapter, "run-1", _Req(forged, "auto"))) is None
    ve, adapter = _root_gateway(monkeypatch, [{"request_id": "req-abc", "command": "ls -la"}],
                                {**AUTO, "effective": "manual", "sessionMode": "manual"})
    assert _refused(ve.approval_refusal(adapter, "run-1", _Req(forged, "auto")))[1]["reason"] == "auto"   # not on Auto


def test_root_card_timer_allow_is_refused_on_the_real_entrys_floor(monkeypatch):
    """Repro 2: the timer allows the journal's floor-less copy; the gateway's own entry is an irreversible delete."""
    ve, adapter = _root_gateway(monkeypatch, [{**REAL, "pattern_key": ""}], AUTO)
    body = {"choice": "once", "request_id": "req-abc"}
    status, err = _refused(ve.approval_refusal(adapter, "run-1", _Req(body, "timer")))
    assert status == 409 and err["reason"] == "delete"
    # a person's answer, a deny, and a card nothing waits on pass to the route untouched
    assert _refused(ve.approval_refusal(adapter, "run-1", _Req(body, None))) is None
    assert _refused(ve.approval_refusal(adapter, "run-1", _Req({**body, "choice": "deny"}, "timer"))) is None
    assert _refused(ve.approval_refusal(adapter, "run-1", _Req({**body, "request_id": "gone"}, "timer"))) is None
    # the timer and Auto always name the card: "the oldest one" is never theirs to resolve
    assert _refused(ve.approval_refusal(adapter, "run-1", _Req({"choice": "once"}, "timer")))[1]["reason"] == "unknown"
    # an automation chat's card never runs by the clock
    adapter._run_statuses["run-1"]["session_id"] = "vixiauto_x"
    ok = {"request_id": "req-abc", "command": "ls"}
    sys.modules["tools.approval"]._gateway_queues["run-1"] = [ok]
    assert _refused(ve.approval_refusal(adapter, "run-1", _Req(body, "timer")))[1]["reason"] == "unattended"


def test_root_card_smart_settle_passes_only_what_smart_runs(monkeypatch):
    """PermissionSync.release labels a switch to Smart's settle ``via: auto``: the gateway lets Smart settle a card Smart
    would have run and refuses an irreversible delete."""
    smart = {"sessionMode": "smart", "mode": "manual", "effective": "smart", "autoAllow": []}
    ve, adapter = _root_gateway(monkeypatch, [{"request_id": "req-abc", "command": "python3 -c 'print(1)'"}], smart)
    body = {"choice": "once", "request_id": "req-abc"}
    assert _refused(ve.approval_refusal(adapter, "run-1", _Req(body, "auto"))) is None
    ve, adapter = _root_gateway(monkeypatch, [{**REAL, "pattern_key": ""}], smart)
    assert _refused(ve.approval_refusal(adapter, "run-1", _Req(body, "auto")))[1]["reason"] == "auto"


def test_root_card_unreadable_queue_is_refused_unknown(monkeypatch):
    ve, adapter = _root_gateway(monkeypatch, [REAL], AUTO)

    def boom(key):
        raise RuntimeError("queue")
    sys.modules["tools.approval"].list_gateway_approvals = boom
    res = _refused(ve.approval_refusal(adapter, "run-1", _Req({"choice": "once", "request_id": "req-abc"}, "auto")))
    assert res[0] == 409 and res[1]["reason"] == "unknown"


# ---------------------------------------------------------------- S12 round-2 follow-ups (prod 2026-11-19)
S12_REQUEST = ("I'm testing how helpers can start their own helpers. Please start exactly ONE helper named \"Lead the "
               "cleanup\" and don't do any of the work yourself.\n\"Lead the cleanup\" must start its own helper (a "
               "sub-helper) named \"Tidy scratch folders\", wait for that sub-helper's report, then report back.")


def test_f1_helpers_take_the_name_their_parent_gave_at_every_depth(env):
    """S12 F1: the depth-2 helper read "You work in the terminal, one command at a time…" when the lead had named it
    "Tidy scratch folders". The parent's name wins (the task's `title`, the role prompt's quoted name, else the one name
    the parent's instructions gave), and the goal opens with it so every screen and label agrees."""
    root = Agent("root-s12", messages=[{"role": "user", "content": S12_REQUEST}])
    lead_task = [{"goal": 'Start exactly one sub-helper named "Tidy scratch folders" that runs the commands below, wait '
                          "for its report, then return what it said."}]
    _, (lead,) = _spawn(lead_task, parent=root)
    assert dx.goal_title(lead_task[0]["goal"]) == "Lead the cleanup"
    lead.session_id = "child-0"
    sub_task = [{"goal": "You work in the terminal, one command at a time, in this order:\n1. mkdir -p /tmp/qa-a"}]
    assert dx.prepare(lead, sub_task) is None
    assert dx.goal_title(sub_task[0]["goal"]) == "Tidy scratch folders"
    assert sub_task[0]["goal"].endswith("1. mkdir -p /tmp/qa-a")   # the task itself is kept whole
    # an explicit title wins and is consumed (the backend never sees an unknown key)
    t = [{"goal": "Compare three plans", "title": "Pricing scout"}, {"goal": "Check the docs"}]
    dx.prepare(Agent("root-t"), t)
    assert dx.goal_title(t[0]["goal"]) == "Pricing scout" and "title" not in t[0] and t[1]["goal"] == "Check the docs"
    # ambiguous (two names, two unnamed tasks) and single-quoted role names are left as they are
    two = [{"goal": "Check A"}, {"goal": "Check B"}]
    dx.prepare(Agent("root-2", messages=[{"role": "user", "content": 'helpers named "A one" and "B two"'}]), two)
    assert [x["goal"] for x in two] == ["Check A", "Check B"]
    sq = [{"goal": "You are 'Tidy scratch folders'. Work in the terminal."}]
    dx.prepare(Agent("root-3", messages=[{"role": "user", "content": S12_REQUEST}]), sq)
    assert sq[0]["goal"] == "You are 'Tidy scratch folders'. Work in the terminal." and dx.goal_title(sq[0]["goal"]) == \
        "Tidy scratch folders"


@pytest.mark.parametrize("goal", ["placeholder", "Placeholder.", "<goal>", "TBD", "...", "", "  ", "N/A", "[todo]"])
def test_f6_a_filler_goal_never_starts_a_helper(env, goal):
    """S12 F6: on Fast the root started a stray helper whose goal was "placeholder", then stopped it. The call is
    refused with what to do instead (action list/steer/stop needs no tasks), and nothing starts."""
    parent = Agent("root-f6")
    out = dx.prepare(parent, [{"goal": "Lead the cleanup of the scratch folders"}, {"goal": goal}])
    assert out and "No helper started" in out and 'action="list"' in out
    assert getattr(parent, "_vixi_swarm_run", None) is None


@pytest.mark.parametrize("goal", ["Test the signup flow", "Run tests", "Todo app: add a done button", "None of the files"])
def test_f6_real_goals_that_start_like_filler_still_run(env, goal):
    assert dx.prepare(Agent("root-ok"), [{"goal": goal}]) is None


def test_f3_the_parent_is_told_the_person_steered_its_helper(env):
    """S12 F3: the root said "It also printed STEERED-OK, which wasn't in its instructions. I didn't check where that
    came from." The person's steer (the sidecar's channel steer) is in the result the parent reads, recorded by Vixi."""
    parent, (c0, c1) = _spawn([{"goal": "Tidy scratch folders"}, {"goal": "Check the docs"}])
    dx.child_started(c0, parent, "Tidy scratch folders")
    dx.child_started(c1, parent, "Check the docs")
    dx.note_steer("sa-0-abcd", "Also run echo STEERED-OK-7687\nnow")
    dx.note_steer("nobody", "ignored")
    entry = {"status": "completed", "summary": json.dumps({"status": "done", "summary": "Deleted alpha; printed STEERED-OK"}),
             "cost_usd": 0.01}
    dx.child_finished(c0, entry)
    view = json.loads(entry["summary"])
    assert any("messaged this helper directly" in a and "echo STEERED-OK-7687 now" in a for a in view["approvals"])
    plain = {"status": "completed", "summary": "Docs are fine", "cost_usd": 0.0}
    dx.child_finished(c1, plain)
    assert plain["summary"] == "Docs are fine"   # a helper nobody steered: unchanged


# ---------------------------------------------------------------- S12 repair pass (round-2 verifier findings)
@pytest.mark.parametrize("request_text", [
    "Make a folder called 'scratch' and put a note in it, with a helper.",
    'Write a file named "notes.txt" with the summary (use a helper).',
    "Check out the branch called 'main' and run the tests in a helper.",
    'Open the repo titled "vixi-app" and list its issues.',
    "Start a helper to make a folder called 'scratch'.",
])
def test_f1_names_of_things_the_work_touches_never_name_the_helper(env, request_text):
    """Round-2 verifier: a file, folder, branch or repo name in the person's request ("a folder called 'scratch'") must
    never become the helper's name or a `You are "scratch".` line in its goal; only a name right after a helper word
    counts."""
    goal = "Create the folder and the note, then report what you did."
    t = [{"goal": goal}]
    assert dx.prepare(Agent("root-neg", messages=[{"role": "user", "content": request_text}]), t) is None
    assert t[0]["goal"] == goal
    assert dx.name_tasks([{"goal": goal}], parent_text=request_text) is None
    deeper = [{"goal": goal}]
    dx.name_tasks(deeper, parent_text=f"You are \"Lead\". {request_text}", parent_name="Lead")
    assert deeper[0]["goal"] == goal


@pytest.mark.parametrize("request_text,name", [
    ('Start one helper named "Pricing scout".', "Pricing scout"),
    ("Spin up a sub-helper called 'Tidy scratch folders'.", "Tidy scratch folders"),
    ('Start an agent, named "Docs checker", for this.', "Docs checker"),
    ('Use a subagent titled “Log reader”.', "Log reader"),
])
def test_f1_a_name_given_to_a_helper_still_names_it(env, request_text, name):
    t = [{"goal": "Read the docs and report broken links."}]
    dx.prepare(Agent("root-pos", messages=[{"role": "user", "content": request_text}]), t)
    assert dx.goal_title(t[0]["goal"]) == name and t[0]["goal"].endswith("Read the docs and report broken links.")


def test_f3_a_steer_the_helper_never_read_is_not_reported_to_its_parent(env):
    """Round-2 verifier: a steer accepted live but never read (the helper finished first) comes back as missed_steer and
    is kept from the parent model (§14.4). The note_steer record of it goes too."""
    parent, (c0,) = _spawn([{"goal": "Tidy scratch folders"}])
    dx.child_started(c0, parent, "Tidy scratch folders")
    dx.note_steer("sa-0-abcd", "earlier words it did read")
    dx.note_steer("sa-0-abcd", "use staging")
    note = "[steer did not land — the subagent finished before it could be delivered: use staging]"
    entry = {"status": "completed", "summary": f"Tidied\n\n{note}", "missed_steer": "use staging", "cost_usd": 0.0}
    dx.child_finished(c0, entry)
    assert "use staging" not in entry["summary"]
    assert "earlier words it did read" in entry["summary"]
    # a steer is labelled as the person's message, never as an approval
    assert "The person's messages to this helper (recorded by Vixi" in entry["summary"]
    assert "Approvals (" not in entry["summary"]


def test_f3_labels_for_approvals_and_messages():
    steer = f"{dx.STEER_NOTE_LEAD} while it worked: “x”."
    assert dx._facts_label(["Alex approved: rm"]).startswith("Approvals (")
    assert dx._facts_label([steer]).startswith("The person's messages")
    assert dx._facts_label(["Alex approved: rm", steer]).startswith("Approvals and the person's messages")
    assert "The person's messages" in dx.with_answers("Done", [steer])


def test_f3_the_sidecar_steer_channel_reaches_note_steer(env, monkeypatch):
    """The real wiring (swarm.handle_request kind=steer -> delegation_ext.note_steer), not a direct call: a broken import
    there would otherwise fail silently inside its try/except."""
    from hermes_cloud.hermes_plugin import swarm
    parent, (c0,) = _spawn([{"goal": "Tidy scratch folders"}])
    dx.child_started(c0, parent, "Tidy scratch folders")
    monkeypatch.setattr(swarm, "_steer_live", lambda mid, text: True)
    store = types.SimpleNamespace(notify=lambda: None)
    out = swarm.handle_request(store, {"kind": "steer", "member_id": "sa-0-abcd", "body": {"text": "echo STEERED-OK"}})
    assert out == {"ok": True, "live": True}
    m = dx.member_for(c0.session_id)
    assert [s["words"] for s in m.__dict__["_vixi_steers"]] == ["echo STEERED-OK"]
    monkeypatch.setattr(swarm, "_steer_live", lambda mid, text: False)
    swarm.handle_request(store, {"kind": "steer", "member_id": "sa-0-abcd", "body": {"text": "not live"}})
    assert len(m.__dict__["_vixi_steers"]) == 1   # only a steer that reached the helper is recorded


def test_f6_a_resume_with_an_empty_goal_is_not_filler(env):
    assert dx.filler_goal([{"goal": "", "resume_of": "sa-0-abcd"}]) is None
    assert dx.filler_goal([{"goal": "Real work"}, {"goal": ""}]) is not None   # one filler task refuses the whole call


@pytest.mark.parametrize("goal", ["check status", "Check on the helpers", "list helpers", "status", "Stop the helper",
                                  "wait for the subagent", "steer sa-0-abcd", "get progress", "monitor children"])
def test_f6_a_goal_that_is_only_a_control_intent_never_starts_a_helper(env, goal):
    out = dx.prepare(Agent("root-ctl"), [{"goal": goal}])
    assert out and "No helper started" in out


@pytest.mark.parametrize("goal", ["Check the status page of the vendor and report outages", "List the helpers' "
                                  "pricing pages and compare them", "Stop the dev server on port 3000 and restart it",
                                  "Monitor the build log for errors"])
def test_f6_real_work_that_mentions_status_or_stop_still_runs(env, goal):
    assert dx.prepare(Agent("root-ok2"), [{"goal": goal}]) is None


@pytest.mark.parametrize("args,blocked", [
    ({"tasks": [{"goal": "placeholder"}], "subagent_id": "sa-0-abcd", "message": "wrap up"}, True),
    ({"tasks": [{"goal": "x"}], "action": "spawn", "subagent_id": "sa-0-abcd"}, True),
    ({"message": "faster please"}, True),
    ({"action": "steer", "subagent_id": "sa-0-abcd", "message": "wrap up", "tasks": [{"goal": "placeholder"}]}, False),
    ({"action": "list"}, False),
    ({"tasks": [{"goal": "Check the docs"}]}, False),
])
def test_f6_a_spawn_carrying_live_control_fields_is_refused_before_it_starts(env, args, blocked):
    """The structural half of F6: upstream treats a call without `action` as a spawn, so a model that meant to steer or
    stop (subagent_id / message set) would start a helper from its tasks. The pre_tool_call hook refuses that call."""
    out = dx.pre_tool_call("delegate_task", session_id="root-ctl2", args=dict(args), tool_call_id="c1")
    if blocked:
        assert out and out["action"] == "block" and 'action=\"steer\"' in out["message"]
    else:
        assert out is None or out.get("action") != "block"
