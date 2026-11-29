"""Workspaces, instance side (docs/handoffs/workspaces-contract.md B): the turn block, the router thresholds, the writer's
JSON parsing + limits + dedupe, the tools and the time_proxy allowlist for the workspace routes."""
from __future__ import annotations

import json
from urllib.parse import parse_qs, urlsplit

import pytest

from hermes_cloud import time_proxy
from hermes_cloud.hermes_plugin import time_common, workspaces as ws

WS = {
    "id": "w1", "name": "Quantum physics", "kind": "learning", "goal": "Understand QM basics", "todoListId": "L1",
    "briefVersion": 4,
    "brief": {"summary": "Covered superposition and measurement.", "done": [f"lesson {i}" for i in range(12)],
              "facts": ["Prefers analogies", "High-school maths"]},
    "todos": [{"id": "t1", "title": "Entanglement intro", "done": False}, {"id": "t2", "title": "Old", "done": True}],
    "log": [{"sessionId": "s0", "title": "Teach me superposition", "summary": "Explained superposition with coins."}],
    "current": {"summary": "Started on interference."},
}


class Fake:
    def __init__(self):
        self.calls: list[tuple[str, str, object]] = []
        self.answers: dict = {}

    def __call__(self, method, path, body=None, timeout=30.0):
        self.calls.append((method, path, body))
        ans = self.answers.get((method, urlsplit(path).path))
        if callable(ans):
            return ans(method, path, body)
        return ans if ans is not None else (200, {})

    def paths(self, method=None):
        return [urlsplit(p).path for m, p, _ in self.calls if method in (None, m)]


@pytest.fixture
def fake(monkeypatch):
    f = Fake()
    monkeypatch.setattr(time_common.client, "call", f)
    monkeypatch.setattr(time_common, "_swarm_member", lambda sid: None)
    ws.invalidate()
    ws._turn_of.clear()
    ws._router_done.clear()
    ws._inflight.clear()
    return f


def run(name, params, session_id="s1"):
    return json.loads(ws.handler(name)(params, session_id=session_id))


# ------------------------------------------------------------------------------------------------ turn block
def test_block_in_workspace(fake):
    fake.answers[("GET", "/workspaces/context")] = (200, {"workspace": WS, "recentUnassigned": []})
    out = ws.pre_llm_call(session_id="s1", turn_id="t1", user_message="go on")
    text = out["context"]
    assert text.startswith('Workspace: "Quantum physics" (learning; goal: Understand QM basics). Brief v4: Covered')
    assert "lesson 11" in text and "lesson 3" not in text           # newest 8 done
    assert "Next up (todo list L1): [ ] Entanglement intro (id t1)." in text and "Old" not in text
    assert '"Teach me superposition": Explained superposition' in text
    assert "This chat so far: Started on interference." in text
    assert text.endswith("(todo_add list_id=L1).") and "workspace_update" in text
    q = parse_qs(urlsplit(fake.calls[0][1]).query)
    assert q["session"] == ["s1"] and q["vixi_session"] == ["s1"]
    # once per turn id; a new turn repeats it (pre_llm_call context is ephemeral) from the 30 s cache
    assert ws.pre_llm_call(session_id="s1", turn_id="t1", user_message="go on") is None
    assert ws.pre_llm_call(session_id="s1", turn_id="t2", user_message="more")["context"] == text
    assert len(fake.calls) == 1


def test_block_length_cap_keeps_instruction():
    big = dict(WS, name="N" * 200, goal="g" * 600,
               brief={"summary": "s" * 800, "done": ["d" * 200] * 30, "facts": ["f" * 200] * 20},
               todos=[{"id": f"t{i}", "title": "x" * 200} for i in range(20)],
               log=[{"title": "T" * 100, "summary": "y" * 600}] * 5, current={"summary": "c" * 600})
    text = ws.render_block(big)
    assert len(text) <= ws.BLOCK_MAX and text.endswith("(todo_add list_id=L1).")
    assert len(ws.render_block(WS, 300)) <= 300


