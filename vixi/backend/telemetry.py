"""Shared metrics in Vixi: sent to Vixi's own ingest, offered only when they can be sent.

Upstream's opt-in shared metrics (aggregate counters, an anonymous install id, no content) go to Vixi's ingest
(``DEFAULT_ENDPOINT = "https://app.tavix.dev/v1/telemetry"``, vixi/cloud/accounts ``src/lib/telemetry.ts``,
which keeps only daily totals per metric) instead of Nous's, and only after the person chooses "Share". Every
surface (the web dashboard's banner, the desktop's composer strip, the terminal's offer) shows the offer only
while ``consent_state`` reads ``decided: False``; a configured endpoint upstream's sender would refuse (plain
HTTP to a remote host, say) reads decided, upstream's own "nothing to ask" path, so no surface promises an upload
that never happens.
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


def vixi_offer_copy(namespace: dict) -> None:
    """The terminal offer's choices and description name Vixi as the destination (copy-rules.json
    ``metrics-vixi``), set once when ``shared_metrics_consent`` loads."""
    from vixi.backend.brand import rebrand_text

    namespace["OFFER_CHOICES"] = tuple((rebrand_text(label), enabled, send)
                                       for label, enabled, send in namespace["OFFER_CHOICES"])
    namespace["_OFFER_DESCRIPTION"] = rebrand_text(namespace["_OFFER_DESCRIPTION"])
