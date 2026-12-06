"""Private diagnostics uploads in Vixi: upstream's flow, sent to Vixi's service, never to Nous's storage.

With ``nousDiagnosticsUpload`` = ``"vixi"`` (shipped) ``vixi debug share --vixi`` (and ``--nous``), ``/debug vixi
upload`` and the desktop's ``diagnostics.share_nous`` upload the same force-redacted bundle to the Vixi API,
authenticated as the cloud agent or the signed-in account, against a real HTTP server here. Switched off,
nothing is uploaded and the local report is named (vixi/backend/diagnostics.py). The public summary and
``--local`` are upstream's, unchanged.
"""

from __future__ import annotations

import argparse
import gzip
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from unittest.mock import patch

import pytest


def _args(**over):
    values = {"lines": 50, "expire": 1, "local": False, "nous": True, "yes": True, "no_redact": False}
    return SimpleNamespace(**(values | over))


class _VixiDiagnostics(BaseHTTPRequestHandler):
    """The Vixi accounts service's two diagnostics endpoints, as far as the client can tell."""

    seen: dict = {}

    def log_message(self, *args):  # quiet
        pass

    def _json(self, status: int, body: dict) -> None:
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length))
        self.seen["auth"] = self.headers.get("Authorization")
        self.seen["request"] = body
        if self.headers.get("Authorization") != "Bearer vxi_agent_token":
            return self._json(401, {"error": "unauthorized"})
        host = f"http://{self.server.server_address[0]}:{self.server.server_address[1]}"
        self._json(200, {"id": "0b9f6c1e-1111-4222-8333-944455556666",
                         "uploadUrl": f"{host}/api/diagnostics/uploads/0b9f?token=vdu_x",
                         "viewUrl": f"{host}/admin/diagnostics/0b9f", "expiresAt": "2027-01-05T00:00:00.000Z",
                         "retentionDays": 30})

    def do_PUT(self):
        length = int(self.headers.get("Content-Length") or 0)
        self.seen["put_type"] = self.headers.get("Content-Type")
        self.seen["bundle"] = json.loads(gzip.decompress(self.rfile.read(length)))
        self._json(200, {"ok": True})


@pytest.fixture
def vixi_service(monkeypatch):
    _VixiDiagnostics.seen = {}
    server = ThreadingHTTPServer(("127.0.0.1", 0), _VixiDiagnostics)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("VIXI_API_URL", f"http://127.0.0.1:{server.server_address[1]}")
    monkeypatch.setenv("VIXI_INSTANCE_TOKEN", "vxi_agent_token")
    monkeypatch.delenv("HERMES_DIAGNOSTICS_BASE_URL", raising=False)
    with patch("hermes_cli.dump.run_dump"):
        yield _VixiDiagnostics.seen
    server.shutdown()


@pytest.fixture
def switched_off(monkeypatch):
    from vixi.backend import switches

    monkeypatch.setitem(switches.SWITCHES, "nousDiagnosticsUpload", False)
    with patch("hermes_cli.diagnostics_upload.share_to_nous", side_effect=AssertionError("uploaded")) as nous, \
         patch("hermes_cli.debug.upload_to_pastebin", side_effect=AssertionError("uploaded to a paste")) as paste:
        yield nous, paste


def test_vixi_flag_uploads_the_redacted_bundle_to_vixi(vixi_service, capsys):
    from hermes_cli.debug import run_debug_share

    run_debug_share(_args())
    out = capsys.readouterr().out
    assert vixi_service["auth"] == "Bearer vxi_agent_token"
    assert vixi_service["request"]["contentType"] == "application/gzip" and vixi_service["request"]["sizeBytes"] > 0
    assert vixi_service["put_type"] == "application/gzip"
    assert vixi_service["bundle"]["format"] == "hermes-debug-share/1" and vixi_service["bundle"]["redacted"] is True
    assert "Vixi's private diagnostics storage" in out and "viewable only by Vixi staff" in out
    assert "deleted after 30 days" in out and "Report ID  0b9f6c1e" in out and "2027-01-05" in out
    assert "Nous" not in out


def test_desktop_send_diagnostics_goes_to_vixi(vixi_service):
    """The desktop's "Send diagnostics" RPC (``diagnostics.share_nous``) calls this same client."""
    from hermes_cli.debug import build_nous_bundle, collect_share_bundle
    from hermes_cli.diagnostics_upload import share_to_nous

    res = share_to_nous(build_nous_bundle(collect_share_bundle(log_lines=20), redact=True))
    assert res["id"].startswith("0b9f6c1e") and res["viewUrl"].endswith("/admin/diagnostics/0b9f")
    assert vixi_service["bundle"]["redacted"] is True


def test_signed_out_local_install_uploads_nothing(monkeypatch, capsys):
    from hermes_cli.debug import run_debug_share

    for name in ("VIXI_API_URL", "VIXI_INSTANCE_TOKEN", "HERMES_DIAGNOSTICS_BASE_URL"):
        monkeypatch.delenv(name, raising=False)
    with patch("hermes_cli.dump.run_dump"), patch("hermes_cli.diagnostics_upload.put_bundle",
                                                  side_effect=AssertionError("uploaded")), \
            pytest.raises(SystemExit):
        run_debug_share(_args())
    err = capsys.readouterr().err
    assert "Nothing was uploaded" in err and "Sign in to your Vixi account" in err