def test_router_block_first_two_turns_only(fake):
    lst = [{"id": f"w{i}", "name": f"Project {i}", "kind": "jobs", "summary": "z" * 300, "lastActiveAt": 1000 - i} for i in range(40)]
    fake.answers[("GET", "/workspaces/context")] = (200, {"workspace": None, "recentUnassigned": []})
    fake.answers[("GET", "/workspaces")] = (200, {"workspaces": lst})
    text = ws.pre_llm_call(session_id="s1", turn_id="a", user_message="keep helping with jobs",
                           conversation_history=[{"role": "user", "content": "keep helping with jobs"}])["context"]
    assert text.startswith("The user's workspaces: \"Project 0\" (jobs, id w0): ") and "workspace_assign" in text
    assert len(text) <= ws.BLOCK_MAX and text.endswith("Do not mention workspaces otherwise.")
    hist = [{"role": "user", "content": "one"}, {"role": "assistant", "content": "a"},
            {"role": "user", "content": "[VIXI RESUME] restarted"}, {"role": "user", "content": "two"}]
    later = ws.pre_llm_call(session_id="s1", turn_id="b", user_message="three", conversation_history=hist)["context"]
    assert later.startswith("The user's recently used workspaces: \"Project 0\" (id w0); ") and "zzz" not in later
    assert later.count("(id w") == ws.RECENT_N and "workspace_view" in later
    assert ws.turn_number(hist, "two") == 2 and ws.turn_number(hist, "three") == 3
    assert ws.pre_llm_call(session_id="s1", turn_id="c", user_message="[VIXI BACKGROUND] done") is None


def test_recent_orders_by_last_chat_not_pins(fake):
    lst = [{"id": "old", "name": "Pinned old", "pinned": True, "lastActiveAt": 5},
           *({"id": f"w{i}", "name": f"P{i}", "lastActiveAt": 100 + i} for i in range(7))]
    assert [w["id"] for w in ws.recent(lst, 5)] == ["w6", "w5", "w4", "w3", "w2"]
    text = ws.render_recent(lst)
    assert "Pinned old" not in text and text.index("P6") < text.index("P2")
    # turns 1-2: the full router block, most recent first
    fake.answers[("GET", "/workspaces/context")] = (200, {"workspace": None, "recentUnassigned": []})
    fake.answers[("GET", "/workspaces")] = (200, {"workspaces": lst})
    first = ws.pre_llm_call(session_id="s1", turn_id="a", user_message="hi")["context"]
    assert first.index('"P6"') < first.index('"Pinned old"')


def test_router_block_absent_without_workspaces_or_control(fake):
    fake.answers[("GET", "/workspaces/context")] = (200, {"workspace": None, "recentUnassigned": []})
    fake.answers[("GET", "/workspaces")] = (200, {"workspaces": []})
    assert ws.pre_llm_call(session_id="s1", turn_id="a", user_message="hi there") is None
    ws.invalidate()
    fake.answers[("GET", "/workspaces/context")] = (503, {"error": {"code": "instance_unavailable"}})
    assert ws.pre_llm_call(session_id="s1", turn_id="b", user_message="hi there") is None


def test_swarm_child_reads_root_workspace(fake, monkeypatch):
    monkeypatch.setattr(time_common, "_swarm_member", lambda sid: {"root_session_id": "root", "member_id": sid, "run_id": "r"}
                        if sid == "child" else None)
    fake.answers[("GET", "/workspaces/context")] = (200, {"workspace": WS})
    assert ws.pre_llm_call(session_id="child", turn_id="x", user_message="task")["context"].startswith("Workspace:")
    assert parse_qs(urlsplit(fake.calls[0][1]).query)["session"] == ["root"]


# ------------------------------------------------------------------------------------------------ router
WSL = [{"id": "w1", "name": "Quantum"}, {"id": "w2", "name": "Jobs"}]
UN = [{"sessionId": "u1", "title": "cv"}, {"sessionId": "u2", "title": "cover letter"}]


