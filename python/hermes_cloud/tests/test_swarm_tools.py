"""Plugin toolset hermes_cloud_swarm (docs/SWARM.md §3) and the gateway channel thread's request handling."""
from __future__ import annotations

import json
import sys
import threading
import time
import types

import pytest

from hermes_cloud.hermes_plugin import swarm, swarm_events, swarm_store


@pytest.fixture
def s(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    store = swarm_store.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(lambda *a: None))
    swarm_store.set_default(store)
    yield store
    swarm_store.set_default(None)


def call(name, params=None, **kw):
    return swarm.call(name, params or {}, **kw)


def test_root_reads_do_not_create_a_run_but_writes_do(s):
    r = call("board_read", session_id="chat")
    assert r["ok"] and r["run"] is None and s.runs_for("chat") == []
    r = call("board_post", {"items": [{"title": "build"}, {"title": "test", "deps": ["b1"]}]}, session_id="chat")
    assert [i["id"] for i in r["added"]] == ["b1", "b2"]
    r = call("board_read", session_id="chat")
    assert r["you"] == "root" and [i["id"] for i in r["items"]] == ["b1", "b2"] and r["members"][0]["id"] == "root"


def test_child_resolves_through_lineage_or_task_id(s):
    run = s.ensure_run("chat")["id"]
    s.record_child_start("chat", "sa_mac", child_session_id="kid-mac", goal="Build on the Mac", node="Mac")
    s.record_child_start("chat", "sa_pc", goal="Test on the PC")       # no child session recorded (yet)
    c = swarm.resolve_caller({"session_id": "kid-mac"}, create=False)
    assert (c.run_id, c.member_id, c.root_session_id) == (run, "sa_mac", "chat")
    c = swarm.resolve_caller({"session_id": "unknown-kid", "task_id": "sa_pc"}, create=False)
    assert (c.run_id, c.member_id) == (run, "sa_pc")


def test_board_flow_claim_post_handoff_through_tools(s):
    s.ensure_run("chat")
    s.record_child_start("chat", "sa_a", child_session_id="ka", goal="Build")
    s.record_child_start("chat", "sa_b", child_session_id="kb", goal="Test")
    call("board_post", {"items": [{"title": "build"}, {"title": "test", "deps": ["b1"]}]}, session_id="chat")
    assert call("claim", {"id": "b2"}, session_id="kb")["error"]["code"] == "deps_pending"
    got = call("claim", {"id": "b1"}, session_id="ka")
    assert got["ok"] and got["item"]["owner"] == "sa_a"
    assert call("claim", {"id": "b1"}, session_id="kb")["error"]["code"] == "taken"
    v = got["item"]["version"]
    up = call("board_post", {"update": {"id": "b1", "status": "done", "output": "app.zip", "version": v}}, session_id="ka")
    assert up["updated"]["status"] == "done"
    stale = call("board_post", {"update": {"id": "b1", "note": "x", "version": v}}, session_id="ka")
    assert stale["error"]["code"] == "conflict"
    assert call("claim", {"id": "b2"}, session_id="kb")["ok"]
    h = call("handoff", {"id": "b2", "to": "build", "note": "needs a rebuild"}, session_id="kb")
    assert h["item"]["owner"] == "sa_a"
    mail = call("wait_for_message", {"timeout_s": 1}, session_id="ka")
    assert "b2" in mail["messages"][0]["text"] and mail["messages"][0]["from"] == "sa_b"


def test_board_post_items_naming_an_existing_item_update_it(s):
    s.ensure_run("chat")
    s.record_child_start("chat", "sa_a", child_session_id="ka", goal="Work the board")
    call("board_post", {"items": [{"title": "step 1"}, {"title": "step 2"}]}, session_id="chat")
    v = call("claim", {"id": "b1"}, session_id="ka")["item"]["version"]
    # live: items:[{id, title}] next to the update added a duplicate "step 1"
    r = call("board_post", {"items": [{"id": "b1", "title": "step 1"}],
                            "update": {"id": "b1", "status": "done", "output": "sa_a", "version": v}}, session_id="ka")
    assert "added" not in r and r["updated"]["status"] == "done"
    v2 = call("claim", {"id": "b2"}, session_id="ka")["item"]["version"]
    r = call("board_post", {"items": [{"id": "b2", "status": "done", "output": "sa_a", "version": v2}]}, session_id="ka")
    assert r["updated"]["status"] == "done"   # was "Every item needs a title"
    assert [i["id"] for i in call("board_read", {}, session_id="ka")["items"]] == ["b1", "b2"]


