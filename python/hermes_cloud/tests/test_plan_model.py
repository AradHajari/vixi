"""Plan → Hermes default model (docs/BILLING.md): model_config.apply (image helper), config_init at boot, and the
agent's settings loop applying it live (no restart: upstream reads config.yaml per turn)."""
import importlib.util
import sys
import types
from pathlib import Path

import pytest
import json

from hermes_cloud.permissions import PermissionSync

ROOT = Path(__file__).resolve().parents[3]
HELPERS = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud"


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, HELPERS / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


model_config = _load("model_config")
PLUS = ("gemini-4-carbon", ["gemini-4-carbon", "gemini-3.8-flash"])
FREE = ("gemini-3.8-flash", ["gemini-3.8-flash"])


def cloud_cfg(default="gemini-3.8-flash"):
    return {
        "model": {"provider": "custom:hermes-cloud", "default": default},
        "providers": {"hermes-cloud": {"api": "https://models.test", "default_model": default,
                                       "models": {m: {"prompt_caching": True} for m in PLUS[1]}}},  # pre-vision config
    }


def test_plan_change_switches_default_and_catalog():
    cfg = cloud_cfg()
    assert model_config.apply(cfg, *PLUS) is True
    assert cfg["model"]["default"] == "gemini-4-carbon"
    assert cfg["providers"]["hermes-cloud"]["default_model"] == "gemini-4-carbon"
    assert list(cfg["providers"]["hermes-cloud"]["models"]) == PLUS[1]
    assert cfg["providers"]["hermes-cloud"]["models"]["gemini-4-carbon"] == {"prompt_caching": True, "supports_vision": True, "context_length": 1048576}
    assert cfg["hermes_cloud"]["plan_model"] == "gemini-4-carbon"
    # Downgrade to Free: the default moves to the everyday model and the catalog shrinks.
    model_config.apply(cfg, *FREE)
    assert cfg["model"]["default"] == "gemini-3.8-flash"
    assert list(cfg["providers"]["hermes-cloud"]["models"]) == ["gemini-3.8-flash"]


def test_users_own_choice_within_the_plan_is_kept_until_the_plan_changes():
    cfg = cloud_cfg()
    model_config.apply(cfg, *PLUS)
    cfg["model"]["default"] = "gemini-3.8-flash"    # the user picked another model the plan allows
    assert model_config.apply(cfg, *PLUS) is False  # same plan (e.g. every wake): kept
    assert cfg["model"]["default"] == "gemini-3.8-flash"
    model_config.apply(cfg, *FREE)                  # plan changed → plan default
    assert cfg["model"]["default"] == "gemini-3.8-flash"
    model_config.apply(cfg, *PLUS)
    assert cfg["model"]["default"] == "gemini-4-carbon"
    model_config.apply(cfg, *FREE)
    cfg["hermes_cloud"]["plan_model"] = "gemini-3.8-flash"
    cfg["model"]["default"] = "gemini-4-carbon"   # not allowed on Free (e.g. hand-edited) → reset
    model_config.apply(cfg, *FREE)
    assert cfg["model"]["default"] == "gemini-3.8-flash"


def test_users_own_provider_is_left_alone():
    cfg = cloud_cfg()
    cfg["model"] = {"provider": "openai-codex", "default": "gpt-5"}
    model_config.apply(cfg, *PLUS)
    assert cfg["model"] == {"provider": "openai-codex", "default": "gpt-5"}
    assert cfg["providers"]["hermes-cloud"]["default_model"] == "gemini-4-carbon"


def test_invalid_model_ids_are_rejected():
    with pytest.raises(ValueError):
        model_config.apply(cloud_cfg(), "claude; rm -rf /", ["x"])
    assert model_config.parse_models("gemini-3.8-flash", "") == ("gemini-3.8-flash", ["gemini-3.8-flash"])


class _Yaml:
    """Stand-in for upstream's comment-preserving hermes_yaml (JSON is a YAML subset)."""
    def load(self, text):
        return json.loads(text)

    def dump(self, data, stream):
        stream.write(json.dumps(data, indent=1))


