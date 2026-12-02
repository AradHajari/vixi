"""Calendar / Todos / Automations / Agents plugin tools (docs/TIME.md §5.4, docs/AGENTS.md §5): argument mapping,
attribution, errors, shim."""
from __future__ import annotations

import json
import sys
import types
from urllib.parse import parse_qs, urlsplit

import pytest

from hermes_cloud.hermes_plugin import agents, automations, calendar, schedule, time_common, todos


class Fake:
    def __init__(self, answers=None):
        self.calls: list[tuple[str, str, object]] = []
        self.answers = answers or {}

    def __call__(self, method, path, body=None, timeout=30.0):
        self.calls.append((method, path, body))
        key = (method, urlsplit(path).path)
        ans = self.answers.get(key)
        if callable(ans):
            return ans(method, path, body)
        return ans if ans is not None else (200, {})

    def query(self, i=-1):
        return {k: v[0] for k, v in parse_qs(urlsplit(self.calls[i][1]).query).items()}


@pytest.fixture
def fake(monkeypatch):
    f = Fake()
    monkeypatch.setattr(time_common.client, "call", f)
    monkeypatch.setattr(time_common, "_swarm_member", lambda sid: None)
    monkeypatch.delenv("HERMES_SESSION_PLATFORM", raising=False)
    return f


def run(name, params, session_id="s1"):
    mod = (calendar if name.startswith("calendar_") else todos if name.startswith("todo_")
           else agents if name == "agent_manage" else automations)
    return json.loads(mod.handler(name)(params, session_id=session_id))


def test_all_tools_have_schemas_and_no_upstream_name_clash():
    names = time_common.all_names()
    assert len(names) == len(set(names)) == 24            # +todo_delete, todo_suggest, agent_manage (docs/AGENTS.md §5)
    assert "todo_list" not in names                      # upstream's plan tool owns that name
    assert [n for n in names if n.startswith("agent")] == ["agent_manage"]   # the agents surface is ONE tool
    for mod in (calendar, todos, automations, agents):
        for n, s in mod.SCHEMAS.items():
            assert s["name"] == n and s["parameters"]["type"] == "object" and len(s["description"]) > 30


def test_create_event_maps_to_contract_and_returns_card(fake):
    fake.answers[("POST", "/calendar/events")] = (201, {"event": {
        "id": "e1", "title": "Dinner", "start": "2026-11-06T19:00:00-05:00", "end": "2026-11-06T20:00:00-05:00",
        "calendarId": "c1", "attendees": [], "syncState": "synced"}, "changeId": "ch1"})
    res = run("calendar_create_event", {"title": "Dinner", "start": "2026-11-06T19:00:00-05:00", "duration_min": 60,
                                        "recurrence": ["FREQ=WEEKLY"], "reminders_min": [10]})
    method, path, body = fake.calls[0]
    assert method == "POST" and path.startswith("/calendar/events?")
    assert body == {"title": "Dinner", "start": "2026-11-06T19:00:00-05:00", "durationMin": 60,
                    "recurrence": ["RRULE:FREQ=WEEKLY"], "reminders": [10]}
    assert res["ok"] and res["event"]["id"] == "e1" and res["card"] == {"kind": "event", "id": "e1", "changeId": "ch1"}


@pytest.mark.parametrize("params,needle", [
    ({"title": "x", "start": "tomorrow 3pm"}, "ISO 8601"),
    ({"title": "x", "start": "2026-11-06T19:00:00"}, "offset"),          # no offset
    ({"title": "x"}, "start is required"),
    ({"title": "x", "all_day": True}, "start_date"),
    ({"title": "x", "start": "2026-11-06T19:00:00Z", "attendees": ["sam"]}, "not an email"),
    ({"start": "2026-11-06T19:00:00Z"}, "title is required"),
])
def test_create_event_rejects_bad_args_without_calling(fake, params, needle):
    res = run("calendar_create_event", params)
    assert res["ok"] is False and res["error"]["code"] == "invalid" and needle in res["error"]["message"]
    assert not fake.calls


def test_update_scope_and_clear_recurrence(fake):
    fake.answers[("PATCH", "/calendar/events/m1~2026-11-06T19%3A00%3A00Z")] = (200, {"event": {"id": "m1"}})
    run("calendar_update_event", {"id": "m1~2026-11-06T19:00:00Z", "scope": "following", "recurrence": None})
    method, path, body = fake.calls[0]
    assert method == "PATCH" and urlsplit(path).path == "/calendar/events/m1~2026-11-06T19%3A00%3A00Z"
    assert body == {"recurrence": None, "scope": "following"}
    assert run("calendar_update_event", {"id": "m1"})["error"]["code"] == "invalid"      # nothing to change


def test_delete_and_rsvp(fake):
    run("calendar_delete_event", {"id": "e1", "scope": "all", "notify_guests": False})
    assert fake.calls[-1][0] == "DELETE" and fake.query()["scope"] == "all" and fake.query()["notifyGuests"] == "false"
    run("calendar_respond", {"id": "e1", "response": "maybe", "note": "late"})
    assert fake.calls[-1][2] == {"response": "tentative", "note": "late"}


def test_events_default_window_and_compact(fake):
    evs = [{"id": f"e{i}", "title": "T" * 300, "start": "2026-11-04T10:00:00Z", "end": "2026-11-04T11:00:00Z",
            "attendees": [{"email": f"a{j}@x.com"} for j in range(12)], "myResponse": "accepted"} for i in range(40)]
    fake.answers[("GET", "/calendar/events")] = (200, {"events": evs})
    res = run("calendar_events", {})
    q = fake.query()
    assert q["from"] and q["to"] and q["vixi_session"] == "s1"
    out = time_common.dumps(res)
    assert len(out) <= time_common.MAX_RESULT and res["more"] > 0
    ev = res["events"][0]
    assert len(ev["title"]) <= 121 and len(ev["guests"]) == 8 and ev["moreGuests"] == 4