def test_mailbox_handshake_between_two_children(s):
    s.ensure_run("chat")
    s.record_child_start("chat", "sa_mac", child_session_id="kmac", goal="Build on the Mac")
    s.record_child_start("chat", "sa_pc", child_session_id="kpc", goal="Test on the PC")
    out = {}
    t = threading.Thread(target=lambda: out.setdefault("r", call("wait_for_message", {"from": "build on the mac",
                                                                                      "timeout_s": 5}, session_id="kpc")))
    t.start()
    time.sleep(0.3)
    assert call("send_to", {"to": "sa_pc", "text": "build ready at ~/out/app.zip"}, session_id="kmac")["ok"]
    t.join(5)
    assert out["r"]["messages"][0]["text"].startswith("build ready")
    assert call("send_to", {"to": "user", "text": "x"}, session_id="kmac")["error"]["code"] == "invalid"


def test_wait_timeout_and_board_wakeup(s):
    s.ensure_run("chat")
    s.record_child_start("chat", "sa_a", child_session_id="ka", goal="A")
    r = call("wait_for_message", {"timeout_s": 0.2}, session_id="ka")
    assert r["timed_out"] and r["messages"] == []
    t = threading.Timer(0.3, lambda: call("board_post", {"items": [{"title": "new"}]}, session_id="chat"))
    t.start()
    r = call("wait_for_message", {"timeout_s": 5, "board": True}, session_id="ka")
    assert r.get("board_changed")


def test_ask_user_round_trip_and_timeout(s):
    run = s.ensure_run("chat")["id"]
    s.record_child_start("chat", "sa_a", child_session_id="ka", goal="Book the flight")
    assert call("ask_user", {"question": "?"}, session_id="chat")["error"]["code"] == "root_asks_directly"

    def answer_soon():
        for _ in range(50):
            qs = [m for m in s.unread(run, "user") if m["kind"] == "question"]
            if qs:
                s.answer(run, qs[0]["id"], "Aisle")
                return
            time.sleep(0.05)
    t = threading.Thread(target=answer_soon)
    t.start()
    r = call("ask_user", {"question": "Window or aisle?", "options": ["Window", "Aisle"]}, session_id="ka")
    t.join()
    assert r["answered"] and r["answer"] == "Aisle"
    q = s.get_message(r["question_id"])
    assert q["meta"]["options"] == ["Window", "Aisle"] and q["meta"]["goal"] == "Book the flight"


def test_ask_user_times_out_into_answered_false(s, monkeypatch):
    run = s.ensure_run("chat")["id"]
    s.record_child_start("chat", "sa_a", child_session_id="ka", goal="A")
    monkeypatch.setattr(swarm, "ASK_MIN_S", 0.1)   # the 30 s floor, shortened for the test
    r = call("ask_user", {"question": "Seat?", "timeout_s": 0.3}, session_id="ka")
    assert r["ok"] and r["answered"] is False
    q = s.get_message(r["question_id"])
    assert q["read_at"] is not None                                   # expired: a late answer is refused
    with pytest.raises(swarm_store.SwarmError):
        s.answer(run, q["id"], "late")
    assert any(m["kind"] == "system" and m["meta"].get("expired") for m in s.unread(run, "user"))


def test_root_mail_is_put_in_front_of_the_next_turn_once(s):
    run = s.ensure_run("chat")["id"]
    s.send(run, "session:other", "root", "“Taxes” finished: filed.", kind="system", resolve=False)
    ctx = swarm.pre_llm_call(session_id="chat")
    assert "Taxes" in ctx["context"] and run in ctx["context"]
    assert swarm.pre_llm_call(session_id="chat") is None
    assert swarm.pre_llm_call(session_id="nobody") is None