@pytest.fixture
def fake_hermes_yaml(monkeypatch):
    mod = types.ModuleType("hermes_yaml")
    mod.roundtrip_yaml = lambda: _Yaml()
    monkeypatch.setitem(sys.modules, "hermes_yaml", mod)
    monkeypatch.setitem(sys.modules, "model_config", model_config)
    return mod


def test_model_config_cli_writes_config(tmp_path, fake_hermes_yaml):
    (tmp_path / "config.yaml").write_text(json.dumps(cloud_cfg()))
    assert model_config.main(["--model", PLUS[0], "--models", ",".join(PLUS[1]), "--home", str(tmp_path)]) == 0
    cfg = json.loads((tmp_path / "config.yaml").read_text())
    assert cfg["model"]["default"] == "gemini-4-carbon"
    assert cfg["hermes_cloud"]["plan_models"] == PLUS[1]


def test_config_init_boot_uses_plan_env(tmp_path, monkeypatch, fake_hermes_yaml):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv("HERMES_MODEL_PROXY_URL", "https://models.test")
    monkeypatch.setenv("HERMES_DEFAULT_MODEL", PLUS[0])
    monkeypatch.setenv("HERMES_ALLOWED_MODELS", ",".join(PLUS[1]))
    config_init = _load("config_init")
    monkeypatch.setattr(config_init, "ensure_gateway_autostart", lambda home: None)
    assert config_init.main() == 0
    cfg = json.loads((tmp_path / "config.yaml").read_text())
    assert cfg["model"] == {"provider": "custom:hermes-cloud", "default": "gemini-4-carbon"}
    assert list(cfg["providers"]["hermes-cloud"]["models"]) == PLUS[1]
    # QA r3 #50: a 5 s plugin load deadline abandoned hermes-cloud itself on a loaded machine (node_run gone)
    assert cfg["plugins"]["load_timeout_seconds"] == config_init.PLUGIN_LOAD_TIMEOUT_S >= 120
    # Next wake on Free (the plan changed while asleep) → the boot itself switches the default.
    monkeypatch.setenv("HERMES_DEFAULT_MODEL", FREE[0])
    monkeypatch.setenv("HERMES_ALLOWED_MODELS", ",".join(FREE[1]))
    assert config_init.main() == 0
    cfg = json.loads((tmp_path / "config.yaml").read_text())
    assert cfg["model"]["default"] == "gemini-3.8-flash"
    assert list(cfg["providers"]["hermes-cloud"]["models"]) == FREE[1]
    # Older control without the env: the safe Free default.
    monkeypatch.delenv("HERMES_DEFAULT_MODEL")
    monkeypatch.delenv("HERMES_ALLOWED_MODELS")
    assert config_init.main() == 0
    cfg = json.loads((tmp_path / "config.yaml").read_text())
    assert cfg["model"]["default"] == "gemini-3.8-flash"


async def test_settings_loop_applies_plan_model_live_once_per_change():
    responses = [
        (200, {"approvalMode": "manual", "plan": "free", "model": FREE[0], "models": FREE[1]}),
        (200, {"approvalMode": "manual", "plan": "free", "model": FREE[0], "models": FREE[1]}),
        (200, {"approvalMode": "manual", "plan": "plus", "model": PLUS[0], "models": PLUS[1]}),
        (200, {"approvalMode": "manual", "plan": "plus", "model": "bad model;", "models": []}),
        (503, None),
    ]
    ran = []

    async def fetch():
        return responses.pop(0)

    async def run(cmd, stdin, timeout):
        ran.append(cmd)
        return 0, "ok"

    s = PermissionSync(fetch=fetch, run=run, config_cmd=["py", "approval_config.py"], model_cmd=["py", "model_config.py"])
    for _ in range(5):
        await s.sync_once()
    model_runs = [c for c in ran if "model_config.py" in c[1]]
    assert model_runs == [
        ["py", "model_config.py", "--model", "gemini-3.8-flash", "--models", "gemini-3.8-flash", "--tiers", ""],
        ["py", "model_config.py", "--model", "gemini-4-carbon", "--models", ",".join(PLUS[1]), "--tiers", ""],
    ]
    assert s.plan == "plus" and s.applied_models == (PLUS[0], tuple(PLUS[1]), ())
    assert [c[-1] for c in ran if "approval_config.py" in c[1]] == ["manual"]   # approval mode applied once