def test_needs_access_maps_to_allow_card(fake, monkeypatch):
    from hermes_cloud.hermes_plugin import connected
    seen = {}
    monkeypatch.setattr(connected, "needs_access", lambda c, cap: seen.update(c=c, cap=cap) or
                        {"ok": False, "error": {"code": "needs_access"}, "connect": {"id": c, "access": cap}})
    fake.answers[("POST", "/calendar/events")] = (403, {"error": {"code": "needs_access", "message": "read only",
                                                                  "details": {"connection": "google", "access": "calendar_edit"}}})
    res = run("calendar_create_event", {"title": "x", "start": "2026-11-06T19:00:00Z"})
    assert seen == {"c": "google", "cap": "calendar_edit"} and res["connect"]["access"] == "calendar_edit"


def test_unreachable_sidecar_is_an_error_result(monkeypatch):
    def boom(*a, **k):
        raise time_common.client.AgentUnavailable("down")
    monkeypatch.setattr(time_common.client, "call", boom)
    res = run("todo_view", {})
    assert res["error"]["code"] == "agent_unavailable"


# ------------------------------------------------------------------ attribution
def test_attribution_root_session(fake):
    assert time_common.attribution("s1") == {"vixi_session": "s1"}
    assert time_common.attribution(None) == {}


def test_attribution_swarm_child(monkeypatch, fake):
    monkeypatch.setattr(time_common, "_swarm_member",
                        lambda sid: {"run_id": "r9", "member_id": "m2", "root_session_id": "root1"})
    run("todo_add", {"title": "Book flights", "assignee": "vixi"}, session_id="child1")
    q = fake.query()
    assert q["vixi_session"] == "root1" and q["vixi_member"] == "m2" and q["vixi_swarm_run"] == "r9"
    assert fake.calls[-1][2]["sessionId"] == "root1"


def test_swarm_member_lazy_import_fails_soft(monkeypatch):
    monkeypatch.setitem(sys.modules, "hermes_cloud.hermes_plugin.swarm_store", None)   # import fails
    monkeypatch.setitem(sys.modules, "hermes_cloud.swarm.store", None)
    assert time_common._swarm_member("x") is None
    mod = types.ModuleType("fake_store")
    mod.member_for_session = lambda sid: {"run_id": "r", "member_id": "m", "root_session_id": "root"}
    monkeypatch.setitem(sys.modules, "hermes_cloud.hermes_plugin.swarm_store", mod)
    assert time_common._swarm_member("x")["root_session_id"] == "root"


# ------------------------------------------------------------------ todos
def test_todo_view_and_complete(fake):
    fake.answers[("GET", "/todos")] = (200, {"todos": [{"id": "t1", "title": "Milk", "priority": 0, "doneAt": None}]})
    res = run("todo_view", {"view": "today"})
    assert res["todos"] == [{"id": "t1", "title": "Milk"}] and fake.query()["view"] == "today" and fake.query()["date"]
    run("todo_complete", {"id": "t1"})
    assert fake.calls[-1][:3] == ("PATCH", fake.calls[-1][1], {"done": True}) and "/todos/t1" in fake.calls[-1][1]
    assert run("todo_view", {"view": "list"})["error"]["code"] == "invalid"
    assert run("todo_add", {"title": "x", "priority": 7})["error"]["code"] == "invalid"


def test_todo_update_null_clears_date(fake):
    run("todo_update", {"id": "t1", "due_date": None, "title": "New"})
    assert fake.calls[-1][2] == {"title": "New", "dueDate": None}


# ------------------------------------------------------------------ todos: owners, lists, order, delete, suggestions
def test_todo_view_reports_owner_status_result_and_open_suggestions(fake):
    fake.answers[("GET", "/todos")] = (200, {
        "todos": [{"id": "t1", "title": "Renew passport", "assignee": "vixi", "agentId": "ag_1", "runStatus": "needs_input",
                   "runSummary": "Which office do you prefer?"},
                  {"id": "t2", "title": "Compare flights", "assignee": "vixi", "agentId": None, "runStatus": "running"},
                  {"id": "t3", "title": "Orphan", "assignee": "vixi", "agentId": "ag_gone", "runSummary": "x" * 400},
                  {"id": "t4", "title": "Mine", "assignee": "me", "agentId": None, "runStatus": None, "runSummary": None}],
        "agents": [{"id": "ag_1", "name": "Scout", "emoji": "🔭"}], "suggestionsOpen": 2})
    res = run("todo_view", {"view": "all"})
    assert res["todos"][0] == {"id": "t1", "title": "Renew passport", "agent": "Scout", "status": "needs_input",
                               "result": "Which office do you prefer?"}
    assert res["todos"][1] == {"id": "t2", "title": "Compare flights", "assignee": "vixi", "status": "running"}
    assert res["todos"][2]["agent"] == "ag_gone" and len(res["todos"][2]["result"]) == 161   # unknown name: the id; clipped
    assert res["todos"][3] == {"id": "t4", "title": "Mine"} and res["suggestions_open"] == 2
    fake.answers[("GET", "/todos")] = (200, [{"id": "t9", "title": "Old shape", "agentId": "ag_1"}])   # bare list, no agents
    old = run("todo_view", {})
    assert old["todos"] == [{"id": "t9", "title": "Old shape", "agent": "ag_1"}] and "suggestions_open" not in old


