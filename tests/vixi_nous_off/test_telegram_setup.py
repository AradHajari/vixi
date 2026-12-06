"""Telegram "Create with QR" in Vixi: Nous's pairing service is never called; setup asks for a BotFather token.

Nous's service creates the bot and hands its token back through Nous, so the flow is off unless the user names
their own pairing service in ``TELEGRAM_ONBOARDING_URL`` (vixi/backend/telegram_setup.py).
"""

from __future__ import annotations

from unittest.mock import patch

import pytest

TOKEN = "123456789:ABCdefGHIjklMNOpqrSTUvwxYZ0123456789"


@pytest.fixture
def no_pairing_service(monkeypatch):
    monkeypatch.delenv("TELEGRAM_ONBOARDING_URL", raising=False)
    with patch("hermes_cli.telegram_managed_bot.httpx.post", side_effect=AssertionError("called the pairing service")), \
         patch("hermes_cli.telegram_managed_bot.httpx.get", side_effect=AssertionError("called the pairing service")):
        yield


def test_automatic_setup_contacts_nobody(no_pairing_service, capsys):
    from hermes_cli.telegram_managed_bot import auto_setup_telegram_bot_result

    assert auto_setup_telegram_bot_result() is None
    assert "not available in Vixi" in capsys.readouterr().out


def test_gateway_wizard_skips_the_qr_menu(no_pairing_service):
    from hermes_cli import gateway_setup_wizard

    with patch("hermes_cli.gateway.prompt", side_effect=AssertionError("offered the QR menu")):
        assert gateway_setup_wizard._telegram_auto_setup("TELEGRAM_BOT_TOKEN") == (False, None)


def test_setup_asks_for_the_botfather_token(no_pairing_service):
    from hermes_cli import setup_platforms

    with patch("hermes_cli.setup.prompt", return_value=TOKEN) as prompt:
        assert setup_platforms._obtain_telegram_token() == (TOKEN, None)
    assert [c.args[0] for c in prompt.call_args_list] == ["Telegram bot token"]  # no "[1] Automatic" choice


def test_dashboard_api_refuses_before_sending(no_pairing_service):
    from fastapi.testclient import TestClient

    from hermes_cli.web_server import _SESSION_HEADER_NAME, _SESSION_TOKEN, app

    client = TestClient(app)
    response = client.post("/api/messaging/telegram/onboarding/start", json={},
                           headers={_SESSION_HEADER_NAME: _SESSION_TOKEN})
    assert response.status_code == 404
    assert "not available in Vixi" in response.json()["detail"]


def test_a_users_own_pairing_service_brings_qr_back(monkeypatch):
    from hermes_cli import telegram_managed_bot

    monkeypatch.setenv("TELEGRAM_ONBOARDING_URL", "https://pairing.example.test")
    with patch.object(telegram_managed_bot, "create_pairing", return_value=None) as create:
        assert telegram_managed_bot.auto_setup_telegram_bot_result() is None
    create.assert_called_once_with("https://pairing.example.test")
