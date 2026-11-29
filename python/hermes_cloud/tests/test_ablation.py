"""Benchmark-only ablation switches, instance side (docs/benchmarks/ABLATIONS.md): VIXI_ABLATION unset changes nothing; each
key removes what it says; keys combine; an unknown key refuses to boot. Harness side: benchmarks/lib/test_ablation.py.
Run from the worktree root: python -m pytest python/hermes_cloud/tests/test_ablation.py"""
from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import types
from pathlib import Path

import pytest

from hermes_cloud import hermes_plugin
from hermes_cloud.hermes_plugin import ablation, prompt_shape, toolset_scope as tsc

ROOT = Path(__file__).resolve().parents[3]
HC = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud"
SOUL = HC / "SOUL.md"
CLEAN = ("VIXI_ABLATION",)


@pytest.fixture(autouse=True)
def _no_ambient_ablation(monkeypatch):
    monkeypatch.delenv("VIXI_ABLATION", raising=False)


# --------------------------------------------------------------------------- the switch itself
def test_unset_is_the_empty_answer(monkeypatch):
    assert ablation.active() == frozenset()
    assert ablation.dropped_tools() == frozenset() and ablation.disabled_toolsets() == ()
    monkeypatch.setenv("VIXI_ABLATION", "  ")
    assert ablation.active() == frozenset()
    assert not any(ablation.is_on(k) for k in ablation.KEYS)


def test_each_key_and_combinations(monkeypatch):
    for k in ablation.KEYS:
        monkeypatch.setenv("VIXI_ABLATION", k)
        assert ablation.active() == {k}
    monkeypatch.setenv("VIXI_ABLATION", "no-memory, no-swarm,upstream-prompt")
    assert ablation.active() == {"no-memory", "no-swarm", "upstream-prompt"}
    assert {"memory_tree", "delegate_task"} <= ablation.dropped_tools()
    assert ablation.disabled_toolsets() == ("memory", "delegation", "hermes_cloud_swarm")


def test_unknown_key_is_refused_at_boot_and_ignored_in_the_plugin(monkeypatch):
    with pytest.raises(ablation.AblationError, match="no-memroy"):
        ablation.parse("no-memory,no-memroy")
    with pytest.raises(ablation.AblationError):
        ablation.active({"VIXI_ABLATION": "bogus"}, strict=True)
    assert ablation.active({"VIXI_ABLATION": "bogus,no-swarm"}) == {"no-swarm"}


def test_the_two_copies_are_identical():
    assert (HC / "ablation.py").read_bytes() == Path(ablation.__file__).read_bytes()