def test_todo_add_owner_and_list_by_name(fake):
    fake.answers[("POST", "/todos")] = (201, {"id": "t5", "title": "Find a venue", "assignee": "vixi", "agentId": "ag_1",
                                              "runStatus": "queued", "changeId": "ch5"})
    res = run("todo_add", {"title": "Find a venue", "agent": " Scout ", "assignee": "me", "list_name": "Wedding"})
    assert fake.calls[-1][2] == {"title": "Find a venue", "listName": "Wedding", "agent": "Scout"}   # no session: control starts it
    assert res["todo"]["agent"] == "ag_1" and res["todo"]["status"] == "queued" and "note" not in res
    assert res["card"] == {"kind": "todo", "id": "t5", "changeId": "ch5"}
    fake.answers[("POST", "/todos")] = (201, {"id": "t6", "title": "Find a venue", "assignee": "me", "agentId": None})
    res = run("todo_add", {"title": "Find a venue", "agent": "Scout"})        # saved, but control set no owner
    assert res["ok"] and "NOT handed to Scout" in res["note"]
    fake.answers[("PATCH", "/todos/t6")] = (200, {"id": "t6", "title": "Find a venue", "agentId": None})
    assert "NOT handed to Scout" in run("todo_update", {"id": "t6", "agent": "Scout"})["note"]
    fake.answers[("POST", "/todos")] = (201, {"id": "t5", "title": "x", "assignee": "vixi", "agentId": None})
    run("todo_add", {"title": "Research", "agent": "Vixi"})                 # the main Vixi, in the background
    assert fake.calls[-1][2] == {"title": "Research", "assignee": "vixi"}
    run("todo_add", {"title": "Doing it now", "assignee": "vixi"})          # this chat's Vixi: linked, nothing starts
    assert fake.calls[-1][2] == {"title": "Doing it now", "assignee": "vixi", "sessionId": "s1"}
    run("todo_add", {"title": "x", "list_id": "l1", "list_name": "ignored", "agent": ""})
    assert fake.calls[-1][2] == {"title": "x", "listId": "l1"}


def test_todo_update_owner(fake):
    run("todo_update", {"id": "t1", "agent": None})                         # back to the user
    assert fake.calls[-1][:1] == ("PATCH",) and fake.calls[-1][2] == {"agent": None, "assignee": "me"}
    run("todo_update", {"id": "t1", "agent": ""})
    assert fake.calls[-1][2] == {"agent": None, "assignee": "me"}
    run("todo_update", {"id": "t1", "agent": "ag_2"})
    assert fake.calls[-1][2] == {"agent": "ag_2"}
    run("todo_update", {"id": "t1", "agent": "vixi"})                       # from an agent to the main Vixi's background
    assert fake.calls[-1][2] == {"assignee": "vixi", "agent": None}
    run("todo_update", {"id": "t1", "assignee": "vixi"})                    # "I'll take this one" in this chat
    assert fake.calls[-1][2] == {"assignee": "vixi", "sessionId": "s1"}
    run("todo_update", {"id": "t1", "list_name": "Errands"})
    assert fake.calls[-1][2] == {"listName": "Errands"}


def test_todo_update_reorders_next_to_another_todo(fake):
    fake.answers[("POST", "/todos/reorder")] = (200, {"id": "t1", "title": "Milk", "listId": "l2"})
    res = run("todo_update", {"id": "t1", "after": "t7"})
    assert len(fake.calls) == 1 and fake.calls[0][0] == "POST" and urlsplit(fake.calls[0][1]).path == "/todos/reorder"
    assert fake.calls[0][2] == {"id": "t1", "after": "t7"} and fake.query()["vixi_session"] == "s1"
    assert res["ok"] and res["moved"] and res["todo"]["listId"] == "l2" and res["card"] == {"kind": "todo", "id": "t1"}
    fake.answers[("PATCH", "/todos/t1")] = (200, {"id": "t1", "title": "Oat milk", "changeId": "ch1"})
    res = run("todo_update", {"id": "t1", "title": "Oat milk", "before": "t2", "after": "t7"})
    assert [c[0] for c in fake.calls[-2:]] == ["PATCH", "POST"] and fake.calls[-2][2] == {"title": "Oat milk"}
    assert fake.calls[-1][2] == {"id": "t1", "after": "t7", "before": "t2"}
    assert res["card"] == {"kind": "todo", "id": "t1", "changeId": "ch1"}   # Undo covers the rename
    fake.answers[("POST", "/todos/reorder")] = (400, {"error": {"code": "invalid", "message": "after must come before before"}})
    res = run("todo_update", {"id": "t1", "title": "Oat milk", "before": "t7", "after": "t2"})
    assert res["ok"] is False and "after must come before" in res["error"]["message"] and "were saved" in res["note"]
    for field in ("after", "before"):                                       # the schema says which side each one is
        assert field in todos.SCHEMAS["todo_update"]["parameters"]["properties"]
    props = todos.SCHEMAS["todo_update"]["parameters"]["properties"]
    assert "below" in props["after"]["description"] and "above" in props["before"]["description"]
    assert "after" not in todos.SCHEMAS["todo_add"]["parameters"]["properties"]


def test_todo_delete_returns_the_undo_card(fake):
    fake.answers[("DELETE", "/todos/t1")] = (200, {"ok": True, "changeId": "ch9"})
    res = run("todo_delete", {"id": "t1"})
    assert fake.calls[-1][0] == "DELETE" and urlsplit(fake.calls[-1][1]).path == "/todos/t1" and fake.calls[-1][2] is None
    assert res == {"ok": True, "deleted": True, "id": "t1", "card": {"kind": "todo", "id": "t1", "changeId": "ch9", "deleted": True}}
    assert run("todo_delete", {})["error"]["code"] == "invalid"
    fake.answers[("DELETE", "/todos/gone")] = (404, {"error": {"code": "not_found", "message": "todo not found"}})
    assert run("todo_delete", {"id": "gone"})["error"]["code"] == "not_found"


