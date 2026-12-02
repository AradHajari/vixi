"""cron_import (jobs.json -> Automations, once) and time_proxy (socket allowlist + attribution headers)."""
from __future__ import annotations

import json

import pytest

from hermes_cloud import activity, cron_import, time_proxy


def write_jobs(path, jobs):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"jobs": jobs}))


JOBS = [
    {"id": "j1", "name": "News", "prompt": "Summarise AI news", "schedule": {"kind": "cron", "expr": "0 9 * * *"},
     "enabled": True, "state": "scheduled", "next_run_at": "2026-11-05T09:00:00+00:00", "deliver": "local"},
    {"id": "j2", "prompt": "Remind the user: pills", "schedule": {"kind": "interval", "minutes": 1440}, "enabled": True,
     "next_run_at": "2026-11-05T08:00:00+00:00", "deliver": "origin", "origin": {"platform": "telegram"}},
]


@pytest.fixture
def home(tmp_path):
    write_jobs(tmp_path / "cron" / "jobs.json", JOBS)
    write_jobs(tmp_path / "profiles" / "work" / "cron" / "jobs.json",
               [{"id": "k1", "prompt": "x", "schedule": {"kind": "bogus"}, "enabled": True}])
    (tmp_path / "config.yaml").write_text("model: x\ntimezone: America/Toronto\n")
    return tmp_path


async def test_import_maps_pauses_and_is_idempotent(home):
    posted = []

    async def control(method, path, body=None, timeout=15.0):
        posted.append((method, path, body))
        return 200, {"imported": [{"legacyJobId": "j1", "automationId": "a1", "created": True},
                                  {"legacyJobId": "j2", "automationId": "a2", "created": True}], "errors": []}

    assert activity.next_cron_fire(home) is not None
    res = await cron_import.run_once(home, control)
    assert res["state"] == "imported" and res["paused"] == 2
    method, path, body = posted[0]
    assert (method, path) == ("POST", "/internal/instance/automations/import")
    items = {i["id"]: i for i in body["jobs"]}
    assert body["tz"] == "America/Toronto" and items["j1"]["schedule"] == {"kind": "cron", "expr": "0 9 * * *"}
    assert "profile" not in items["j1"] and items["k1"]["profile"] == "work"
    jobs = {j["id"]: j for j in json.loads((home / "cron" / "jobs.json").read_text())["jobs"]}
    assert jobs["j1"]["enabled"] is False and jobs["j1"]["state"] == "paused" and jobs["j1"]["vixi_automation_id"] == "a1"
    assert activity.next_cron_fire(home) is None                      # migrated jobs no longer wake the instance
    assert (await cron_import.run_once(home, control))["state"] == "done-before" and len(posted) == 1


async def test_import_retries_when_control_lacks_route(home):
    async def control(method, path, body=None, timeout=15.0):
        return 404, {"error": {"code": "not_found"}}
    assert (await cron_import.run_once(home, control))["state"] == "control-not-ready"
    assert not (home / cron_import.MARKER).exists()
    assert json.loads((home / "cron" / "jobs.json").read_text())["jobs"][0]["enabled"] is True


async def test_already_migrated_jobs_are_not_resent(home):
    jobs = json.loads((home / "cron" / "jobs.json").read_text())["jobs"]
    jobs[0]["vixi_automation_id"] = "a1"
    write_jobs(home / "cron" / "jobs.json", jobs)
    assert [i["id"] for i in cron_import.collect(home)] == ["j2", "k1"]


