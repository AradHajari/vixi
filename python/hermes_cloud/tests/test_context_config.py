"""Context window and compaction triggers at boot (docs/handoffs/context/DESIGN.md CFG-1, CTX-2), and the machine-row
prefixes of patch p32 (images/hermes-user/patches/vixi_context.py) kept in sync with the sidecar and the plugin."""
import importlib.util
import json
import sys
import types
from pathlib import Path

import pytest

from hermes_cloud import activity, delegation
from hermes_cloud.hermes_plugin import title_prompt

ROOT = Path(__file__).resolve().parents[3]
HELPERS = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud"
PATCHES = ROOT / "images/hermes-user/patches"
SMART = ("gemini-4-neon", ["gemini-4-neon", "gemini-4-carbon", "gemini-3.8-flash"])
FREE = ("gemini-3.8-flash", ["gemini-3.8-flash"])


def _load(name: str, folder: Path = HELPERS):
    spec = importlib.util.spec_from_file_location(name, folder / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class _Yaml:
    def load(self, text):
        return json.loads(text)

    def dump(self, data, stream):
        stream.write(json.dumps(data, indent=1))


@pytest.fixture
def boot(tmp_path, monkeypatch):
    model_config = _load("model_config")
    mod = types.ModuleType("hermes_yaml")
    mod.roundtrip_yaml = lambda: _Yaml()
    monkeypatch.setitem(sys.modules, "hermes_yaml", mod)
    monkeypatch.setitem(sys.modules, "model_config", model_config)
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv("HERMES_MODEL_PROXY_URL", "https://models.test")
    config_init = _load("config_init")
    monkeypatch.setattr(config_init, "ensure_gateway_autostart", lambda home: None)

    def run(plan):
        monkeypatch.setenv("HERMES_DEFAULT_MODEL", plan[0])
        monkeypatch.setenv("HERMES_ALLOWED_MODELS", ",".join(plan[1]))
        assert config_init.main() == 0
        return json.loads((tmp_path / "config.yaml").read_text())
    run.config_init, run.model_config, run.home = config_init, model_config, tmp_path
    return run


def test_boot_pins_one_window_and_family_triggers(boot):
    cfg = boot(SMART)
    provider = cfg["providers"]["hermes-cloud"]
    assert provider["context_length"] == 200_000
    # provider-level default for any other model; Gemini 4 has its own 1,048,576 window per model entry
    assert {m: e.get("context_length") for m, e in provider["models"].items() if m.startswith("gemini-4")} == \
        {m: 1_048_576 for m in provider["models"] if m.startswith("gemini-4")}
    comp = cfg["compression"]
    assert comp["prepare_ahead"] is True
    assert comp["threshold_tokens"] == 250_000
    assert comp["max_attempts"] == 10   # one long reading turn compacts more than upstream's 3 times
    assert {"gemini-3.8-flash", "gemini-4-carbon", "gemini-4-neon", "gemini-4-future"} <= set(comp["vixi_model_threshold_tokens"])
    assert set(comp["vixi_model_threshold_tokens"].values()) == {250_000}
    assert all(v <= 1_048_576 * 0.4 for v in comp["vixi_model_threshold_tokens"].values())   # cost-aware: far under the window
    assert comp["protect_last_n"] == 12 and comp["target_ratio"] == 0.15
    assert comp["proactive_prune_tokens"] == 120_000 and comp["proactive_prune_min_result_chars"] == 8_000 and comp["proactive_prune_min_reclaim_tokens"] == 10_000
    assert "min_tail_user_messages" not in comp
    assert boot(SMART) == cfg   # idempotent


def test_window_survives_a_plan_change_and_a_users_edit_is_reset(boot):
    cfg = boot(SMART)
    # The live plan change (settings loop -> model_config.apply) rebuilds the model catalog only.
    boot.model_config.apply(cfg, *FREE)
    assert cfg["providers"]["hermes-cloud"]["context_length"] == 200_000
    assert list(cfg["providers"]["hermes-cloud"]["models"]) == FREE[1]
    # A hand-edited trigger is managed: the next boot puts Vixi's values back.
    cfg["compression"]["threshold_tokens"] = 40_000
    cfg["compression"]["vixi_model_threshold_tokens"] = {"gemini-3.8-flash": 1}
    (boot.home / "config.yaml").write_text(json.dumps(cfg))
    cfg = boot(FREE)
    assert cfg["compression"]["threshold_tokens"] == 250_000
    assert cfg["compression"]["vixi_model_threshold_tokens"]["gemini-3.8-flash"] == 250_000
    assert all(e["context_length"] == 1_048_576 for m, e in cfg["providers"]["hermes-cloud"]["models"].items() if m.startswith("gemini-4"))
    assert cfg["providers"]["hermes-cloud"]["context_length"] == 200_000


def test_family_cap_lookup():
    vc = _load("vixi_context", PATCHES)
    table = {"gemini-3.8-flash": 100_000, "gemini-4-carbon": 150_000, "gemini-4-neon": 150_000}
    assert vc.apply_model_cap(150_000, "gemini-3.8-flash", table) == 100_000
    assert vc.apply_model_cap(150_000, "us.anthropic.gemini-4-neon-v1:0", table) == 150_000
    assert vc.apply_model_cap(40_000, "gemini-3.8-flash", table) == 40_000   # a lower global cap (evals) still wins
    assert vc.apply_model_cap(None, "gemini-3.8-flash", table) == 100_000
    assert vc.apply_model_cap(150_000, "gpt-x", table) == 150_000
    assert vc.apply_model_cap(150_000, "gemini-3.8-flash", {"claude": 120_000, "gemini-3.8-flash": 90_000}) == 90_000
    assert vc.apply_model_cap(150_000, "gemini-3.8-flash", {"gemini-3.8-flash": "bad"}) == 150_000
    assert vc.apply_model_cap(150_000, "gemini-3.8-flash", None) == 150_000


def test_machine_prefixes_match_the_sidecar_and_the_plugin():
    """p32 runs inside the gateway, which cannot import hermes_cloud: its copy of the machine-row openers must stay the
    sidecar's (activity) and the title prompt's, or a wake / resume / merge turn gets quoted as the user again."""
    vc = _load("vixi_context", PATCHES)
    assert set(vc.MACHINE_PREFIXES) == set(title_prompt.MACHINE_PREFIXES)
    sidecar = activity.system_turn_prefixes()
    assert len(sidecar) == len(vc.MACHINE_PREFIXES)
    assert all(any(p.startswith(q) for q in vc.MACHINE_PREFIXES) for p in sidecar)
    assert vc.MERGE_PROMPT == delegation.PROMPT
    assert vc.BANNER == delegation.BANNER
    assert (vc.TASK_OPENERS, vc.TASK_MARK) == (activity.TASK_OPENERS, activity.TASK_MARK)
    for text in ("[VIXI WAKE] check the build", "[VIXI RESUME] continue", delegation.PROMPT,
                 "[Message from another of your chats: x]", "New task: do it. Call report_to_owner when done."):
        assert vc.is_machine_text(text) and activity.is_machine_text(text), text
    assert not vc.is_machine_text("New task for you: buy milk")
    assert not vc.is_machine_text("please wake me at 7")