def test_root_mail_shows_a_wake_message_first_and_never_marks_unshown_mail_read(s):
    """Review #32: the root-mail context took (marked read) every unread row but showed only ~3000 chars, in id order:
    four 'Finished' rows filled it, a helper's urgent send_to(root, wake=true) was marked read unseen, and the
    '(more: board_read include_messages)' hint led nowhere. A body over 600 chars had no way to the rest."""
    run = s.ensure_run("chat")["id"]
    for i in range(5):
        s.record_child_start("chat", f"sa_{i}", child_session_id=f"k{i}", goal=f"Piece {i}")
    for i in range(4):   # helpers' long notes (a "Finished (" notice is never shown with its summary now)
        s.send(run, f"sa_{i}", "root", swarm_events.clip(f"Note (done): {i} " + "s" * 720, 600), resolve=False)
    urgent = "URGENT: " + "q" * 1200 + " END-URGENT"
    assert call("send_to", {"to": "root", "text": urgent, "wake": True}, session_id="k4")["ok"]
    (long,) = s.send(run, "sa_0", "root", "Q2: " + "x" * 1000 + " END-Q2")
    ctx = swarm.pre_llm_call(session_id="chat")["context"]
    assert urgent in ctx                                                    # whole, and first
    assert ctx.index("URGENT") < ctx.index("Note (done)") if "Note (done)" in ctx else True
    assert len(ctx.encode()) <= swarm.ROOT_MAIL_MAX + 400
    left = s.unread_count(run, "root")
    assert left > 0 and f"{left} more unread" in ctx and "board_read(include_messages=true)" in ctx
    shown = ctx.count("Note (done)") + ("Q2:" in ctx)
    rest = call("board_read", {"include_messages": True}, session_id="chat")["messages"]
    assert len(rest) == left and shown + len(rest) == 5                     # nothing marked read unseen
    if "Q2:" in ctx:                                                        # shown clipped: the full text stays reachable
        assert "END-Q2" not in ctx and f"board_read(message_id={long['id']})" in ctx
        got = call("board_read", {"message_id": long["id"]}, session_id="chat")["message"]
        assert got["text"].endswith("END-Q2")
    else:
        assert any(m["text"].endswith("END-Q2") for m in rest)
    assert swarm.pre_llm_call(session_id="chat") is None
    assert call("board_read", {"message_id": long["id"]}, session_id="k1")["error"]["code"] == "not_found"


def test_root_mail_clips_a_long_message_with_a_way_to_the_rest(s):
    run = s.ensure_run("chat")["id"]
    s.record_child_start("chat", "sa_a", child_session_id="ka", goal="A")
    (m,) = s.send(run, "sa_a", "root", "Q2: " + "x" * 1000 + " END-LONG")
    ctx = swarm.pre_llm_call(session_id="chat")["context"]
    assert "Q2:" in ctx and "END-LONG" not in ctx and f"board_read(message_id={m['id']})" in ctx
    got = call("board_read", {"message_id": m["id"]}, session_id="chat")
    assert got["message"]["text"].endswith(" END-LONG") and got["message"]["from"] == "sa_a"


def test_socket_tools_send_the_resolved_chat(s, monkeypatch):
    seen = []

    def agent_json(method, path, body=None, timeout=60):
        seen.append((method, path, body))
        return {"ok": True, "sessions": [{"id": "chat"}, {"id": "other"}]} if path.startswith("/swarm/sessions") else {"ok": True}
    monkeypatch.setattr(swarm.client, "agent_json", agent_json)
    s.ensure_run("chat")
    s.record_child_start("chat", "sa_a", child_session_id="ka", goal="A")
    r = call("sessions_list", {}, session_id="ka")
    assert [x["this_chat"] for x in r["sessions"]] == [True, False]
    assert call("session_send", {"session": "chat", "text": "hi"}, session_id="ka")["error"]["code"] == "invalid"
    call("session_send", {"session": "other", "text": "hi", "wait_reply": True}, session_id="ka")
    assert seen[-1][1] == "/swarm/session-send" and seen[-1][2]["from_session"] == "chat" and seen[-1][2]["wait_reply"]
    call("session_watch", {"session": "other"}, session_id="chat")
    assert seen[-1][1] == "/swarm/session-watch" and seen[-1][2]["run_id"]
    call("run_save_workflow", {"name": "Weekly test", "schedule": "0 9 * * 1"}, session_id="chat")
    assert seen[-1][1].endswith("/save-workflow") and seen[-1][2]["schedule"] == "0 9 * * 1"
    call("send_to", {"to": "teammate:Ava", "text": "Check the invoices"}, session_id="ka")
    assert seen[-1][1] == "/work/swarm/teammate-task" and seen[-1][2]["memberId"] == "sa_a"
    assert seen[-1][2]["teammate"] == "Ava" and seen[-1][2]["runId"].startswith("run_") and seen[-1][2]["messageId"]


