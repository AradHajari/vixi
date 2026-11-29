"""QA-014: the assistant knows the plan, its daily allowance and the rules (hermes_plugin/plan_usage.py); the old fixed
per-run budget is gone from the instance config (model_config.py)."""
import importlib.util
import sys
from pathlib import Path

from hermes_cloud.hermes_plugin import client, plan_usage

ROOT = Path(__file__).resolve().parents[3]
POLICY = ("Plan: Vixi AI Free. It includes US$0.50 of AI use per day (list prices; resets 24 hours after the day's first "
          "use). That one allowance covers everything Vixi does for this person: every chat, research teams and helpers, "
          "automations and images. Research teams have no separate budget: they use as much of the allowance as the task "
          "needs. When the allowance is used up, the whole chat stops (the reply, its helpers and new messages) until it "
          "resets. Vixi cannot raise it. Upgrading to Plus gives a bigger daily allowance (Settings → Billing). Exact "
          "usage: Settings → Usage.")
U = {"plan": "free", "planName": "Free", "scope": "plan", "limitUsd": 0.5, "usedUsd": 0.1, "fraction": 0.2,
     "reached": False, "resetsAt": "2026-11-09T14:00:00.000Z", "upgradeTo": "plus", "policy": POLICY, "message": None}


def test_the_section_states_the_plan_the_limit_and_the_rules():
    text = plan_usage.render(U)
    assert POLICY in text and "20%" in text and "no per-team budget" in text
    assert len(text) <= plan_usage.MAX_CHARS
    assert plan_usage.render(None) == "" and plan_usage.render({"reached": False}) == ""
    org = plan_usage.render({**U, "scope": "organization", "fraction": None, "policy": "Model use is paid from the organization's monthly AI credits."})
    assert "organization's monthly AI credits" in org and "per-team" not in org


def test_the_turn_note_starts_at_75_percent_and_says_when_it_stopped():
    assert plan_usage.note(U) is None
    near = plan_usage.note({**U, "fraction": 0.8})
    assert near and "80% of today's AI allowance on the Free plan" in near and "2026-11-09T14:00:00.000Z" in near
    done = plan_usage.note({**U, "fraction": 1, "reached": True})
    assert done and "used up" in done and "upgrading" in done
    assert plan_usage.note({**U, "scope": "organization", "fraction": 0.9}) is None


def test_reads_go_through_the_sidecar_and_fail_soft(monkeypatch):
    calls = []

    def call(method, path, body=None, timeout=30.0):
        calls.append(path)
        return 200, {"usage": {**U, "fraction": 0.9}}
    monkeypatch.setattr(client, "call", call)
    plan_usage.reset()
    assert plan_usage.pre_llm_call(session_id="s1")["context"].startswith("[Plan usage] 90%")
    assert plan_usage.section()(None).startswith("Plan and usage limits")
    assert calls == ["/usage"]                                # cached between the note and the section
    assert plan_usage.limit_reached() is None

    def down(*a, **k):
        raise client.AgentUnavailable("no socket")
    monkeypatch.setattr(client, "call", down)
    plan_usage.reset()
    assert plan_usage.fetch() is None and plan_usage.pre_llm_call() is None and plan_usage.section()(None) == ""
    plan_usage.reset()


def _model_config():
    path = ROOT / "images/hermes-user/rootfs/opt/hermes-cloud/model_config.py"
    spec = importlib.util.spec_from_file_location("model_config_pu", path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules["model_config_pu"] = mod
    spec.loader.exec_module(mod)
    return mod


def test_the_fixed_run_budget_is_removed_from_the_delegation_config():
    mc = _model_config()
    cfg = {"delegation": {"vixi_run_budget_usd": 5.0, "max_spawn_depth": 1}}
    mc.apply_delegation(cfg, ["gemini-4-carbon", "gemini-3.8-flash"], plan="pro")
    assert "vixi_run_budget_usd" not in cfg["delegation"] and cfg["delegation"]["max_spawn_depth"] == 2
    free = {}
    mc.apply_delegation(free, ["gemini-3.8-flash"], plan="free")
    assert "vixi_run_budget_usd" not in free["delegation"] and free["delegation"]["max_spawn_depth"] == 1
