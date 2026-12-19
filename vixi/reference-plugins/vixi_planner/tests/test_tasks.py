"""Task list: add / list / complete / snooze, the reminder routine and its script."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from conftest import NOW, PLUGIN_DIR, mod


def _call(tools, name, **args):
    return json.loads(tools.handlers()[name](args))


@pytest.fixture
def tools(make_planner):
    return mod("tools").Tools(make_planner(settings={"task_reminders": False}))


def test_add_list_views(tools):
    _call(tools, "task_add", title="Pay rent", due="2026-12-01", priority=3)          # overdue
    _call(tools, "task_add", title="Call the bank", due="2026-12-07T15:00")           # today, with a time
    _call(tools, "task_add", title="Buy  milk ", due="2026-12-07")                      # today
    _call(tools, "task_add", title="Book flights", due="2026-12-12")                  # upcoming
    _call(tools, "task_add", title="Read a book")                                      # no date
    today = _call(tools, "task_list", view="today")
    assert [t["title"] for t in today["tasks"]] == ["Pay rent", "Buy milk", "Call the bank"]
    assert today["tasks"][0]["overdue"] and not today["tasks"][1]["overdue"]
    assert today["tasks"][2]["due"] == "2026-12-07T15:00+01:00"
    assert [t["title"] for t in _call(tools, "task_list", view="upcoming")["tasks"]] == ["Book flights"]
    assert [t["title"] for t in _call(tools, "task_list", view="overdue")["tasks"]] == ["Pay rent"]
    assert len(_call(tools, "task_list", view="all")["tasks"]) == 5
    assert today["counts"] == {"today": 3, "overdue": 1, "upcoming": 1, "all": 5}


def test_complete_and_reopen(tools):
    task = _call(tools, "task_add", title="Water plants", due="2026-12-07")["added"]
    done = _call(tools, "task_complete", task_id=task["id"])["task"]
    assert done["status"] == "done" and done["completed_at"]
    assert _call(tools, "task_list", view="today")["tasks"] == []
    assert [t["id"] for t in _call(tools, "task_list", view="done")["tasks"]] == [task["id"]]
    assert _call(tools, "task_complete", task_id=task["id"], done=False)["task"]["status"] == "open"


def test_snooze_hides_until_and_reminds_again(tools, make_planner):
    task = _call(tools, "task_add", title="Expense report", due="2026-12-06")["added"]
    snoozed = _call(tools, "task_snooze", task_id=task["id"], until="2h")["snoozed"]
    assert snoozed["snoozed_until"] == "2026-12-07T10:00+01:00"
    assert _call(tools, "task_list", view="today")["tasks"] == []
    later = mod("tools").Tools(make_planner(settings={"task_reminders": False}, now=NOW + timedelta(hours=3)))
    assert [t["title"] for t in _call(later, "task_list", view="today")["tasks"]] == ["Expense report"]
    reminders = later.p.tasks().due_reminders()
    assert [r["id"] for r in reminders] == [task["id"]]
    moved = _call(tools, "task_snooze", task_id=task["id"], until="2026-12-09", move_due=True)["snoozed"]
    assert moved["due"] == "2026-12-09" and moved["snoozed_until"] == "2026-12-09T09:00+01:00"


def test_bad_input_is_an_error_not_an_exception(tools):
    assert "title" in _call(tools, "task_add", title="  ")["error"]
    assert "not an ISO" in _call(tools, "task_add", title="x", due="next tuesday")["error"]
    assert "no task" in _call(tools, "task_complete", task_id="t_missing")["error"]
    assert "view must be" in _call(tools, "task_list", view="someday")["error"]


def test_reminder_routine_through_the_public_cron_api(make_planner):
    """The real cron store of the isolated home: created once, no model by default; the push setting
    makes it an agent run gated by the script; turning reminders off pauses it, on again resumes it,
    and a pause the user made stays."""
    from cron.plugin_api import find_named_job, pause_named_job

    tools = mod("tools").Tools(make_planner(settings={"reminder_deliver": "telegram"}))
    out = _call(tools, "task_add", title="Dentist", due="2026-12-08T10:00")
    assert "Reminders are on" in out["reminders"]
    _call(tools, "task_add", title="Gym", due="2026-12-08")
    _call(tools, "task_add", title="No due date")
    job = find_named_job("Vixi task reminders")
    assert job["no_agent"] is True and job["script"] == "vixi_task_reminders.py" and job["deliver"] == "telegram"
    installed = Path(os.environ["HERMES_HOME"]) / "scripts" / "vixi_task_reminders.py"
    assert installed.read_bytes() == (PLUGIN_DIR / "scripts" / "task_reminders.py").read_bytes()

    push = mod("tools").Tools(make_planner(settings={"reminder_deliver": "telegram", "reminder_push": True}))
    _call(push, "task_add", title="Call mum", due="2026-12-08")
    job = find_named_job("Vixi task reminders")
    assert not job.get("no_agent") and "vixi_notify" in job["prompt"] and job["enabled_toolsets"] == ["vixi"]
    assert job["script"] == "vixi_task_reminders.py"

    off = mod("tools").Tools(make_planner(settings={"task_reminders": False}))
    _call(off, "task_add", title="Quiet")
    job = find_named_job("Vixi task reminders")
    assert job["enabled"] is False and job["paused_reason"] == mod("tasks.reminders").OFF_REASON
    _call(push, "task_add", title="Back on", due="2026-12-09")
    assert find_named_job("Vixi task reminders")["enabled"] is True

    pause_named_job("Vixi task reminders", reason="mine")
    _call(push, "task_add", title="Still paused", due="2026-12-09")
    assert find_named_job("Vixi task reminders")["enabled"] is False


def test_reminder_script_prints_due_tasks_once(make_planner, tmp_path):
    """The routine's script, run the way the scheduler runs it (its own process, cwd = the home)."""
    home = tmp_path / "rhome"
    db_path = home / "plugin-data" / "vixi-planner" / "data.db"
    planner = mod("planner").Planner(db_path=db_path, tz=make_planner().tz, settings=lambda k, d=None: d,
                                     clock=lambda: datetime.now(UTC) - timedelta(days=1))
    store = planner.tasks()
    past = (datetime.now(UTC) - timedelta(hours=1)).astimezone(planner.tz).isoformat(timespec="minutes")
    future = (datetime.now(UTC) + timedelta(days=2)).astimezone(planner.tz).isoformat(timespec="minutes")
    store.add("Send invoice", due=past)
    store.add("Not yet", due=future)
    (home / "scripts").mkdir(parents=True)
    script = home / "scripts" / "vixi_task_reminders.py"
    shutil.copy(PLUGIN_DIR / "scripts" / "task_reminders.py", script)
    env = {k: v for k, v in os.environ.items() if k != "HERMES_HOME"}
    first = subprocess.run([sys.executable, str(script)], cwd=home, env=env, capture_output=True, text=True, timeout=60, check=False)
    assert first.returncode == 0, first.stderr
    assert first.stdout.startswith("Task reminder\n• Send invoice (due ")
    assert "Not yet" not in first.stdout
    second = subprocess.run([sys.executable, str(script)], cwd=home, env=env, capture_output=True, text=True, timeout=60, check=False)
    assert second.returncode == 0 and second.stdout.strip() == '{"wakeAgent": false}'  # silent: already reminded