# --------------------------------------------------------------------------- config_init (the real main(), stub YAML editor)
def _run_config_init(tmp_path, monkeypatch, env: dict[str, str], seed: dict | None = None) -> dict:
    """config_init.main() against a temp HERMES_HOME. Hermes' own comment-preserving yaml editor (hermes_yaml) is replaced by
    a JSON one (JSON is YAML), everything else is the shipped file."""
    class J:
        def load(self, text):
            return json.loads(text) if text.strip() else None

        def dump(self, obj, stream):
            stream.write(json.dumps(obj, indent=1, sort_keys=True))
    home = tmp_path / "home"
    (home / ".hermes-cloud").mkdir(parents=True)
    if seed is not None:
        (home / "config.yaml").write_text(json.dumps(seed))
    stub = types.ModuleType("hermes_yaml")
    stub.roundtrip_yaml = lambda: J()
    monkeypatch.setitem(sys.modules, "hermes_yaml", stub)
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("HERMES_AGENT_ROOT", str(tmp_path / "agent"))
    monkeypatch.setenv("HERMES_CLOUD_BOOT_APPLIED", str(tmp_path / "nope" / "boot-applied.json"))
    monkeypatch.setenv("HERMES_MODEL_PROXY_URL", "http://proxy:4000")
    monkeypatch.setenv("HERMES_DEFAULT_MODEL", "gemini-3.8-flash")
    monkeypatch.setenv("HERMES_ALLOWED_MODELS", "gemini-3.8-flash")
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    sys.modules.pop("ablation", None)
    sys.modules.pop("config_init_under_test", None)
    sys.path.insert(0, str(HC))
    try:
        spec = importlib.util.spec_from_file_location("config_init_under_test", HC / "config_init.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        assert mod.main() == 0
    finally:
        sys.path.remove(str(HC))
        sys.modules.pop("ablation", None)
        sys.modules.pop("config_init_under_test", None)
    return json.loads((home / "config.yaml").read_text())


def test_config_init_unset_is_the_product_config(tmp_path, monkeypatch):
    cfg = _run_config_init(tmp_path, monkeypatch, {})
    assert cfg["memory"]["provider"] == "vixi-memory" and cfg["memory"]["background_writer"] is True
    assert cfg["memory"]["history_search"] is True
    assert {"hermes-cloud", "vixi-memory"} <= set(cfg["plugins"]["enabled"])
    assert "vixi-memory" not in cfg["plugins"]["disabled"]
    assert cfg["agent"]["disabled_toolsets"] == ["connections", "skills"]
    assert [cfg["agent"][k] for k in ("task_completion_guidance", "parallel_tool_call_guidance", "environment_probe")] == [False] * 3
    assert cfg["platform_hints"]["api_server"]["replace"].startswith("You are talking to the user in the Vixi app")


def test_config_init_no_memory(tmp_path, monkeypatch):
    cfg = _run_config_init(tmp_path, monkeypatch, {"VIXI_ABLATION": "no-memory"})
    assert cfg["memory"]["provider"] == "" and cfg["memory"]["background_writer"] is False
    assert cfg["memory"]["history_search"] is False
    assert cfg["memory"]["memory_enabled"] is False and cfg["memory"]["user_profile_enabled"] is False  # upstream's flat files off
    assert "vixi-memory" not in cfg["plugins"]["enabled"] and "vixi-memory" in cfg["plugins"]["disabled"]
    assert "hermes-cloud" in cfg["plugins"]["enabled"]
    assert "memory" in cfg["agent"]["disabled_toolsets"]
    # a volume that was booted as the product before: the plugin is taken out again
    cfg = _run_config_init(tmp_path / "b", monkeypatch, {"VIXI_ABLATION": "no-memory"},
                           seed={"plugins": {"enabled": ["vixi-memory", "hermes-cloud"]}, "memory": {"provider": "vixi-memory"}})
    assert "vixi-memory" not in cfg["plugins"]["enabled"] and cfg["memory"]["provider"] == ""


def test_config_init_no_swarm(tmp_path, monkeypatch):
    cfg = _run_config_init(tmp_path, monkeypatch, {"VIXI_ABLATION": "no-swarm"})
    off = cfg["agent"]["disabled_toolsets"]
    assert "delegation" in off and "hermes_cloud_swarm" in off     # delegate_task and the swarm tools; wins over ENABLED_TOOLSETS
    assert cfg["memory"]["provider"] == "vixi-memory"              # nothing else moved


def test_config_init_no_skills(tmp_path, monkeypatch):
    cfg = _run_config_init(tmp_path, monkeypatch, {"VIXI_ABLATION": "no-skills"})
    assert "skills" in cfg["agent"]["disabled_toolsets"]           # upstream skills_list / skill_view / skill_manage stay off


def test_config_init_upstream_prompt(tmp_path, monkeypatch):
    cfg = _run_config_init(tmp_path, monkeypatch, {"VIXI_ABLATION": "upstream-prompt"},
                           seed={"platform_hints": {"api_server": {"replace": "x"}, "telegram": "kept"}})
    assert [cfg["agent"][k] for k in ("task_completion_guidance", "parallel_tool_call_guidance", "environment_probe")] == [True] * 3
    assert "api_server" not in cfg["platform_hints"] and cfg["platform_hints"]["telegram"] == "kept"


def test_config_init_keys_combine(tmp_path, monkeypatch):
    cfg = _run_config_init(tmp_path, monkeypatch, {"VIXI_ABLATION": "no-memory,no-swarm,no-skills,upstream-prompt"})
    assert set(cfg["agent"]["disabled_toolsets"]) >= {"connections", "skills", "memory", "delegation", "hermes_cloud_swarm"}
    assert cfg["memory"]["provider"] == "" and cfg["agent"]["task_completion_guidance"] is True


def test_config_init_refuses_an_unknown_key(tmp_path, monkeypatch):
    with pytest.raises(ValueError, match="unknown ablation"):   # boot_init then reports "config_init.py failed"; s6 stops the container
        _run_config_init(tmp_path, monkeypatch, {"VIXI_ABLATION": "no-memroy"})


# --------------------------------------------------------------------------- plugin load
class _Ctx:
    def __init__(self):
        self.tools, self.sections, self.hooks = {}, {}, []

    def register_tool(self, name, toolset, schema, handler, **kw):
        self.tools[name] = toolset

    def register_system_prompt_section(self, id, content, **kw):
        self.sections[id] = content

    def register_hook(self, name, fn, *a, **kw):
        self.hooks.append((name, fn))


def _load(monkeypatch, value: str | None):
    if value is not None:
        monkeypatch.setenv("VIXI_ABLATION", value)
    ctx = _Ctx()
    hermes_plugin.register(ctx)
    return ctx


def test_plugin_unset_registers_everything(monkeypatch):
    ctx = _load(monkeypatch, None)
    assert {"skill_find", "skill_edit", "skill_tool", "wake_me", "board_read", "ask_user", "request_credential"} <= set(ctx.tools)
    assert ctx.sections                                            # Vixi's prompt sections


def test_plugin_no_skills(monkeypatch):
    base = set(_load(monkeypatch, None).tools)
    ctx = _load(monkeypatch, "no-skills")
    assert not {"skill_find", "skill_edit", "skill_tool"} & set(ctx.tools)
    assert set(ctx.tools) == base - {"skill_find", "skill_edit", "skill_tool"}   # and nothing else moved
    assert prompt_shape.skills_block() == ""                       # no capability tree in the prompt


def test_plugin_no_swarm(monkeypatch):
    from hermes_cloud.hermes_plugin import swarm
    base = set(_load(monkeypatch, None).tools)
    ctx = _load(monkeypatch, "no-swarm")
    gone = set(swarm.TOOL_NAMES) | {"wake_me"}
    assert gone <= base and not gone & set(ctx.tools)
    assert set(ctx.tools) == base - gone


def test_plugin_upstream_prompt(monkeypatch):
    ctx = _load(monkeypatch, "upstream-prompt")
    assert ctx.sections == {}                                      # no Vixi system-prompt section at all
    assert set(ctx.tools) == set(_load(monkeypatch, None).tools)   # tools untouched
    monkeypatch.setattr(prompt_shape, "apply", lambda: (_ for _ in ()).throw(AssertionError("prompt_shape must not run")))
    _load(monkeypatch, "upstream-prompt")


def test_plugin_pre_llm_call_skips_the_ablated_preopen_and_mail(monkeypatch):
    calls = []
    for name in ("coding", "ui", "connectors", "skill_preopen", "swarm", "time_common", "session_devices", "workspaces", "plan_usage"):
        mod = getattr(hermes_plugin, name)
        monkeypatch.setattr(mod, "pre_llm_call", (lambda n: lambda **kw: calls.append(n))(name))
    hermes_plugin._pre_llm_call(session_id="s", turn_id="t", user_message="hi")
    assert "skill_preopen" in calls and "swarm" in calls
    calls.clear()
    monkeypatch.setenv("VIXI_ABLATION", "no-skills,no-swarm")
    hermes_plugin._pre_llm_call(session_id="s", turn_id="t", user_message="hi")
    assert "skill_preopen" not in calls and "swarm" not in calls and "coding" in calls


# --------------------------------------------------------------------------- SOUL.md
def _soul(monkeypatch, value: str | None) -> str:
    if value is not None:
        monkeypatch.setenv("VIXI_ABLATION", value)
    soul = SOUL.read_text(encoding="utf-8").strip()
    agent = types.SimpleNamespace(enabled_toolsets=None, disabled_toolsets=None, valid_tool_names=set())
    parts, _ = tsc._scoped_identity(lambda a, n: ([soul], True))(agent, None)
    return parts[0]


def test_soul_unset_is_untouched(monkeypatch):
    assert _soul(monkeypatch, None) == SOUL.read_text(encoding="utf-8").strip()


def test_soul_loses_the_lines_that_teach_a_removed_tool(monkeypatch):
    full = SOUL.read_text(encoding="utf-8")
    skills = _soul(monkeypatch, "no-skills")
    assert "skill_find" in full and "skill_find" not in skills and "skill_edit" not in skills
    assert "Capability tree" not in skills and "request_credential" in skills       # other tools' lines stay
    swarm = _soul(monkeypatch, "no-swarm")
    assert "delegate_task" in full and "delegate_task" not in swarm and "wake_me" not in swarm
    assert "skill_find" in swarm
    both = _soul(monkeypatch, "no-skills,no-swarm,no-memory")
    assert "memory_tree" not in both and "## Answers" in both
