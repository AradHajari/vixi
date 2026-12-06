"""Vixi's shipped telemetry defaults: nothing goes to Nous unless the user names an endpoint.

Upstream's tests run with upstream's endpoint (tests/conftest.py ``_upstream_nous_defaults``); this
directory keeps Vixi's (vixi/UPSTREAM-EDITS.md).
"""

from __future__ import annotations

from hermes_cli.config import get_config_path
from hermes_cli.config_defaults import DEFAULT_CONFIG
from hermes_cli.observability.shared_metrics_send_config import DEFAULT_ENDPOINT, resolve_send_config
from tools.managed_gateway_identity import CallRef, correlation_headers


def _shared(**values):
    return {"telemetry": {"shared_metrics": values}}


def _write_config(**values):
    path = get_config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = "".join(f"    {key}: {str(value).lower() if isinstance(value, bool) else value}\n"
                    for key, value in values.items())
    path.write_text(f"telemetry:\n  shared_metrics:\n{lines}", encoding="utf-8")


def test_there_is_no_default_endpoint():
    assert DEFAULT_ENDPOINT == ""
    assert DEFAULT_CONFIG["telemetry"]["shared_metrics"]["endpoint"] == ""


def test_consent_without_an_endpoint_sends_nothing():
    for endpoint in (None, "", "   "):
        values = {"enabled": True, "send": True} | ({} if endpoint is None else {"endpoint": endpoint})
        resolved = resolve_send_config(_shared(**values))
        assert resolved.enabled is True and resolved.send is False, endpoint


def test_consent_with_a_configured_endpoint_sends():
    resolved = resolve_send_config(_shared(enabled=True, send=True, endpoint="https://metrics.example.test/v1"))
    assert resolved.send is True and resolved.endpoint == "https://metrics.example.test/v1"


def test_connector_correlation_ids_follow_effective_consent():
    """The ids ride on connector requests only when telemetry is actually sent (upstream's rule);
    with no endpoint configured, consent alone does not send them."""
    call = CallRef(turn_id="turn-1", tool_call_id="call-1")
    _write_config(enabled=True, send=True)
    assert correlation_headers(call) == {}
    _write_config(enabled=True, send=True, endpoint="https://metrics.example.test/v1")
    headers = correlation_headers(call)
    assert headers["x-nous-hermes-turn"] == "turn-1" and headers["x-nous-hermes-tool-call"] == "call-1"
