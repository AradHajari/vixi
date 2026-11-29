"""Model per helper (hermes_plugin/model_tiers.py, docs/SWARM.md §4): the `vixi` delegation backend's `tier` parameter and
routes, the child's tier on its member row. Upstream's DelegationProvider ABC is a stand-in here; the real one is exercised
in tests/upstream/test_model_choice_upstream.py."""
from __future__ import annotations

import sys
import types

import pytest

from hermes_cloud.hermes_plugin import delegation_ext as dx, model_tiers, swarm_store

TIERS = {"smart": "gemini-4-carbon", "fast": "gemini-3.8-flash"}
CFG = {"max_spawn_depth": 2, "backend": "vixi", "backends": {"vixi": {"tiers": TIERS}}, "service_tier": "fast"}


@pytest.fixture
def provider(monkeypatch):
    mod = types.ModuleType("agent.delegation_provider")

    class DelegationRouteError(ValueError):
        pass

    class DelegationProvider:
        pass

    mod.DelegationProvider, mod.DelegationRouteError = DelegationProvider, DelegationRouteError
    pkg = types.ModuleType("agent")
    pkg.__path__ = []
    monkeypatch.setitem(sys.modules, "agent", pkg)
    monkeypatch.setitem(sys.modules, "agent.delegation_provider", mod)
    return model_tiers.make_provider(), DelegationRouteError


def test_tiers_from_the_backend_settings_only_valid_entries():
    assert model_tiers.tiers_of(CFG) == TIERS
    assert model_tiers.tiers_of({"backends": {"vixi": {"tiers": {"Bad Name": "x", "fast": "", "smart": "m"}}}}) == {"smart": "m"}
    assert model_tiers.tiers_of({}) == {} and model_tiers.tiers_of(None) == {}


def test_tier_of_a_model():
    assert model_tiers.tier_of("gemini-3.8-flash", TIERS) == "fast"
    assert model_tiers.tier_of("hermes-cloud/gemini-4-carbon", TIERS) == "smart"
    assert model_tiers.tier_of("other", TIERS) is None and model_tiers.tier_of(None, TIERS) is None


def test_schema_offers_only_the_plans_tiers(provider):
    p, _ = provider
    assert p.name == "vixi"
    params = p.task_parameters(CFG)
    assert list(params) == ["tier"] and params["tier"]["enum"] == ["smart", "fast"]
    assert "claude" not in params["tier"]["description"]   # tier names only: model ids never reach the model
    assert p.task_parameters(CFG) == params                  # deterministic (cached prompt prefix)
    free = {"backends": {"vixi": {"tiers": {"fast": "gemini-3.8-flash"}}}}
    assert p.task_parameters(free)["tier"]["enum"] == ["fast"]
    assert p.task_parameters({}) == {} and p.description({}) == ""
    assert "tier" in p.description(CFG)


def test_free_plan_schema_explains_smart_is_paid_and_never_names_models(provider):
    """QA-110: Free has only fast; a request for smart must be explained (plain wording), not silently run on fast, and no
    model id or config key may be coaxed out of the model-facing text."""
    p, _ = provider
    free = {"backends": {"vixi": {"tiers": {"fast": "gemini-3.8-flash"}}}}
    d = p.task_parameters(free)["tier"]["description"]
    assert "Smart" in d and "Plus" in d and "Pro" in d and "say so" in d
    assert "same model" not in d
    for cfg in (CFG, free):
        text = p.task_parameters(cfg)["tier"]["description"] + p.description(cfg)
        for bad in ("claude", "haiku", "delegation.", "max_spawn_depth"):
            assert bad not in text.lower()
    assert "Smart is not on this plan" not in p.task_parameters(CFG)["tier"]["description"]


def test_routes(provider):
    p, Refused = provider
    default = p.route_task({"goal": "g", "index": 0}, CFG)
    assert "model" not in default and "service_tier" not in default and default["max_spawn_depth"] == 2
    fast = p.route_task({"goal": "g", "index": 0, "tier": "fast"}, {**CFG, "provider": "other", "base_url": "http://x"})
    assert fast["model"] == "gemini-3.8-flash" and fast["label"] == "fast"
    assert "provider" not in fast and "base_url" not in fast   # the tier runs on the parent's own provider and key
    with pytest.raises(Refused, match="not available on this plan"):
        p.route_task({"goal": "g", "index": 0, "tier": "smart"}, {"backends": {"vixi": {"tiers": {"fast": "m"}}}})


def test_register_is_fail_soft(provider):
    got = []
    assert model_tiers.register(types.SimpleNamespace(register_delegation_provider=got.append)) is True
    assert got[0].name == "vixi"
    assert model_tiers.register(types.SimpleNamespace()) is False   # an upstream without pluggable delegation


def test_member_row_carries_the_helpers_tier(tmp_path, monkeypatch):
    s = swarm_store.Store(tmp_path / "swarm.db")
    s.record_child_start("chat", "sa_1", child_session_id="k1", goal="Look things up", model="gemini-3.8-flash", tier="fast")
    run = s.runs_for("chat")[0]
    assert s.get_member(run["id"], "sa_1")["tier"] == "fast"
    assert next(m for m in s.snapshot(run["id"])["members"] if m["id"] == "sa_1")["tier"] == "fast"
    # delegation_ext names the tier from the child's actual model.
    monkeypatch.setattr(model_tiers, "_delegation_config", lambda: {"backends": {"vixi": {"tiers": TIERS}}})
    dx.reset()
    parent = types.SimpleNamespace(session_id="root", _delegate_depth=0, model="gemini-4-carbon",
                                   _vixi_swarm_run=dx.Run(root_session="root"))
    child = types.SimpleNamespace(session_id="kid", _subagent_id="sa_2", _delegate_depth=1, model="gemini-3.8-flash")
    dx.child_built(parent, child, {"goal": "g", "tier": "fast"})
    assert child._vixi_member.tier == "fast"
    dx.reset()


def test_old_swarm_db_gains_the_tier_column(tmp_path):
    import sqlite3
    db = tmp_path / "swarm.db"
    c = sqlite3.connect(db)
    c.execute("CREATE TABLE members (run_id TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, parent_id TEXT, "
              "session_id TEXT, goal TEXT, node TEXT, status TEXT NOT NULL, model TEXT, depth INTEGER NOT NULL DEFAULT 0, "
              "started_at REAL, finished_at REAL, tool_count INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, "
              "input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, summary TEXT, result TEXT, "
              "result_ref TEXT, board_item TEXT, gw_boot TEXT, stop_requested INTEGER NOT NULL DEFAULT 0, resume_of TEXT, "
              "step TEXT, background INTEGER NOT NULL DEFAULT 0, updated_at REAL, PRIMARY KEY (run_id, id))")
    c.commit()
    c.close()
    s = swarm_store.Store(db)
    s.record_child_start("chat", "sa_1", child_session_id="k1", goal="g")
    assert s.get_member(s.runs_for("chat")[0]["id"], "sa_1")["tier"] is None
