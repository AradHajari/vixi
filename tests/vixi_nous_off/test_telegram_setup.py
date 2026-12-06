"""Telegram "Create with QR" in Vixi: upstream's client talks to Vixi's pairing service, never Nous's.

With ``nousTelegramSetup`` = ``"vixi"`` the CLI, the setup wizard and the dashboard API resolve the pairing service
to the Vixi API host (a cloud agent's ``VIXI_API_URL``, else the Vixi account host); ``TELEGRAM_ONBOARDING_URL``
still wins. Switched off, every surface asks for a BotFather token and contacts nobody
(vixi/backend/telegram_setup.py). The service itself is tested in vixi/cloud/accounts (integration and e2e).
"""

from __future__ import annotations

from unittest.mock import patch

import pytest

TOKEN = "123456789:ABCdefGHIjklMNOpqrSTUvwxYZ0123456789"
NOUS = "https://setup.hermes-agent.nousresearch.com"


@pytest.fixture
def cloud_agent(monkeypatch):
    monkeypatch.delenv("TELEGRAM_ONBOARDING_URL", raising=False)
    monkeypatch.setenv("VIXI_API_URL", "https://app.vixi.test")
    monkeypatch.setenv("VIXI_INSTANCE_TOKEN", "vxi_test")


@pytest.fixture
def switched_off(monkeypatch):
    from vixi.backend import switches

    monkeypatch.setitem(switches.SWITCHES, "nousTelegramSetup", False)
    monkeypatch.delenv("TELEGRAM_ONBOARDING_URL", raising=False)
    with patch("hermes_cli.telegram_managed_bot.httpx.post", side_effect=AssertionError("called a pairing service")), \
         patch("hermes_cli.telegram_managed_bot.httpx.get", side_effect=AssertionError("called a pairing service")):
        yield


def test_vixi_is_the_default_switch():
    from vixi.backend import switches

    assert switches.SWITCHES["nousTelegramSetup"] == "vixi"
    assert switches.vixi_service_on("nousTelegramSetup") and not switches.nous_service_on("nousTelegramSetup")


def test_cli_pairs_through_vixi(cloud_agent):
    from hermes_cli import telegram_managed_bot

    with patch.object(telegram_managed_bot.httpx, "post") as post:
        post.return_value.status_code = 503
        assert telegram_managed_bot.auto_setup_telegram_bot_result() is None
    assert post.call_args.args[0] == "https://app.vixi.test/v1/telegram/pairings"
    assert NOUS not in str(post.call_args)


def test_a_local_install_pairs_through_the_vixi_account_host(monkeypatch):
    from hermes_cli import telegram_managed_bot

    for name in ("TELEGRAM_ONBOARDING_URL", "VIXI_API_URL", "VIXI_INSTANCE_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("VIXI_ACCOUNT_URL", "https://staging-app.vixi.test")
    assert telegram_managed_bot._api_url() == "https://staging-app.vixi.test"
    monkeypatch.delenv("VIXI_ACCOUNT_URL")
    assert telegram_managed_bot._api_url() == "https://app.tavix.dev"


def test_dashboard_api_uses_vixi(cloud_agent):
    from hermes_cli import web_server_messaging

    assert web_server_messaging._telegram_onboarding_base_url() == "https://app.vixi.test"


def test_a_users_own_pairing_service_wins(cloud_agent, monkeypatch):
    from hermes_cli import telegram_managed_bot, web_server_messaging

    monkeypatch.setenv("TELEGRAM_ONBOARDING_URL", "https://pairing.example.test")
    assert telegram_managed_bot._api_url() == "https://pairing.example.test"
    assert web_server_messaging._telegram_onboarding_base_url() == "https://pairing.example.test"
    with patch.object(telegram_managed_bot, "create_pairing", return_value=None) as create:
        assert telegram_managed_bot.auto_setup_telegram_bot_result() is None
    create.assert_called_once_with("https://pairing.example.test")


def test_switched_off_automatic_setup_contacts_nobody(switched_off, capsys):
    from hermes_cli.telegram_managed_bot import auto_setup_telegram_bot_result

    assert auto_setup_telegram_bot_result() is None
    assert "not available" in capsys.readouterr().out


def test_switched_off_gateway_wizard_skips_the_qr_menu(switched_off):
    from hermes_cli import gateway_setup_wizard

    with patch("hermes_cli.gateway.prompt", side_effect=AssertionError("offered the QR menu")):
        assert gateway_setup_wizard._telegram_auto_setup("TELEGRAM_BOT_TOKEN") == (False, None)


def test_switched_off_setup_asks_for_the_botfather_token(switched_off):
    from hermes_cli import setup_platforms

    with patch("hermes_cli.setup.prompt", return_value=TOKEN) as prompt:
        assert setup_platforms._obtain_telegram_token() == (TOKEN, None)
    assert [c.args[0] for c in prompt.call_args_list] == ["Telegram bot token"]  # no "[1] Automatic" choice


def test_switched_off_dashboard_api_refuses_before_sending(switched_off):
    from fastapi.testclient import TestClient

    from hermes_cli.web_server import _SESSION_HEADER_NAME, _SESSION_TOKEN, app

    client = TestClient(app)
    response = client.post("/api/messaging/telegram/onboarding/start", json={},
                           headers={_SESSION_HEADER_NAME: _SESSION_TOKEN})
    assert response.status_code == 404
    assert "not available" in response.json()["detail"]
