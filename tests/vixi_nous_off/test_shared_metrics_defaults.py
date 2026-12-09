"""Vixi's shipped telemetry defaults: opt-in shared metrics go to Vixi's ingest, never Nous's.

Upstream's tests run with upstream's endpoint (tests/conftest.py ``_upstream_nous_defaults``); this directory
keeps Vixi's (vixi/UPSTREAM-EDITS.md). The ingest itself is tested in vixi/cloud/accounts (integration and e2e).
"""

from __future__ import annotations

import gzip
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from hermes_cli.config import get_config_path
from hermes_cli.config_defaults import DEFAULT_CONFIG
from hermes_cli.observability.shared_metrics_send_config import DEFAULT_ENDPOINT, resolve_send_config
from tools.managed_gateway_identity import CallRef, correlation_headers

VIXI = "https://app.tavix.dev/v1/telemetry"


def _shared(**values):
    return {"telemetry": {"shared_metrics": values}}


def _write_config(**values):
    path = get_config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = "".join(f"    {key}: {str(value).lower() if isinstance(value, bool) else value}\n"
                    for key, value in values.items())
    path.write_text(f"telemetry:\n  shared_metrics:\n{lines}", encoding="utf-8")


def test_the_default_endpoint_is_vixis():
    assert DEFAULT_ENDPOINT == VIXI
    assert DEFAULT_CONFIG["telemetry"]["shared_metrics"]["endpoint"] == VIXI
    assert "nousresearch" not in DEFAULT_ENDPOINT


def test_nothing_is_sent_without_consent():
    assert resolve_send_config({}).send is False
    assert resolve_send_config(_shared(enabled=True, send=False)).send is False


def test_consent_sends_to_vixi():
    resolved = resolve_send_config(_shared(enabled=True, send=True))
    assert resolved.send is True and resolved.endpoint == VIXI


def test_a_configured_endpoint_still_wins():
    resolved = resolve_send_config(_shared(enabled=True, send=True, endpoint="https://metrics.example.test/v1"))
    assert resolved.endpoint == "https://metrics.example.test/v1"


def test_connector_correlation_ids_follow_consent():
    call = CallRef(turn_id="turn-1", tool_call_id="call-1")
    _write_config(enabled=False, send=False)
    assert correlation_headers(call) == {}
    _write_config(enabled=True, send=True)
    headers = correlation_headers(call)
    assert headers["x-nous-hermes-turn"] == "turn-1" and headers["x-nous-hermes-tool-call"] == "call-1"


def test_every_surface_offers_while_undecided():
    """The web dashboard's banner, the desktop strip and the terminal offer show while consent reads undecided."""
    from hermes_cli.observability.shared_metrics_consent import consent_state
    from hermes_cli.web_routers.shared_metrics import _read_consent

    assert consent_state({})["decided"] is False
    assert _read_consent()["decided"] is False


def test_an_unsendable_endpoint_is_not_offered():
    from hermes_cli.observability.shared_metrics_consent import consent_state

    assert consent_state(_shared(endpoint="http://metrics.example.test/v1"))["decided"] is True  # plaintext: never sent


class _Ingest(BaseHTTPRequestHandler):
    packages: list = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if self.headers.get("Content-Encoding") == "gzip":
            raw = gzip.decompress(raw)
        self.packages.append(json.loads(raw))
        self.send_response(202)
        self.send_header("Content-Length", "0")
        self.end_headers()


def test_upstreams_sender_posts_a_package_the_vixi_ingest_accepts():
    """Upstream's transport against a local stand-in for the ingest (202 = stored). The real ingest is
    exercised with the same package shape in vixi/cloud/accounts tests/integration/ops-services.test.ts."""
    from hermes_cli.observability import shared_metrics_sender as sender

    _Ingest.packages = []
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Ingest)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        package = {"schema_version": "hermes.shared_metrics.v1", "package_id": "6c0c5f3e-2a8f-4c79-9a39-0f3e3d1b7a11",
                   "install_id": "f5c3e8a2-8d7f-4c3b-9d4f-0f3e3d1b7a12",
                   "period_start": "2026-12-05T00:00:00+00:00", "period_end": "2026-12-06T00:00:00+00:00",
                   "generated_at": "2026-12-06T00:00:01+00:00",
                   "resource": {"architecture": "arm64", "hermes_version": "1.0.0", "install_method": "git",
                                "os_family": "darwin"},
                   "metrics": [{"name": "hermes.sessions.started", "type": "counter", "dimensions": {}, "value": 3}]}
        # Over the gzip threshold, so the compressed path is exercised too.
        package["metrics"] *= 60
        response = sender._post(f"http://127.0.0.1:{server.server_address[1]}/v1/telemetry",
                                json.dumps(package).encode(), timeout=5)
    finally:
        server.shutdown()
    assert response.status == 202
    assert _Ingest.packages and _Ingest.packages[0]["package_id"] == package["package_id"]


def test_the_terminal_offer_names_vixi():
    from hermes_cli.observability import shared_metrics_consent as consent
    from vixi.backend.brand import rebrand_text

    assert consent.OFFER_CHOICES[0][0] == "Share with Vixi"
    assert "Sharing sends them to Vixi once a" in " ".join(consent._OFFER_DESCRIPTION.split()) and "Nous" not in consent._OFFER_DESCRIPTION
    assert rebrand_text("Shared metrics sent to Nous once a day.") == "Shared metrics sent to Vixi once a day."
