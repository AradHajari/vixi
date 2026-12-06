"""The Morning brief routine template, and a dry run of the brief over mocked services."""

from __future__ import annotations

import json

import pytest

from conftest import mod
from test_calendar_google import FakeGoogle


def _call(tools, name, **args):
    return json.loads(tools.handlers()[name](args))


@pytest.fixture
def brief_mod(plugin):
    return mod("brief")


def test_blueprint_is_a_valid_routine_template(brief_mod):
    """Built and filled by upstream's own blueprint code, exactly as /blueprint and the gallery do."""
    from cron.blueprint_catalog import blueprint_form_schema, fill_blueprint
    from cron.blueprint_plugins import build_plugin_blueprint
    from cron.jobs import parse_schedule

    bp = brief_mod.BLUEPRINT
    blueprint = build_plugin_blueprint("vixi-planner", bp["key"], **{k: v for k, v in bp.items() if k != "key"})
    assert blueprint.key == "vixi-planner:morning-brief"
    spec = fill_blueprint(blueprint, {})
    assert spec["schedule"] == "30 7 * * 1-5" and spec["deliver"] == "local" and spec["name"] == "Vixi morning brief"
    assert "vixi_morning_brief" in spec["prompt"] and "Phone push: off" in spec["prompt"]
    parse_schedule(spec["schedule"])
    custom = fill_blueprint(blueprint, {"time": "06:45", "recurrence": "everyday", "deliver": "telegram", "push": "on"})
    assert custom["schedule"] == "45 6 * * *" and custom["deliver"] == "telegram" and "Phone push: on" in custom["prompt"]
    form = blueprint_form_schema(blueprint)
    assert [f["name"] for f in form["fields"]] == ["time", "recurrence", "deliver", "push"]


def test_register_adds_tools_hook_and_blueprint(plugin):
    class Ctx:
        def __init__(self):
            self.tools, self.hooks, self.blueprints = {}, {}, {}

        def register_tool(self, name, toolset, schema, handler, **kw):
            self.tools[name] = (toolset, schema, handler)

        def register_hook(self, name, fn):
            self.hooks[name] = fn

        def register_automation_blueprint(self, key, **fields):
            self.blueprints[key] = fields

    ctx = Ctx()
    plugin.register(ctx)
    import hermes_yaml as yaml
    from conftest import PLUGIN_DIR
    declared = yaml.safe_load((PLUGIN_DIR / "plugin.yaml").read_text())["provides_tools"]
    assert sorted(ctx.tools) == sorted(declared)
    assert ctx.tools["calendar_list_events"][0] == "vixi_calendar" and ctx.tools["task_add"][0] == "vixi_tasks"
    assert ctx.tools["vixi_morning_brief"][0] == "vixi_brief"
    assert set(ctx.hooks) == {"pre_tool_call"} and "morning-brief" in ctx.blueprints


def _weather(http):
    http.on("GET", r"geocoding-api\.open-meteo\.com/v1/search", {"results": [{"name": "Berlin", "latitude": 52.52, "longitude": 13.41}]})
    http.on("GET", r"api\.open-meteo\.com/v1/forecast", {"daily": {"weather_code": [61], "temperature_2m_max": [6.4],
                                                                   "temperature_2m_min": [1.2],
                                                                   "precipitation_probability_max": [70]}})


def _gmail(http):
    http.on("GET", r"gmail/v1/users/me/messages\?", {"messages": [{"id": "m1"}, {"id": "m2"}]})
    http.on("GET", r"gmail/v1/users/me/messages/m1\?", {"payload": {"headers": [
        {"name": "From", "value": "Ana Ruiz <ana@example.com>"}, {"name": "Subject", "value": "Contract by noon"}]}})
    http.on("GET", r"gmail/v1/users/me/messages/m2\?", {"payload": {"headers": [
        {"name": "From", "value": "bank@example.com"}, {"name": "Subject", "value": "Card payment declined"}]}})


def test_routine_dry_run_composes_the_brief(make_planner, http):
    """What the routine's agent gets from vixi_morning_brief on a Monday at 08:00 in Berlin."""
    FakeGoogle(http)
    _weather(http)
    _gmail(http)
    planner = make_planner("google-calendar", "gmail", settings={"task_reminders": False})
    tasks = planner.tasks()
    tasks.add("Pay rent", due="2026-12-01")
    tasks.add("Call the bank", due="2026-12-07T15:00")
    tasks.add("Book flights", due="2026-12-12")
    brief = _call(mod("tools").Tools(planner), "vixi_morning_brief")
    assert brief["date"] == "2026-12-07" and brief["weekday"] == "Monday"
    assert [e["title"] for e in brief["calendar"]["events"]][:2] == ["Standup", "Lunch with Sam"]
    assert "Focus (free)" not in [e["title"] for e in brief["calendar"]["events"]]
    assert [t["title"] for t in brief["tasks"]["overdue"]] == ["Pay rent"]
    assert [m["subject"] for m in brief["mail"]["messages"]] == ["Contract by noon", "Card payment declined"]
    assert brief["weather"]["place"] == "Berlin" and brief["skipped"] == []
    text = brief["text"]
    assert text.splitlines()[0] == "Good morning. Monday 07 December."
    assert "Weather in Berlin: light rain, 1–6°, 70% chance of rain." in text
    assert "• 09:30–10:00 Standup" in text and "• 12:00–13:00 Lunch with Sam @ Café" in text
    assert "• Pay rent (overdue since 2026-12-01)" in text and "• Call the bank at 15:00" in text
    assert "Book flights" not in text
    assert "• Ana Ruiz: Contract by noon" in text
    q = http.find("GET", "gmail/v1/users/me/messages?")[0].url
    assert "is%3Aunread" in q and "is%3Aimportant" in q
    # weather falls back to the time zone's city when no location is set
    assert "name=Berlin" in http.find("GET", "geocoding-api")[0].url


def test_brief_with_nothing_connected_still_has_date_and_tasks(make_planner, http):
    http.on("GET", r"geocoding-api", {"results": []})
    planner = make_planner(settings={"weather_location": "Atlantis", "task_reminders": False})
    planner.tasks().add("Stretch", due="2026-12-07")
    brief = _call(mod("tools").Tools(planner), "vixi_morning_brief")
    assert "calendar" not in brief and "mail" not in brief and "weather" not in brief
    assert brief["skipped"] == ["calendar: none connected", "mail: none connected", "weather: unavailable"]
    assert brief["text"].splitlines()[0] == "Good morning. Monday 07 December." and "• Stretch" in brief["text"]


def test_brief_survives_failing_parts(make_planner, http):
    http.on("GET", r"/users/me/calendarList", (500, {"error": {"message": "backend"}}))
    http.on("GET", r"gmail/v1/users/me/messages\?", (403, {"error": {"message": "insufficient scope"}}))
    http.on("GET", r"api\.open-meteo\.com", (503, ""))
    planner = make_planner("google-calendar", "gmail", settings={"weather_location": "52.5,13.4", "task_reminders": False})
    brief = _call(mod("tools").Tools(planner), "vixi_morning_brief")
    assert brief["calendar"]["errors"] and brief["mail"]["errors"] == ["Gmail answered 403: insufficient scope"]
    assert "Calendar: nothing scheduled today." in brief["text"]
