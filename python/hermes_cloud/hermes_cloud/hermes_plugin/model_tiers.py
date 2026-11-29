"""Named model options (Smart / Fast) for helpers: the Vixi delegation backend (docs/SWARM.md §4 "Model per helper").

Upstream v0.23 makes delegation pluggable (``agent/delegation_provider.py``): a ``DelegationProvider`` registered with
``ctx.register_delegation_provider`` and selected by ``delegation.backend`` may add per-task ``delegate_task`` parameters
(``task_parameters``) and answers each task's route (``route_task``). Core keeps the whole lifecycle (spawn, depth,
concurrency, background, stop, results) and resolves the route with the same credential resolver ``delegation.*`` uses.

``vixi`` (written by model_config.py with the plan): one per-task parameter, ``tier``, an enum of the plan's named options
from ``delegation.backends.vixi.tiers`` ({tier: model}, only models the plan allows; control's ``modelTiers``). A task with
a tier runs on that model through the parent's own provider and key (a model-only route); a task without one takes the
default route (the ``delegation`` section, else the parent's model, so a helper of a chat set to Fast runs on Fast). A chat
set to Fast caps every helper at Fast whatever tier the model asks for (:func:`cap`, applied per call by
``delegation_ext.prepare``). The result carries ``route.label`` = the tier, and :func:`tier_of` names the option a child's
model is, for the swarm card.
``model`` / ``provider`` stay reserved by core: the model never sees model ids, only tier names.

Budgets and limits are untouched: depth, children and the run budget are core/``delegation_ext`` settings, and the run's
spend is priced from each child's actual model (``delegation_ext.estimate_cost``).
"""
from __future__ import annotations

import logging
import re
from typing import Any, Mapping

log = logging.getLogger("hermes_cloud.plugin.model_tiers")

BACKEND = "vixi"
PARAM = "tier"
ORDER = ("smart", "fast")   # mirrors MODEL_TIERS in @hermes/protocol (models.ts), best first
_TIER_RE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
# What each option is for, in the model-facing schema (never shown to people; the app has its own copy).
HINTS = {
    "smart": "strongest reasoning: hard analysis, writing, code, decisions",
    "fast": "quick and light: lookups, simple steps, bulk or repetitive work",
}


def tiers_of(config: Mapping[str, Any] | None) -> dict[str, str]:
    """``delegation.backends.vixi.tiers`` of a ``delegation`` section, validated, in config order."""
    backends = config.get("backends") if isinstance(config, Mapping) else None
    own = backends.get(BACKEND) if isinstance(backends, Mapping) else None
    raw = own.get("tiers") if isinstance(own, Mapping) else None
    if not isinstance(raw, Mapping):
        return {}
    valid = {t: m for t, m in raw.items() if isinstance(t, str) and _TIER_RE.match(t) and isinstance(m, str) and m.strip()}
    # Best first, whatever order the YAML kept (the schema enum is cached prompt: same plan, same bytes).
    return {t: valid[t] for t in sorted(valid, key=lambda t: (ORDER.index(t) if t in ORDER else len(ORDER), t))}


def _delegation_config() -> Mapping[str, Any]:
    try:
        from tools.delegate_tool_config import _load_config  # upstream's own reader (mtime-cached config.yaml)
        cfg = _load_config()
        return cfg if isinstance(cfg, Mapping) else {}
    except Exception:  # noqa: BLE001 - outside the gateway (tests, sidecar) there is no upstream config
        return {}


def tier_of(model: Any, tiers: Mapping[str, str] | None = None) -> str | None:
    """The named option ``model`` is ({tier: model}; default: the instance's), else None. Provider-prefixed ids match too."""
    if not isinstance(model, str) or not model:
        return None
    tiers = tiers_of(_delegation_config()) if tiers is None else tiers
    bare = model.rsplit("/", 1)[-1]
    for tier, m in tiers.items():
        if model == m or bare == m:
            return tier
    return None


# ------------------------------------------------------------------ a chat's option caps its helpers (owner, 2026-11-19)
# A chat set to Fast keeps every helper on Fast, at every depth, local or on another computer: the model often asked for
# `smart` on coding helpers of a Fast chat, which put nearly all of that chat's spend on the strongest model. A Smart chat
# (or one on no named option) keeps the model's choice. The schema cannot say which option a chat is on: delegate_task is
# built from config and pinned with the session's tools, while the picker changes the chat's model mid-session. So the cap
# is applied per call (delegation_ext.prepare rewrites the task's `tier` before core routes it) and said in the result.
CAP_NOTE = ("This chat is set to Fast, so its helpers run on fast too: {n} helper(s) asked for a stronger option run on fast. "
            "Leave `tier` out in this chat. If the person wants Smart helpers, they can switch the chat to Smart.")


def _rank(tier: Any) -> int | None:
    return ORDER.index(tier) if tier in ORDER else None