def test_todo_suggest_maps_to_the_contract_and_changes_nothing(fake):
    fake.answers[("POST", "/todos/suggestions")] = (200, {"suggestions": [{"id": "sg1", "kind": "add"}, {"id": "sg2", "kind": "update"}],
                                                          "dropped": 2})
    res = run("todo_suggest", {"suggestions": [
        {"kind": "add", "title": "Book the dentist", "due_date": "2026-12-10", "priority": 2, "agent": "Scout", "reason": "The reminder email came today"},
        {"kind": "update", "id": "t3", "planned_for": None, "notes": "moved", "reason": "You are away that day"},
        {"kind": "complete", "id": "t4", "title": "ignored", "reason": "The receipt is in your inbox"},
        {"kind": "delete", "id": "t5", "reason": "Duplicate of t3"},
        {"kind": "update", "id": "t6", "agent": "Scout", "reason": "Scout already tracks this"}]})
    method, path, body = fake.calls[-1]
    assert method == "POST" and urlsplit(path).path == "/todos/suggestions" and fake.query()["vixi_session"] == "s1"
    assert body == {"suggestions": [
        {"kind": "add", "fields": {"title": "Book the dentist", "dueDate": "2026-12-10", "priority": 2}, "agent": "Scout",
         "reason": "The reminder email came today"},
        {"kind": "update", "todoId": "t3", "fields": {"notes": "moved", "plannedFor": None}, "reason": "You are away that day"},
        {"kind": "complete", "todoId": "t4", "reason": "The receipt is in your inbox"},
        {"kind": "delete", "todoId": "t5", "reason": "Duplicate of t3"},
        {"kind": "update", "todoId": "t6", "agent": "Scout", "reason": "Scout already tracks this"}]}
    assert res["ok"] and res["suggested"] == 2 and res["dropped"] == 2 and res["card"] == {"kind": "todo_suggestions", "ids": ["sg1", "sg2"]}
    assert "Nothing changed" in res["note"]
    fake.answers[("POST", "/todos/suggestions")] = (200, {"suggestions": [], "dropped": 1})
    res = run("todo_suggest", {"suggestions": [{"kind": "delete", "id": "t5", "reason": "Duplicate"}]})
    assert res["suggested"] == 0 and "card" not in res and "Nothing new" in res["note"]


@pytest.mark.parametrize("suggestions,needle", [
    ([], "1 to 20"),
    ([{"kind": "add", "title": "x", "reason": "r"}] * 21, "1 to 20"),
    ([{"kind": "add", "reason": "r"}], "needs title"),
    ([{"kind": "complete", "reason": "r"}], "needs id"),
    ([{"kind": "update", "id": "t1", "reason": "r"}], "what changes"),
    ([{"kind": "add", "title": "x"}], "reason is required"),
    ([{"kind": "archive", "id": "t1", "reason": "r"}], "kind must be one of"),
    ([{"kind": "add", "title": "x", "due_date": "friday", "reason": "r"}], "YYYY-MM-DD"),
    (["buy milk"], "must be an object"),
])
def test_todo_suggest_validation(fake, suggestions, needle):
    res = run("todo_suggest", {"suggestions": suggestions})
    assert res["error"]["code"] == "invalid" and needle in res["error"]["message"] and not fake.calls


def test_todo_tools_say_when_to_suggest_and_when_to_act():
    d = todos.SCHEMAS["todo_suggest"]["description"]
    assert "YOUR OWN ideas" in d and "todo_add / todo_update / todo_complete / todo_delete" in d and "without making them" in d
    assert "todo_suggest" in todos.SCHEMAS["todo_delete"]["description"]
    item = todos.SCHEMAS["todo_suggest"]["parameters"]["properties"]["suggestions"]
    assert item["minItems"] == 1 and item["maxItems"] == 20 and item["items"]["required"] == ["kind", "reason"]


# ------------------------------------------------------------------ personal agents (agent_manage)
AGENT = {"id": "ag_1", "name": "Scout", "emoji": "🔭", "role": "Watches my inbox", "instructions": "Read new mail. " * 200,
         "state": "active", "mode": "smart", "checkinMin": 240, "dailyRuns": 24, "dailyBudgetCents": None, "node": None,
         "deliver": "app", "memory": "2026-12-01 The landlord is Ms Ito.\n" * 80, "memoryBy": "agent", "status": "needs_you",
         "liveRun": None, "needsYou": {"runId": "r1", "question": "Reply to the landlord?", "at": "2026-12-02T10:00:00Z"},
         "nextWakeAt": "2026-12-02T16:07:00Z", "lastSummary": "3 new emails, 1 needs you", "openTasks": 2, "routines": 1,
         "runsToday": 3, "costTodayCents": 12, "capReached": False}


def test_agent_manage_list_is_compact(fake):
    fake.answers[("GET", "/user-agents")] = (200, {"agents": [AGENT, {**AGENT, "id": "ag_2", "name": "Clerk", "checkinMin": None,
                                                                         "needsYou": None, "status": "paused", "state": "paused",
                                                                         "capReached": True}]})
    res = run("agent_manage", {"action": "list"})
    assert fake.calls[-1][0] == "GET" and urlsplit(fake.calls[-1][1]).path == "/user-agents" and fake.query()["vixi_session"] == "s1"
    assert res["agents"][0] == {"id": "ag_1", "name": "Scout", "emoji": "🔭", "role": "Watches my inbox", "status": "needs_you",
                                "state": "active", "mode": "smart", "checkin_min": 240, "open_tasks": 2, "routines": 1,
                                "runs_today": "3/24", "next_wake": "2026-12-02T16:07:00Z",
                                "last_summary": "3 new emails, 1 needs you", "needs_you": "Reply to the landlord?"}
    assert res["agents"][1]["checkin_min"] == 0 and res["agents"][1]["cap_reached"] is True and "needs_you" not in res["agents"][1]
    assert res["card"] == {"kind": "agents"}
    fake.answers[("GET", "/user-agents")] = (200, {"agents": [{**AGENT, "id": f"ag_{i}", "lastSummary": "s" * 300} for i in range(10)]})
    out = agents.handler("agent_manage")({"action": "list"}, session_id="s1")
    assert len(out) <= time_common.MAX_RESULT and json.loads(out)["more"] > 0          # ten long ones still parse
    fake.answers[("GET", "/user-agents")] = (200, {"agents": []})
    assert run("agent_manage", {"action": "list"})["note"] == "No agents yet."


def test_agent_manage_list_one_shows_instructions_and_newest_notes(fake):
    fake.answers[("GET", "/user-agents/Scout")] = (200, AGENT)
    out = agents.handler("agent_manage")({"action": "list", "agent": "Scout"}, session_id="s1")
    res = json.loads(out)
    assert len(out) < time_common.MAX_RESULT * 2 and res["agent"]["name"] == "Scout" and res["card"] == {"kind": "agent", "id": "ag_1"}
    assert res["agent"]["instructions"].startswith("Read new mail.") and len(res["agent"]["instructions"]) == agents.TEXT_SHOWN + 1
    assert res["agent"]["notes"].startswith("…") and res["agent"]["notes"].endswith("Ms Ito.") and res["agent"]["notes_by"] == "agent"