@pytest.mark.parametrize("reply,expect", [
    ('{"workspace_id":"w1","confidence":0.9}', ("assign", {"workspaceId": "w1", "addedBy": "auto"})),
    ('{"workspace_id":"w1","confidence":0.85}', ("assign", {"workspaceId": "w1", "addedBy": "auto"})),
    ('{"workspace_id":"w2","confidence":0.6}', ("suggest", {"workspaceId": "w2", "confidence": 0.6})),
    ('{"workspace_id":"w2","confidence":0.5}', None),
    ('{"workspace_id":"nope","confidence":0.99}', None),                       # unknown id
    ('{"workspace_id":null,"confidence":0.8,"new_name":"Job hunt","new_emoji":"💼","related_session_ids":["u1","zz"]}',
     ("new", {"newName": "Job hunt", "newEmoji": "💼", "relatedSessionIds": ["u1"], "confidence": 0.8})),
    ('{"workspace_id":null,"confidence":0.65,"new_name":"Job hunt","related_session_ids":["u1"]}', None),
    ('{"workspace_id":null,"confidence":0.9,"new_name":"Job hunt","related_session_ids":[]}', None),
    ('{"workspace_id":null,"confidence":"high"}', None),
    ("no json at all", None),
])
def test_router_thresholds(reply, expect):
    assert ws.decide(ws.parse_router(reply, WSL, UN)) == expect


def test_router_applies_once_per_outcome(fake):
    fake.answers[("GET", "/workspaces")] = (200, {"workspaces": WSL})
    ctx = {"workspace": None, "recentUnassigned": UN}
    ans = iter(['{"workspace_id":"w2","confidence":0.7}', '{"workspace_id":"w2","confidence":0.7}',
                '{"workspace_id":"w1","confidence":0.95}', '{"workspace_id":"w1","confidence":0.95}'])
    complete = lambda s, u, t: next(ans)   # noqa: E731
    assert ws.run_router("s1", ctx, ["jobs again"], "ok", complete)[0] == "suggest"
    assert ws.run_router("s1", ctx, ["jobs again"], "ok", complete) is None      # same outcome: not repeated
    assert ws.run_router("s1", ctx, ["jobs again"], "ok", complete)[0] == "assign"
    assert ws.run_router("s1", ctx, ["jobs again"], "ok", complete) is None
    posts = [(urlsplit(p).path, b) for m, p, b in fake.calls if m == "POST"]
    assert posts == [("/workspace-suggestions", {"sessionId": "s1", "workspaceId": "w2", "confidence": 0.7}),
                     ("/sessions/s1/workspace", {"workspaceId": "w1", "addedBy": "auto"})]


def test_background_router_only_turns_1_to_3(fake):
    fake.answers[("GET", "/workspaces/context")] = (200, {"workspace": None, "recentUnassigned": UN})
    fake.answers[("GET", "/workspaces")] = (200, {"workspaces": WSL})
    hist = [{"role": "user", "content": f"m{i}"} for i in range(4)]
    assert ws.background("s1", "m3", "r", hist, lambda *a: "{}") is None
    assert ws.background("s1", "m2", "r", hist[:3], lambda *a: '{"workspace_id":"w1","confidence":1}') == \
        ("router", ("assign", {"workspaceId": "w1", "addedBy": "auto"}))


def test_project_chat_never_routes_or_suggests(fake):
    fake.answers[("GET", "/workspaces/context")] = (200, {"workspace": None, "inProject": True, "recentUnassigned": []})
    fake.answers[("GET", "/workspaces")] = (200, {"workspaces": WSL})
    called = []
    hist = [{"role": "user", "content": "m0"}]
    assert ws.background("s1", "m0", "r", hist, lambda *a: called.append(a) or "{}") is None
    assert called == [] and "/workspace-suggestions" not in fake.paths("POST")
    assert ws.turn_choice("s1", "m0", hist) is None