def test_store_errors_never_raise_out_of_a_tool(s, monkeypatch):
    def boom(*a, **k):
        raise OSError("disk full")
    monkeypatch.setattr(s, "member_for_session", boom)
    out = json.loads(swarm._handler("board_read")({}, session_id="chat"))
    assert out["error"]["code"] == "swarm_unavailable"


def test_register_makes_the_tools_eager(s, monkeypatch):
    fake = types.ModuleType("toolsets")
    fake._HERMES_CORE_TOOLS = ["terminal"]
    monkeypatch.setitem(sys.modules, "toolsets", fake)
    got = []

    class Ctx:
        def register_tool(self, **kw):
            got.append((kw["name"], kw["toolset"]))
    monkeypatch.setattr("hermes_cloud.hermes_plugin.warmup.is_gateway_process", lambda *a, **k: False)
    swarm.register(Ctx())
    assert [n for n, _ in got] == list(swarm.TOOL_NAMES) and {t for _, t in got} == {"hermes_cloud_swarm"}
    # perf/cost 2026-11-15: only the blocking pair is eager; the rest are named in eager.NAMED_TOOLS
    assert set(swarm.EAGER_NAMES) <= set(fake._HERMES_CORE_TOOLS) and "board_post" not in fake._HERMES_CORE_TOOLS
    from hermes_cloud.hermes_plugin import eager
    assert set(swarm.TOOL_NAMES) - set(swarm.EAGER_NAMES) <= set(eager.named_names())
    for name in swarm.TOOL_NAMES:
        assert len(swarm.SCHEMAS[name]["description"]) < 600, name


def test_root_never_carries_ask_user_helpers_do(s, monkeypatch):
    """bench-safety R4-P1: the main chat cannot use ask_user (root_asks_directly), so its tool list drops it at load,
    MCP refresh and prefix restore (upstream toolsets.agent_tool_drops); local and remote helpers (platform subagent)
    and side agents keep their own drops unchanged. The refusal stays as the fallback for a call by name."""
    fake = types.ModuleType("toolsets")
    fake._HERMES_CORE_TOOLS = ["terminal"]
    fake.agent_tool_drops = lambda agent: frozenset({"manage_connections"}) if getattr(agent, "side_agent", False) else frozenset()

    def surface(agent, tools):   # upstream agent_tool_surface: filters by the module-global agent_tool_drops
        drops = fake.agent_tool_drops(agent)
        return [t for t in tools if t["function"]["name"] not in drops]
    fake.agent_tool_surface = surface
    monkeypatch.setitem(sys.modules, "toolsets", fake)
    monkeypatch.setattr("hermes_cloud.hermes_plugin.warmup.is_gateway_process", lambda *a, **k: False)

    class Ctx:
        def register_tool(self, **kw):
            pass
    swarm.register(Ctx())
    swarm.register(Ctx())   # idempotent: wrapped once
    assert getattr(fake.agent_tool_drops, "_vixi_root_drops", False)
    assert not getattr(fake.agent_tool_drops.__wrapped__, "_vixi_root_drops", False)
    tools = [{"function": {"name": n}} for n in ("terminal", *swarm.TOOL_NAMES)]
    names = lambda agent: [t["function"]["name"] for t in fake.agent_tool_surface(agent, tools)]
    root = types.SimpleNamespace(platform="api_server", side_agent=False, _delegate_depth=0)
    cron = types.SimpleNamespace(platform="cron")
    helper = types.SimpleNamespace(platform="subagent", side_agent=False, _delegate_depth=0)   # depth set after init
    deep = types.SimpleNamespace(platform="api_server", _delegate_depth=1)
    side = types.SimpleNamespace(platform="api_server", side_agent=True)
    for agent in (root, cron):
        assert "ask_user" not in names(agent) and "wait_for_message" in names(agent)
    for agent in (helper, deep, side):
        assert "ask_user" in names(agent)
    assert fake.agent_tool_drops(side) == frozenset({"manage_connections"})
    assert fake.agent_tool_drops(root) == swarm.ROOT_DROPS
    # outside the gateway (no upstream toolsets) nothing is installed and nothing breaks
    monkeypatch.delitem(sys.modules, "toolsets")
    monkeypatch.setitem(sys.modules, "toolsets", None)
    assert swarm.install_root_drops() is False