# ------------------------------------------------------------------ time_proxy
@pytest.mark.parametrize("method,path,ok", [
    ("GET", "/calendar/events", True), ("POST", "/calendar/events", True), ("PATCH", "/calendar/events/e1", True),
    ("DELETE", "/calendar/events/m1~2026-11-06T19%3A00%3A00Z", True), ("POST", "/calendar/events/e1/rsvp", True),
    ("POST", "/calendar/find-time", True), ("GET", "/todos", True), ("PATCH", "/todos/t1", True),
    ("POST", "/automations/a1/pause", True), ("POST", "/automations/runs/r1", True), ("POST", "/automations/import", True),
    ("POST", "/calendar/sync", False), ("GET", "/calendar/../vault/x", False), ("PUT", "/todos/t1", False),
    ("POST", "/automations/a1/cancel", True), ("POST", "/automations/a1/runs/r1/cancel", True),
    ("GET", "/automations/a1/runs/r1/cancel", False), ("POST", "/automations/a1/runs/r1/evil", False),
    ("POST", "/automations/a1/evil", False),
    # tasks and personal agents (docs/AGENTS.md §2, §3)
    ("POST", "/todos/reorder", True), ("GET", "/todos/suggestions", True), ("POST", "/todos/suggestions", True),
    ("DELETE", "/todos/t1", True), ("GET", "/todos/t1", False), ("POST", "/todos/suggestions/sg1/accept", False),
    ("GET", "/user-agents", True), ("POST", "/user-agents", True), ("GET", "/user-agents/ag_1", True),
    ("PATCH", "/user-agents/My%20Scout", True), ("DELETE", "/user-agents/ag_1", True), ("GET", "/user-agents/self", True),
    ("POST", "/user-agents/ag_1/pause", True), ("POST", "/user-agents/ag_1/resume", True), ("POST", "/user-agents/Scout/run", True),
    ("POST", "/user-agents/self/remember", True), ("GET", "/user-agents/Scout/activity", True),
    ("PATCH", "/user-agents/" + "%E3%82%B9" * 40, True),                 # a 40-character name, percent-encoded
    ("POST", "/user-agents/ag_1/stop", False), ("POST", "/user-agents/ag_1/activity", False), ("PUT", "/user-agents/ag_1", False),
    ("GET", "/user-agents/ag_1/memory", False), ("GET", "/user-agents/a/b/activity", False), ("GET", "/user-agents/../vault/x", False),
    ("DELETE", "/user-agents", False), ("GET", "/needs-you", False),
    # a dot segment as an id never passes: the HTTP client would resolve it into another control path
    ("PATCH", "/user-agents/..", False), ("DELETE", "/user-agents/.", False), ("POST", "/user-agents/../run", False),
    ("PATCH", "/todos/..", False), ("DELETE", "/automations/..", False), ("POST", "/automations/../runs/../cancel", False),
    ("PATCH", "/todos/a.b", True), ("GET", "/user-agents/Dr.%20Watson", True),
])
def test_proxy_allowlist(method, path, ok):
    assert time_proxy.allowed(method, path) is ok


async def test_proxy_forwards_with_attribution_headers():
    sent = []

    async def req(method, path, body, headers):
        sent.append((method, path, body, headers))
        return 201, {"ok": True}
    p = time_proxy.TimeProxy(None, "", dict, request=req)
    st, _ = await p.handle("POST", "/calendar/events?vixi_session=root&vixi_member=m2&vixi_swarm_run=r9", {"title": "x"})
    assert st == 201 and sent[0] == ("POST", "/internal/instance/calendar/events", {"title": "x"},
                                     {"x-vixi-session": "root", "x-vixi-member": "m2", "x-vixi-swarm-run": "r9"})
    await p.handle("GET", "/calendar/events?from=a&to=b&vixi_session=s1", None)
    assert sent[1][1] == "/internal/instance/calendar/events?from=a&to=b" and sent[1][2] is None
    st, _ = await p.handle("POST", "/vault/x", {})
    assert st == 404
    await p.handle("GET", "/todos/lists?vixi_session=s1", None)
    assert sent[-1][1] == "/internal/instance/todo-lists"
    assert time_proxy.handles("/todos") and time_proxy.handles("/automations/x") and not time_proxy.handles("/work/x")
    assert time_proxy.handles("/user-agents") and time_proxy.handles("/user-agents/Scout/run") and not time_proxy.handles("/user-agentsx")
    st, _ = await p.handle("POST", "/user-agents/self/remember?vixi_session=vixiauto_r7", {"append": "n"})
    assert st == 201 and sent[-1] == ("POST", "/internal/instance/user-agents/self/remember", {"append": "n"}, {"x-vixi-session": "vixiauto_r7"})
    await p.handle("GET", "/user-agents/My%20Scout/activity?limit=20&vixi_session=s1", None)
    assert sent[-1][1] == "/internal/instance/user-agents/My%20Scout/activity?limit=20"
    await p.handle("POST", "/todos/reorder?vixi_session=s1", {"id": "t1", "after": "t7"})
    assert sent[-1][:3] == ("POST", "/internal/instance/todos/reorder", {"id": "t1", "after": "t7"})
