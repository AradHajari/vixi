"""Vixi additions to ``cron.plugin_api`` (vixi/UPSTREAM-EDITS.md): a script-only named job, and
find / update / pause / resume by the name a plugin gave it, against a real cron store."""

from __future__ import annotations

import pytest

from cron import jobs
from cron.plugin_api import (
    AmbiguousJobReference,
    ensure_named_job,
    find_named_job,
    pause_named_job,
    resume_named_job,
    update_named_job,
)
from hermes_constants import get_hermes_home

NAME = "Vixi test routine"


@pytest.fixture()
def registered(monkeypatch, make_cron_provider):
    seen: list[str] = []
    provider = make_cron_provider(register_job=lambda job: seen.append(job["id"]))
    monkeypatch.setattr("cron.scheduler_provider.resolve_cron_scheduler", lambda: provider)
    return seen


@pytest.fixture()
def script():
    scripts = get_hermes_home() / "scripts"
    scripts.mkdir(parents=True, exist_ok=True)
    (scripts / "probe.py").write_text("print('hi')\n")
    return "probe.py"


def test_script_only_job(registered, script):
    job = ensure_named_job(NAME, prompt="", schedule="every 5m", script=script, no_agent=True)
    stored = jobs.get_job(job["id"])
    assert stored["no_agent"] is True and stored["script"] == script
    assert registered == [job["id"]]
    assert find_named_job(NAME)["id"] == job["id"]
    assert find_named_job("nobody") is None


def test_update_switches_mode_and_registers(registered, script):
    job = ensure_named_job(NAME, prompt="", schedule="every 5m", script=script, no_agent=True)
    registered.clear()
    updated = update_named_job(NAME, {"no_agent": False, "prompt": "Push it", "enabled_toolsets": ["vixi"],
                                      "deliver": "local"})
    stored = jobs.get_job(job["id"])
    assert updated["id"] == job["id"]
    assert stored["no_agent"] is False and stored["prompt"] == "Push it" and stored["enabled_toolsets"] == ["vixi"]
    assert stored["deliver"] == "local"
    assert registered == [job["id"]]
    assert update_named_job("nobody", {"prompt": "x"}) is None


def test_update_refuses_other_fields(registered, script):
    ensure_named_job(NAME, prompt="", schedule="every 5m", script=script, no_agent=True)
    with pytest.raises(ValueError):
        update_named_job(NAME, {"enabled": False})


def test_pause_and_resume(registered, script):
    job = ensure_named_job(NAME, prompt="", schedule="every 5m", script=script, no_agent=True)
    paused = pause_named_job(NAME, reason="turned off in settings")
    assert paused["enabled"] is False and paused["paused_reason"] == "turned off in settings"
    registered.clear()
    resumed = resume_named_job(NAME)
    assert resumed["enabled"] is True and registered == [job["id"]]
    assert pause_named_job("nobody") is None and resume_named_job("nobody") is None


def test_two_jobs_with_the_name_are_ambiguous(registered, script):
    for _ in range(2):
        jobs.create_job(prompt="x", schedule="every 1h", name=NAME)
    with pytest.raises(AmbiguousJobReference):
        find_named_job(NAME)
    with pytest.raises(AmbiguousJobReference):
        pause_named_job(NAME)


def test_missing_home(tmp_path):
    assert find_named_job(NAME, home=tmp_path / "missing") is None
    with pytest.raises(FileNotFoundError):
        pause_named_job(NAME, home=tmp_path / "missing")