# ------------------------------------------------------------------------------------------------ writer
def test_parse_writer_garbage():
    assert ws.parse_writer("sorry, I can't", WS) == {"log": None, "brief": None, "todo_add": [], "todo_complete": []}
    assert ws.parse_writer('{"log": "x", "brief": [1], "todos": 5}', WS)["log"] is None
    assert ws.parse_json('noise {"a": {"b": "}"}} trailing {"c":1}') == {"a": {"b": "}"}}
    assert ws.parse_json('```json\n{"x": 1}\n```') == {"x": 1}


def test_parse_writer_limits_and_dedupe():
    reply = "Here you go:\n```json\n" + json.dumps({
        "log": {"summary": "s" * 900, "done": [f"d{i}" for i in range(15)] + ["d1"], "next": ["x" * 300]},
        "brief": {"summary": "null", "done_add": ["LESSON 3", "Interference", "interference", 7, None],
                  "facts_add": ["prefers analogies", "Likes diagrams"]},
        "todos": {"add": [{"title": "entanglement INTRO"}, {"title": "Bell test"}, "Double slit", {"title": "Bell test"},
                          {"title": "four"}, {"title": "five"}],
                  "complete": ["t1", "t2", "zz", "t1"]},
    }) + "\n```"
    p = ws.parse_writer(reply, WS)
    assert len(p["log"]["summary"]) == 600 and len(p["log"]["done"]) == 10 and len(p["log"]["next"][0]) == 200
    assert p["brief"] == {"doneAdd": ["Interference", "7"], "factsAdd": ["Likes diagrams"]}    # no summary, deduped
    assert p["todo_add"] == ["Bell test", "Double slit", "four"]                               # ≤3, open dupes dropped
    assert p["todo_complete"] == ["t1"]                                                        # open ids only


def test_run_writer_writes(fake):
    reply = json.dumps({"log": {"summary": "Did interference.", "done": ["interference"], "next": ["entanglement"]},
                        "brief": {"summary": None, "done_add": [], "facts_add": []},
                        "todos": {"add": [{"title": "Bell test"}], "complete": ["t1"]}})
    seen = {}
    done = ws.run_writer("s1", WS, "explain interference", "long answer", lambda s, u, t: seen.update(t=t, u=u) or reply)
    assert seen["t"] == "workspace_writer" and "Entanglement intro" in seen["u"]
    assert done == {"log": True, "brief": False, "added": 1, "completed": 1}
    assert fake.calls[0][0] == "PUT" and urlsplit(fake.calls[0][1]).path == "/workspaces/w1/log/s1"
    assert fake.calls[0][2] == {"summary": "Did interference.", "done": ["interference"], "next": ["entanglement"]}
    assert ("POST", "/todos") in [(m, urlsplit(p).path) for m, p, _ in fake.calls]
    assert {"title": "Bell test", "listId": "L1"} in [b for _, _, b in fake.calls]
    assert ("PATCH", "/todos/t1", {"done": True}) in [(m, urlsplit(p).path, b) for m, p, b in fake.calls]
    assert not any(urlsplit(p).path.endswith("/brief") for _, p, _ in fake.calls)             # empty brief: no PATCH


def test_should_run_skips():
    hist = [{"role": "user", "content": "please update"},
            {"role": "assistant", "tool_calls": [{"function": {"name": "workspace_update", "arguments": "{}"}}]}]
    assert ws.should_run("s1", "please update the notes", "x" * 300, hist) is True     # still runs: log entry only
    assert ws._called_tool(hist, ("workspace_update",)) is True
    assert ws.should_run("s1", "thanks", "you're welcome", []) is False                     # trivial
    assert ws.should_run("s1", "[VIXI RESUME] Vixi restarted", "x" * 300, []) is False
    assert ws.should_run("s1", "explain interference please", "ok", []) is True


