"""p31_subagent_relay (+ p01's subagent projection in vixi_events) on upstream's agent/subagents/progress.py at the pin.

    HERMES_AGENT_REPO=<hermes-agent clone or a plain tree of the pinned release> \
        python -m pytest images/hermes-user/patches/test_subagent_relay.py

The relay tests load the patched ``agent/subagents/progress.py`` with its one top-level upstream import
(``agent.subagents.registry``) stubbed, and chain real ``_ChildProgressRelay`` objects root <- child <- grandchild
<- great-grandchild the way ``_build_child_progress_callback`` does (each relay's ``parent_cb`` is its parent's relay).
The projection tests run ``vixi_events.subagent_event`` with upstream's real ``agent.redact`` (REPO on sys.path).
"""
from __future__ import annotations

import importlib.util
import json
import os
import py_compile
import re
import sqlite3
import subprocess
import sys
import threading
import types
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import install  # noqa: E402
import p01_tool_events as p01  # noqa: E402
import p08_swarm_delegation as p08  # noqa: E402
import p27_remote_helper as p27  # noqa: E402
import p31_subagent_relay as p31  # noqa: E402

REPO = Path(os.environ.get("HERMES_AGENT_REPO") or Path.home() / "dev/hermes-agent-prs")
FILES = (p31.PROG, p31.API, "agent/tool_executor.py", p27.FILE)


def _pinned() -> str:
    return re.search(r"^ARG HERMES_SHA=([0-9a-f]{40})", (HERE.parent / "Dockerfile").read_text(), re.M).group(1)


def _source(rel: str) -> str:
    try:
        return subprocess.run(["git", "-C", str(REPO), "show", f"{_pinned()}:{rel}"], capture_output=True, text=True,
                              check=True).stdout
    except (OSError, subprocess.CalledProcessError):
        if (REPO / rel).is_file():   # a plain (non-git) tree of the pinned release
            return (REPO / rel).read_text(encoding="utf-8")
        pytest.skip("hermes-agent tree at the pinned sha not available (HERMES_AGENT_REPO)")


@pytest.fixture
def upstream(tmp_path):
    for rel in FILES:
        f = tmp_path / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(_source(rel), encoding="utf-8")
    return tmp_path


def _patched(root: Path) -> Path:
    """The relay as the image builds it: p01 (api_server import), p08's identity keys, p27, then p31."""
    p01.apply(root)
    install.edit(root / p08.PROG, (p08.PROG_OLD, p08.PROG_NEW))
    p27.apply(root)
    p31.apply(root)
    return root / p31.PROG


def _load_relay(path: Path):
    reg = types.ModuleType("agent.subagents.registry")
    reg._active_subagents, reg._active_subagents_lock = {}, threading.Lock()
    stubs = {"agent": types.ModuleType("agent"), "agent.subagents": types.ModuleType("agent.subagents"),
             "agent.subagents.registry": reg}
    saved = {name: sys.modules.get(name) for name in stubs}
    sys.modules.update(stubs)
    try:
        spec = importlib.util.spec_from_file_location(f"relay_{abs(hash(str(path)))}", path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)  # type: ignore[union-attr]
    finally:  # later tests import upstream's real ``agent`` package
        for name, old in saved.items():
            if old is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = old
    return mod


def _chain(mod, depth: int):
    """root callback + relays for children at depth 0..depth-1 (upstream's relay ``depth``: 0 = the root's child)."""
    seen: list[tuple] = []

    def root_cb(event_type, tool_name=None, preview=None, args=None, **kw):
        seen.append((event_type, tool_name, preview, args, kw))

    parent_cb, parent_id, relays = root_cb, None, []
    for d in range(depth):
        sid = f"sa-{d}-{d:08x}"
        relay = mod._ChildProgressRelay(0, f"goal {d}", None, parent_cb, 1, sid, parent_id, d, "mock", None,
                                        {"member_id": sid, "swarm_run_id": "run_abc", "session_id": f"child_{d}"})
        relays.append(relay)
        parent_cb, parent_id = relay, sid
    return seen, relays


