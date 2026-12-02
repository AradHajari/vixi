"""Software factory: the per-project coding-agent allow-list is enforced in code on every delegation path,
and every delegation returns a card."""
from __future__ import annotations

import json
import time
from types import SimpleNamespace

import pytest

from hermes_cloud import factory_policy as fp
from hermes_cloud.agent import Agent
from hermes_cloud.hermes_plugin import approvals, client, factory
from hermes_cloud.hermes_plugin import time_common as tc


def ctx(allow, default_agent="hermes", model=None):
    return {"project": {"id": "p1", "agentPolicy": {"allow": allow, "defaultAgent": default_agent, "defaultModel": model}}, "chat": None}


@pytest.fixture
def world(monkeypatch, tmp_path):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    w = SimpleNamespace(policy=ctx(None), calls=[], status=200)

    def call(method, path, body=None, **kw):
        return w.status, w.policy
    monkeypatch.setattr(tc, "call", call)

    def node_action(action, body):
        w.calls.append((action, dict(body)))
        if action == "scratch":
            return {"ok": True, "result": {"folder": "/h/Vixi/scratch/c", "changes": "A  fib.py" if body.get("status") else ""}}
        if action == "run":
            return {"ok": True, "result": {"exit_code": 0, "stdout": "/repo\n M a.py\n", "stderr": ""}}
        return {"ok": True, "result": {"run_id": "r1", "outcome": "completed", "session_id": "s"}}
    monkeypatch.setattr(client, "node_action", node_action)
    from hermes_cloud.hermes_plugin import coder_bg
    monkeypatch.setattr(coder_bg, "POLL_WAIT_S", 0.01)

    def durable(action, body, timeout=60.0):
        args = body.get("args") or {}
        w.calls.append((action, dict(args, **{k: body[k] for k in ("node", "session_id", "node_id") if body.get(k)})))
        if action == "coder-start":
            return {"ok": True, "node_id": "dev1", "node": "Mac", "result": {"run_id": "nr1", "state": "running", "cwd": args.get("cwd")}}
        if action == "coder-events":
            return {"ok": True, "result": {"events": [
                {"type": "run.started", "run_id": "nr1", "seq": 1},
                {"type": "usage", "cost_usd": 0.05, "input_tokens": 1000, "output_tokens": 200, "seq": 2},
                {"type": "message", "text": "did it", "final": True, "seq": 3},
                {"type": "run.finished", "outcome": "completed", "seq": 4}], "cursor": 4, "state": "finished",
                "result": {"outcome": "completed", "summary": "did it", "cost_usd": 0.05, "usage": {"input_tokens": 1000, "output_tokens": 200}}}}
        return {"ok": True, "result": {}}
    monkeypatch.setattr(coder_bg, "node", durable)
    return w


def settled(r, timeout=5.0):
    """The final card of a background delegation (the follower thread settles it)."""
    from hermes_cloud.hermes_plugin import coder_bg
    end = time.time() + timeout
    while time.time() < end:
        h = coder_bg.load(r["id"])
        if h and h.get("finished"):
            return h["card"]
        time.sleep(0.02)
    raise AssertionError("the run did not settle")


def test_decide_matrix():
    assert fp.decide(None, "codex")[0]
    assert fp.decide({"allow": None}, "claude_code")[0]
    assert fp.decide({"allow": ["codex"]}, "codex")[0]
    assert fp.decide({"allow": ["claude-code"]}, "claude_code")[0]          # adapter id and policy id are one agent
    assert not fp.decide({"allow": ["codex"]}, "claude-code")[0]
    assert not fp.decide({"allow": []}, "acp:foo")[0]
    assert fp.decide({"allow": []}, "hermes")[0]                            # Vixi itself is never an external agent
    assert fp.policy_from_context(404, None) == (None, None)
    assert fp.policy_from_context(502, {})[1]


def test_account_wide_off_beats_project_allow():
    pol, err = fp.policy_from_context(200, {"project": {"agentPolicy": {"allow": ["codex", "claude-code"]}}, "disabledAgents": ["codex"]})
    assert err is None and not fp.decide(pol, "codex")[0] and fp.decide(pol, "claude_code")[0]
    pol, _ = fp.policy_from_context(200, {"project": None, "disabledAgents": ["claude-code"]})   # no project: still off
    assert not fp.decide(pol, "claude-code")[0] and fp.decide(pol, "hermes")[0]


@pytest.mark.parametrize("cmd,who", [("claude -p 'x' --permission-mode acceptEdits", "claude-code"), ("cd p && codex exec --full-auto y", "codex"),
                                     ("FOO=1 /usr/local/bin/claude -p x", "claude-code"), ("ls; opencode run z", "opencode"),
                                     ("echo claude", None), ("git commit -m 'codex'", None)])
