"""Coder adapters: parsers on canned native lines, a fake `claude` for the approval round trip, detection and keys."""

from __future__ import annotations

import asyncio
import json
import stat
import sys
from pathlib import Path
from typing import Any

import pytest

from hermes_node import secretstore
from hermes_node.coders import registry
from hermes_node.coders.base import KeepAwake, RunSpec
from hermes_node.coders.claude import ClaudeAdapter
from hermes_node.coders.codex import CodexAdapter
from hermes_node.coders.cursor import CursorAdapter
from hermes_node.coders.antigravity import AntigravityAdapter
from hermes_node.coders.opencode import OpenCodeAdapter


def collector():
    evs: list[dict[str, Any]] = []

    async def emit(e: dict[str, Any]) -> None:
        evs.append(e)
    return evs, emit


async def feed(ad, lines, mode="accept_edits"):
    evs, emit = collector()
    ad._emit, ad.spec = emit, RunSpec(prompt="x", cwd="/tmp", mode=mode)
    ad._streamed = set()
    for l in lines:
        await ad.on_line(l)
    return evs


def types(evs):
    return [e["type"] for e in evs]


async def test_claude_edit_diff_usage_limits():
    ad = ClaudeAdapter(path="/bin/true")
    evs = await feed(ad, [
        {"type": "system", "subtype": "init", "session_id": "s1", "model": "m", "cwd": "/w"},
        {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t1", "name": "Edit", "input": {"file_path": "/w/a.py", "old_string": "a-b\n", "new_string": "a+b\n"}}]}},
        {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]}},
        {"type": "rate_limit_event", "rate_limit_info": {"status": "allowed_warning", "unifiedWindows": {"seven_day": {"utilization": 0.77, "resetsAt": 5}}}},
        {"type": "result", "result": "done", "total_cost_usd": 0.5, "usage": {"input_tokens": 3, "output_tokens": 4, "cache_read_input_tokens": 9}},
    ])
    assert types(evs) == ["run.started", "tool.started", "diff", "tool.finished", "limits", "usage", "message"]
    d = next(e for e in evs if e["type"] == "diff")
    assert d["additions"] == 1 and d["deletions"] == 1 and "+a+b" in d["unified"]
    u = next(e for e in evs if e["type"] == "usage")
    assert u["cost_usd"] == 0.5 and u["cache_read_tokens"] == 9 and u["reported"] is True
    assert next(e for e in evs if e["type"] == "limits")["window"] == "7d"
    assert ad.files_changed == {"/w/a.py"}


async def test_claude_limit_error_classified():
    ad = ClaudeAdapter(path="/bin/true")
    evs = await feed(ad, [{"type": "result", "is_error": True, "result": "You've hit your usage limit. Resets 5pm."}])
    assert ad.outcome == "limited" and evs[-1]["code"] == "limit" and evs[-1]["retryable"]


async def test_codex_items():
    ad = CodexAdapter(path="/bin/true")
    ad.done = asyncio.Event()
    ad._emit, ad.spec = (e := collector())[1], RunSpec(prompt="x", cwd="/w")
    evs = e[0]
    await ad.on_notify("item/started", {"item": {"type": "commandExecution", "id": "c1", "command": "ls", "cwd": "/w"}})
    await ad.on_notify("item/completed", {"item": {"type": "commandExecution", "id": "c1", "status": "completed", "exitCode": 0, "aggregatedOutput": "a\n"}})
    await ad.on_notify("item/completed", {"item": {"type": "fileChange", "id": "f1", "status": "completed", "changes": [{"path": "/w/a.py", "kind": {"type": "update"}, "diff": "--- a\n+++ b\n-x\n+y\n"}]}})
    await ad.on_notify("thread/tokenUsage/updated", {"tokenUsage": {"last": {"inputTokens": 5, "outputTokens": 2, "cachedInputTokens": 1}, "modelContextWindow": 100}})
    await ad.on_notify("account/rateLimits/updated", {"rateLimits": {"primary": {"usedPercent": 90, "resetsAt": 7}}})
    await ad.on_notify("turn/completed", {"turn": {"status": "completed"}})
    assert types(evs) == ["tool.started", "tool.finished", "diff", "tool.finished", "usage", "limits", ]
    assert evs[2]["additions"] == 1 and evs[2]["deletions"] == 1
    assert evs[5]["status"] == "warning" and ad.done.is_set()