def test_applies_at_the_pinned_sha(upstream):
    touched = p01.apply(upstream)
    install.edit(upstream / p08.PROG, (p08.PROG_OLD, p08.PROG_NEW))
    touched += p27.apply(upstream)
    touched += p31.apply(upstream)
    p31.verify(upstream)
    p31.apply(upstream)   # a re-run is a no-op
    p01.apply(upstream)   # p01's own seam stays intact after p31
    p31.verify(upstream)
    p01.verify(upstream)
    for path in touched:
        py_compile.compile(str(path), doraise=True)
    api = (upstream / p31.API).read_text(encoding="utf-8")
    assert '("GET", "/api/vixi/subagents/{member_id}/live", _vixi_events.subagent_live_handler(self))' in api
    branch = api[api.index("def _tool_progress("):]
    assert "elif event_type in _vixi_events.SUBAGENT_EVENTS:" in branch


def test_before_the_patch_a_grandchilds_tool_call_is_lost(upstream):
    install.edit(upstream / p08.PROG, (p08.PROG_OLD, p08.PROG_NEW))
    mod = _load_relay(upstream / p31.PROG)   # upstream + p08 only
    seen, (child, grandchild) = _chain(mod, 2)
    grandchild("tool.started", "terminal", "ls", {"command": "ls"}, tool_call_id="call_1")
    grandchild("subagent.text", preview="hello")
    assert [e[0] for e in seen] == ["subagent.text"]          # subagent.tool dropped at the depth-1 relay ...
    assert seen[0][4]["subagent_id"] == child.subagent_id     # ... and the text credited to the parent


def test_every_depth_keeps_its_own_identity(upstream):
    mod = _load_relay(_patched(upstream))
    seen, (child, grandchild, great) = _chain(mod, 3)
    for relay in (grandchild, great):
        relay("subagent.start", preview="kick off")   # the orchestrator's own events carry no subagent_id
        relay("tool.started", "terminal", "sleep 1", {"command": "sleep 1"}, tool_call_id=f"call_{relay.depth}")
        relay("tool.completed", "terminal", None, None, duration=1.25, is_error=False, result="done",
              tool_call_id=f"call_{relay.depth}")
        relay("subagent.text", preview="thinking out loud")
        relay("subagent.complete", preview="ok", status="completed", duration_seconds=2.0, summary="ok")
    by = {}
    for name, tool, preview, args, kw in seen:
        by.setdefault(kw["subagent_id"], []).append((name, tool, kw))
    for relay in (grandchild, great):
        rows = by[relay.subagent_id]
        assert [r[0] for r in rows] == ["subagent.start", "subagent.tool", "subagent.tool_done", "subagent.text",
                                        "subagent.complete"]
        for _, _, kw in rows:
            assert kw["member_id"] == relay.subagent_id and kw["parent_id"] == relay.parent_id
            assert kw["depth"] == relay.depth and kw["child_session_id"] == f"child_{relay.depth}"
        tool, done = rows[1][2], rows[2][2]
        assert tool["tool_call_id"] == done["tool_call_id"] == f"call_{relay.depth}"
        assert rows[2][1] == "terminal" and done["is_error"] is False and done["duration"] == 1.25 and done["result"] == "done"
    assert child.subagent_id not in by   # the depth-1 relay never relabels its children's events as its own


def test_a_childs_own_events_are_unchanged_and_carry_the_call_id(upstream):
    mod = _load_relay(_patched(upstream))
    seen, (child,) = _chain(mod, 1)
    child("tool.started", "web_search", "q", {"query": "q"}, tool_call_id="call_9")
    child("tool.started", "web_search", "q", {"query": "q"})                   # no id: no key
    child("tool.completed", "web_search", None, None, duration=0.1, is_error=True, result="boom", tool_call_id="call_9")
    names = [e[0] for e in seen]
    assert names == ["subagent.tool", "subagent.tool", "subagent.tool_done"]
    assert seen[0][4]["tool_call_id"] == "call_9" and "tool_call_id" not in seen[1][4]
    assert seen[2][4]["is_error"] is True and seen[2][4]["member_id"] == child.subagent_id
    assert seen[0][4]["tool_count"] == 1 and seen[1][4]["tool_count"] == 2


# ------------------------------------------------------------------ helpers' events reach the ROOT chat (vixi_events + plugin)

