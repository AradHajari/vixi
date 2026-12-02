#!/usr/bin/env python3
"""Apply the user's Hermes Cloud plan to upstream Hermes' model config (docs/BILLING.md).

Runs as the hermes user in Hermes' own venv (comment-preserving ``hermes_yaml``), like approval_config.py. Called by
the agent's settings loop whenever control's ``GET /internal/instance/settings`` reports a different plan model, and
used by config_init.py at boot (``HERMES_DEFAULT_MODEL`` / ``HERMES_ALLOWED_MODELS``).

    model_config.py --model gemini-4-carbon --models gemini-4-carbon,gemini-3.8-flash \
        --tiers smart=gemini-4-carbon,fast=gemini-3.8-flash

Upstream reads config.yaml per turn (mtime-cached ``load_user_config_effective``), so the new default model applies
to the next message without restarting the gateway.

* ``providers.hermes-cloud``: ``default_model`` and the ``models`` catalog = the plan's models (prompt caching off: Gemini rejects cache_control).
* ``model.default``: set to the plan model when the plan model changed since it was last applied, or when the current
  default isn't allowed on this plan. A model the user picked themselves within the plan is kept otherwise. Only when
  Vixi uses the Vixi AI provider (a user's own provider, e.g. a connected Codex, is left alone).
* ``hermes_cloud.plan_model`` / ``plan_models`` record what was applied.
* Named model options (``--tiers``, control's ``modelTiers``: Smart / Fast, only those the plan allows): the Vixi
  delegation backend (``delegation.backend: vixi``, hermes_plugin/model_tiers.py) gets them as
  ``delegation.backends.vixi.tiers`` and offers them as each helper's ``tier``; the per-chat picker uses the same map
  (sidecar model_choice.py, upstream's session model lock).

The LiteLLM key is limited to the same models server-side, so this is about defaults and UX, not enforcement.
"""
from __future__ import annotations

import argparse
import os
import re
import sys
from io import StringIO
from pathlib import Path

PROVIDER = "hermes-cloud"
MODEL_RE = re.compile(r"^[a-z0-9][a-z0-9.\-]{1,63}$")
TIER_RE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
BACKEND = "vixi"  # hermes_plugin/model_tiers.py registers the delegation provider under this name


# Gemini 4 has a 1,048,576 token window (config_init.py explains why the compaction triggers stay far below it); a per-model
# entry beats the provider-level default, and a plan change that rebuilds providers.<name>.models keeps it.
GEMINI_CONTEXT_LENGTH = 1_048_576
# The models a Free plan serves (everything else means a paid plan); keep in step with PLAN_DEFS free in packages/protocol/src/billing.ts.
FREE_MODELS = {"gemini-3.8-flash", "gemini-4-hydrogen"}
MODEL_CONTEXT_LENGTHS = {m: GEMINI_CONTEXT_LENGTH for m in (
    "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.1-pro-preview", "gemini-4-hydrogen")}
MODEL_CONTEXT_LENGTHS.update({m: GEMINI_CONTEXT_LENGTH for m in ("gemini-4-carbon", "gemini-4-neon", "gemini-4-neon-low", "gemini-4-neon-medium", "gemini-4-neon-high", "gemini-4-future")})
# Claude (owner 2026-12-02; services/model-proxy/config.yaml): Sonnet 5.5 and Haiku 5.5 have a 1M window.
MODEL_CONTEXT_LENGTHS.update({m: 1_000_000 for m in ("claude-sonnet-5-5", "claude-haiku-5-5")})


def prompt_caching(model: str) -> bool:
    """Anthropic prompt caching (cache_control markers) for Claude models only: Gemini answers 400 on cache_control
    (the model proxy strips them for Gemini anyway, and keeps them for claude-*: provider_safe.py)."""
    return model.startswith("claude-")

def _yaml():
    sys.path.insert(0, os.environ.get("HERMES_AGENT_ROOT", "/opt/hermes"))
    from hermes_yaml import roundtrip_yaml  # noqa: PLC0415
    return roundtrip_yaml()


def parse_models(default: str, allowed: str | list[str] | None) -> tuple[str, list[str]]:
    items = allowed if isinstance(allowed, list) else [m.strip() for m in (allowed or "").split(",")]
    models = [m for m in items if m]
    if default and default not in models:
        models.insert(0, default)
    for m in [default, *models]:
        if not MODEL_RE.match(m):
            raise ValueError(f"invalid model id {m!r}")
    return default, models