async def test_settings_loop_retries_a_failed_model_apply_and_old_control_payload():
    calls = []

    async def fetch():
        return 200, {"approvalMode": "smart", "plan": "plus", "model": PLUS[0], "models": PLUS[1]}

    async def run(cmd, stdin, timeout):
        calls.append(cmd[1])
        return (1, "boom") if cmd[1] == "model_config.py" and calls.count("model_config.py") == 1 else (0, "ok")

    s = PermissionSync(fetch=fetch, run=run, config_cmd=["py", "approval_config.py"], model_cmd=["py", "model_config.py"])
    await s.sync_once()
    assert s.applied_models is None
    await s.sync_once()
    assert s.applied_models == (PLUS[0], tuple(PLUS[1]), ())

    async def old_fetch():
        return 200, {"approvalMode": "auto"}   # control before billing: no model keys → nothing to apply
    s2 = PermissionSync(fetch=old_fetch, run=run, config_cmd=["py", "approval_config.py"], model_cmd=["py", "model_config.py"])
    calls.clear()
    assert await s2.sync_once() == "auto"
    assert calls == ["approval_config.py"]



def test_config_init_keeps_the_edu_toolset_on(tmp_path, monkeypatch, fake_hermes_yaml):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv("HERMES_MODEL_PROXY_URL", "https://models.test")
    (tmp_path / "config.yaml").write_text(json.dumps({
        "agent": {"disabled_toolsets": ["hermes_cloud_edu", "spotify"]},
        "platform_toolsets": {"api_server": ["web", "terminal"], "telegram": ["web"], "cli": "web"},
        "known_plugin_toolsets": {"telegram": ["hermes_cloud_edu"]},
    }))
    config_init = _load("config_init")
    monkeypatch.setattr(config_init, "ensure_gateway_autostart", lambda home: None)
    assert config_init.main() == 0
    cfg = json.loads((tmp_path / "config.yaml").read_text())
    assert cfg["agent"]["disabled_toolsets"] == ["spotify", "connections", "skills"]
    assert cfg["platform_toolsets"]["api_server"] == ["web", "terminal", "hermes_cloud_edu", "hermes_cloud_swarm"]
    assert cfg["platform_toolsets"]["telegram"] == ["web", "hermes_cloud_swarm"]  # edu switched off there: respected; swarm is new, so added
    assert config_init.main() == 0  # idempotent
    assert json.loads((tmp_path / "config.yaml").read_text())["platform_toolsets"]["api_server"].count("hermes_cloud_edu") == 1


def test_thinking_defaults_to_low_and_our_old_medium_becomes_low(tmp_path, monkeypatch, fake_hermes_yaml):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv("HERMES_MODEL_PROXY_URL", "https://models.test")
    monkeypatch.setenv("HERMES_DEFAULT_MODEL", PLUS[0])
    monkeypatch.setenv("HERMES_ALLOWED_MODELS", ",".join(PLUS[1]))
    config_init = _load("config_init")
    monkeypatch.setattr(config_init, "ensure_gateway_autostart", lambda home: None)

    def boot(agent):
        (tmp_path / "config.yaml").write_text(json.dumps({"agent": agent}) if agent is not None else "")
        assert config_init.main() == 0
        return json.loads((tmp_path / "config.yaml").read_text())["agent"].get("reasoning_effort")
    assert boot(None) == "medium"                      # fresh instance: Default = medium (owner 2026-11-27)
    assert boot({"reasoning_effort": "low"}) == "medium"  # written by an earlier image
    assert boot({"reasoning_effort": "medium"}) == "medium"
    assert boot({"reasoning_effort": "high"}) == "high"  # the person's choice stays
    assert boot({"reasoning_effort": False}) is False    # and so does an explicit off