@pytest.fixture
def vev(tmp_path, monkeypatch):
    """The image's ``gateway.platforms.vixi_events`` (upstream's real ``agent.redact``) under stub gateway packages."""
    if not (REPO / "agent/redact.py").is_file():
        pytest.skip("upstream working tree not available (agent/redact.py)")
    monkeypatch.syspath_prepend(str(REPO))
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    spec = importlib.util.spec_from_file_location("gateway.platforms.vixi_events", HERE / "vixi_events.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    gw, plat = types.ModuleType("gateway"), types.ModuleType("gateway.platforms")
    gw.__path__, plat.__path__ = [], []
    gw.platforms, plat.vixi_events = plat, mod
    for name, m in (("gateway", gw), ("gateway.platforms", plat), ("gateway.platforms.vixi_events", mod)):
        monkeypatch.setitem(sys.modules, name, m)
    return mod, tmp_path


class _Recorder:
    def __init__(self):
        self.calls = []

    def relay(self, name, payload, parent_session):
        self.calls.append((name, payload, parent_session))
        return True


IDENT = {"subagent_id": "sa-1-b", "member_id": "sa-1-b", "parent_id": "sa-0-a", "depth": 1, "swarm_run_id": "run_abc"}


def test_tool_done_payload_has_duration_and_a_capped_redacted_preview(vev):
    ve, _ = vev
    secret = "sk-ant-api03-" + "a" * 90
    p = ve.subagent_payload("subagent.tool_done", "terminal", None, None,
                            {**IDENT, "tool_call_id": "call_1", "is_error": False, "duration": 1.2345,
                             "result": f"token {secret} " + "é" * 3000})
    assert p["tool_call_id"] == "call_1" and p["duration_ms"] == 1234 and p["is_error"] is False
    assert p["member_id"] == "sa-1-b" and p["parent_id"] == "sa-0-a"
    assert p["depth"] == 2   # members.depth: the root's own helper is 1; upstream's relay counts it from 0
    assert len(p["preview"].encode("utf-8")) <= ve.TOOL_DONE_PREVIEW_BYTES and "a" * 40 not in p["preview"]


def test_relay_event_goes_to_the_plugin_only_when_it_is_loaded(vev):
    ve, _ = vev
    assert ve.relay_event("subagent.tool", "terminal", "ls", {"command": "ls"}, IDENT, "chat_root") is False
    rec = _Recorder()
    ve.install_feed(rec)
    assert ve.relay_event("subagent.tool", "terminal", "ls -la", {"command": "ls -la"},
                          {**IDENT, "tool_call_id": "call_2"}, "chat_root") is True
    assert ve.relay_event("subagent.text", None, "partial", None, IDENT, "child_0") is True
    assert ve.relay_event("subagent.spawn_requested", None, "x", None, IDENT, "chat_root") is False
    assert ve.relay_event("subagent.thinking", None, "x", None, IDENT, "chat_root") is False
    (n1, p1, s1), (n2, p2, s2) = rec.calls
    assert (n1, s1, p1["tool_call_id"], p1["args"]) == ("subagent.tool", "chat_root", "call_2", {"command": "ls -la"})
    assert (n2, s2, p2["delta"], p2["member_id"]) == ("subagent.text", "child_0", "partial", "sa-1-b")


def test_background_helpers_at_every_depth_reach_the_root_journal(vev, upstream, monkeypatch):
    """Coordinator e2e (tree_local, 2026-11-19): background helpers emitted NO subagent.* on the root chat. The root
    agent's progress callback in the session-runner path forwards only tool.started/completed, and the root turn ended
    0.1 s after the spawn (no live run). Every helper's own events must still land in the ROOT chat's journal with
    their own member_id / parent_id / depth; subagent.text never does (it goes to the watched feed)."""
    ve, home = vev
    sys.path.insert(0, str(HERE.parents[2] / "python/hermes_cloud"))
    try:
        from hermes_cloud.hermes_plugin import swarm_feed
    finally:
        sys.path.pop(0)
    lineage = {"child_0": "chat_root", "child_1": "chat_root"}
    posts = []
    feed = swarm_feed.Feed(post=posts.append, resolve=lineage.get, run_of=lambda mid: "run_abc")
    monkeypatch.setattr(swarm_feed, "FEED", feed)
    assert swarm_feed.install() is True
    mod = _load_relay(_patched(upstream))

    root_seen = []

    def session_runner_cb(event_type, *a, **kw):   # gateway/session_api_turn.wire_api_observers with no prior callback
        if event_type in ("tool.started", "tool.completed"):
            root_seen.append(event_type)

    root = types.SimpleNamespace(session_id="chat_root", tool_progress_callback=session_runner_cb, _delegate_spinner=None)
    agents, relays, parent, parent_sid = [root], [], root, None
    for d in range(3):
        sid, ref = f"sa-{d}", {}
        relay = mod._build_child_progress_callback(0, f"goal {d}", parent, 1, subagent_id=sid, parent_id=parent_sid,
                                                   depth=d, session_ref=ref)
        ref.update({"session_id": f"child_{d}", "member_id": sid})   # delegation_ext.child_started stamps the ref
        child = types.SimpleNamespace(session_id=f"child_{d}", tool_progress_callback=relay, _delegate_spinner=None)
        agents.append(child)
        relays.append(relay)
        parent, parent_sid = child, sid
    lineage["child_2"] = "chat_root"
    for relay in relays:
        relay("subagent.start", preview="kick off")
        relay("tool.started", "terminal", "sleep 1", {"command": "sleep 1"}, tool_call_id=f"call_{relay.depth}")
        relay("tool.completed", "terminal", None, None, duration=0.5, is_error=False, result="ok",
              tool_call_id=f"call_{relay.depth}")
        relay("subagent.text", preview="thinking out loud")   # nobody watches: no post, no journal row
        relay("subagent.complete", preview="ok", status="completed", duration_seconds=2.0, summary="ok")
    assert root_seen == [] and posts == []

    db = sqlite3.connect(home / "vixi-events.sqlite")
    rows = [(n, json.loads(p)) for n, p in db.execute("SELECT name, payload FROM events WHERE session='chat_root' ORDER BY seq")]
    assert {n for n, _ in rows} == {"subagent.start", "subagent.tool", "subagent.tool_done", "subagent.complete"}
    assert db.execute("SELECT COUNT(*) FROM events WHERE session != 'chat_root'").fetchone()[0] == 0
    for relay in relays:
        mine = [(n, p) for n, p in rows if p.get("member_id") == relay.subagent_id]
        assert [n for n, _ in mine] == ["subagent.start", "subagent.tool", "subagent.tool_done", "subagent.complete"]
        for _, p in mine:
            assert p.get("parent_id") == relay.parent_id and p["depth"] == relay.depth + 1
            assert p["swarm_run_id"] == "run_abc" and p["child_session_id"] == f"child_{relay.depth}"
        assert mine[1][1]["tool_call_id"] == mine[2][1]["tool_call_id"] == f"call_{relay.depth}"
        assert mine[2][1]["duration_ms"] == 500 and mine[2][1]["preview"] == "ok"
    assert feed.live_text("sa-2") is None   # the ring restarted at completion


def test_a_parent_without_a_progress_callback_still_gets_a_relay_while_the_plugin_is_loaded(vev, upstream):
    ve, _ = vev
    mod = _load_relay(_patched(upstream))
    bare = types.SimpleNamespace(session_id="chat_root", tool_progress_callback=None, _delegate_spinner=None)
    assert mod._build_child_progress_callback(0, "g", bare, 1, subagent_id="sa-x", session_ref={}) is None
    rec = _Recorder()
    ve.install_feed(rec)
    relay = mod._build_child_progress_callback(0, "g", bare, 1, subagent_id="sa-x", depth=0, session_ref={})
    relay("subagent.start", preview="go")
    assert [(n, s, p["member_id"] if "member_id" in p else p["subagent_id"]) for n, p, s in rec.calls] == \
        [("subagent.start", "chat_root", "sa-x")]


# ------------------------------------------------------------------ review-instance #17: the schema-retry turn restarts the ring

def _validate_fn(root: Path, monkeypatch, calls: list):
    """The patched ``_validate_child_output_schema`` (p27 + p31) under stub modules; ``calls`` records new_turn and the
    retry's run_conversation in order."""
    text = (root / p27.FILE).read_text(encoding="utf-8")
    body = text[text.index("@dataclass\nclass _SchemaOutcome"):
                text.index("\ndef ", text.index("def _validate_child_output_schema") + 10)]
    spec = importlib.util.spec_from_file_location("tools.vixi_swarm", HERE / "vixi_swarm.py")
    vs = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(vs)  # type: ignore[union-attr]
    schema_mod = types.ModuleType("agent.subagents.output_schema")
    schema_mod.validate_output = lambda t, schema: (t.startswith("{"), [] if t.startswith("{") else ["not JSON"])
    schema_mod.build_retry_message = lambda errors: "Fix: " + "; ".join(errors)
    schema_mod.append_output_contract = lambda message, schema: message
    ctx = types.ModuleType("agent.delegation_context")
    ctx.delegated_child_context = lambda sid: __import__("contextlib").nullcontext()
    routes = types.ModuleType("agent.subagents.routes")
    routes.child_profile_scope = lambda child: __import__("contextlib").nullcontext()
    ve = types.ModuleType("gateway.platforms.vixi_events")
    ve.new_turn = lambda mid: calls.append(("new_turn", mid))
    gw, plat = types.ModuleType("gateway"), types.ModuleType("gateway.platforms")
    gw.__path__, plat.__path__ = [], []
    gw.platforms, plat.vixi_events = plat, ve
    tools = types.ModuleType("tools")
    tools.vixi_swarm = vs
    for name, mod in (("tools", tools), ("tools.vixi_swarm", vs), ("agent.subagents.output_schema", schema_mod),
                      ("agent", types.ModuleType("agent")), ("agent.subagents", types.ModuleType("agent.subagents")),
                      ("agent.delegation_context", ctx),
                      ("agent.subagents.routes", routes), ("gateway", gw), ("gateway.platforms", plat),
                      ("gateway.platforms.vixi_events", ve)):
        monkeypatch.setitem(sys.modules, name, mod)
    import logging
    from dataclasses import dataclass
    from typing import Any, Optional
    ns = {"dataclass": dataclass, "Any": Any, "Optional": Optional, "logger": logging.getLogger("t")}
    exec(body, ns)
    return ns["_validate_child_output_schema"]


def test_the_schema_retry_turn_restarts_the_helpers_live_ring(upstream, monkeypatch):
    """The first answer was persisted at the end of its turn; the retry turn (no tool event in between) must not stream
    onto a ring that still holds it, or the helper's chat shows it twice (persisted + live_text)."""
    _patched(upstream)
    p31.verify(upstream)
    py_compile.compile(str(upstream / p27.FILE), doraise=True)
    calls: list = []
    validate = _validate_fn(upstream, monkeypatch, calls)

    class Child:
        _delegate_output_schema = {"type": "object"}
        session_id = "child-1"

        def run_conversation(self, *, user_message, task_id=None, stream_callback=None, conversation_history=None):
            calls.append(("retry", task_id))
            return {"final_response": '{"status": "done"}', "messages": [], "api_calls": 1}

    result = {"final_response": "Here is my prose answer.", "messages": [{"role": "user", "content": "go"}]}
    validate(Child(), result, 0, "sa-7", None)
    assert calls == [("new_turn", "sa-7"), ("retry", "sa-7")]


def test_new_turn_and_the_live_route_positions(vev):
    """new_turn flushes the member in the feed; the live route answers live_gen / live_end with live_text."""
    ve, _ = vev
    sys.path.insert(0, str(HERE.parents[2] / "python/hermes_cloud"))
    try:
        from hermes_cloud.hermes_plugin import swarm_feed
    finally:
        sys.path.pop(0)
    feed = swarm_feed.Feed(post=lambda b: None, emit=lambda *a: None)
    ve.install_feed(feed)
    feed.text("chat", {"member_id": "sa-1"}, "first answer")
    g1 = feed.live_state("sa-1")["live_gen"]
    ve.new_turn("sa-1")
    st = feed.live_state("sa-1")
    assert st["live_text"] is None and st["live_end"] == 0 and st["live_gen"] > g1
