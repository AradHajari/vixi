"""tz_config.py (UX-CONN-13): writes ``timezone:`` to config.yaml and re-anchors recurring cron jobs.

Runs in Hermes' venv in the image; here ``hermes_yaml`` and ``cron.jobs`` are stand-ins (JSON is valid YAML)."""
import importlib.util
import json
import os
import sys
import types
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[3] / "images" / "hermes-user" / "rootfs" / "opt" / "hermes-cloud" / "tz_config.py"


class _JsonYaml:
    def load(self, text):
        return json.loads(text)

    def dump(self, cfg, out):
        out.write(json.dumps(cfg, indent=2) + "\n")


@pytest.fixture
def tz(monkeypatch):
    monkeypatch.setitem(sys.modules, "hermes_yaml", types.SimpleNamespace(roundtrip_yaml=_JsonYaml))
    spec = importlib.util.spec_from_file_location("tz_config", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # type: ignore[union-attr]
    return mod


@pytest.fixture
def jobs(monkeypatch):
    """A fake cron.jobs store: list_jobs + update_job that records what was re-anchored."""
    store = [
        {"id": "weekly", "schedule": {"kind": "cron", "expr": "0 9 * * 1"}},
        {"id": "paused", "state": "paused", "schedule": {"kind": "cron", "expr": "0 8 * * *"}},
        {"id": "once", "schedule": {"kind": "once", "run_at": "2026-11-03T09:00:00+00:00"}},
        {"id": "every", "schedule": {"kind": "interval", "minutes": 120}},
        {"id": "broken", "schedule": {"kind": "cron", "expr": "bad"}},
        {"id": "daily", "schedule": {"kind": "cron", "expr": "0 7 * * *"}},
    ]
    updated: list = []

    def update_job(job_id, updates):
        if job_id == "broken":
            raise ValueError("bad cron expression")
        updated.append((job_id, updates))

    cron = types.ModuleType("cron")
    cron_jobs = types.SimpleNamespace(list_jobs=lambda include_disabled=False: [dict(j) for j in store], update_job=update_job)
    monkeypatch.setitem(sys.modules, "cron", cron)
    monkeypatch.setitem(sys.modules, "cron.jobs", cron_jobs)
    return updated


def test_write_config_sets_zone_once_and_keeps_mode(tz, tmp_path):
    cfg = tmp_path / "config.yaml"
    cfg.write_text(json.dumps({"model": {"default": "x"}}))
    os.chmod(cfg, 0o600)
    assert tz.write_config(cfg, "America/Toronto") is True
    data = json.loads(cfg.read_text())
    assert data == {"model": {"default": "x"}, "timezone": "America/Toronto"}   # other keys kept
    assert cfg.stat().st_mode & 0o777 == 0o600
    assert not list(tmp_path.glob("*.tmp"))                                       # atomic replace, no leftovers
    assert tz.write_config(cfg, "America/Toronto") is False                       # already set: untouched
    assert tz.write_config(cfg, "Europe/Paris") is True
    assert json.loads(cfg.read_text())["timezone"] == "Europe/Paris"


def test_write_config_creates_a_missing_file(tz, tmp_path):
    cfg = tmp_path / "config.yaml"
    assert tz.write_config(cfg, "UTC") is True
    assert json.loads(cfg.read_text()) == {"timezone": "UTC"}


def test_reanchor_only_active_cron_expression_jobs(tz, jobs, capsys):
    assert tz.reanchor_jobs() == 2
    assert [j for j, _ in jobs] == ["weekly", "daily"]          # not paused, one-shot, interval; broken one skipped
    assert jobs[0][1] == {"schedule": {"kind": "cron", "expr": "0 9 * * 1"}}
    assert "could not re-anchor broken" in capsys.readouterr().err


def test_main_rejects_unknown_zones_and_is_idempotent(tz, jobs, tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_TIMEZONE", "UTC")
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))             # main() sets it; restored after the test
    assert tz.main(["--timezone", "Mars/Base", "--home", str(tmp_path)]) == 2
    assert tz.main(["--timezone", "../etc/passwd", "--home", str(tmp_path)]) == 2
    assert not (tmp_path / "config.yaml").exists()
    assert tz.main(["--timezone", "America/Toronto", "--home", str(tmp_path)]) == 0
    assert "HERMES_TIMEZONE" not in os.environ                    # the config file speaks for the user now
    assert len(jobs) == 2
    assert tz.main(["--timezone", "America/Toronto", "--home", str(tmp_path)]) == 0
    assert len(jobs) == 2                                         # unchanged zone: no re-anchor


@pytest.mark.parametrize("zone", ["EST5EDT", "PST8PDT", "Etc/GMT+5", "UTC"])
def test_main_accepts_iana_zones_with_digits(tz, jobs, tmp_path, monkeypatch, zone):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    assert tz.main(["--timezone", zone, "--home", str(tmp_path)]) == 0
    assert json.loads((tmp_path / "config.yaml").read_text())["timezone"] == zone
