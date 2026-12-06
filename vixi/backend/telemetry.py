"""Shared metrics in Vixi: no offer without somewhere to send.

Vixi ships no shared-metrics endpoint (``DEFAULT_ENDPOINT = ""``, vixi/UPSTREAM-EDITS.md), so "Share with ..."
would promise an upload that never happens. Every surface (the web dashboard's banner, the desktop's composer
strip, the terminal's offer) shows the offer only while ``consent_state`` reads ``decided: False``; with no
usable endpoint the state reads decided, upstream's own "nothing to ask" path. A user who configures
``telemetry.shared_metrics.endpoint`` gets upstream's offer back unchanged.
"""

from __future__ import annotations

from functools import wraps
from typing import Any, Callable


def offer_applies(raw_cfg: Any) -> bool:
    """True when a send consent could actually send: a configured (or default) endpoint that upstream's
    sender would accept. Mirrors ``resolve_send_config``'s endpoint resolution, read at call time."""
    from hermes_cli.observability import shared_metrics_send_config as send_config

    telemetry = raw_cfg.get("telemetry") if isinstance(raw_cfg, dict) else None
    section = telemetry.get("shared_metrics") if isinstance(telemetry, dict) else None
    endpoint = section.get("endpoint") if isinstance(section, dict) else None
    if not isinstance(endpoint, str) or not endpoint.strip():
        endpoint = send_config.DEFAULT_ENDPOINT
    endpoint = (endpoint or "").strip()
    return bool(endpoint) and send_config._endpoint_is_safe(endpoint)


def offered_only_when_sendable(consent_state: Callable[[Any], dict]) -> Callable[[Any], dict]:
    """Wrap upstream's ``consent_state``: without a usable endpoint the question reads answered (and never
    re-asked), so no surface offers it. The recorded ``enabled``/``send`` values are reported as they are."""

    @wraps(consent_state)
    def wrapper(raw_cfg: Any) -> dict:
        state = consent_state(raw_cfg)
        if offer_applies(raw_cfg):
            return state
        return {**state, "decided": True, "reask": False}

    return wrapper