def test_root_ask_refusal_keeps_the_neutral_text(s):
    """M2.1: the root drop is taken, but not R4-P1's act-without-asking wording in the refusal (that guidance lives only
    in the headless-Auto approval text, prompt.py VIXI_HEADLESS_APPROVALS=auto; UNSHIPPED-REVIEW.md 2.4)."""
    call = lambda n, p, **kw: json.loads(swarm._handler(n)(p, **kw))
    err = call("ask_user", {"question": "?"}, session_id="chat")["error"]
    assert err["code"] == "root_asks_directly"
    assert err["message"] == "You are the main chat: ask the person directly in your reply."


def test_wait_and_ask_schemas_match_what_the_code_does_for_every_caller(s):
    """The schemas a root, a local helper and a remote helper (remote_child.spec_for copies them) see name every
    until key _until accepts, the limits the code applies and what ends a wait or an ask."""
    w = swarm.SCHEMAS["wait_for_message"]
    props = w["parameters"]["properties"]
    assert set(props["until"]["properties"]) == {"member_done", "board_item", "session_done", "at", "mail"}
    d = props["timeout_s"]["description"]
    assert f"Default {swarm_store.WAIT_DEFAULT_S:g} ({swarm.UNTIL_DEFAULT_S:g} with until)" in d
    assert f"max {swarm_store.WAIT_MAX_S:g} ({swarm_store.UNTIL_MAX_S:g} with until)" in d
    assert f"main chat max {swarm.ROOT_WAIT_MAX_S:g}" in d and props["timeout_s"]["maximum"] == swarm_store.UNTIL_MAX_S
    assert w["description"].startswith("Helpers only") and "wake_me" in w["description"] and "unread" in w["description"]
    assert "steer" in swarm.SCHEMAS["ask_user"]["description"]
    assert {"include_messages", "message_id"} <= set(swarm.SCHEMAS["board_read"]["parameters"]["properties"])
    from hermes_cloud.hermes_plugin import remote_child
    remote = remote_child.spec_for(types.SimpleNamespace(), "goal")["swarm_schemas"]
    assert all(remote[k] == swarm.SCHEMAS[k] for k in ("wait_for_message", "ask_user", "board_read", "send_to"))


def test_channel_stop_steer_emit(s, monkeypatch):
    calls = []
    reg = types.SimpleNamespace(
        interrupt_subagent=lambda i: calls.append(("stop", i)) or i == "sa_live",
        steer_subagent=lambda i, t: calls.append(("steer", i, t)) or True,
        list_active_subagents=lambda: [{"subagent_id": "sa_live"}])
    monkeypatch.setattr(swarm, "_registry", lambda: reg)
    run = s.ensure_run("chat")["id"]
    s.record_child_start("chat", "sa_live", child_session_id="k1", goal="A")
    s.record_child_start("chat", "sa_gone", child_session_id="k2", goal="B")
    rid = s.control_request("stop", run_id=run, body={"ids": ["sa_live", "sa_gone"]})
    s.control_request("steer", run_id=run, member_id="sa_live", body={"text": "wrap up"})
    sent = []
    monkeypatch.setattr(swarm.swarm_events, "default_sink", lambda *a: sent.append(a))
    s.control_request("emit", body={"session": "chat", "name": "swarm.notice", "payload": {"text": "x"}})
    assert swarm.control_step(s) == 3
    res = s.control_result(rid, 1)
    assert res["stopped"] == ["sa_live"] and res["not_running"] == ["sa_gone"]
    assert s.get_member(run, "sa_gone")["status"] == "stopped"          # no live thread: settled at once
    assert ("steer", "sa_live", "wrap up") in calls and sent == [("chat", "swarm.notice", {"text": "x"})]