def test_agent_manage_create_maps_to_the_contract(fake):
    fake.answers[("POST", "/user-agents")] = (201, AGENT)
    res = run("agent_manage", {"action": "create", "name": "Scout", "emoji": "🔭", "role": "Watches my inbox",
                               "instructions": "Read new mail.", "mode": "manual", "checkin_min": 0, "daily_runs": 12,
                               "daily_budget_usd": 1.5, "node": "macbook", "deliver": "telegram", "memory": "not on create"})
    assert fake.calls[-1][0] == "POST" and fake.calls[-1][2] == {
        "name": "Scout", "emoji": "🔭", "role": "Watches my inbox", "instructions": "Read new mail.", "mode": "manual",
        "deliver": "telegram", "node": "macbook", "checkinMin": None, "dailyRuns": 12, "dailyBudgetCents": 150}
    assert res["ok"] and res["created"] and res["agent"]["id"] == "ag_1" and res["card"] == {"kind": "agent", "id": "ag_1"}
    run("agent_manage", {"action": "create", "name": "Clerk", "checkin_min": 60})
    assert fake.calls[-1][2] == {"name": "Clerk", "checkinMin": 60}


@pytest.mark.parametrize("params,needle", [
    ({}, "action is required"),
    ({"action": "hire"}, "action must be one of"),
    ({"action": "create"}, "name is required"),
    ({"action": "create", "name": "x", "checkin_min": 45}, "30, 60, 240, 1440 or 0"),
    ({"action": "create", "name": "x", "daily_runs": 0}, "1..200"),
    ({"action": "create", "name": "x", "daily_budget_usd": 0.01}, "0.10"),
    ({"action": "create", "name": "x", "mode": "yolo"}, "mode must be one of"),
    ({"action": "update", "name": "x"}, "agent is required"),
    ({"action": "update", "agent": "Scout"}, "nothing to change"),
    ({"action": "pause"}, "agent is required"),
    ({"action": "delete", "agent": " "}, "agent is required"),
    ({"action": "activity"}, "agent is required"),
    ({"action": "remember", "agent": "Scout"}, "note is required"),
])
def test_agent_manage_validation(fake, params, needle):
    res = run("agent_manage", params)
    assert res["error"]["code"] == "invalid" and needle in res["error"]["message"] and not fake.calls


def test_agent_manage_update_by_name_and_the_verbs(fake):
    fake.answers[("PATCH", "/user-agents/My%20Scout")] = (200, {**AGENT, "name": "My Scout"})
    res = run("agent_manage", {"action": "update", "agent": "My Scout", "role": "Inbox and calendar", "daily_budget_usd": 0,
                               "node": None, "memory": ""})
    assert fake.calls[-1][0] == "PATCH" and urlsplit(fake.calls[-1][1]).path == "/user-agents/My%20Scout"   # the name, URL-encoded
    assert fake.calls[-1][2] == {"role": "Inbox and calendar", "dailyBudgetCents": None, "memory": "", "node": None}
    assert res["updated"] and res["card"] == {"kind": "agent", "id": "ag_1"}
    for action, verb in (("pause", "paused"), ("resume", "resumed")):
        fake.answers[("POST", f"/user-agents/ag_1/{action}")] = (200, AGENT)
        res = run("agent_manage", {"action": action, "agent": "ag_1"})
        assert fake.calls[-1][0] == "POST" and urlsplit(fake.calls[-1][1]).path == f"/user-agents/ag_1/{action}" and res[verb]
    fake.answers[("DELETE", "/user-agents/Scout")] = (200, {"ok": True})
    res = run("agent_manage", {"action": "delete", "agent": "Scout"})
    assert fake.calls[-1][0] == "DELETE" and res["deleted"] and res["agent"] == "Scout" and "card" not in res


def test_agent_manage_run_remember_and_activity(fake):
    run_dto = {"id": "r7", "automationId": "au_c", "status": "queued", "firedAt": "2026-12-02T12:00:00Z", "kind": "message",
               "title": "Check the landlord thread", "routineId": None, "todoId": None, "summary": None}
    fake.answers[("POST", "/user-agents/Scout/run")] = (202, run_dto)
    res = run("agent_manage", {"action": "run", "agent": "Scout", "message": "Check the landlord thread"})
    assert fake.calls[-1][2] == {"message": "Check the landlord thread"} and res["started"]
    assert res["run"] == {"id": "r7", "kind": "message", "title": "Check the landlord thread", "status": "queued",
                          "startedAt": "2026-12-02T12:00:00Z"}
    run("agent_manage", {"action": "run", "agent": "Scout"})                 # no message: a check-in
    assert fake.calls[-1][2] == {}
    fake.answers[("POST", "/user-agents/self/remember")] = (200, {"ok": True, "memoryChars": 812})
    res = run("agent_manage", {"action": "remember", "note": "The landlord answers on Mondays"}, session_id="vixiauto_r7")
    assert urlsplit(fake.calls[-1][1]).path == "/user-agents/self/remember" and fake.query()["vixi_session"] == "vixiauto_r7"
    assert fake.calls[-1][2] == {"append": "The landlord answers on Mondays"} and res == {"ok": True, "remembered": True, "memory_chars": 812}
    run("agent_manage", {"action": "remember", "agent": "Scout", "note": "n"})
    assert urlsplit(fake.calls[-1][1]).path == "/user-agents/Scout/remember"
    fake.answers[("GET", "/user-agents/Scout/activity")] = (200, {"activity": [
        {**run_dto, "status": "ok", "summary": "Nothing new"}, {**run_dto, "id": "r6", "kind": "checkin", "title": "Check-in",
                                                               "status": "failed", "summary": None, "error": "timed out"}]})
    res = run("agent_manage", {"action": "activity", "agent": "Scout"})
    assert fake.query()["limit"] == "20" and res["activity"][0]["summary"] == "Nothing new"
    assert res["activity"][1] == {"kind": "checkin", "title": "Check-in", "status": "failed", "summary": "timed out",
                                  "startedAt": "2026-12-02T12:00:00Z"}