def test_config_init_applies_approval_mode_and_records_boot(tmp_path, monkeypatch, fake_hermes_yaml):
    """Wake latency (RC-2): the mode control passes at wake is applied in the boot interpreter, and what was applied is
    recorded for the agent, whose first settings sync then starts nothing (test_permissions.py)."""
    run = tmp_path / "run"
    run.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv("HERMES_CLOUD_BOOT_APPLIED", str(run / "boot-applied.json"))
    monkeypatch.setenv("HERMES_MODEL_PROXY_URL", "https://models.test")
    monkeypatch.setenv("HERMES_DEFAULT_MODEL", PLUS[0])
    monkeypatch.setenv("HERMES_ALLOWED_MODELS", ",".join(PLUS[1]))
    monkeypatch.setenv("HERMES_APPROVAL_MODE", "auto")
    config_init = _load("config_init")
    monkeypatch.setattr(config_init, "ensure_gateway_autostart", lambda home: None)
    assert config_init.main() == 0
    cfg = json.loads((tmp_path / "config.yaml").read_text())
    assert cfg["approvals"]["mode"] == "off" and cfg["hermes_cloud"]["permission_mode"] == "auto"
    seed = run / "boot-applied.json"
    assert json.loads(seed.read_text()) == {"approvalMode": "auto", "model": PLUS[0], "models": PLUS[1], "modelTiers": {}}
    s = PermissionSync(fetch=None, run=None, config_cmd=[], boot_applied=seed)
    assert s.applied == "auto" and s.applied_models == (PLUS[0], tuple(PLUS[1]), ())
    # An older control (no mode in the env): the first-boot default stays and nothing claims a mode was applied.
    monkeypatch.delenv("HERMES_APPROVAL_MODE")
    assert config_init.main() == 0
    assert "approvalMode" not in json.loads(seed.read_text())


def test_prompt_cache_ttl_is_auto_unless_set(tmp_path, monkeypatch, fake_hermes_yaml):
    # R5-C3: upstream picks 1h for person-paced sessions (api_server chats), 5m for cron/webhook/subagents
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv("HERMES_MODEL_PROXY_URL", "https://models.test")
    monkeypatch.setenv("HERMES_DEFAULT_MODEL", PLUS[0])
    monkeypatch.setenv("HERMES_ALLOWED_MODELS", ",".join(PLUS[1]))
    config_init = _load("config_init")
    monkeypatch.setattr(config_init, "ensure_gateway_autostart", lambda home: None)

    def boot(pc):
        (tmp_path / "config.yaml").write_text(json.dumps({"prompt_caching": pc}) if pc is not None else "")
        assert config_init.main() == 0
        return json.loads((tmp_path / "config.yaml").read_text())["prompt_caching"].get("cache_ttl")
    assert boot(None) == "auto"
    assert boot({"cache_ttl": "5m"}) == "5m"        # a rollback written into config.yaml stays


TIERS = {"smart": "gemini-4-carbon", "fast": "gemini-3.8-flash"}


def test_plan_tiers_set_the_vixi_delegation_backend():
    """Named model options (Smart / Fast) reach the Vixi delegation backend's settings; only models the plan allows."""
    cfg = cloud_cfg()
    model_config.apply(cfg, *PLUS, "smart=gemini-4-carbon,fast=gemini-3.8-flash,best=gemini-4-neon,Bad=x")
    d = cfg["delegation"]
    assert d["backend"] == "vixi"
    assert d["backends"]["vixi"]["tiers"] == TIERS
    model_config.apply(cfg, *FREE, {"smart": "gemini-4-carbon", "fast": "gemini-3.8-flash"})   # downgrade
    assert d["backends"]["vixi"]["tiers"] == {"fast": "gemini-3.8-flash"}
    model_config.apply_delegation(cfg, FREE[1])   # a call without tiers keeps the map
    assert d["backends"]["vixi"]["tiers"] == {"fast": "gemini-3.8-flash"}
    model_config.apply(cfg, *PLUS)                 # an older control (no tiers): none offered
    assert d["backends"]["vixi"]["tiers"] == {}


