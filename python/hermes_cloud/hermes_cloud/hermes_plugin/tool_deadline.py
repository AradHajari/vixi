"""A tool that waits for a person can declare the time it needs (QA round 2 F8).

Upstream cuts every tool call off after 420 s (tool_executor ``_DEFAULT_CONCURRENT_TOOL_TIMEOUT_S``): the model gets
``tool_timeout``, the worker is interrupted, and the secure sheet a ``request_credential`` or ``browser_vault
save_login`` call was waiting on was cancelled at 7 min instead of after the 10 minutes it promises (measured on
staging: cancelled at 7m01s, then the model asked again and a new sheet popped up). The registry entry's
``execution_timeout`` is upstream's seam for this (``_extend_tool_timeout`` takes the larger of the two); the plugin
context's ``register_tool`` has no such argument, so it is set on the entry. Stdlib only; fail-soft.
"""
from __future__ import annotations


def extend(ctx, name: str, seconds: float) -> bool:
    """Raise tool ``name``'s deadline to at least ``seconds``; True when its registry entry was found."""
    try:
        from tools.registry import registry
        scope = getattr(getattr(ctx, "_manager", None), "scope_key", None)
        entry = registry.snapshot_registration(name, scope=scope) or registry.get_entry(name)
        if entry is None:
            return False
        entry.execution_timeout = max(float(seconds), float(entry.execution_timeout or 0))
        return True
    except Exception:  # noqa: BLE001 - an older gateway keeps its 420 s
        return False