async def test_codex_approval_maps_decisions():
    ad = CodexAdapter(path="/bin/true")
    ad._emit, ad.spec = collector()[1], RunSpec(prompt="x", cwd="/w", mode="ask")
    t = asyncio.ensure_future(ad.on_request("item/commandExecution/requestApproval", {"command": "rm x"}, 1))
    await asyncio.sleep(0.01)
    (aid,) = ad.pending
    assert ad.resolve(aid, "allow_session")
    assert await t == {"decision": "acceptForSession"}
    t = asyncio.ensure_future(ad.on_request("item/fileChange/requestApproval", {}, 2))
    await asyncio.sleep(0.01)
    ad.resolve(next(iter(ad.pending)), "decline")
    assert await t == {"decision": "decline"}


async def test_auto_mode_resolves_by_policy_but_danger_asks():
    ad = CodexAdapter(path="/bin/true")
    evs, emit = collector()
    ad._emit, ad.spec = emit, RunSpec(prompt="x", cwd="/w", mode="auto")
    assert await ad.ask("command", "shell", "t", command="npm test") == "allow_once"
    assert evs[-1]["type"] == "approval.auto" and evs[-1]["rule"] == "auto mode" and not ad.pending
    t = asyncio.ensure_future(ad.ask("command", "shell", "t", command="git push origin main"))
    await asyncio.sleep(0.05)
    assert evs[-1]["type"] == "approval.request" and evs[-1]["rule"] == "danger: git push" and ad.pending
    ad.resolve(evs[-1]["id"], "decline")
    assert await t == "decline"


async def test_cursor_and_agy_and_opencode():
    cu = CursorAdapter(path="/bin/true")
    evs = await feed(cu, [
        {"type": "system", "subtype": "init", "session_id": "c", "model": "Auto", "cwd": "/w"},
        {"type": "tool_call", "subtype": "started", "call_id": "k", "tool_call": {"shellToolCall": {"args": {"command": "ls", "description": "list"}}}},
        {"type": "tool_call", "subtype": "completed", "call_id": "k", "tool_call": {"shellToolCall": {"args": {"command": "ls"}, "result": {"success": {"stdout": "a", "exitCode": 0}}}}},
        {"type": "result", "subtype": "success", "result": "ok", "usage": {"inputTokens": 1, "outputTokens": 2}},
    ])
    assert types(evs) == ["run.started", "tool.started", "tool.finished", "usage", "message"] and evs[2]["ok"]
    ag = AntigravityAdapter(path="/bin/true")
    evs = await feed(ag, [
        {"event": "init", "init": {"conversation_id": "z", "cwd": "/w"}},
        {"event": "step_update", "step_update": {"step_index": 2, "state": "ACTIVE", "step_type": "read_file"}},
        {"event": "step_update", "step_update": {"step_index": 2, "state": "DONE", "step_type": "read_file"}},
        {"event": "result", "result": {"status": "SUCCESS", "response": "hi", "usage": {"input_tokens": 3, "output_tokens": 1}}}])
    assert types(evs) == ["run.started", "tool.started", "tool.finished", "usage", "message"]
    oc = OpenCodeAdapter(path="/bin/true")
    evs = await feed(oc, [
        {"type": "tool_use", "sessionID": "o", "part": {"type": "tool", "callID": "c", "tool": "edit", "state": {"status": "completed", "input": {"filePath": "/w/a"}, "metadata": {"diff": "+a\n-b\n"}, "output": "ok"}}},
        {"type": "step_finish", "sessionID": "o", "part": {"type": "step-finish", "cost": 0.01, "tokens": {"input": 4, "output": 5, "cache": {"read": 1, "write": 2}}}}])
    assert types(evs) == ["run.started", "tool.started", "diff", "tool.finished", "usage"] and evs[-1]["cost_usd"] == 0.01


async def test_usage_not_reported_is_null_not_zero():
    cu = CursorAdapter(path="/bin/true")
    evs = await feed(cu, [{"type": "result", "subtype": "success", "result": "ok"}])
    u = next(e for e in evs if e["type"] == "usage")
    assert u["reported"] is False and u["input_tokens"] is None and u["cost_usd"] is None