@pytest.mark.parametrize("command", ["/debug vixi", "/debug nous"])
def test_bare_slash_vixi_shows_the_notice_and_uploads_nothing(vixi_service, capsys, command):
    from hermes_cli.debug import run_debug_slash

    run_debug_slash(command)
    out = capsys.readouterr().out
    assert "viewable only by Vixi staff" in out and "/debug vixi upload" in out
    assert "request" not in vixi_service


def test_slash_vixi_upload_uploads(vixi_service, capsys):
    from hermes_cli.debug import run_debug_slash

    run_debug_slash("/debug vixi upload")
    assert vixi_service["bundle"]["format"] == "hermes-debug-share/1"
    assert "Report ID" in capsys.readouterr().out


def test_help_offers_vixi_not_nous(capsys):
    from hermes_cli.debug import run_debug
    from hermes_cli.subcommands.debug import build_debug_parser

    run_debug(SimpleNamespace(debug_command=None))
    usage = capsys.readouterr().out
    assert "--vixi" in usage and "--nous" not in usage and "Nous" not in usage

    parser = argparse.ArgumentParser(prog="hermes")
    build_debug_parser(parser.add_subparsers(dest="command"), cmd_debug=lambda args: None)
    debug = parser._subparsers._group_actions[0].choices["debug"]
    share = debug._subparsers._group_actions[0].choices["share"]
    text = debug.format_help() + share.format_help()
    assert "--vixi" in text and "Vixi staff" in text
    assert "--nous" not in text and "Nous" not in text
    assert share.parse_args(["--vixi"]).nous is True and share.parse_args(["--nous"]).nous is True


@pytest.mark.parametrize("lang", ["en", "de", "ja", "zh"])
def test_gateway_debug_replies_name_vixi(lang):
    """The messaging gateway's /debug hints (bundled catalogs, every language) never send users to --nous."""
    from agent import i18n

    for key in ("gateway.debug.full_logs_hint", "gateway.debug.nous_refused"):
        text = i18n.t(key, lang=lang)
        assert "vixi debug share --vixi" in text and "--nous" not in text, (lang, key)


def test_gateway_notice_and_public_banner_name_vixi():
    from hermes_cli.debug import _GATEWAY_PRIVACY_NOTICE
    from hermes_cli.debug_summary import collect_public_summary

    assert "--nous" not in _GATEWAY_PRIVACY_NOTICE and "vixi debug share --vixi" in _GATEWAY_PRIVACY_NOTICE
    with patch("hermes_cli.dump.run_dump"):
        summary = collect_public_summary(log_lines=10)
    assert summary.startswith("[hermes debug share: PUBLIC SUMMARY")
    assert "--nous" not in summary and "vixi debug share --vixi" in summary


def test_public_summary_hint_names_vixi(capsys):
    from hermes_cli.debug import run_debug_share

    with patch("hermes_cli.dump.run_dump"), \
         patch("hermes_cli.debug.upload_to_pastebin", return_value="https://paste.rs/abc"), \
         patch("hermes_cli.debug._schedule_auto_delete"):
        run_debug_share(_args(nous=False))
    out = capsys.readouterr().out
    assert "https://paste.rs/abc" in out and "Hermes team" not in out
    assert "vixi debug share --vixi" in out and "--nous" not in out


# ── switched off ───────────────────────────────────────────────────────────────────────────────────

def test_off_nous_flag_uploads_nothing_and_names_the_local_report(switched_off, capsys):
    from hermes_cli.debug import run_debug_share

    run_debug_share(_args())
    out, err = capsys.readouterr()
    assert "not available in Vixi" in err and "Nothing was uploaded" in err
    assert "vixi debug share --local > vixi-debug.txt" in err
    assert "Nous-INTERNAL" not in out + err
    switched_off[0].assert_not_called()


def test_off_local_still_wins(switched_off, capsys):
    from hermes_cli.debug import run_debug_share

    with patch("hermes_cli.dump.run_dump"):
        run_debug_share(_args(local=True))
    assert "Collecting debug report" in capsys.readouterr().out


@pytest.mark.parametrize("command", ["/debug nous", "/debug nous upload", "/debug vixi upload"])
def test_off_slash_private_upload_uploads_nothing(switched_off, capsys, command):
    from hermes_cli.debug import run_debug_slash

    run_debug_slash(command)
    assert "not available in Vixi" in capsys.readouterr().err
    switched_off[0].assert_not_called()


def test_off_copy_names_the_local_report(switched_off, capsys):
    from hermes_cli.debug import run_debug, run_debug_slash
    from vixi.backend import diagnostics

    run_debug_slash("/debug")
    out = capsys.readouterr().out
    assert "PUBLIC paste" in out and "vixi debug share --local > vixi-debug.txt" in out and "--nous" not in out
    run_debug(SimpleNamespace(debug_command=None))
    usage = capsys.readouterr().out
    assert "--local" in usage and "--nous" not in usage and "--vixi" not in usage
    assert "vixi debug share --local" in diagnostics.gateway_notice(diagnostics._GATEWAY_NOTICE_NOUS)