def parse_tiers(raw: str | dict | None, allowed: list[str]) -> dict[str, str]:
    """``smart=gemini-4-carbon,fast=gemini-3.8-flash`` (or a mapping) -> {tier: model}, keeping only valid names and
    models the plan allows, in the given order. Empty for an older control that sends none."""
    pairs = raw.items() if isinstance(raw, dict) else (p.split("=", 1) for p in (raw or "").split(",") if "=" in p)
    out: dict[str, str] = {}
    for tier, model in pairs:
        tier, model = str(tier).strip(), str(model).strip()
        if TIER_RE.match(tier) and MODEL_RE.match(model) and model in allowed and tier not in out:
            out[tier] = model
    return out


def apply(cfg: dict, default: str, allowed: list[str], tiers: str | dict | None = None) -> bool:
    """Mutates cfg for the plan's models. Returns True when Hermes' default model was (re)set."""
    default, allowed = parse_models(default, allowed)
    providers = cfg.get("providers")
    provider = providers.get(PROVIDER) if isinstance(providers, dict) else None
    if isinstance(provider, dict):
        provider["default_model"] = default
        current = provider.get("models") if isinstance(provider.get("models"), dict) else {}
        # supports_vision: every Gemini model reads images natively (chat attachments, file_inspect; docs/FILES.md).
        provider["models"] = {m: {"prompt_caching": prompt_caching(m), **(current.get(m) if isinstance(current.get(m), dict) else {}),
                                  "supports_vision": True,
                                  **({"context_length": MODEL_CONTEXT_LENGTHS[m]} if m in MODEL_CONTEXT_LENGTHS else {})}
                              for m in allowed}
    meta = cfg.get("hermes_cloud")
    if not isinstance(meta, dict):
        meta = {}
        cfg["hermes_cloud"] = meta
    changed = False
    model = cfg.get("model")
    if isinstance(model, dict) and model.get("provider") == f"custom:{PROVIDER}":
        if meta.get("plan_model") != default or model.get("default") not in allowed:
            if model.get("default") != default:
                changed = True
            model["default"] = default
    meta["plan_model"] = default
    meta["plan_models"] = list(allowed)
    parsed_tiers = parse_tiers(tiers, allowed)
    apply_delegation(cfg, allowed, tiers=parsed_tiers)
    apply_auxiliary(cfg, parsed_tiers if tiers is not None else None)
    return changed


# Side tasks (upstream ``auxiliary.<task>``) run on the main chat model when no model is set ("auto"), so a Pro chat paid
# Sonnet (and a Best chat Opus) for compaction summaries, titles, the approval classifier, ... (perf/cost 2026-11-15).
# They run on the plan's Fast model instead (Haiku: 1/20 of Sonnet's price). Not here: vision (the chat model reads images
# natively), background_review (upstream replays the conversation on the main model to reuse its warm cache), review and
# the MoA slots (full agents). The writer and workspaces notes already pick the Fast model themselves.
AUX_FAST_TASKS = ("compression", "title_generation", "approval", "mcp", "curator", "goal_judge", "memory_query_rewrite",
                  "profile_describer", "triage_specifier", "kanban_decomposer", "monitor", "group_router", "tts_audio_tags")
FAST_TIER = "fast"


def background_model(fast_model: str) -> str:
    """Side tasks run on the cheapest neon level: the top plan's Fast model is neon at low thinking (an older map's medium is lowered)
    (mirrors backgroundModel in @hermes/protocol models.ts). Any other model is returned as is."""
    return "gemini-4-neon-low" if fast_model == "gemini-4-neon-medium" else fast_model


