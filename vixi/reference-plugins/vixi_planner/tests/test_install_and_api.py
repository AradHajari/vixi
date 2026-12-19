"""The plugin through upstream's real loaders: plugin discovery (tools, hook, routine template) and
the dashboard route mount the Calendar and Tasks pages call."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from conftest import PLUGIN_DIR, REPO_ROOT, StaticSource
from test_calendar_google import FakeGoogle

PROBE = """
import json
from hermes_cli.plugins import discover_plugins, get_plugin_manager
discover_plugins()
from tools.registry import registry
from cron.blueprint_plugins import plugin_blueprints
from hermes_cli.web_server_dashboard import _discover_dashboard_plugins
from hermes_cli.plugins_cmd import _discover_all_plugins, _get_disabled_set, _get_enabled_set, _plugin_status
names = ["calendar_list_events", "calendar_create_event", "task_add", "task_snooze", "vixi_morning_brief"]
loaded = get_plugin_manager()._plugins.get("vixi-planner")
row = next(r for r in _discover_all_plugins() if r[0] == "vixi-planner")
print(json.dumps({
    "tools": {n: registry.get_entry(n) is not None for n in names},
    "blueprints": [b.key for b in plugin_blueprints()],
    "source": loaded.manifest.source if loaded else None,
    "path": loaded.manifest.path if loaded else None,
    "dashboard": [p.get("name") for p in _discover_dashboard_plugins() if p.get("name") == "vixi-planner"],
    "status": _plugin_status(row[0], _get_enabled_set(), _get_disabled_set(), row[5], source=row[3], dir_path=row[4]),
}))
"""


def _home(home: Path, config: str = "") -> Path:
    home.mkdir(parents=True, exist_ok=True)
    if config:
        (home / "config.yaml").write_text(config, encoding="utf-8")
    return home


def _probe(home: Path) -> dict:
    env = {k: v for k, v in os.environ.items() if not k.startswith("VIXI_")}
    env.update({"HERMES_HOME": str(home), "PYTHONPATH": str(REPO_ROOT)})
    out = subprocess.run([sys.executable, "-c", PROBE], cwd=REPO_ROOT, env=env, capture_output=True, text=True,
                         timeout=240, check=False)
    assert out.returncode == 0, out.stderr[-3000:]
    return json.loads(out.stdout.strip().splitlines()[-1])


def test_ships_bundled_and_off_until_enabled(tmp_path):
    """Nothing installed or enabled: the plugin ships from vixi/plugins/bundled, stays off by
    default (`not enabled`), and turns on cleanly when added to `plugins.enabled`."""
    fresh = _probe(_home(tmp_path / "fresh"))
    assert not any(fresh["tools"].values()), fresh
    assert "vixi-planner:morning-brief" not in fresh["blueprints"]
    assert fresh["source"] == "bundled" and Path(fresh["path"]).resolve() == PLUGIN_DIR.resolve()
    assert fresh["dashboard"] == ["vixi-planner"] and fresh["status"] == "not enabled"
    assert not (tmp_path / "fresh" / "plugins" / "vixi-planner").exists()  # not copied into the home

    enabled = _probe(_home(tmp_path / "enabled", "plugins:\n  enabled:\n    - vixi-planner\n"))
    assert all(enabled["tools"].values()), enabled
    assert "vixi-planner:morning-brief" in enabled["blueprints"]
    assert enabled["status"] == "enabled"


def test_disable_turns_it_off(tmp_path):
    result = _probe(_home(tmp_path / "off", "plugins:\n  disabled:\n    - vixi-planner\n"))
    assert not any(result["tools"].values()) and "vixi-planner:morning-brief" not in result["blueprints"]
    assert result["status"] == "disabled"


@pytest.fixture
def api(make_planner, http):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    import importlib.util

    spec = importlib.util.spec_from_file_location("vixi_planner_test_api", PLUGIN_DIR / "dashboard" / "plugin_api.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    FakeGoogle(http)
    planner_pkg = module._planner_mod
    connectors_pkg = module._connectors_mod
    tools_pkg = module._tools_mod
    template = make_planner()
    planner = planner_pkg.Planner(connectors=connectors_pkg.Connectors([StaticSource("google-calendar")], http),
                                  db_path=Path(str(template._db_path)).with_name("api.db"), tz=template.tz,
                                  settings=template.setting, clock=template.clock)
    module.set_tools_for_tests(tools_pkg.Tools(planner))
    app = FastAPI()
    app.include_router(module.router, prefix="/api/plugins/vixi-planner")
    yield TestClient(app)
    module.set_tools_for_tests(None)
    planner_pkg.close_all()


def test_pages_api_round_trip(api):
    base = "/api/plugins/vixi-planner"
    status = api.get(f"{base}/status").json()
    assert status["calendar"]["connected"][0]["service"] == "google-calendar"
    assert status["tasks"]["counts"]["today"] == 0
    events = api.get(f"{base}/calendar/events", params={"start": "2026-12-07", "end": "2026-12-07"}).json()["events"]
    assert [e["title"] for e in events][:2] == ["Standup", "Lunch with Sam"]
    made = api.post(f"{base}/calendar/events", json={"title": "Review", "start": "2026-12-08T10:00",
                                                     "duration_minutes": 30}).json()
    moved = api.post(f"{base}/calendar/events/{made['created']['id']}/move", json={"start": "2026-12-08T11:00"}).json()
    assert moved["moved"]["start"] == "2026-12-08T11:00:00+01:00"
    assert api.post(f"{base}/calendar/undo", json={}).json()["summary"].startswith("Moved")
    assert [c["kind"] for c in api.get(f"{base}/calendar/changes").json()["changes"]] == ["undo", "move", "create"]

    task = api.post(f"{base}/tasks", json={"title": "Water plants", "due": "2026-12-07"}).json()["added"]
    assert api.get(f"{base}/tasks", params={"view": "today"}).json()["tasks"][0]["id"] == task["id"]
    assert api.patch(f"{base}/tasks/{task['id']}", json={"title": "Water the plants"}).json()["task"]["title"] == "Water the plants"
    assert api.post(f"{base}/tasks/{task['id']}/snooze", json={"until": "1d"}).json()["snoozed"]["id"] == task["id"]
    assert api.post(f"{base}/tasks/{task['id']}/complete", json={"done": True}).json()["task"]["status"] == "done"
    assert api.delete(f"{base}/tasks/{task['id']}").json() == {"deleted": task["id"]}
    bad = api.post(f"{base}/tasks", json={"title": ""})
    assert bad.status_code == 400 and "title" in bad.json()["detail"]
    off = api.post(f"{base}/tasks/sync")
    assert off.status_code == 400 and "sync is off" in off.json()["detail"]


def test_dashboard_api_reuses_loaded_plugin_package(plugin):
    import importlib.util

    spec = importlib.util.spec_from_file_location("vixi_planner_reuse_api", PLUGIN_DIR / "dashboard" / "plugin_api.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module._pkg is plugin
    assert "vixi_planner_dashboard_pkg" not in sys.modules
