"""Skill locks and prompt refresh against real upstream hermes-agent v0.23.0 (set HERMES_UPSTREAM_ROOT to the pinned
checkout; run with its venv's python). Each step runs in a fresh process with its own HERMES_HOME, the way the image
runs upstream_ops.py (sidecar -> Hermes' venv) and the gateway (plugin skill_edit + upstream guards):

1. ``upstream_ops.py lock <leaf>`` records the lock through upstream's ``skill_usage.set_locked`` on a leaf of OUR tree;
2. upstream's own guards then refuse write_file/patch (``_check_sensitive_path``) and terminal writes
   (``skill_lock.command_refusal``) into that leaf, and the plugin's skill_edit refuses through upstream's lock list;
3. ``unlock`` lifts all of it;
4. ``refresh-prompts`` records an epoch with ``SessionDB.request_prompt_refresh`` and a continuing session whose stored
   prompt predates it rebuilds on its next turn (``agent.prompt_refresh.stored_prompt_refresh_epoch``).
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[4]
UPSTREAM = Path(os.environ.get("HERMES_UPSTREAM_ROOT", "/nonexistent"))
OPS = REPO / "images/hermes-user/rootfs/opt/hermes-cloud/upstream_ops.py"
PKG = REPO / "python/hermes_cloud"
pytestmark = pytest.mark.skipif(not (UPSTREAM / "tools/skill_lock.py").is_file(),
                                reason="set HERMES_UPSTREAM_ROOT to a checkout of the pinned hermes-agent")


def _leaf(d: Path, name: str, body: str) -> None:
    d.mkdir(parents=True, exist_ok=True)
    (d / "SKILL.md").write_text(f"---\nname: {name}\ndescription: \"{name}\"\nversion: 1.0.0\n---\n{body}\n", encoding="utf-8")


@pytest.fixture()
def home(tmp_path):
    h = tmp_path / "home"
    _leaf(h / "skills/personal/weekly-report", "personal-weekly-report", "Three bullets.")
    _leaf(h / "skills/personal/meal-plan", "personal-meal-plan", "A table.")
    return h


def _env(home: Path) -> dict[str, str]:
    return {**os.environ, "HERMES_HOME": str(home), "HERMES_AGENT_ROOT": str(UPSTREAM),
            "PYTHONPATH": os.pathsep.join([str(UPSTREAM), str(PKG)])}


def ops(home: Path, *args: str) -> dict:
    p = subprocess.run([sys.executable, str(OPS), *args], env=_env(home), capture_output=True, text=True, timeout=120,
                       cwd=str(home))
    assert p.returncode == 0, p.stdout + p.stderr
    return json.loads(p.stdout.strip().splitlines()[-1])


def py(home: Path, code: str) -> dict:
    p = subprocess.run([sys.executable, "-c", code], env=_env(home), capture_output=True, text=True, timeout=120,
                       cwd=str(home))
    assert p.returncode == 0, p.stdout + p.stderr
    return json.loads(p.stdout.strip().splitlines()[-1])


PROBE = """
import json, os
from pathlib import Path
from tools.file_tools_write_guards import _check_sensitive_path
from tools.skill_lock import command_refusal
from hermes_cloud.hermes_plugin import skills
home = Path(os.environ["HERMES_HOME"]); leaf = home / "skills/personal/weekly-report"
skills._LIVE = skills.Live(home / "skills")
res = json.loads(skills.handle_edit({"action": "patch", "path": "personal/weekly-report", "old_text": "Three", "new_text": "Five"}))
print(json.dumps({
    "write_file": _check_sensitive_path(str(leaf / "SKILL.md")),
    "write_sibling": _check_sensitive_path(str(home / "skills/personal/meal-plan/SKILL.md")),
    "terminal": command_refusal(f"echo x >> {leaf}/SKILL.md", str(home)),
    "terminal_sed": command_refusal("sed -i s/Three/Five/ SKILL.md", str(leaf)),
    "terminal_read": command_refusal(f"cat {leaf}/SKILL.md", str(home)),
    "via_upstream": skills._upstream_locked_dirs(home / "skills") is not None,
    "skill_edit": res,
    "body": (leaf / "SKILL.md").read_text(),
}))
"""


def test_lock_on_our_tree_is_enforced_by_upstream_and_skill_edit(home):
    assert ops(home, "lock", "weekly-report") == {"ok": True, "name": "weekly-report", "locked": True}
    record = json.loads((home / "skills/.usage.json").read_text())
    assert record["weekly-report"]["locked"] is True
    out = py(home, PROBE)
    assert out["via_upstream"] is True
    assert out["write_file"] and "weekly-report" in out["write_file"] and "locked" in out["write_file"]
    assert out["write_sibling"] is None and out["terminal_read"] is None
    assert out["terminal"] and out["terminal_sed"]
    assert out["skill_edit"]["ok"] is False and out["skill_edit"]["error"]["code"] == "locked"
    assert "Three bullets." in out["body"]
    # the lock follows upstream's name resolution: a typo forges nothing
    p = subprocess.run([sys.executable, str(OPS), "lock", "no-such-leaf"], env=_env(home), capture_output=True, text=True)
    assert p.returncode == 2 and "no-such-leaf" not in json.loads((home / "skills/.usage.json").read_text())
    assert ops(home, "unlock", "weekly-report")["locked"] is False
    out = py(home, PROBE)
    assert out["write_file"] is None and out["terminal"] is None
    assert out["skill_edit"]["ok"] is True and "Five bullets." in out["body"]
    assert ops(home, "forget", "weekly-report")["ok"]
    assert "weekly-report" not in json.loads((home / "skills/.usage.json").read_text())


REFRESH_PROBE = """
import json
from types import SimpleNamespace
from persistence_assembly import open_persistence, profile_scope
from agent.prompt_refresh import stored_prompt_refresh_epoch
db = open_persistence(profile_scope())
agent = SimpleNamespace(persistence=db, _session_db=db, session_id="s1")
row = {"model_config": None}
print(json.dumps({"epoch": db.sessions.prompt_refresh_epoch("s1"), "rebuild_at": stored_prompt_refresh_epoch(agent, row),
                  "current": stored_prompt_refresh_epoch(agent, {"model_config": json.dumps({"prompt_refresh_epoch": 99})})}))
"""


def test_refresh_prompts_reaches_continuing_sessions(home):
    assert ops(home, "refresh-prompts") == {"ok": True, "epoch": 0, "sessions": 0}   # no state.db: nothing created
    assert not (home / "state.db").exists()
    before = py(home, REFRESH_PROBE)          # opens (creates) state.db the way the gateway does
    assert before == {"epoch": 0, "rebuild_at": 0, "current": 0}
    first = ops(home, "refresh-prompts")
    assert first["ok"] and first["epoch"] == 1
    after = py(home, REFRESH_PROBE)
    assert after["epoch"] == 1 and after["rebuild_at"] == 1 and after["current"] == 0
    assert ops(home, "refresh-prompts")["epoch"] == 2