def test_agent_manage_errors_reach_the_model(fake):
    fake.answers[("POST", "/user-agents/self/remember")] = (404, {"error": {"code": "not_an_agent_run", "message": "this session is not an agent's run"}})
    res = run("agent_manage", {"action": "remember", "note": "n"})
    assert res["error"]["code"] == "not_an_agent_run" and "pass agent" in res["error"]["hint"]
    fake.answers[("POST", "/user-agents/Scot/pause")] = (404, {"error": {"code": "not_found", "message": "No agent named “Scot”. Your agents: Scout, Clerk."}})
    res = run("agent_manage", {"action": "pause", "agent": "Scot"})
    assert res["error"]["code"] == "not_found" and "Your agents: Scout, Clerk." in res["error"]["message"]
    fake.answers[("POST", "/todos")] = (404, {"error": {"code": "not_found", "message": "No agent named “Scot”. Your agents: Scout, Clerk."}})
    assert "Scout, Clerk" in run("todo_add", {"title": "x", "agent": "Scot"})["error"]["message"]
    fake.answers[("POST", "/user-agents")] = (403, {"error": {"code": "upgrade_required", "message": "Your plan allows 1 agent"}})
    res = run("agent_manage", {"action": "create", "name": "Second"})
    assert res["error"]["code"] == "upgrade_required" and "plan" in res["error"]["hint"]
    fake.answers[("POST", "/user-agents")] = (409, {"error": {"code": "conflict", "message": "An agent named Scout exists"}})
    assert "hint" not in run("agent_manage", {"action": "create", "name": "Scout"})["error"]


def test_agent_manage_auto_mode_only_from_an_auto_chat(fake, monkeypatch):
    """A chat never makes an agent that may do more unasked than the chat itself (as an automation's runs take the chat's
    mode, QA-015): mode auto is accepted from an Auto chat only; the user sets it on the agent's page otherwise."""
    from hermes_cloud.hermes_plugin import approvals
    monkeypatch.setattr(approvals, "is_auto", lambda sid: sid == "auto_chat")
    for params in ({"action": "create", "name": "Scout", "mode": "auto"}, {"action": "update", "agent": "Scout", "mode": "auto"}):
        res = run("agent_manage", params)
        assert res["error"]["code"] == "invalid" and "on Auto" in res["error"]["message"] and "Settings" in res["error"]["hint"]
    assert not fake.calls
    run("agent_manage", {"action": "create", "name": "Scout", "mode": "auto"}, session_id="auto_chat")
    assert fake.calls[-1][2] == {"name": "Scout", "mode": "auto"}
    run("agent_manage", {"action": "update", "agent": "Scout", "mode": "smart"})          # lowering is always fine
    assert fake.calls[-1][2] == {"mode": "smart"}


def test_agent_manage_description_names_how_to_give_work_and_to_propose_first():
    d = agents.SCHEMA["description"]
    assert "todo_add + agent" in d and "automation_create + agent" in d and "propose it in one line first" in d
    assert agents.SCHEMA["parameters"]["required"] == ["action"]
    assert agents.SCHEMA["parameters"]["properties"]["checkin_min"]["enum"] == [30, 60, 240, 1440, 0]


# ------------------------------------------------------------------ automations
def test_automation_agent_makes_it_a_routine(fake):
    fake.answers[("POST", "/automations")] = (201, {"automation": {"id": "a1", "name": "Inbox", "kind": "agent", "state": "active",
                                                                   "agentId": "ag_1"}})
    res = run("automation_create", {"name": "Inbox", "kind": "agent", "prompt": "Summarise my inbox", "agent": "Scout",
                                    "trigger": {"type": "cron", "cron": "0 8 * * 1-5"}})
    assert fake.calls[-1][2]["agent"] == "Scout" and res["automation"]["agent"] == "ag_1"
    run("automation_update", {"id": "a1", "agent": None})                    # detach
    assert fake.calls[-1][2] == {"agent": None}
    run("automation_update", {"id": "a1", "agent": "Clerk"})
    assert fake.calls[-1][2] == {"agent": "Clerk"}
    run("automation_create", {"name": "x", "kind": "reminder", "text": "t", "trigger": {"type": "every", "minutes": 60}, "agent": None})
    assert "agent" not in fake.calls[-1][2]


def test_automation_create_reminder_and_agent(fake, monkeypatch):
    monkeypatch.setattr(time_common, "tz_name", lambda: "America/Toronto")
    fake.answers[("POST", "/automations")] = (201, {"automation": {"id": "a1", "name": "Mom", "kind": "reminder",
                                                                   "state": "active", "triggerText": "Once"}})
    res = run("automation_create", {"name": "Mom", "kind": "reminder", "text": "Call mom",
                                    "trigger": {"type": "at", "at": "2026-11-05T09:00:00-05:00"}})
    body = fake.calls[-1][2]
    assert body["trigger"] == {"type": "at", "at": "2026-11-05T09:00:00-05:00", "tz": "America/Toronto"}
    assert body["action"] == {"text": "Call mom", "deliver": "app"} and res["card"]["kind"] == "automation"
    run("automation_create", {"name": "Inbox", "kind": "agent", "prompt": "Summarise my inbox",
                              "trigger": {"type": "cron", "cron": "0 8 * * 1-5"}, "show_on_calendar": True})
    assert fake.calls[-1][2]["showOnCalendar"] is True and fake.calls[-1][2]["action"]["prompt"]


def test_automation_create_carries_the_chats_approval_mode(fake, monkeypatch):
    """QA-015: an automation made in an Auto chat runs on Auto (control sets it on each run's session); the model's own
    arguments never choose it."""
    from hermes_cloud.hermes_plugin import approvals
    monkeypatch.setattr(approvals, "effective_mode", lambda sid: "auto" if sid == "s1" else None)
    fake.answers[("POST", "/automations")] = (201, {"automation": {"id": "a1", "name": "x", "kind": "agent", "state": "active"}})
    run("automation_create", {"name": "x", "kind": "agent", "prompt": "p", "mode": "manual", "trigger": {"type": "every", "minutes": 60}})
    assert fake.calls[-1][2]["action"]["mode"] == "auto"
    run("automation_create", {"name": "y", "kind": "agent", "prompt": "p", "mode": "auto", "trigger": {"type": "every", "minutes": 60}},
        session_id="s2")
    assert "mode" not in fake.calls[-1][2]["action"]


