"""Organization policy in the agent image: policy.py's managed layer, read back by upstream's config.

Runs inside the agent image (it needs upstream's code at /opt/hermes), as root:

    docker run --rm --entrypoint /opt/hermes/.venv/bin/python3 \
      -v "$PWD/vixi/cloud/images/agent:/opt/vixi-src:ro" vixi/agent:dev /opt/vixi-src/tests/test_policy.py

Plain asserts, so it also collects under pytest where upstream is importable.
"""

from __future__ import annotations

import importlib
import importlib.util
import json
import os
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
sys.path.insert(0, "/opt/hermes")


def _load(name: str):
    spec = importlib.util.spec_from_file_location(f"vixi_agent_{name}", HERE / f"{name}.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _effective(home: Path, managed_dir: Path) -> dict:
    """The config upstream builds for this home with this managed scope (fresh imports)."""
    os.environ["HERMES_HOME"] = str(home)
    os.environ["HERMES_MANAGED_DIR"] = str(managed_dir)
    for mod in [m for m in sys.modules if m.startswith(("hermes_cli", "hermes_constants"))]:
        del sys.modules[mod]
    config = importlib.import_module("hermes_cli.config")
    return config.load_config()


def _home(user_cfg: str) -> tuple[Path, Path]:
    root = Path(tempfile.mkdtemp())
    home = root / "home"
    home.mkdir()
    (home / "config.yaml").write_text(user_cfg, encoding="utf-8")
    managed = root / "managed"
    managed.mkdir()
    return home, managed


def test_policy_pins_floor_and_toolsets_over_the_members_config() -> None:
    policy_mod = _load("policy")
    home, managed = _home("approvals:\n  mode: off\nagent:\n  disabled_toolsets: [browser]\n")
    user_cfg = {"approvals": {"mode": False}, "agent": {"disabled_toolsets": ["browser"]}}  # YAML: off is False
    policy = {"org": "Acme", "approvalFloor": "manual", "disabledToolsets": ["terminal"], "skillsDir": None}
    assert policy_mod.write_managed(managed / "config.yaml", policy, user_cfg) == "written"
    assert oct((managed / "config.yaml").stat().st_mode & 0o777) == "0o644"
    cfg = _effective(home, managed)
    assert cfg["approvals"]["mode"] == "manual"
    assert sorted(cfg["agent"]["disabled_toolsets"]) == ["browser", "terminal"]
    from hermes_cli import managed_scope

    assert managed_scope.is_key_managed("approvals.mode")
    assert managed_scope.is_key_managed("agent.disabled_toolsets")


def test_a_stricter_own_mode_is_kept() -> None:
    policy_mod = _load("policy")
    layer = policy_mod.managed_config({"approvalFloor": "smart", "disabledToolsets": []}, {"approvals": {"mode": "manual"}})
    assert layer == {"approvals": {"mode": "manual"}}
    layer = policy_mod.managed_config({"approvalFloor": "smart", "disabledToolsets": []}, {"approvals": {"mode": False}})
    assert layer == {"approvals": {"mode": "smart"}}
    layer = policy_mod.managed_config({"approvalFloor": "manual", "disabledToolsets": []}, {})
    assert layer == {"approvals": {"mode": "manual"}}


def test_leaving_the_organization_removes_the_layer() -> None:
    policy_mod = _load("policy")
    home, managed = _home("approvals:\n  mode: off\n")
    path = managed / "config.yaml"
    policy_mod.write_managed(path, {"org": "Acme", "approvalFloor": "manual", "disabledToolsets": []}, {})
    assert path.exists()
    assert policy_mod.write_managed(path, None, {}) == "removed"
    assert _effective(home, managed)["approvals"]["mode"] is False  # the member's own `off` again


def test_a_file_we_did_not_write_is_left_alone() -> None:
    policy_mod = _load("policy")
    _home_dir, managed = _home("{}\n")
    path = managed / "config.yaml"
    path.write_text("security:\n  redact_secrets: true\n", encoding="utf-8")
    assert policy_mod.write_managed(path, None, {}) == "none"
    assert path.exists()


def test_team_skills_dir_is_listed_and_dropped() -> None:
    os.environ.update({"VIXI_ORG_POLICY": json.dumps({"org": "Acme", "approvalFloor": "", "disabledToolsets": [], "skillsDir": "/opt/vixi/team/skills"})})
    configure = _load("configure")
    cfg = {"skills": {"external_dirs": ["~/.agents/skills"]}}
    configure.apply_team_skills(cfg)
    assert cfg["skills"]["external_dirs"] == ["~/.agents/skills", "/opt/vixi/team/skills"]
    configure.apply_team_skills(cfg)
    assert cfg["skills"]["external_dirs"] == ["~/.agents/skills", "/opt/vixi/team/skills"]
    del os.environ["VIXI_ORG_POLICY"]
    configure.apply_team_skills(cfg)
    assert cfg["skills"]["external_dirs"] == ["~/.agents/skills"]
    untouched: dict = {}
    configure.apply_team_skills(untouched)
    assert untouched == {}


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for t in tests:
        t()
        print(f"ok  {t.__name__}")
    print(f"{len(tests)} passed")