def weakest(*tiers: Any) -> str | None:
    """The least capable of the named options given (None and unknown names ignored), else None."""
    known = [t for t in tiers if _rank(t) is not None]
    return max(known, key=_rank) if known else None


def cap(tasks: list, chat_tier: str | None, parent_tier: str | None = None,
        tiers: Mapping[str, str] | None = None) -> int:
    """Run each task stronger than ``chat_tier`` on ``chat_tier`` instead (``task["tier"]`` rewritten in place). A task's
    option is its ``tier``, else its parent's (``parent_tier``: core's default route is the parent's own model, which for
    a helper that started before the chat was switched to Fast can still be Smart). Returns how many tasks changed."""
    tiers = tiers_of(_delegation_config()) if tiers is None else tiers
    if chat_tier not in tiers or _rank(chat_tier) is None:
        return 0   # a chat on no named option, or one the plan no longer has: nothing to compare with
    changed = 0
    for t in tasks:
        if not isinstance(t, dict):
            continue
        want = t.get(PARAM) or parent_tier
        if _rank(want) is not None and _rank(want) < _rank(chat_tier):
            t[PARAM] = chat_tier
            changed += 1
    return changed


def picked(session_id: Any, home: Any = None) -> str | None:
    """The chat's own pick in the per-chat picker (sidecar model_choice.py's ``model_choices.json``), else None. Read at
    each spawn so a chat switched to Fast mid-run caps the helpers its running helpers start from then on."""
    if not session_id:
        return None
    import json
    import os
    from pathlib import Path
    path = Path(home or os.environ.get("HERMES_HOME") or "/opt/data") / ".hermes-cloud" / "model_choices.json"
    try:
        pick = json.loads(path.read_text(encoding="utf-8")).get(str(session_id))
    except (OSError, ValueError, AttributeError):
        return None
    tier = pick.get("tier") if isinstance(pick, dict) else None
    return tier if isinstance(tier, str) else None


# Said to the model only (never shown to people); plain words, no model ids or settings (owner rule: Vixi never names models).
_NO_SMART = ("Smart is not on this plan: if the person asks for a Smart helper, say so in one plain sentence (Smart helpers come "
             "with Plus and Pro) and run the work as fast.")


def _schema(tiers: Mapping[str, str]) -> dict[str, dict[str, Any]]:
    names = list(tiers)
    hints = "; ".join(f"{t} = {HINTS.get(t, 'a plan option')}" for t in names)
    note = f" {_NO_SMART}" if "smart" not in tiers and "fast" in tiers else ""
    same = " (a chat set to fast keeps every helper on fast)" if "fast" in tiers and len(names) > 1 else ""
    return {PARAM: {"type": "string", "enum": names,
                    "description": (f"How capable this helper is: {hints}. Omit for the same level as you{same}. Tell people "
                                    f"only Fast or Smart, never a model name, id or setting.{note}")}}


def make_provider() -> Any:
    """The ``vixi`` DelegationProvider (upstream ABC imported here: only the gateway has it)."""
    from agent.delegation_provider import DelegationProvider, DelegationRouteError

    class VixiDelegationProvider(DelegationProvider):
        @property
        def name(self) -> str:
            return BACKEND

        @property
        def display_name(self) -> str:
            return "Vixi"

        @property
        def summary(self) -> str:
            return "Each helper can run on one of the plan's named models (tier), else on its parent's model."

        def task_parameters(self, config: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
            tiers = tiers_of(config)
            return _schema(tiers) if tiers else {}

        def description(self, config: Mapping[str, Any]) -> str:
            if not tiers_of(config):
                return ""
            return ("Per task, `tier` picks how capable the helper is; give simple, repetitive or lookup work to the fast tier "
                    "and keep hard reasoning on smart.")

        def route_task(self, task: Mapping[str, Any], config: Mapping[str, Any]) -> dict[str, Any]:
            route = {k: v for k, v in config.items() if k != "service_tier"}   # the default strategy's route
            tier = task.get(PARAM)
            if tier in (None, ""):
                return route
            tiers = tiers_of(config)
            model = tiers.get(str(tier))
            if not model:   # the schema's enum already refuses this; a session built under another plan can still send it
                raise DelegationRouteError(f"'{tier}' is not available on this plan. Use one of: "
                                           f"{', '.join(tiers) or 'none (omit tier)'}.")
            for key in ("provider", "base_url", "api_key", "api_mode"):   # the tier's model runs on the parent's provider
                route.pop(key, None)
            return {**route, "model": model, "label": str(tier)}

    return VixiDelegationProvider()


def register(ctx: Any) -> bool:
    """Register the ``vixi`` backend; False on an upstream without pluggable delegation (fail soft)."""
    reg = getattr(ctx, "register_delegation_provider", None)
    if not callable(reg):
        return False
    try:
        reg(make_provider())
        return True
    except Exception:  # noqa: BLE001 - never blocks the plugin's other registrations
        log.warning("vixi delegation backend not registered", exc_info=True)
        return False