def apply_auxiliary(cfg: dict, tiers: dict[str, str] | None) -> None:
    """``auxiliary.<task>.model`` = the plan's Fast model for :data:`AUX_FAST_TASKS`. Only values this module wrote (recorded
    in ``hermes_cloud.aux_model``) or empty ones are changed, so a model someone set by hand stays. ``tiers`` None (no tier
    map from control) leaves everything as it is; a plan without a Fast option clears what was written before."""
    if tiers is None:
        return
    meta = cfg.get("hermes_cloud")
    if not isinstance(meta, dict):
        meta = {}
        cfg["hermes_cloud"] = meta
    prev = meta.get("aux_model") or ""
    want = background_model(tiers.get(FAST_TIER) or "")
    aux = cfg.get("auxiliary")
    if not isinstance(aux, dict):
        if not want:
            return
        aux = {}
        cfg["auxiliary"] = aux
    for task in AUX_FAST_TASKS:
        block = aux.get(task)
        if not isinstance(block, dict):
            if not want:
                continue
            block = {}
            aux[task] = block
        cur = str(block.get("model") or "")
        if cur in ("", "auto", prev) and cur != want:
            if want:
                block["model"] = want
            else:
                block.pop("model", None)
    if want:
        meta["aux_model"] = want
    else:
        meta.pop("aux_model", None)


# Swarms (docs/SWARM.md §4): depth follows the plan, so an upgrade applies live like the model does. There is no run
# budget (owner policy 2026-11-09, QA-014): helpers draw from the plan's daily AI allowance, which caps the whole chat
# (docs/BILLING.md "Plan usage limits"). The Free plan's catalog is haiku only; any other model in it means a paid plan.
DELEGATION = {"free": {"max_spawn_depth": 1}, "paid": {"max_spawn_depth": 2}}
RETIRED_DELEGATION_KEYS = ("vixi_run_budget_usd",)   # the old fixed per-run budget (0.50 / 5 USD): removed on apply
DELEGATION_COMMON = {"max_concurrent_children": 10, "child_timeout_seconds": 1800, "orchestrator_enabled": True,
                     "subagent_auto_approve": False}


def plan_tier(allowed: list[str], plan: str | None = None) -> str:
    if plan:
        return "free" if plan.strip().lower() == "free" else "paid"
    return "paid" if any(m not in FREE_MODELS for m in allowed) else "free"


def apply_delegation(cfg: dict, allowed: list[str], plan: str | None = None, tiers: dict[str, str] | None = None) -> None:
    """``delegation.*`` for the plan: depth (free 1, paid 2), 10 children at once, 1800 s inactivity cap per child; no run
    budget (the plan's daily allowance applies; an old ``vixi_run_budget_usd`` is removed). Children never auto-approve: their asks go to the root
    chat (hermes_plugin/delegation_ext.py). ``backend: vixi`` routes each helper by its ``tier`` (upstream's pluggable
    delegation, agent/delegation_provider.py); ``tiers`` None keeps the map already there (a call without the plan's
    tiers, e.g. config_init without a proxy), a mapping replaces it."""
    d = cfg.get("delegation")
    if not isinstance(d, dict):
        d = {}
        cfg["delegation"] = d
    d.update(DELEGATION_COMMON)
    d.update(DELEGATION[plan_tier(allowed, plan or os.environ.get("HERMES_PLAN"))])
    for k in RETIRED_DELEGATION_KEYS:
        d.pop(k, None)
    d["backend"] = BACKEND
    backends = d.get("backends")
    if not isinstance(backends, dict):
        backends = {}
        d["backends"] = backends
    own = backends.get(BACKEND)
    if not isinstance(own, dict):
        own = {}
        backends[BACKEND] = own
    if tiers is not None or not isinstance(own.get("tiers"), dict):
        own["tiers"] = dict(tiers or {})


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--models", default="")
    ap.add_argument("--tiers", default="")
    ap.add_argument("--home", default=os.environ.get("HERMES_HOME", "/opt/data"))
    a = ap.parse_args(argv)
    default, allowed = parse_models(a.model, a.models)
    path = Path(a.home) / "config.yaml"
    yaml = _yaml()
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    cfg = yaml.load(text) if text.strip() else None
    if not isinstance(cfg, dict):
        cfg = {}
    before = StringIO()
    yaml.dump(cfg, before)
    reset = apply(cfg, default, allowed, a.tiers)
    after = StringIO()
    yaml.dump(cfg, after)
    if after.getvalue() != before.getvalue():
        tmp = path.with_name(path.name + ".hermes-cloud.tmp")
        tmp.write_text(after.getvalue(), encoding="utf-8")
        os.chmod(tmp, 0o640)
        tmp.replace(path)
        print(f"models: plan default {default} ({len(allowed)} allowed){', default model switched' if reset else ''}")
    else:
        print("models: unchanged")
    return 0


if __name__ == "__main__":
    sys.exit(main())