def test_config_init_writes_tiers_from_env_and_records_them(tmp_path, monkeypatch, fake_hermes_yaml):
    run = tmp_path / "run"
    run.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv("HERMES_CLOUD_BOOT_APPLIED", str(run / "boot-applied.json"))
    monkeypatch.setenv("HERMES_MODEL_PROXY_URL", "https://models.test")
    monkeypatch.setenv("HERMES_DEFAULT_MODEL", PLUS[0])
    monkeypatch.setenv("HERMES_ALLOWED_MODELS", ",".join(PLUS[1]))
    monkeypatch.setenv("HERMES_MODEL_TIERS", "smart=gemini-4-carbon,fast=gemini-3.8-flash")
    config_init = _load("config_init")
    monkeypatch.setattr(config_init, "ensure_gateway_autostart", lambda home: None)
    assert config_init.main() == 0
    cfg = json.loads((tmp_path / "config.yaml").read_text())
    assert cfg["delegation"]["backend"] == "vixi" and cfg["delegation"]["backends"]["vixi"]["tiers"] == TIERS
    seed = json.loads((run / "boot-applied.json").read_text())
    assert seed["modelTiers"] == TIERS
    s = PermissionSync(fetch=None, run=None, config_cmd=[], boot_applied=run / "boot-applied.json")
    assert s.model_tiers == TIERS and s.default_model == PLUS[0]


async def test_settings_loop_applies_tiers_and_rechecks_chat_picks():
    payload = {"approvalMode": "manual", "plan": "plus", "model": PLUS[0], "models": PLUS[1], "modelTiers": TIERS}
    ran, rechecks = [], []

    async def fetch():
        return 200, payload

    async def run(cmd, stdin, timeout):
        ran.append(cmd)
        return 0, "ok"

    async def on_models():
        rechecks.append(1)

    s = PermissionSync(fetch=fetch, run=run, config_cmd=["py", "approval_config.py"], model_cmd=["py", "model_config.py"],
                       on_models=on_models)
    await s.sync_once()
    await s.sync_once()
    assert [c for c in ran if c[1] == "model_config.py"] == [
        ["py", "model_config.py", "--model", PLUS[0], "--models", ",".join(PLUS[1]),
         "--tiers", "smart=gemini-4-carbon,fast=gemini-3.8-flash"]]
    assert s.model_tiers == TIERS and rechecks == [1]
    payload.update(plan="free", model=FREE[0], models=FREE[1], modelTiers={"fast": "gemini-3.8-flash"})
    await s.sync_once()
    assert s.model_tiers == {"fast": "gemini-3.8-flash"} and rechecks == [1, 1]


def test_side_tasks_run_on_the_plans_fast_model():
    """perf/cost 2026-11-15: auxiliary.<task>.model = the Fast tier; a hand-set model stays; no Fast option clears ours."""
    cfg = cloud_cfg()
    cfg["auxiliary"] = {"title_generation": {"model": "my-own"}, "vision": {"model": ""}}
    model_config.apply(cfg, *PLUS, "smart=gemini-4-carbon,fast=gemini-3.8-flash")
    aux = cfg["auxiliary"]
    assert aux["compression"]["model"] == "gemini-3.8-flash" and aux["approval"]["model"] == "gemini-3.8-flash"
    assert aux["title_generation"]["model"] == "my-own"          # someone's own choice
    assert aux["vision"]["model"] == ""                          # vision stays on the chat model
    assert cfg["hermes_cloud"]["aux_model"] == "gemini-3.8-flash"
    model_config.apply(cfg, *PLUS)                               # no tier map from control: untouched
    assert aux["compression"]["model"] == "gemini-3.8-flash"
    model_config.apply(cfg, *PLUS, "smart=gemini-4-carbon")    # plan without Fast: ours cleared, theirs kept
    assert "model" not in aux["compression"] and aux["title_generation"]["model"] == "my-own"
    assert "aux_model" not in cfg["hermes_cloud"]


def test_top_plan_side_tasks_take_neon_low_default_is_medium():
    cfg = cloud_cfg()
    allowed = ["gemini-4-neon-high", "gemini-4-neon-medium", "gemini-4-neon-low"]
    model_config.apply(cfg, "gemini-4-neon-medium", allowed, "smart=gemini-4-neon-high,fast=gemini-4-neon-low")
    assert cfg["auxiliary"]["title_generation"]["model"] == "gemini-4-neon-low"
    assert cfg["hermes_cloud"]["plan_model"] == "gemini-4-neon-medium"