def test_llm_complete_falls_back_without_model(monkeypatch):
    import sys
    import types
    calls = []

    def call_llm(task=None, model=None, messages=None, max_tokens=None, **kw):
        calls.append(model)
        assert "temperature" not in kw
        if model:
            raise RuntimeError("unknown model")
        return "resp"
    mod = types.ModuleType("agent.auxiliary_client")
    mod.call_llm = call_llm
    mod.extract_content_or_reasoning = lambda r: "{}" if r == "resp" else ""
    monkeypatch.setitem(sys.modules, "agent", types.ModuleType("agent"))
    monkeypatch.setitem(sys.modules, "agent.auxiliary_client", mod)
    assert ws.llm_complete("sys", "user", "workspace_writer") == "{}"
    assert calls == ["gemini-3.8-flash", None]


# ------------------------------------------------------------------------------------------------ tools
def test_tool_schemas():
    for n, s in ws.SCHEMAS.items():
        assert s["name"] == n and s["parameters"]["type"] == "object" and len(s["description"]) > 30


def test_assign_and_user_choice(fake):
    fake.answers[("POST", "/sessions/s1/workspace")] = (200, {"sessionId": "s1", "workspace": {"id": "w1", "name": "Q"}})
    fake.answers[("GET", "/workspaces/context")] = (200, {"workspace": WS})
    res = run("workspace_assign", {"workspace_id": "w1"})
    assert res["ok"] and res["workspace"]["id"] == "w1" and res["block"].startswith("Workspace:")
    assert fake.calls[0][2] == {"workspaceId": "w1", "addedBy": "agent"}
    fake.answers[("POST", "/sessions/s1/workspace")] = (409, {"error": {"code": "user_choice", "message": "user wins"}})
    res = run("workspace_assign", {"workspace_id": "w2"})
    assert res["error"]["code"] == "user_choice"


def test_update_needs_workspace_and_invalidates(fake):
    fake.answers[("GET", "/workspaces/context")] = (200, {"workspace": None})
    assert run("workspace_update", {"summary": "x"})["error"]["code"] == "no_workspace"
    assert run("workspace_update", {})["error"]["code"] == "invalid"
    fake.answers[("GET", "/workspaces/context")] = (200, {"workspace": WS})
    fake.answers[("PATCH", "/workspaces/w1/brief")] = (200, {"workspace": dict(WS, briefVersion=5)})
    res = run("workspace_update", {"done_add": ["a", "A", "b"], "facts_add": "solo"})
    assert res["ok"] and res["workspace"]["briefVersion"] == 5
    assert fake.calls[-1][2] == {"doneAdd": ["a", "b"], "factsAdd": ["solo"]}
    assert "s1" not in ws._cache


def test_create_moves_root_chat(fake):
    fake.answers[("POST", "/workspaces")] = (201, {"workspace": dict(WS, id="w9")})
    res = run("workspace_create", {"name": "Job hunt", "kind": "jobs", "emoji": "💼"})
    assert res["ok"] and res["workspace"]["id"] == "w9" and res["movedThisChat"]
    assert fake.calls[0][2] == {"name": "Job hunt", "emoji": "💼", "kind": "jobs", "sessionIds": ["s1"]}
    assert run("workspace_create", {"name": "x", "kind": "bogus"})["error"]["code"] == "invalid"


def test_view_lists_when_in_none(fake):
    fake.answers[("GET", "/workspaces/context")] = (200, {"workspace": None})
    fake.answers[("GET", "/workspaces")] = (200, {"workspaces": [{"id": "w1", "name": "Q", "sessionCount": 3}]})
    res = run("workspace_view", {})
    assert res["workspaces"] == [{"id": "w1", "name": "Q", "chats": 3}] and "no workspace" in res["note"]
    fake.answers[("GET", "/workspaces/w1")] = (200, {"workspace": WS})
    res = run("workspace_view", {"workspace_id": "w1", "include_log": True})
    assert res["workspace"]["nextUp"] == [{"id": "t1", "title": "Entanglement intro"}] and res["workspace"]["log"]


