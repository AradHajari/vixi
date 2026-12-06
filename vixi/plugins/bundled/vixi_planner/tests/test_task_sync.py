"""Task sync against mocked Google Tasks, Microsoft To Do and Todoist."""

from __future__ import annotations

import json
import re
from datetime import timedelta

from conftest import NOW, mod


def _call(tools, name, **args):
    return json.loads(tools.handlers()[name](args))


class FakeGoogleTasks:
    def __init__(self, http):
        self.items = {"g1": {"id": "g1", "title": "From Google", "status": "needsAction", "due": "2026-12-09T00:00:00.000Z"},
                      "g2": {"id": "g2", "title": "Old done one", "status": "completed"}}
        self.n = 0
        http.on("GET", r"/tasks/v1/users/@me/lists", {"items": [{"id": "L1", "title": "My Tasks"}]})
        http.on("GET", r"/tasks/v1/lists/L1/tasks\?", lambda c, m: {"items": list(self.items.values())})
        http.on("POST", r"/tasks/v1/lists/L1/tasks$", self.create)
        http.on("PATCH", r"/tasks/v1/lists/L1/tasks/([^/?]+)$", self.patch)

    def create(self, call, m):
        self.n += 1
        rid = f"new{self.n}"
        self.items[rid] = {"id": rid, **call.json()}
        return self.items[rid]

    def patch(self, call, m):
        self.items[m.group(1)].update(call.json())
        return self.items[m.group(1)]


def test_google_tasks_two_way(make_planner, http):
    google = FakeGoogleTasks(http)
    planner = make_planner("google-tasks", settings={"task_sync": "google", "task_reminders": False})
    tools = mod("tools").Tools(planner)
    local = planner.tasks().add("Made in Vixi", due="2026-12-08")  # before sync: never synced
    result = _call(tools, "task_sync")
    assert result["added_here"] == 1 and result["added_there"] == 1 and not result["errors"]
    titles = {t["title"]: t for t in _call(tools, "task_list", view="all")["tasks"]}
    assert set(titles) == {"Made in Vixi", "From Google"}  # the completed remote task is not imported
    assert titles["From Google"]["due"] == "2026-12-09" and titles["From Google"]["synced_with"] == "Google Tasks"
    pushed = google.items["new1"]
    assert pushed["title"] == "Made in Vixi" and pushed["due"] == "2026-12-08T00:00:00.000Z" and pushed["status"] == "needsAction"

    # done here → pushed; renamed there → pulled
    later = mod("tools").Tools(make_planner("google-tasks", settings={"task_sync": "google", "task_reminders": False},
                                            now=NOW + timedelta(minutes=5)))
    _call(later, "task_complete", task_id=local["id"])  # also syncs right away (sync is on)
    assert google.items["new1"]["status"] == "completed"
    google.items["g1"]["title"] = "From Google (renamed)"
    again = _call(later, "task_sync")
    assert again["pulled"] == 1
    assert any(t["title"] == "From Google (renamed)" for t in _call(later, "task_list", view="all")["tasks"])

    # deleted there → removed here
    google.items.pop("g1")
    _call(later, "task_sync")
    assert not any(t["title"].startswith("From Google") for t in _call(later, "task_list", view="all")["tasks"])


def test_todoist_closed_there_is_done_here(make_planner, http):
    items = {"1": {"id": "1", "content": "Todoist task", "description": "", "priority": 4,
                   "due": {"date": "2026-12-07", "datetime": None}, "checked": False}}
    http.on("GET", r"api\.todoist\.com/api/v1/tasks\?", lambda c, m: {"results": list(items.values()), "next_cursor": None})
    http.on("POST", r"api\.todoist\.com/api/v1/tasks$", lambda c, m: {"id": "99", **c.json()})
    http.on("POST", r"api\.todoist\.com/api/v1/tasks/(\w+)(/close|/reopen)?$", lambda c, m: (204, b""))
    planner = make_planner("todoist", settings={"task_sync": "todoist", "task_reminders": False})
    tools = mod("tools").Tools(planner)
    _call(tools, "task_sync")
    task = _call(tools, "task_list", view="today")["tasks"][0]
    assert task["title"] == "Todoist task" and task["priority"] == 3
    assert http.find("GET", "todoist")[0].headers["Authorization"] == "Bearer tok-todoist"
    items.clear()
    _call(tools, "task_sync")
    assert _call(tools, "task_list", view="done")["tasks"][0]["title"] == "Todoist task"


def test_microsoft_todo_pull(make_planner, http):
    http.on("GET", r"/me/todo/lists$", {"value": [{"id": "X", "wellknownListName": "none"},
                                                  {"id": "DEF", "wellknownListName": "defaultList"}]})
    http.on("GET", r"/me/todo/lists/DEF/tasks", {"value": [
        {"id": "m1", "title": "Renew passport", "status": "notStarted", "importance": "high",
         "dueDateTime": {"dateTime": "2026-12-20T00:00:00.0000000", "timeZone": "UTC"}, "body": {"content": ""}}]})
    created = []
    http.on("POST", r"/me/todo/lists/DEF/tasks$", lambda c, m: created.append(c.json()) or {"id": "m2"})
    planner = make_planner("microsoft-todo", settings={"task_sync": "microsoft", "task_reminders": False})
    planner.tasks().add("Local one", due="2026-12-10T09:30")
    _call(mod("tools").Tools(planner), "task_sync")
    upcoming = {t["title"]: t for t in _call(mod("tools").Tools(planner), "task_list", view="upcoming")["tasks"]}
    assert upcoming["Renew passport"]["due"] == "2026-12-20" and upcoming["Renew passport"]["priority"] == 3
    assert created[0]["title"] == "Local one" and created[0]["dueDateTime"]["dateTime"] == "2026-12-10T00:00:00"
    assert re.match(r"Europe/Berlin", created[0]["dueDateTime"]["timeZone"])


def test_sync_off_is_explained(make_planner):
    tools = mod("tools").Tools(make_planner())
    assert "sync is off" in _call(tools, "task_sync")["error"]


def test_sync_service_not_connected(make_planner):
    tools = mod("tools").Tools(make_planner(settings={"task_sync": "google"}))
    assert "Google Tasks is not connected" in _call(tools, "task_sync")["error"]
