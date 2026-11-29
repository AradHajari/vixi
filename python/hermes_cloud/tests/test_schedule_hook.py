"""cronjob_manage hooks: Vixi delivery, tool-less plain reminders, no upstream delivery jargon (UX-CONN-11/12)."""
from __future__ import annotations

import json

import pytest

from hermes_cloud.hermes_plugin import schedule

NOTICE = ("This is a local-only cron job: its output is saved (view it with cronjob(action='list')) but will NOT be "
          "delivered back into this session — CLI/TUI and stateless HTTP API sessions have no live-delivery channel. "
          "To be notified when it runs, recreate or update the job with deliver set to a gateway-connected platform, "
          "e.g. deliver='telegram' or deliver='all'.")


@pytest.fixture(autouse=True)
def _app_session(monkeypatch):
    """Default: the Vixi app's own session (no gateway importable in tests -> the env fallback)."""
    monkeypatch.delenv("HERMES_SESSION_PLATFORM", raising=False)


def _pre(**args):
    return schedule.pre_tool_call(tool_name="cronjob_manage", args=args)


def test_deliver_missing_or_origin_becomes_local():
    assert _pre(action="create", schedule="0 9 * * 1", prompt="Summarise AI news")["args"] == {"deliver": "local"}
    assert _pre(action="create", schedule="1m", prompt="x", deliver="origin")["args"]["deliver"] == "local"
    assert _pre(action="create", schedule="1m", prompt="x", deliver="")["args"]["deliver"] == "local"


def test_explicit_platform_and_update_without_deliver_are_untouched():
    assert _pre(action="create", schedule="1m", prompt="x", deliver="telegram") is None
    assert _pre(action="update", job_id="j1", schedule="0 8 * * *") is None        # unchanged delivery stays
    assert _pre(action="update", job_id="j1", deliver="origin")["args"] == {"deliver": "local"}
    assert _pre(action="list") is None and _pre(action="remove", job_id="j1") is None
    assert schedule.pre_tool_call(tool_name="terminal", args={"action": "create"}) is None


@pytest.mark.parametrize("platform", ["api_server", "API_Server", ""])
def test_app_sessions_get_vixi_delivery(monkeypatch, platform):
    monkeypatch.setenv("HERMES_SESSION_PLATFORM", platform)
    assert _pre(action="create", schedule="1m", prompt="x")["args"] == {"deliver": "local"}


@pytest.mark.parametrize("platform", ["telegram", "whatsapp"])
def test_messaging_bot_sessions_keep_origin_delivery(monkeypatch, platform):
    """'remind me in 10 min' from the owner's Telegram/WhatsApp bot must come back into that chat."""
    monkeypatch.setenv("HERMES_SESSION_PLATFORM", platform)
    assert _pre(action="create", schedule="10m", prompt="Summarise AI news") is None
    assert _pre(action="create", schedule="10m", prompt="x", deliver="origin") is None
    assert _pre(action="update", job_id="j1", deliver="origin") is None
    # Still tool-less when it is a plain reminder; delivery stays the bot chat.
    assert _pre(action="create", schedule="10m", prompt="Remind the user: drink water")["args"] == {"enabled_toolsets": []}


def test_plain_reminder_runs_without_tools():
    out = _pre(action="create", schedule="1m", prompt="Remind the user: drink water")["args"]
    assert out == {"deliver": "local", "enabled_toolsets": []}
    assert _pre(action="create", schedule="1m", prompt="remind the user: stand up", deliver="local")["args"] == {"enabled_toolsets": []}


def test_reminder_with_skills_or_long_prompt_keeps_tools():
    assert "enabled_toolsets" not in _pre(action="create", schedule="1m", prompt="Remind the user: x", skills=["email"])["args"]
    assert "enabled_toolsets" not in _pre(action="create", schedule="1m", prompt="Remind the user: " + "x" * 200)["args"]
    assert _pre(action="create", schedule="1m", prompt="Remind the user: x", deliver="local", enabled_toolsets=["web"]) is None


def test_transform_strips_notice_and_adds_vixi_delivery():
    raw = json.dumps({"success": True, "job_id": "ab", "message": "Cron job 'water' created. " + NOTICE,
                      "guidance": ["deliver='all' resolves at fire time and never includes bot-chat targets."],
                      "deliver": "local", "next_run_at": "2026-10-29T15:32:13-04:00"})
    out = json.loads(schedule.transform_tool_result(tool_name="cronjob_manage", args={"action": "create"}, result=raw))
    assert out["message"] == "Cron job 'water' created."
    assert "guidance" not in out
    assert out["vixi_delivery"].startswith("When this runs, Vixi AI")
    assert out["next_run_at"] == "2026-10-29T15:32:13-04:00"


