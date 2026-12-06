"""``hermes debug share --nous`` in Vixi: nothing goes to Nous's diagnostics storage; the local report is named.

The default public summary and ``--local`` are upstream's, unchanged (vixi/backend/diagnostics.py).
"""

from __future__ import annotations

import argparse
from types import SimpleNamespace
from unittest.mock import patch

import pytest


def _args(**over):
    values = {"lines": 50, "expire": 1, "local": False, "nous": True, "yes": True, "no_redact": False}
    return SimpleNamespace(**(values | over))


@pytest.fixture
def no_upload():
    """Any attempt to reach Nous (or a paste service) fails the test."""
    with patch("hermes_cli.diagnostics_upload.share_to_nous", side_effect=AssertionError("uploaded to Nous")) as nous, \
         patch("hermes_cli.debug.upload_to_pastebin", side_effect=AssertionError("uploaded to a paste")) as paste:
        yield nous, paste


def test_nous_flag_uploads_nothing_and_names_the_local_report(no_upload, capsys):
    from hermes_cli.debug import run_debug_share

    run_debug_share(_args())

    out, err = capsys.readouterr()
    assert "not available in Vixi" in err and "Nothing was uploaded" in err
    assert "vixi debug share --local > vixi-debug.txt" in err
    assert "Nous-INTERNAL" not in out + err  # upstream's consent notice is not shown either
    no_upload[0].assert_not_called()


def test_local_still_wins_over_nous(no_upload, capsys):
    """Upstream lets --local win; it prints the report and sends nothing."""
    from hermes_cli.debug import run_debug_share

    with patch("hermes_cli.dump.run_dump"):
        run_debug_share(_args(local=True))
    out = capsys.readouterr().out
    assert "Collecting debug report" in out


@pytest.mark.parametrize("command", ["/debug nous", "/debug nous upload", "/debug upload nous"])
def test_slash_debug_nous_uploads_nothing(no_upload, capsys, command):
    from hermes_cli.debug import run_debug_slash

    run_debug_slash(command)
    err = capsys.readouterr().err
    assert "not available in Vixi" in err
    no_upload[0].assert_not_called()


def test_bare_slash_debug_notice_names_the_local_report(no_upload, capsys):
    from hermes_cli.debug import run_debug_slash

    run_debug_slash("/debug")
    out = capsys.readouterr().out
    assert "PUBLIC paste" in out and "Nothing was uploaded" in out
    assert "vixi debug share --local > vixi-debug.txt" in out and "--nous" not in out


def test_public_summary_hint_names_the_local_report(capsys):
    """After the (unchanged) public summary upload, the full-logs hint points at --local, not --nous."""
    from hermes_cli.debug import run_debug_share

    with patch("hermes_cli.dump.run_dump"), \
         patch("hermes_cli.debug.upload_to_pastebin", return_value="https://paste.rs/abc"), \
         patch("hermes_cli.debug._schedule_auto_delete"):
        run_debug_share(_args(nous=False))
    out = capsys.readouterr().out
    assert "https://paste.rs/abc" in out
    assert "vixi debug share --local" in out and "--nous" not in out


def test_usage_and_help_do_not_offer_nous(capsys):
    from hermes_cli.debug import run_debug
    from hermes_cli.subcommands.debug import build_debug_parser

    run_debug(SimpleNamespace(debug_command=None))
    usage = capsys.readouterr().out
    assert "--local" in usage and "--nous" not in usage and "Nous" not in usage

    parser = argparse.ArgumentParser(prog="hermes")
    build_debug_parser(parser.add_subparsers(dest="command"), cmd_debug=lambda args: None)
    debug = parser._subparsers._group_actions[0].choices["debug"]
    share = debug._subparsers._group_actions[0].choices["share"]
    text = debug.format_help() + share.format_help()
    assert "--nous" not in text and "Nous" not in text
    assert share.parse_args(["--nous"]).nous is True  # still parses, so the command can explain itself


@pytest.mark.parametrize("lang", ["en", "de", "ja", "zh"])
def test_gateway_debug_replies_name_the_local_report(lang):
    """The messaging gateway's /debug hints (bundled catalogs, every language) never send users to --nous."""
    from agent import i18n

    for key in ("gateway.debug.full_logs_hint", "gateway.debug.nous_refused"):
        text = i18n.t(key, lang=lang)
        assert "vixi debug share --local > vixi-debug.txt" in text and "--nous" not in text, (lang, key)


def test_gateway_notice_and_public_banner_name_the_local_report():
    from hermes_cli.debug import _GATEWAY_PRIVACY_NOTICE
    from hermes_cli.debug_summary import collect_public_summary

    assert "--nous" not in _GATEWAY_PRIVACY_NOTICE and "vixi debug share --local" in _GATEWAY_PRIVACY_NOTICE
    with patch("hermes_cli.dump.run_dump"):
        summary = collect_public_summary(log_lines=10)
    assert summary.startswith("[hermes debug share: PUBLIC SUMMARY")
    assert "--nous" not in summary and "vixi debug share --local" in summary


def test_public_paste_output_names_no_hermes_team(capsys):
    from hermes_cli.debug import run_debug_share

    with patch("hermes_cli.dump.run_dump"), \
         patch("hermes_cli.debug.upload_to_pastebin", return_value="https://paste.rs/abc"), \
         patch("hermes_cli.debug._schedule_auto_delete"):
        run_debug_share(_args(nous=False))
    out = capsys.readouterr().out
    assert "Share these links when you ask for help." in out and "Hermes team" not in out