@pytest.mark.parametrize("params,needle", [
    ({"name": "x", "kind": "agent", "trigger": {"type": "cron", "cron": "0 8 * *"}, "prompt": "p"}, "5 fields"),
    ({"name": "x", "kind": "agent", "trigger": {"type": "every"}, "prompt": "p"}, "minutes"),
    ({"name": "x", "kind": "agent", "trigger": {"type": "soon"}, "prompt": "p"}, "trigger.type"),
    ({"name": "x", "kind": "agent", "trigger": {"type": "at", "at": "2026-11-05T09:00:00Z"}}, "prompt"),
    ({"name": "x", "kind": "run_spec", "trigger": {"type": "webhook"}}, "run_spec"),
    ({"name": "x", "kind": "agent", "trigger": {"type": "web_change", "url": "ftp://x"}, "prompt": "p"}, "http"),
])
def test_automation_create_validation(fake, params, needle):
    res = run("automation_create", params)
    assert res["error"]["code"] == "invalid" and needle in res["error"]["message"] and not fake.calls


def test_automation_deliver_follows_the_chat_platform(fake, monkeypatch):
    monkeypatch.setenv("HERMES_SESSION_PLATFORM", "telegram")
    run("automation_create", {"name": "x", "kind": "reminder", "text": "t", "trigger": {"type": "every", "minutes": 60}})
    assert fake.calls[-1][2]["action"]["deliver"] == "telegram"


def test_automation_verbs(fake):
    for name, tail in (("automation_pause", "/pause"), ("automation_resume", "/resume"), ("automation_run_now", "/run")):
        run(name, {"id": "a1"})
        assert fake.calls[-1][0] == "POST" and urlsplit(fake.calls[-1][1]).path == "/automations/a1" + tail
    run("automation_delete", {"id": "a1"})
    assert fake.calls[-1][0] == "DELETE"
    run("automation_test", {"trigger": {"type": "cron", "cron": "0 9 * * *"}})
    assert urlsplit(fake.calls[-1][1]).path == "/automations/test"


def test_automation_cancel_live_run_or_one_run(fake):
    fake.answers[("POST", "/automations/a1/cancel")] = (200, {"cancelled": 1, "runs": [{"id": "r1", "status": "cancelled", "sessionId": "vixiauto_r1"}]})
    res = run("automation_cancel", {"id": "a1"})
    assert fake.calls[-1][0] == "POST" and urlsplit(fake.calls[-1][1]).path == "/automations/a1/cancel"
    assert res["ok"] and res["cancelled"] == 1 and res["runs"] == [{"runId": "r1", "sessionId": "vixiauto_r1"}] and "note" not in res
    fake.answers[("POST", "/automations/a1/runs/r2/cancel")] = (200, {"id": "r2", "status": "ok"})
    res = run("automation_cancel", {"id": "a1", "run_id": "r2"})
    assert res["ok"] and res["cancelled"] == 0 and "nothing to stop" in res["note"]
    fake.answers[("POST", "/automations/a1/cancel")] = (200, {"cancelled": 0, "runs": []})
    assert "nothing to stop" in run("automation_cancel", {"id": "a1"})["note"]


def test_automation_catch_up_passes_through(fake):
    run("automation_create", {"name": "x", "kind": "reminder", "text": "t", "trigger": {"type": "every", "minutes": 60}, "catch_up": False})
    assert fake.calls[-1][2]["catchUp"] is False
    run("automation_update", {"id": "a1", "catch_up": True})
    assert fake.calls[-1][2] == {"catchUp": True}
    run("automation_create", {"name": "x", "kind": "reminder", "text": "t", "trigger": {"type": "every", "minutes": 60}})
    assert "catchUp" not in fake.calls[-1][2]


# ------------------------------------------------------------------ cronjob_manage shim
def test_shim_create_reminder_translates_and_blocks(fake, monkeypatch):
    monkeypatch.setattr(time_common, "tz_name", lambda: "UTC")
    fake.answers[("POST", "/automations")] = (201, {"automation": {"id": "a7", "name": "n", "kind": "reminder"}})
    out = schedule.shim_pre_tool_call(tool_name="cronjob_manage", session_id="s1",
                                      args={"action": "create", "schedule": "in 30m", "prompt": "Remind the user: stretch"})
    assert out["action"] == "block"
    res = json.loads(out["message"])
    assert res["success"] and res["automation"]["id"] == "a7"
    body = fake.calls[-1][2]
    assert body["kind"] == "reminder" and body["action"]["text"] == "stretch" and body["trigger"]["type"] == "at"


def test_shim_keeps_origin_platform_and_maps_monitor(fake, monkeypatch):
    monkeypatch.setenv("HERMES_SESSION_PLATFORM", "whatsapp")
    schedule.shim_pre_tool_call(tool_name="cronjob_manage", args={
        "action": "create", "schedule": "every 2h", "prompt": "Tell me if the price changed", "monitor": "https://shop.x/p"})
    body = fake.calls[-1][2]
    assert body["action"]["deliver"] == "whatsapp" and body["trigger"]["type"] == "web_change"
    assert body["trigger"]["everyMin"] == 120 and body["kind"] == "agent"


def test_shim_remove_only_pauses_and_resolves_legacy_id(fake):
    fake.answers[("GET", "/automations")] = (200, {"automations": [{"id": "a9", "legacyJobId": "job1"}]})
    out = json.loads(schedule.shim_pre_tool_call(tool_name="cronjob_manage", args={"action": "remove", "job_id": "job1"})["message"])
    assert urlsplit(fake.calls[-1][1]).path == "/automations/a9/pause" and "Paused" in out["note"]