FAKE_CLAUDE = r'''#!{py}
import json, sys
print(json.dumps({{"type":"system","subtype":"init","session_id":"S","model":"m","cwd":"."}}), flush=True)
first = sys.stdin.readline()
print(json.dumps({{"type":"control_request","request_id":"r1","request":{{"subtype":"can_use_tool","tool_name":"Bash","input":{{"command":"echo hi"}},"tool_use_id":"t"}}}}), flush=True)
resp = json.loads(sys.stdin.readline())
ok = resp["response"]["response"]["behavior"]
print(json.dumps({{"type":"result","result":"behavior="+ok,"usage":{{}}}}), flush=True)
sys.stdin.read()
'''


@pytest.fixture
def fake_claude(tmp_path: Path) -> str:
    p = tmp_path / "claude"
    p.write_text(FAKE_CLAUDE.format(py=sys.executable))
    p.chmod(p.stat().st_mode | stat.S_IEXEC)
    return str(p)


@pytest.mark.parametrize("decision,behavior", [("allow_once", "allow"), ("decline", "deny")])
async def test_claude_approval_round_trip(fake_claude, tmp_path, decision, behavior):
    ad = ClaudeAdapter(path=fake_claude)
    evs, emit = collector()

    async def emit2(e):
        await emit(e)
        if e["type"] == "approval.request":
            assert KeepAwake.active()
            asyncio.get_running_loop().call_soon(ad.resolve, e["id"], decision)
    res = await ad.run(RunSpec(prompt="go", cwd=str(tmp_path), mode="ask", timeout_s=20), emit2)
    assert res["outcome"] == "completed"
    assert next(e for e in evs if e["type"] == "message")["text"] == f"behavior={behavior}"
    assert types(evs).index("approval.request") < types(evs).index("approval.resolved") < types(evs).index("run.finished")
    assert evs[-1]["type"] == "run.finished" and not KeepAwake.active()
    assert [e["seq"] for e in evs] == list(range(1, len(evs) + 1))


async def test_missing_binary_is_a_clear_error(tmp_path):
    ad = ClaudeAdapter(path=None, env={"PATH": str(tmp_path)})
    evs, emit = collector()
    r = await ad.run(RunSpec(prompt="x", cwd=str(tmp_path)), emit)
    assert r["outcome"] == "failed" and evs[0]["code"] == "not_installed"


async def test_cancel_kills_child(tmp_path):
    p = tmp_path / "claude"
    p.write_text(f"#!{sys.executable}\nimport time\ntime.sleep(60)\n")
    p.chmod(0o755)
    ad = ClaudeAdapter(path=str(p))
    evs, emit = collector()
    t = asyncio.ensure_future(ad.run(RunSpec(prompt="x", cwd=str(tmp_path), timeout_s=30), emit))
    await asyncio.sleep(0.5)
    await ad.cancel()
    r = await asyncio.wait_for(t, 10)
    assert r["outcome"] == "cancelled" and evs[-1]["type"] == "run.finished"


class FakeKeychain:
    def __init__(self):
        self.d: dict[str, str] = {}

    def get(self, a):
        return self.d.get(a)

    def set(self, a, v):
        secretstore._check(v)     # the real store's value rule: a padded base64 value is refused
        self.d[a] = v

    def delete(self, a):
        self.d.pop(a, None)