def test_cli_detection(cmd, who):
    assert fp.cli_agent(cmd) == who


def test_switched_off_agent_is_never_called_and_card_says_so(world):
    world.policy = ctx(["codex"])
    r = factory.delegate({"agent": "claude-code", "task": "refactor", "why": "deep refactor", "cwd": "/repo"}, "chat1")
    assert r["ok"] is False and r["error"]["code"] == "agent_off"
    assert r["card"]["outcome"] == "blocked" and r["card"]["agent"] == "claude-code"
    assert world.calls == []                                                # nothing reached the node
    assert json.loads((factory._home() / "factory" / "delegations.jsonl").read_text().splitlines()[-1])["outcome"] == "blocked"


def test_unreadable_policy_fails_closed(world):
    world.status = 502
    r = factory.delegate({"agent": "codex", "task": "x", "why": "y"}, "chat1")
    assert r["error"]["code"] == "agent_off" and world.calls == []


def test_allowed_agent_runs_and_returns_card(world):
    world.policy = ctx(["codex", "claude-code"], "codex", "gpt-x")
    r = factory.delegate({"agent": "codex", "task": "add tests", "why": "fast patch", "cwd": "/repo"}, "chat1")
    assert r["ok"] and r["status"] == "running" and r["card"]["outcome"] == "running"      # returns at once; runs in the background
    card = settled(r)
    assert card["outcome"] == "completed" and card["cost_usd"] == 0.05 and "did it" in card["result"] and "a.py" in card["result"]
    kind, body = next(c for c in world.calls if c[0] == "coder-start")
    assert body["agent"] == "codex" and body["model"] == "gpt-x" and body["prompt"].endswith("\n\nadd tests") and "Your working folder is" in body["prompt"] and body["session_id"] == "chat1"


def noproj(ready=("claude-code", "codex"), computer=True, off=()):
    return {"project": None, "chat": None, "memory": None, "disabledAgents": list(off), "codingReady": {"ready": list(ready), "computer": computer}}


def test_no_project_means_no_policy(world):
    world.policy = {"project": None, "chat": None, "memory": None}
    assert factory.delegate({"agent": "claude-code", "task": "x", "why": "y"}, "c")["ok"]


def test_plain_chat_runs_in_a_scratch_folder(world, monkeypatch):
    world.policy = noproj()

    def node_action(action, body):
        world.calls.append((action, dict(body)))
        if action == "scratch":
            return {"ok": True, "result": {"folder": "/h/Vixi/scratch/chat1", "changes": "A  fib.py" if body.get("status") else ""}}
        return {"ok": True, "result": {"run_id": "r1", "outcome": "completed"}}
    monkeypatch.setattr(client, "node_action", node_action)
    r = factory.delegate({"agent": "codex", "task": "write fib and test it", "why": "asked", "cwd": "/Users/x/secret", "worktree": True}, "chat1")
    assert r["ok"] and r["card"]["scratch"] is True and r["card"]["folder"] == "/h/Vixi/scratch/chat1"
    assert "fib.py" in settled(r)["result"]
    _, run = next(c for c in world.calls if c[0] == "coder-start")
    assert run["cwd"] == "/h/Vixi/scratch/chat1"                      # the model's cwd is ignored outside a project
    assert not any("worktree add" in str(c[1].get("command")) for c in world.calls)


def test_plain_chat_not_connected_gets_a_next_step(world):
    world.policy = noproj(ready=["codex"])
    r = factory.delegate({"agent": "claude-code", "task": "x", "why": "y"}, "c")
    assert r["error"]["code"] == "agent_off" and "Connect Claude Code in Connections" in r["error"]["message"] and world.calls == []
    world.policy = noproj(ready=[], computer=False)
    r = factory.delegate({"agent": "codex", "task": "x", "why": "y"}, "c")
    assert "pair a computer" in r["error"]["message"] and world.calls == []


def test_plain_chat_account_switch_off_wins(world):
    world.policy = noproj(off=["codex"])
    r = factory.delegate({"agent": "codex", "task": "x", "why": "y"}, "c")
    assert r["error"]["code"] == "agent_off" and "switched off" in r["error"]["message"] and world.calls == []


def test_project_policy_only_narrows_the_ready_list(world):
    p = ctx(["claude-code", "codex"])
    p["codingReady"] = {"ready": ["codex"], "computer": True}
    world.policy = p
    assert not factory.delegate({"agent": "claude-code", "task": "x", "why": "y", "cwd": "/repo"}, "c")["ok"]   # allowed by the project, not connected
    assert factory.delegate({"agent": "codex", "task": "x", "why": "y", "cwd": "/repo"}, "c")["ok"]
    p["project"]["agentPolicy"]["allow"] = ["claude-code"]
    assert not factory.delegate({"agent": "codex", "task": "x", "why": "y", "cwd": "/repo"}, "c")["ok"]         # connected, not allowed here