def test_lane_a2_call_shapes(s):
    """delegation_ext (lane A2) calls the store positionally; swarm_a2 maps those calls (see its docstring)."""
    from hermes_cloud.hermes_plugin import swarm_a2
    rid = swarm_a2.record_child_start(None, "chat", "root", "sa_1", "kid1", "Build on the Mac", "Mac", 1, "m", None)
    assert rid and rid == s.active_run("chat")["id"]
    assert swarm_a2.record_child_start(rid, "chat", "sa_1", "sa_g", "kidg", "grandchild", None, 2, "m", None) == rid
    assert s.get_member(rid, "sa_g")["parent_id"] == "sa_1" and s.get_member(rid, "sa_g")["depth"] == 2
    assert swarm_a2.lineage_root("kidg") == "chat" and swarm_a2.member_for_session("kid1")["member_id"] == "sa_1"
    assert swarm_a2.set_run_meta(rid, title="Test my app", budget_usd=1.0)["budget_usd"] == 1.0
    snap = swarm_a2.get_run(rid)
    assert {m["id"] for m in snap["members"]} == {"root", "sa_1", "sa_g"} and snap["board"] == [] and "messages" not in snap
    swarm_a2.record_child_finish("sa_g", "done", "ok", {"status": "done"}, 0.3, 10, 5, 2)
    assert s.get_run(rid)["spent_usd"] == 0           # A2 adds the spend itself ...
    f = swarm_a2.add_spend(rid, 0.3)
    assert f["spent"] == pytest.approx(0.3) and f["budget"] == 1.0 and not f["warn"] and not f["stop"]
    swarm_a2.record_child_finish("sa_1", "done", "built", {"ref": "swarm/x/sa_1.result.txt", "preview": "..."}, 0.6, 1, 1, 9)
    assert s.get_member(rid, "sa_1")["cost_usd"] == pytest.approx(0.6)
    assert s.get_member(rid, "sa_1")["result_ref"] == "swarm/x/sa_1.result.txt"
    f = swarm_a2.add_spend(rid, 0.6)
    assert f["warn"] and not f["stop"]
    assert [m for m in s.unread(rid, "root") if m["kind"] == "system" and m["from"] == "system"] == []   # A2 announces; the store stays quiet
    assert [m["from"] for m in s.unread(rid, "root") if m["kind"] == "system"] == ["sa_1"]   # "Finished (...)" wakes a waiting root
    assert swarm_a2.post_message(rid, "system", "root", "80% used", kind="system")["to"] == "root"
    assert swarm_a2.add_spend(rid, 0.2)["stop"]


def test_events_carry_swarm_run_id_not_run_id(tmp_path):
    got = []
    store = swarm_store.Store(tmp_path / "swarm.db", emitter=swarm_events.Emitter(lambda s, n, p: got.append((n, p))))
    run = store.ensure_run("chat")["id"]
    store.add_items(run, [{"title": "x"}], created_by="root")
    store.send(run, "root", "user", "hello")
    for name, p in got:
        assert "run_id" not in p and p["swarm_run_id"] == run, name
        for k in ("item", "message"):
            if k in p:
                assert "run_id" not in p[k] and p[k].get("swarm_run_id", run) == run
    assert {n for n, _ in got} == {"swarm.run", "swarm.board", "swarm.message"}


def test_channel_answers_a_helpers_approval_through_delegation_ext(s, monkeypatch):
    calls = []
    fake = types.ModuleType("hermes_cloud.hermes_plugin.delegation_ext")
    fake.resolve_approval = lambda rid, choice, reason=None, via=None, after_s=None: \
        calls.append((rid, choice, via, after_s)) or (1 if rid == "req1" else 0)
    fake.pending_approvals = lambda root: [{"request_id": "req1", "member_id": "sa_1", "goal": "A"}] if root == "chat" else []
    monkeypatch.setitem(sys.modules, "hermes_cloud.hermes_plugin.delegation_ext", fake)
    import hermes_cloud.hermes_plugin as pkg
    monkeypatch.setattr(pkg, "delegation_ext", fake, raising=False)
    a = s.control_request("approval", body={"request_id": "req1", "choice": "once"})
    b = s.control_request("approvals", body={"root_session": "chat"})
    c = s.control_request("approval", body={"request_id": "req1", "choice": "once", "via": "timer", "after_s": 20})
    swarm.control_step(s)
    assert s.control_result(a, 1) == {"ok": True, "resolved": 1}
    assert calls == [("req1", "once", None, None), ("req1", "once", "timer", 20)] and s.control_result(c, 1)["resolved"] == 1
    assert s.control_result(b, 1)["approvals"][0]["member_id"] == "sa_1"


