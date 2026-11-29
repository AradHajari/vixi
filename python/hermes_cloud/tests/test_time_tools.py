"""Calendar / Todos / Automations plugin tools (docs/TIME.md §5.4): argument mapping, attribution, errors, shim."""
from __future__ import annotations

import json
import sys
import types
from urllib.parse import parse_qs, urlsplit

import pytest

from hermes_cloud.hermes_plugin import automations, calendar, schedule, time_common, todos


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
    mod = calendar if name.startswith("calendar_") else todos if name.startswith("todo_") else automations
    return json.loads(mod.handler(name)(params, session_id=session_id))


def test_all_tools_have_schemas_and_no_upstream_name_clash():
    names = time_common.all_names()
    assert len(names) == len(set(names)) == 21
    assert "todo_list" not in names                      # upstream's plan tool owns that name
    for mod in (calendar, todos, automations):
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


# ------------------------------------------------------------------ automations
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
    out = {f"tool:{n}": json.dumps(s) for mod in (calendar, todos, automations) for n, s in mod.SCHEMAS.items()}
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