def test_tool_is_always_registered_and_named():
    from hermes_cloud.hermes_plugin import eager
    reg = []
    factory.register(SimpleNamespace(register_tool=lambda **kw: reg.append(kw)))
    assert reg and "check_fn" not in reg[0] and {r["name"] for r in reg} == {"code_delegate", "code_run"}
    assert "code_delegate" in eager.EAGER_TOOLS and "code_run" in eager.named_names()


def test_catalog_check_follows_connected_agents(world, monkeypatch):
    monkeypatch.setitem(factory._READY, "at", 0.0)
    world.policy = noproj(ready=[])
    assert factory.connected_agents() is False
    monkeypatch.setitem(factory._READY, "at", 0.0)
    world.policy = noproj(ready=["codex"])
    assert factory.connected_agents() is True


@pytest.mark.asyncio
async def test_gateway_refuses_coder_when_not_ready_but_not_a_plain_cli(monkeypatch):
    a = Agent.__new__(Agent)
    async def proxy(method, path, **kw):
        return 200, noproj(ready=[])
    a.control_proxy = proxy
    assert "Connect Codex in Connections" in (await a.agent_refusal("s1", "codex", need_ready=True))
    assert await a.agent_refusal("s1", "codex") is None             # node_run of a CLI keeps the old rule (only switches)


def test_two_parts_get_separate_worktrees(world):
    world.policy = ctx(["codex", "claude-code"])
    for agent, name in (("claude-code", "api"), ("codex", "ui")):
        assert factory.delegate({"agent": agent, "task": "t", "why": "w", "cwd": "/repo", "worktree": True, "name": name}, "c")["ok"]
    runs = [b for k, b in world.calls if k == "coder-start"]
    assert runs[0]["cwd"] != runs[1]["cwd"] and all("/.vixi-worktrees/" in r["cwd"] for r in runs)
    adds = [b["command"] for k, b in world.calls if k == "run" and "worktree add" in b["command"]]
    assert len(adds) == 2 and adds[0] != adds[1]


def test_tool_is_gated_like_node_run():
    assert "code_delegate" in approvals.NODE_ACTING and "code_delegate" in approvals.RISKY_TOOLS
    assert len(json.dumps(factory.SCHEMA)) < 2200      # eager: it rides in every request's tools block


async def test_gateway_refuses_agent_off_for_coder_and_shell(monkeypatch):
    async def control_proxy(method, path, body=None, timeout=15.0):
        assert "projects/context?session=root1" in path
        return 200, ctx(["codex"])
    fake = SimpleNamespace(control_proxy=control_proxy)
    fake.agent_refusal = lambda s, a, **k: Agent.agent_refusal(fake, s, a, **k)
    st, res = await Agent.node_tool(fake, "coder", {"agent": "claude_code", "prompt": "x", "policy_session": "root1", "session_id": "child"})
    assert st == 200 and res["error"]["code"] == "agent_off" and res["blocked"]
    # a coding agent started through the shell is steered to code_delegate at once (no key, no card there)
    st, res = await Agent.node_tool(fake, "run", {"command": "cd p && claude -p 'x'", "policy_session": "root1", "session_id": "child"})
    assert st == 200 and res["error"]["code"] == "use_code_delegate" and res["blocked"]
    assert "code_delegate" in res["error"]["message"] and "Connections > AI subscriptions" in res["error"]["message"]
    for probe in ("claude --version", "codex login status"):
        assert fp.CLI_PROBE.search(probe)
    # an allowed agent passes the policy check (and then needs a device: not part of this test)
    assert await Agent.agent_refusal(fake, "root1", "codex") is None
    assert await Agent.agent_refusal(fake, "", "claude_code") is None   # no chat, no project


def test_delegation_is_a_node_of_the_subagent_tree(world, monkeypatch, tmp_path):
    """code_delegate registers a swarm member (the existing tree / run card / member chat) and finishes it with the outcome."""
    from hermes_cloud.hermes_plugin import swarm_store
    monkeypatch.setattr(swarm_store, "default", lambda: swarm_store.Store(tmp_path / "swarm.db"))
    st = swarm_store.default()
    monkeypatch.setattr(swarm_store, "default", lambda: st)
    out = factory.delegate({"agent": "codex", "task": "fix it", "why": "small fix"}, "chat-1")
    assert out["ok"]
    settled(out)
    run = st.ensure_run("chat-1")
    ms = st.members(run["id"])
    kids = [m for m in ms if m["id"].startswith("coder:codex-")]
    assert kids and kids[0]["status"] == "done" and kids[0]["parent_id"] == "root"