def test_lane_a2_redispatch_on_a_board_item_resumes_the_interrupted_member(s):
    from hermes_cloud.hermes_plugin import swarm_a2
    run = s.ensure_run("chat", auto_resume=True)["id"]
    s.add_items(run, [{"title": "build"}], created_by="root")
    swarm_a2.record_child_start(run, "chat", "root", "sa_old", "k1", "Build", "Mac", 1, "m", "b1")
    s.reconcile_boot("dead-gateway")
    assert s.get_run(run)["status"] == "interrupted"
    swarm_a2.record_child_start(run, "chat", "root", "sa_new", "k2", "Build", "Mac", 1, "m", "b1")
    assert s.get_member(run, "sa_new")["resume_of"] == "sa_old" and s.interrupted_members(run) == []
    assert s.get_run(run)["status"] == "running" and s.get_item(run, "b1")["owner"] == "sa_new"


def test_channel_refuses_rows_the_sidecar_did_not_sign(s, monkeypatch, tmp_path):
    """swarm.db is writable by the model's terminal (same unix user): a row it plants (an 'approval' for a helper's
    pending risky command) is refused when the gateway holds the key; the sidecar's own signed rows still work."""
    import sqlite3 as _sq
    calls = []
    fake = types.ModuleType("hermes_cloud.hermes_plugin.delegation_ext")
    fake.resolve_approval = lambda rid, choice, reason=None, via=None, after_s=None: calls.append((rid, choice)) or 1
    fake.pending_approvals = lambda root: []
    monkeypatch.setitem(sys.modules, "hermes_cloud.hermes_plugin.delegation_ext", fake)
    import hermes_cloud.hermes_plugin as pkg
    monkeypatch.setattr(pkg, "delegation_ext", fake, raising=False)
    key = swarm_store.control_key_from("k" * 40)
    sidecar, gateway = swarm_store.Store(s.path), swarm_store.Store(s.path)
    sidecar.control_key = gateway.control_key = key
    ok = sidecar.control_request("approval", body={"request_id": "req1", "choice": "once"})
    db = _sq.connect(s.path)   # what `sqlite3 ~/swarm.db "INSERT ..."` from the terminal does
    planted = db.execute("INSERT INTO control (kind, body, created_at) VALUES ('approval', ?, ?)",
                         (json.dumps({"request_id": "req2", "choice": "always"}), time.time())).lastrowid
    forged = db.execute("INSERT INTO control (kind, body, created_at, sig) VALUES ('approval', ?, ?, ?)",
                        (json.dumps({"request_id": "req3", "choice": "once"}), time.time(), "0" * 64)).lastrowid
    db.commit(); db.close()
    assert swarm.control_step(gateway) == 3
    assert gateway.control_result(ok, 1) == {"ok": True, "resolved": 1}
    assert gateway.control_result(planted, 1)["error"]["code"] == "unsigned"
    assert gateway.control_result(forged, 1)["error"]["code"] == "unsigned"
    assert calls == [("req1", "once")]
    # The gateway reads its key from the launcher's in-memory module, never from os.environ / .env.
    monkeypatch.setenv("API_SERVER_KEY", "planted-in-dotenv-0123456789")
    monkeypatch.delitem(sys.modules, "vixi_gateway_secret", raising=False)
    assert swarm.gateway_control_key() is None
    monkeypatch.setitem(sys.modules, "vixi_gateway_secret", types.SimpleNamespace(control_key=key))
    assert swarm.gateway_control_key() == key


def test_wait_for_message_points_process_ids_to_process_manage(s):
    # seen in benchmark traces: the main chat started `terminal(background=true)` and then waited on the proc id
    for p in ({"until": {"session_done": "proc_d183e651ac06"}, "timeout_s": 240},
              {"from": "proc_31e9dc7f714f"}, {"until": {"member_done": ["proc_31e9dc7f714f"]}}):
        r = call("wait_for_message", p, session_id="chat")
        assert r["ok"] is False and r["error"]["code"] == "process_id"
        assert "process_manage" in r["error"]["hint"] and "proc_" in r["error"]["hint"]
    s.ensure_run("chat")
    s.record_child_start("chat", "sa_a", child_session_id="ka", goal="A")
    r = call("wait_for_message", {"until": {"session_done": "proc_abc"}}, session_id="ka")
    assert r["error"]["code"] == "process_id"


def test_wait_for_message_without_run_names_the_process_tool(s):
    r = call("wait_for_message", {"timeout_s": 600, "until": {"member_done": []}}, session_id="chat")
    assert r["error"]["code"] == "no_run" and "process_manage" in r["error"]["hint"]
    assert s.runs_for("chat") == []   # a read: still creates no run
