"""Benchmark-only ablation switches (docs/benchmarks/ABLATIONS.md). Stdlib only; never set in the product.

``VIXI_ABLATION`` = comma-separated keys, read INSIDE the instance by config_init.py / 010-vixi / boot_init.py (boot) and by
this plugin (load). Unset or empty = nothing here has any effect: every function below returns the empty answer and the
callers take their normal path. Only benchmarks/lib/adapter.py ever sets the variable (from ``--ablation``).

This file exists twice, byte for byte: here (the plugin, /opt/hermes-cloud/plugin/) and in
images/hermes-user/rootfs/opt/hermes-cloud/ (boot scripts, /opt/hermes-cloud/); tests keep them identical and equal to
benchmarks/lib/schema.py ABLATIONS.
"""
from __future__ import annotations

import os

ENV = "VIXI_ABLATION"
NO_MEMORY, NO_SWARM, NO_SKILLS, UPSTREAM_PROMPT = "no-memory", "no-swarm", "no-skills", "upstream-prompt"
KEYS = (NO_MEMORY, NO_SWARM, NO_SKILLS, UPSTREAM_PROMPT)

# Tools each key removes from the model's reach (registered by name or by toolset; used to trim SOUL.md lines that teach them).
TOOLS = {
    NO_MEMORY: ("memory_tree", "memory"),
    NO_SWARM: ("delegate_task", "wake_me", "board_read", "board_post", "claim", "handoff", "send_to", "wait_for_message",
               "ask_user", "sessions_list", "session_send", "session_watch", "run_save_workflow"),
    NO_SKILLS: ("skill_find", "skill_edit", "skill_tool", "skill_view", "skills_list", "skill_manage"),
}
# Upstream toolsets added to agent.disabled_toolsets (subtracted last by every resolver, so `-t` cannot bring them back).
DISABLED_TOOLSETS = {
    NO_MEMORY: ("memory",),
    NO_SWARM: ("delegation", "hermes_cloud_swarm"),
    NO_SKILLS: ("skills",),
}


class AblationError(ValueError):
    pass


def parse(raw: str | None) -> frozenset[str]:
    """The keys in ``raw`` (comma or whitespace separated). An unknown key raises :class:`AblationError`."""
    keys = [k.strip() for k in str(raw or "").replace(" ", ",").split(",") if k.strip()]
    bad = [k for k in keys if k not in KEYS]
    if bad:
        raise AblationError(f"unknown ablation key(s) {', '.join(map(repr, bad))}; valid: {', '.join(KEYS)}")
    return frozenset(keys)


def active(environ=None, strict: bool = False) -> frozenset[str]:
    """The keys set in the environment. ``strict`` (boot scripts: refuse to start) raises on an unknown key; otherwise
    (the plugin: config_init already refused) unknown keys are ignored."""
    raw = (environ if environ is not None else os.environ).get(ENV, "")
    if strict:
        return parse(raw)
    try:
        return parse(raw)
    except AblationError:
        return frozenset(k for k in str(raw).replace(" ", ",").split(",") if k.strip() in KEYS)


def is_on(key: str, environ=None) -> bool:
    return key in active(environ)


def dropped_tools(environ=None) -> frozenset[str]:
    """Tool names the active keys take away."""
    return frozenset(t for k in active(environ) for t in TOOLS.get(k, ()))


def disabled_toolsets(environ=None) -> tuple[str, ...]:
    return tuple(ts for k in KEYS if k in active(environ) for ts in DISABLED_TOOLSETS.get(k, ()))