def test_shim_cancel_and_catch_up(fake, monkeypatch):
    monkeypatch.setattr(time_common, "tz_name", lambda: "UTC")
    fake.answers[("GET", "/automations")] = (200, {"automations": [{"id": "a9", "legacyJobId": "job1"}]})
    out = json.loads(schedule.shim_pre_tool_call(tool_name="cronjob_manage", args={"action": "cancel", "job_id": "job1"})["message"])
    assert urlsplit(fake.calls[-1][1]).path == "/automations/a9/cancel" and out["success"]
    schedule.shim_pre_tool_call(tool_name="cronjob_manage", args={
        "action": "create", "schedule": "every 2h", "prompt": "Check the news", "catch_up": False})
    assert fake.calls[-1][2]["catchUp"] is False
    schedule.shim_pre_tool_call(tool_name="cronjob_manage", args={"action": "update", "job_id": "job1", "catch_up": True})
    assert fake.calls[-1][2] == {"catchUp": True}
    assert schedule.job_to_automation({"id": "j", "prompt": "x", "schedule": "0 9 * * *", "catch_up": False}, tz="UTC")["catchUp"] is False


def test_shim_off_switch_and_other_tools(fake, monkeypatch):
    assert schedule.shim_pre_tool_call(tool_name="terminal", args={}) is None
    monkeypatch.setenv("VIXI_CRON_SHIM", "0")
    assert schedule.shim_pre_tool_call(tool_name="cronjob_manage", args={"action": "list"}) is None


def test_job_to_automation_mapping():
    j = {"id": "j1", "name": "Daily", "prompt": "Summarise news", "schedule": {"kind": "cron", "expr": "0 9 * * *"},
         "deliver": "origin", "origin": {"platform": "telegram"}, "skills": ["news"], "repeat": {"times": None}}
    a = schedule.job_to_automation(j, tz="Europe/Paris")
    assert a == {"name": "Daily", "kind": "agent", "trigger": {"type": "cron", "cron": "0 9 * * *", "tz": "Europe/Paris"},
                 "action": {"deliver": "telegram", "prompt": "Summarise news", "skills": ["news"]}, "legacyJobId": "j1"}
    r = schedule.job_to_automation({"id": "j2", "prompt": "Remind the user: pills", "schedule": {"kind": "interval", "minutes": 1440},
                                    "deliver": "local", "enabled": False, "repeat": {"times": 3}})
    assert r["kind"] == "reminder" and r["action"] == {"deliver": "app", "text": "pills"} and r["paused"] and r["maxRuns"] == 3
    o = schedule.job_to_automation({"id": "j3", "prompt": "x", "schedule": {"kind": "once", "run_at": "2026-11-05T09:00:00+01:00"}})
    assert o["trigger"] == {"type": "at", "at": "2026-11-05T09:00:00+01:00"}


def test_automation_create_description_states_plan_limits():
    """QA-057: the agent must know Free's 60-minute floor and active limit so it never offers 'every minute' to Free."""
    d = automations.SCHEMAS["automation_create"]["description"]
    assert "Free" in d and "60 minutes" in d and "5 active" in d


# ----------------------------------------------------------------------------------------------- per-turn clock wording
_ROOTFS = __import__("pathlib").Path(__file__).resolve().parents[3] / "images/hermes-user/rootfs/opt/hermes-cloud"
_STALE_CLOCK = __import__("re").compile(r"now block|now \(chat start\)|chat[- ]start(ed)? time|time (at|of) (the )?chat start|"
                                        r"chat started at|add it to now\b", __import__("re").I)


def _model_text() -> dict[str, str]:
    """Every text the model reads about time: the time tools' and wake_me's schemas, the iso() hint, the Now section's
    rule, SOUL.md and every rootfs skill leaf."""
    from hermes_cloud.hermes_plugin import swarm_wake
    out = {f"tool:{n}": json.dumps(s) for mod in (calendar, todos, automations, agents) for n, s in mod.SCHEMAS.items()}
    out["tool:wake_me"] = json.dumps(swarm_wake.SCHEMA)
    try:
        time_common.iso("tomorrow 3pm", "start")
    except time_common.ToolArgError as exc:
        out["iso_hint"] = f"{exc} {exc.hint}"
    out["now_rule"] = time_common.NOW_RULE
    out["soul"] = (_ROOTFS / "SOUL.md").read_text(encoding="utf-8")
    for p in sorted((_ROOTFS / "skills").rglob("SKILL.md")):
        out[str(p.relative_to(_ROOTFS))] = p.read_text(encoding="utf-8")
    return out


def test_no_tool_or_skill_points_at_a_frozen_chat_start_clock():
    """The clock is per turn (time_common.NOW_RULE): the system prompt's time is only when it was written, later turns carry
    a "Now: …" line. No tool description or skill may still send the model to an old "Now block" / chat-start time."""
    texts = _model_text()
    assert "iso_hint" in texts and len(texts) > 50
    stale = {k: m.group(0) for k, v in texts.items() if (m := _STALE_CLOCK.search(v))}
    assert not stale, stale
    # and the time tools say where the current time is
    for k in ("tool:calendar_create_event", "tool:automation_create", "iso_hint"):
        assert '"Now:"' in texts[k].replace('\\"', '"'), k
    for k in ("skills/schedule/reminders/SKILL.md", "skills/calendar/events/SKILL.md"):
        assert '"Now:"' in texts[k], k


def test_continue_this_chat_later_is_wake_me_not_an_automation():
    """'Come back in two hours and finish items 2-5' must continue THIS chat (wake_me: history and plan kept). An agent
    automation runs in a new chat (control: automations/run.ts, session vixiauto_<run>) without either, so both tools and the
    reminders leaf (pre-opened on "set a reminder") steer to wake_me."""
    from hermes_cloud.hermes_plugin import swarm_wake
    ac = automations.SCHEMAS["automation_create"]["description"]
    assert "wake_me" in ac and "THIS chat" in ac and "new chat" in ac
    wm = swarm_wake.SCHEMA["description"]
    assert "history and plan" in wm and "come back in 2 hours and finish the rest" in wm and "automation" in wm
    leaf = (_ROOTFS / "skills/schedule/reminders/SKILL.md").read_text(encoding="utf-8")
    assert "`wake_me(after_s, note)`" in leaf and "not an automation" in leaf