def test_node_of_names_the_only_online_computer(monkeypatch):
    from hermes_cloud.hermes_plugin import factory
    nodes = {"nodes": [{"id": "dev1", "online": True}, {"id": "dev2", "online": False}, {"id": "b", "online": True, "browser": {"name": "Chrome"}}]}
    monkeypatch.setattr(factory.client, "call", lambda *a, **k: (200, nodes))
    assert factory._node_of({}) == "dev1" and factory._node_of({"node": "mac"}) == "mac"
    nodes["nodes"].append({"id": "dev3", "online": True})
    assert factory._node_of({}) is None                       # two online computers: not guessed
    def boom(*a, **k): raise RuntimeError("x")
    monkeypatch.setattr(factory.client, "call", boom)
    assert factory._node_of({}) is None


def test_terminal_and_node_run_of_a_coding_agent_are_blocked_with_the_steer():
    from hermes_cloud.hermes_plugin import approvals as ap
    for tool in ("terminal", "node_run"):
        out = ap._pre_tool_call(tool_name=tool, session_id="s", args={"command": "cd /tmp/x && claude -p 'write is_prime'"})
        assert out["action"] == "block" and "code_delegate" in out["message"]
    out = ap._pre_tool_call(tool_name="terminal", session_id="s", args={"command": "claude --version"})
    assert not out or "code_delegate" not in str(out.get("message"))


def test_scratch_fallback_needs_no_workspace_and_failure_is_plain_and_not_retried(world, monkeypatch):
    world.policy = noproj()
    factory._FAILED.clear(); factory._INFLIGHT.clear()
    monkeypatch.setattr(client, "node_action", lambda action, body: {"ok": False, "error": {"code": "agent_unavailable", "message": "offline"}})
    r = factory.delegate({"agent": "claude-code", "task": "a", "why": "y"}, "retry1")
    assert not r["ok"] and "workspace" not in r["error"]["message"].lower() and "offline" in r["card"]["result"]
    r2 = factory.delegate({"agent": "claude-code", "task": "a different brief", "why": "y"}, "retry1")   # the model's retry: no second run
    assert r2["error"]["code"] == "delegation_failed_recently" and "Do not call code_delegate again" in r2["error"]["message"]
    assert "workspace" not in r2["error"]["message"].lower()


def test_same_brief_twice_is_the_same_run_and_other_briefs_run_in_parallel(world, monkeypatch):
    from hermes_cloud.hermes_plugin import coder_bg
    world.policy = noproj()
    factory._FAILED.clear(); factory._INFLIGHT.clear()
    monkeypatch.setattr(coder_bg, "_spawn", lambda h: None)          # keep them running (no follower)
    a = factory.delegate({"agent": "claude-code", "task": "build part A", "why": "y"}, "dup1")
    b = factory.delegate({"agent": "claude-code", "task": "build  part A ", "why": "y"}, "dup1")
    c = factory.delegate({"agent": "claude-code", "task": "build part B", "why": "y"}, "dup1")
    assert a["status"] == "running" and b["status"] == "already_running" and b["id"] == a["id"]
    assert c["status"] == "running" and c["id"] != a["id"]
    assert sum(1 for k, _ in world.calls if k == "coder-start") == 2


@pytest.mark.parametrize("agent,why,want", [
    ("claude-code", "The user requested to use Claude Code to implement is_even(n) in a file with unit tests.", "Implement is_even(n) in a file with unit tests"),
    ("claude-code", "Write is_even(n) with tests", "Claude Code · Write is_even(n) with tests"),
    ("codex", "Use Codex to review the login change", "Codex · Review the login change"),
    ("claude-code", "claude-code: The user wants me to fix the flaky test. It fails on CI.", "Fix the flaky test"),
    ("cursor", "", "Cursor · Coding task"),
])
def test_clean_title(agent, why, want):
    got = factory.clean_title(why, agent) if not want.startswith(("Claude Code", "Codex", "Cursor")) else factory.coder_goal(agent, {"why": why})
    assert got == want
    assert len(factory.clean_title(why * 5, agent)) <= 49


@pytest.mark.parametrize("auto,want", [(False, "accept_edits"), (True, "auto")])
def test_model_cannot_pick_auto_mode_outside_an_auto_chat(world, monkeypatch, auto, want):
    world.policy = ctx(["codex"], "codex")
    monkeypatch.setattr(approvals, "is_auto", lambda sid: auto)
    monkeypatch.setattr(approvals, "auto_allow_list", lambda sid: [])
    r = factory.delegate({"agent": "codex", "task": "t", "why": "w", "cwd": "/repo", "mode": "auto"}, "chat-mode")
    settled(r)
    _, body = next(c for c in world.calls if c[0] == "coder-start")
    assert body["mode"] == want