# ------------------------------------------------------------------------------------------------ time_proxy
@pytest.mark.parametrize("method,path,ok", [
    ("GET", "/workspaces", True), ("POST", "/workspaces", True), ("GET", "/workspaces/context", True),
    ("GET", "/workspaces/w1", True), ("PATCH", "/workspaces/w1/brief", True), ("PUT", "/workspaces/w1/log/s1", True),
    ("POST", "/sessions/s1/workspace", True), ("POST", "/workspace-suggestions", True),
    ("DELETE", "/workspaces/w1", False), ("PUT", "/workspaces/w1/brief", False), ("POST", "/workspaces/w1/brief/revert", False),
    ("GET", "/sessions/s1/workspace", False), ("PUT", "/sessions/s1/workspace", False), ("PUT", "/todos/t1", False),
    ("GET", "/workspace-suggestions", False), ("GET", "/workspaces/../vault/x", False),
])
def test_proxy_allowlist(method, path, ok):
    assert time_proxy.allowed(method, path) is ok


def test_proxy_handles_paths():
    for p in ("/workspaces", "/workspaces/w1", "/workspace-suggestions", "/sessions/s1/workspace"):
        assert time_proxy.handles(p), p
    for p in ("/sessions/s1/meta", "/sessions", "/workspacesx"):
        assert not time_proxy.handles(p), p


async def test_proxy_put_sends_body_and_headers():
    sent = []

    async def req(method, path, body, headers):
        sent.append((method, path, body, headers))
        return 200, {"entry": {}}
    p = time_proxy.TimeProxy(None, "", dict, request=req)
    st, _ = await p.handle("PUT", "/workspaces/w1/log/s1?vixi_session=s1", {"summary": "x"})
    assert st == 200 and sent[0] == ("PUT", "/internal/instance/workspaces/w1/log/s1", {"summary": "x"},
                                     {"x-vixi-session": "s1"})
    st, _ = await p.handle("PUT", "/workspaces/w1/log/s1", ["not", "an", "object"])
    assert st == 400
    await p.handle("GET", "/workspaces/context?session=s1&vixi_session=s1", None)
    assert sent[-1][1] == "/internal/instance/workspaces/context?session=s1" and sent[-1][2] is None


def test_writer_log_only_after_model_update(monkeypatch):
    calls = []
    monkeypatch.setattr(ws.tc, "call", lambda m, p, b=None, **k: (calls.append((m, p, b)) or (200, {})))
    w = {"id": "W1", "todoListId": "L1", "brief": {"summary": "", "done": [], "facts": []}, "todos": []}
    out = ws.run_writer("s1", w, "teach me", "x" * 300, complete=lambda *a: (
        '{"log":{"summary":"Lesson 1 on superposition","done":["superposition"],"next":["measurement"]},'
        '"brief":{"summary":"S","done_add":["d"],"facts_add":[]},"todos":{"add":[{"title":"Born rule"}],"complete":[]}}'),
        log_only=True)
    assert out["log"] is True and out["brief"] is False and out["added"] == 0
    assert [m for m, _, _ in calls] == ["PUT"]


def test_background_merge_turn_is_not_a_person_turn():
    """After background helpers finish, the root chat gets the async-delegation result row and the sidecar's merge turn
    (hermes_cloud.delegation): machine rows, so neither counts as the person's turn nor starts a writer/router call."""
    from hermes_cloud.delegation import BANNER, PROMPT
    hist = [{"role": "user", "content": "Get the release ready with helpers"}, {"role": "assistant", "content": "Started."},
            {"role": "user", "content": f"{BANNER} — deleg_1]\nA background fan-out unit you dispatched earlier"},
            {"role": "user", "content": PROMPT}]
    assert ws.user_turns(hist) == ["Get the release ready with helpers"]
    assert ws.turn_number(hist, PROMPT) == 1 and ws.turn_number(hist, "next real question") == 2
    assert ws.should_run("s1", PROMPT, "Here is the merged answer " + "x" * 300, hist) is False
    assert ws.should_run("s1", "The background check on my tenant, what next?", "ok", hist) is True