def test_transform_update_reads_deliver_from_job():
    raw = json.dumps({"success": True, "job": {"id": "ab", "deliver": "local"}})
    out = json.loads(schedule.transform_tool_result(tool_name="cronjob_manage", args={"action": "update"}, result=raw))
    assert out["vixi_delivery"].startswith("When this runs, Vixi AI")


def test_transform_leaves_messaging_deliveries_alone():
    """A job the user sent to Telegram/WhatsApp (or a bot chat's origin) must not be described as an in-app chat."""
    for deliver in ("telegram", "whatsapp:123", "origin", "all"):
        raw = json.dumps({"success": True, "job_id": "ab", "deliver": deliver, "message": "Cron job 'x' created."})
        assert schedule.transform_tool_result(tool_name="cronjob_manage", args={"action": "create"}, result=raw) is None
    upd = json.dumps({"success": True, "job": {"id": "ab", "deliver": "telegram"}})
    assert schedule.transform_tool_result(tool_name="cronjob_manage", args={"action": "update"}, result=upd) is None


def test_transform_leaves_other_results_alone():
    assert schedule.transform_tool_result(tool_name="cronjob_manage", args={"action": "create"}, result="not json") is None
    assert schedule.transform_tool_result(tool_name="terminal", args={}, result='{"success": true}') is None
    assert schedule.transform_tool_result(tool_name="cronjob_manage", args={"action": "list"},
                                          result='{"success": true, "jobs": []}') is None


@pytest.fixture
def stored_job(monkeypatch):
    """Fake upstream: cron.jobs.resolve_job_ref + the cron platform's default toolsets."""
    import sys
    import types

    jobs: dict = {}

    def resolve(ref):
        return jobs.get(ref)

    monkeypatch.setitem(sys.modules, "cron", types.ModuleType("cron"))
    monkeypatch.setitem(sys.modules, "cron.jobs", types.SimpleNamespace(resolve_job_ref=resolve))
    monkeypatch.setitem(sys.modules, "hermes_cli", types.ModuleType("hermes_cli"))
    monkeypatch.setitem(sys.modules, "hermes_cli.config", types.SimpleNamespace(load_config=lambda: {"cfg": 1}))
    monkeypatch.setitem(sys.modules, "hermes_cli.tools_config",
                        types.SimpleNamespace(_get_platform_tools=lambda cfg, platform: {"web", "terminal"} if platform == "cron" else set()))
    return jobs


def test_update_that_needs_tools_restores_a_stored_zero_tool_reminder(stored_job):
    stored_job["water"] = {"id": "water", "enabled_toolsets": []}
    out = _pre(action="update", job_id="water", prompt="Remind the user to drink water and tell them today's weather")
    assert out["args"]["enabled_toolsets"] == ["terminal", "web"]
    assert _pre(action="update", job_id="water", skills=["weather"])["args"] == {"enabled_toolsets": ["terminal", "web"]}


def test_update_leaves_other_jobs_and_plain_edits_alone(stored_job):
    stored_job["water"] = {"id": "water", "enabled_toolsets": []}
    stored_job["agent"] = {"id": "agent", "enabled_toolsets": None}
    stored_job["web"] = {"id": "web", "enabled_toolsets": ["web"]}
    # still a plain reminder: stays tool-less (and is re-marked, as on create)
    assert _pre(action="update", job_id="water", prompt="Remind the user: drink more water")["args"] == {"enabled_toolsets": []}
    assert _pre(action="update", job_id="water", schedule="every 2h") is None            # not about what it does
    assert _pre(action="update", job_id="agent", prompt="Check the weather and report") is None   # already has tools
    assert _pre(action="update", job_id="web", prompt="Check the weather and report") is None
    assert _pre(action="update", job_id="water", prompt="Check the weather", enabled_toolsets=["web"]) is None  # model chose
    assert _pre(action="update", job_id="missing", prompt="Check the weather") is None
    assert _pre(action="update", prompt="Check the weather") is None                      # no job to look up


def test_update_without_upstream_importable_is_left_alone():
    assert _pre(action="update", job_id="water", prompt="Check the weather and report") is None