@pytest.fixture(autouse=True)
def _node_home(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_NODE_HOME", str(tmp_path / "nodehome"))


def test_key_presence_never_reads_keychain():
    class Boom(FakeKeychain):
        def get(self, a):
            raise AssertionError("keychain read just to learn presence")
    kc = Boom()
    secretstore.set_backend(kc)
    try:
        assert registry.set_key("codex", "k1")
        assert registry.keys_present()["codex"] is True and registry.has_key("codex") and not registry.has_key("cursor")
        assert "k1" not in (registry._marker_path().read_text())          # marker holds names, never values
        asyncio.run(registry.detect_all({"PATH": ""}))                     # detection reads the marker too
        registry.clear_key("codex")
        assert registry.keys_present()["codex"] is False
    finally:
        secretstore.set_backend(None)


def test_security_cli_times_out_instead_of_hanging(tmp_path):
    slow = tmp_path / "security"
    slow.write_text("#!/bin/sh\nsleep 30\n")
    slow.chmod(0o755)
    import time
    old = secretstore.KEYCHAIN_TIMEOUT_S
    secretstore.KEYCHAIN_TIMEOUT_S = 1
    try:
        t = time.time()
        with pytest.raises(secretstore.KeychainError):
            secretstore.SecurityCliBackend(binary=str(slow)).get("coder-key-codex")
        assert time.time() - t < 5
    finally:
        secretstore.KEYCHAIN_TIMEOUT_S = old


def test_byok_key_goes_to_keychain_only():
    kc = FakeKeychain()
    secretstore.set_backend(kc)
    try:
        assert registry.set_key("claude_code", "sk-ant-test/with+odd=chars")
        assert registry.get_key("claude_code") == "sk-ant-test/with+odd=chars"
        assert "sk-ant" not in "".join(kc.d.values())      # stored encoded, account namespaced
        assert registry.has_key("claude_code") and not registry.has_key("codex")
        assert not registry.set_key("nope", "k") and not registry.set_key("codex", "  ")
        registry.clear_key("claude_code")
        assert not registry.has_key("claude_code")
    finally:
        secretstore.set_backend(None)


async def test_byok_provider_env_usage_recorded_and_cleared(tmp_path, monkeypatch):
    from hermes_node import usage_meter
    monkeypatch.setenv("VIXI_USAGE_LEDGER", str(tmp_path / "ledger.jsonl"))
    kc = FakeKeychain()
    secretstore.set_backend(kc)
    seen: dict[str, Any] = {}

    class Fake(CursorAdapter):
        async def run(self, spec, emit):
            seen.update(spec.env_extra)
            await emit({"type": "usage", "input_tokens": 10, "output_tokens": 5, "cost_usd": None, "model": "m"})
            return {"run_id": "r", "outcome": "completed", "session_id": None}
    monkeypatch.setattr(registry, "adapter_for", lambda *a, **k: Fake())
    try:
        assert not registry.set_key("opencode", "k", "NOT_ALLOWED")
        assert registry.set_key("opencode", "gk-123", "GOOGLE_GENERATIVE_AI_API_KEY")
        assert registry.key_env_name("opencode") == "GOOGLE_GENERATIVE_AI_API_KEY"
        got: list[dict] = []
        async def emit(ev): got.append(ev)
        runs = registry.CoderRuns({})
        await runs.run({"agent": "opencode", "use_key": True, "cwd": str(tmp_path / "proj"), "prompt": "x"}, emit)
        assert seen["GOOGLE_GENERATIVE_AI_API_KEY"] == "gk-123" and seen["GEMINI_API_KEY"] == "gk-123"
        assert got and usage_meter.byok()[0]["agent"].startswith("byok:") or "byok:opencode-google" in usage_meter.counted()
        assert usage_meter.counted()["byok:opencode-google"]["tokens"]["month"]["input"] == 10
        seen.clear()
        await runs.run({"agent": "opencode", "cwd": str(tmp_path), "prompt": "x"}, emit)   # no use_key: no key in env
        assert seen == {}
        registry.clear_key("opencode")
        assert not registry.has_key("opencode") and kc.d == {}
        await runs.run({"agent": "opencode", "use_key": True, "cwd": str(tmp_path), "prompt": "x"}, emit)
        assert seen == {}
    finally:
        secretstore.set_backend(None)


async def test_detect_reports_installed_and_login(tmp_path):
    b = tmp_path / "bin"
    b.mkdir()
    for name, body in {"claude": 'case "$1" in --version) echo "2.0.1 (Claude Code)";; auth) echo \'{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}\';; esac',
                       "codex": 'case "$1" in --version) echo "codex-cli 0.9.0";; login) echo "Logged in using ChatGPT";; esac'}.items():
        f = b / name
        f.write_text("#!/bin/sh\n" + body + "\n")
        f.chmod(0o755)
    d = await registry.detect_all({"PATH": str(b)})
    assert d["claude_code"]["logged_in"] and d["claude_code"]["subscription"] == "max" and d["claude_code"]["version"] == "2.0.1"
    assert d["codex"]["auth_method"] == "chatgpt"
    assert not d["opencode"]["installed"] and not d["cursor"]["installed"]
    assert registry.coder_caps(d) == ["coder.claude_code", "coder.codex"]
    assert "token" not in json.dumps(d).lower()


async def test_cheap_text_falls_back_to_heuristic(monkeypatch):
    monkeypatch.setattr(registry, "gemini_key", lambda env=None: None)
    r = await registry.cheap_text("commit", "diff --git a/x.py b/x.py\n+++ b/x.py\n+1", detected={})
    assert r["heuristic"] and r["text"] == "Update x.py"
    r = await registry.cheap_text("title", "Fix the login bug\nmore", detected={})
    assert r["text"] == "Fix the login bug"


async def test_dispatcher_coder_run_streams_events_and_approves(cfg, workspace, fake_claude):
    from hermes_node.hnp import Dispatcher
    bindir = Path(fake_claude).parent
    got: list[tuple[str, dict]] = []
    disp: Dispatcher

    async def notify(method, params):
        got.append((method, params))
        ev = params.get("event") or {}
        if ev.get("type") == "approval.request":
            r = await disp.invoke({"call_id": "a1", "tool": "coder.approve", "args": {"run_id": ev["run_id"], "id": ev["id"], "decision": "allow_once"}})
            assert r["result"] == {"resolved": True}
    disp = Dispatcher(cfg, notify=notify, coder_env={"PATH": f"{bindir}:/usr/bin:/bin"})
    res = await disp.invoke({"call_id": "r1", "tool": "coder.run", "args": {"agent": "claude_code", "prompt": "go", "mode": "ask"}, "cwd": str(workspace)})
    assert res["ok"] and res["result"]["outcome"] == "completed"
    evs = [p["event"] for m, p in got if m == "tool.stream" and p["stream"] == "coder.event"]
    assert evs[0]["type"] == "status" and evs[-1]["type"] == "run.finished" and any(e["type"] == "approval.request" for e in evs)
    bad = await disp.invoke({"call_id": "r2", "tool": "coder.run", "args": {"agent": "nope", "prompt": "x"}, "cwd": str(workspace)})
    assert not bad["ok"] and bad["result"]["error"]["code"] == "bad_agent"
    out = await disp.invoke({"call_id": "r3", "tool": "coder.run", "args": {"agent": "claude_code", "prompt": "x"}, "cwd": "/etc"})
    assert not out["ok"]          # outside the allowed workspaces


async def test_cheap_text_dev_key_override(monkeypatch):
    monkeypatch.setattr(registry, "gemini_key", lambda env=None: "k")
    seen = {}

    def fake(key, prompt, model=registry.CHEAP_MODEL, timeout=30):
        seen["model"] = model
        return '"Fix login bug"\nextra'
    monkeypatch.setattr(registry, "_gemini_call", fake)
    r = await registry.cheap_text("title", "Fix the login bug")
    assert r == {"text": "Fix login bug", "agent": "vixi", "model": "gemini-3.8-flash", "heuristic": False}
    monkeypatch.setattr(registry, "_gemini_call", lambda *a, **k: (_ for _ in ()).throw(OSError("offline")))
    assert (await registry.cheap_text("title", "Fix the login bug"))["heuristic"]


async def test_cheap_text_prefers_control_and_key_needs_dev_flag(monkeypatch):
    async def ok(kind, text):
        return "Fix login bug"
    registry.set_assist(ok)
    try:
        r = await registry.cheap_text("title", "x")
        assert r["text"] == "Fix login bug" and not r["heuristic"]
    finally:
        registry.set_assist(None)
    monkeypatch.delenv("VIXI_DEV_GEMINI", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY_VIXI", "secret")
    assert registry.gemini_key() is None
    monkeypatch.setenv("VIXI_DEV_GEMINI", "1")
    assert registry.gemini_key() == "secret"


STEER_CLAUDE = r'''#!{py}
import json, sys
a = sys.argv
resume = "--resume" in a
print(json.dumps({{"type":"system","subtype":"init","session_id":"S","model":"m","cwd":"."}}), flush=True)
first = json.loads(sys.stdin.readline())
txt = json.dumps(first)
if resume:
    print(json.dumps({{"type":"result","result":"resumed with "+txt[-60:],"usage":{{}}}}), flush=True)
    sys.stdin.read()
else:
    print(json.dumps({{"type":"assistant","message":{{"content":[{{"type":"text","text":"working"}}]}}}}), flush=True)
    sys.stdin.read()
'''


async def test_steer_cancels_and_resumes_with_the_message(tmp_path):
    from hermes_node.coders.registry import CoderRuns
    p = tmp_path / "bin" / "claude"
    p.parent.mkdir()
    p.write_text(STEER_CLAUDE.format(py=sys.executable))
    p.chmod(p.stat().st_mode | stat.S_IEXEC)
    runs = CoderRuns({"PATH": str(p.parent) + ":/usr/bin:/bin"})
    evs, emit = collector()
    t = asyncio.ensure_future(runs.run({"agent": "claude_code", "prompt": "go", "cwd": str(tmp_path), "mode": "ask"}, emit))
    for _ in range(100):
        if any(e["type"] == "message.delta" or e["type"] == "message" for e in evs):
            break
        await asyncio.sleep(0.05)
    rid = evs[0]["run_id"]
    assert await runs.steer(rid, "use the other file")
    res = await asyncio.wait_for(t, 20)
    assert res["outcome"] == "completed"
    assert "use the other file" in next(e for e in evs if e["type"] == "message" and "resumed" in e["text"])["text"]
    assert [e["type"] for e in evs].count("run.finished") == 1 and [e["type"] for e in evs].count("run.started") == 1
    assert {e["run_id"] for e in evs} == {rid}


async def test_decline_carries_the_users_words(fake_claude, tmp_path):
    ad = ClaudeAdapter(path=fake_claude)
    evs, emit = collector()

    async def emit2(e):
        await emit(e)
        if e["type"] == "approval.request":
            asyncio.get_running_loop().call_soon(ad.resolve, e["id"], "decline", "not in prod")
    await ad.run(RunSpec(prompt="go", cwd=str(tmp_path), mode="ask", timeout_s=20), emit2)
    assert next(e for e in evs if e["type"] == "message")["text"] == "behavior=deny"
    assert ad.last_message == "not in prod"

async def test_opencode_nested_patch_path_input_and_auth_error():
    ad = OpenCodeAdapter(path="/bin/true")
    part = {"type": "tool", "callID": "c1", "tool": "edit", "sessionID": "s", "state": {"status": "completed", "input": {"path": "/w/a.py"}, "output": "ok",
            "metadata": {"metadata": {"files": [{"file": "a.py", "patch": "--- a\n+++ b\n-x\n+y\n+z\n", "status": "modified", "additions": 2, "deletions": 1}]}}}}
    evs = await feed(ad, [{"type": "tool_use", "sessionID": "s", "part": part},
                          {"type": "error", "error": {"type": "provider.auth", "message": "Authentication failed: bad key", "status": 403}}])
    d = next(e for e in evs if e["type"] == "diff")
    assert d["path"] == "a.py" and (d["additions"], d["deletions"]) == (2, 1)
    assert next(e for e in evs if e["type"] == "tool.started")["input"] == {"path": "/w/a.py"}
    er = next(e for e in evs if e["type"] == "error")
    assert er["code"] == "auth" and ad.outcome == "failed"
    assert "--standalone" not in ad.argv(RunSpec(prompt="p", cwd="/w")) and "--standalone" in ad.argv(RunSpec(prompt="p", cwd="/w", env_extra={"K": "v"}))


async def test_cursor_partial_edit_uses_whole_file_after_content():
    ad = CursorAdapter(path="/bin/true")
    body = {"args": {"path": "/w/r.py", "streamContent": "  n += 2"}, "result": {"success": {"beforeFullFileContent": "a\n  n += 1\nb\n", "afterFullFileContent": "a\n  n += 2\nb\n"}}}
    evs = await feed(ad, [{"type": "tool_call", "subtype": "completed", "call_id": "c", "tool_call": {"editToolCall": body}}])
    d = next(e for e in evs if e["type"] == "diff")
    assert (d["additions"], d["deletions"]) == (1, 1)


async def test_antigravity_tool_info_diff_and_denied_actions(tmp_path):
    f = tmp_path / "a.py"; f.write_text("x = 1\n")
    ad = AntigravityAdapter(path="/bin/true")
    ad.spec = RunSpec(prompt="x", cwd=str(tmp_path))
    evs = await feed(ad, [{"event": "step_update", "step_update": {"step_index": 1, "state": "ACTIVE", "step_type": "tool", "tool_name": "edit_file", "tool_info": {"parameters": {"Path": str(f)}}}}])
    f.write_text("x = 2\n")
    steps = []
    steps.append({"event": "step_update", "step_update": {"step_index": 1, "state": "DONE", "step_type": "tool", "tool_name": "edit_file", "tool_info": {"parameters": {"Path": str(f)}}}})
    steps.append({"event": "step_update", "step_update": {"step_index": 2, "state": "ERROR", "step_type": "tool", "tool_name": "run_command", "tool_info": {"parameters": {"CommandLine": "ls"}, "error": {"message": "permission check failed"}}}})
    steps.append({"event": "result", "result": {"status": "SUCCESS", "response": "", "usage": {"input_tokens": 5, "output_tokens": 1}, "denied_actions": [{"action": "command", "display_name": "Bash"}]}})
    for l in steps:
        await ad.on_line(l)
    d = next(e for e in evs if e["type"] == "diff")
    assert (d["additions"], d["deletions"]) == (1, 1)
    ts = [e for e in evs if e["type"] == "tool.started" and e["id"] == "step2"][0]
    assert ts["title"] == "ls" and ts["input"] == {"command": "ls"}
    assert next(e for e in evs if e["type"] == "tool.finished" and e["id"] == "step2")["output"] == "permission check failed"
    r = next(e for e in evs if e["type"] == "approval.resolved")
    assert r["decision"] == "decline" and r["by"] == "policy"
    assert ad.outcome == "failed"


async def test_acp_tool_input_raw_output_and_usage_not_reported():
    from hermes_node.coders.acp import AcpAdapter
    ad = AcpAdapter(["/bin/true"])
    evs, emit = collector()
    ad._emit, ad.spec = emit, RunSpec(prompt="x", cwd="/tmp")
    await ad.on_notify("session/update", {"update": {"sessionUpdate": "tool_call", "toolCallId": "t", "title": "`./check.sh`", "kind": "execute", "rawInput": {"command": "./check.sh"}}})
    await ad.on_notify("session/update", {"update": {"sessionUpdate": "tool_call_update", "toolCallId": "t", "status": "completed", "rawOutput": {"exitCode": 1, "stdout": "FAILED"}}})
    assert next(e for e in evs if e["type"] == "tool.started")["input"] == {"command": "./check.sh"}
    f = next(e for e in evs if e["type"] == "tool.finished")
    assert f["output"] == "FAILED" and f["exit_code"] == 1 and f["ok"] is False


def test_opencode_provider_config_for_google_key_merges_and_never_holds_the_key():
    from hermes_node.coders.opencode import provider_config
    assert provider_config({"PATH": "/bin"}) is None
    env = {"GOOGLE_GENERATIVE_AI_API_KEY": "gk-SECRET", "OPENCODE_CONFIG_CONTENT": json.dumps({"model": "google/gemini-4-carbon", "provider": {"google": {"models": {"gemini-4-neon": {"name": "Mine"}}}}})}
    cfg = provider_config(env)
    assert "gk-SECRET" not in cfg
    j = json.loads(cfg)
    m = j["provider"]["google"]["models"]
    assert set(m) >= {"gemini-4-neon", "gemini-4-carbon", "gemini-3.8-flash"} and m["gemini-4-neon"]["name"] == "Mine"   # the user's entry wins
    assert m["gemini-3.8-flash"]["limit"] == {"context": 1048576, "output": 65536} and j["model"] == "google/gemini-4-carbon"
    assert json.loads(provider_config({"GEMINI_API_KEY": "k", "OPENCODE_CONFIG_CONTENT": "not json"}))["provider"]["google"]
    ad = OpenCodeAdapter(path="/bin/true", env={})
    e = ad.env_for(RunSpec(prompt="x", cwd="/tmp", env_extra={"GEMINI_API_KEY": "k"}))
    assert "gemini-3.8-flash" in e["OPENCODE_CONFIG_CONTENT"]
    assert "OPENCODE_CONFIG_CONTENT" not in ad.env_for(RunSpec(prompt="x", cwd="/tmp"))


FAKE_ACP = r'''
import json, sys, time
mode = sys.argv[1]
def out(o): sys.stdout.write(json.dumps(o) + "\n"); sys.stdout.flush()
for line in sys.stdin:
    m = json.loads(line); i = m.get("id"); meth = m.get("method")
    if meth == "initialize":
        out({"jsonrpc": "2.0", "id": i, "result": {"protocolVersion": 1, "authMethods": [{"id": "opencode-login", "name": "Login with opencode"}]}})
    elif meth == "session/new":
        out({"jsonrpc": "2.0", "id": i, "result": {"sessionId": "s1", "configOptions": [{"id": "model", "type": "select", "currentValue": "a/x", "options": [{"value": "a/x"}, {"value": "google/gemini-3.8-flash"}]}]}})
        out({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s1", "update": {"sessionUpdate": "available_commands_update", "availableCommands": []}}})
    elif meth == "session/set_config_option":
        open(sys.argv[2], "w").write(json.dumps(m["params"])); out({"jsonrpc": "2.0", "id": i, "result": {}})
    elif meth == "session/prompt":
        if mode == "silent":
            continue
        if mode == "autherr":
            out({"jsonrpc": "2.0", "id": i, "error": {"code": -32000, "message": "Authentication required"}}); continue
        for t in ("Hello ", "world"):
            out({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s1", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": t}}}})
        out({"jsonrpc": "2.0", "id": i, "result": {"stopReason": "end_turn"}})
'''


async def _acp_run(tmp_path, mode, model=None, first_s=90.0):
    from hermes_node.coders.acp import AcpAdapter
    f = tmp_path / "fake_acp.py"
    f.write_text(FAKE_ACP)
    ad = AcpAdapter([sys.executable, str(f), mode, str(tmp_path / "opt.json")], env={"PATH": "/usr/bin:/bin"})
    ad.FIRST_ACTIVITY_S = first_s
    evs, emit = collector()
    res = await ad.run(RunSpec(prompt="hi", cwd=str(tmp_path), model=model, timeout_s=30), emit)
    return ad, evs, res


async def test_acp_final_message_model_selection_and_auth_errors(tmp_path):
    ad, evs, res = await _acp_run(tmp_path, "ok", model="google/gemini-3.8-flash")
    assert res["outcome"] == "completed" and res["summary"] == "Hello world"       # the summary comes from the streamed chunks
    assert [e for e in evs if e["type"] == "message"][0]["final"] is True
    assert json.loads((tmp_path / "opt.json").read_text()) == {"sessionId": "s1", "configId": "model", "value": "google/gemini-3.8-flash"}
    ad, evs, res = await _acp_run(tmp_path, "autherr")
    err = [e for e in evs if e["type"] == "error"][0]
    assert res["outcome"] == "failed" and err["code"] == "auth" and "opencode auth login" in err["message"]
    ad, evs, res = await _acp_run(tmp_path, "silent", first_s=1.0)                    # a stuck login: no update ever arrives
    err = [e for e in evs if e["type"] == "error"][0]
    assert res["outcome"] == "failed" and err["code"] == "auth" and "sign-in may have expired" in err["message"]


def test_opencode_connect_uses_a_terminal_and_cli_login_argv(monkeypatch, tmp_path):
    from hermes_node import coding_sync as cs
    assert registry.LOGIN_ARGV["opencode"] == ["auth", "login"]
    seen: list[Any] = []

    async def fake(exe, argv, env=None):
        seen.append((exe, argv))
    monkeypatch.setattr(registry, "open_terminal_login", fake)
    exe = tmp_path / "opencode"
    exe.write_text("#!/bin/sh\n")
    exe.chmod(0o755)
    asyncio.run(cs.connect_cli("opencode", {"PATH": str(tmp_path)}))
    assert seen == [(str(exe), ["auth", "login"])]

async def test_delta_coalescer_merges_text_deltas_keeps_order_and_flushes_on_other_events():
    from hermes_node.coders.events import DeltaCoalescer
    out: list[dict] = []

    async def send(ev):
        out.append(ev)
    c = DeltaCoalescer(send, every=0.05)
    for t in ("a", "b", "c"):
        await c.push({"type": "message.delta", "text": t, "run_id": "r"})
    await c.push({"type": "tool.started", "id": "t1", "run_id": "r"})           # not a delta: pending text goes first
    await c.push({"type": "tool.output", "id": "t1", "text": "x", "run_id": "r"})
    await c.push({"type": "tool.output", "id": "t2", "text": "y", "run_id": "r"})   # another tool: a new frame
    await c.push({"type": "reasoning.delta", "text": "r1", "run_id": "r"})
    import asyncio
    await asyncio.sleep(0.15)                                                       # the timer flushes a quiet tail
    assert [(e["type"], e.get("text")) for e in out] == [("message.delta", "abc"), ("tool.started", None), ("tool.output", "x"), ("tool.output", "y"), ("reasoning.delta", "r1")]
    await c.push({"type": "message.delta", "text": "z", "run_id": "r"})
    await c.close()
    assert out[-1]["text"] == "z" and len(out) == 6
    for i in range(500):
        await c.push({"type": "message.delta", "text": "w", "run_id": "r"})
    await c.close()
    assert len(out) == 7 and out[-1]["text"] == "w" * 500
