"""Guard: the chat replies the backend writes for a failed session or turn say Vixi, and the commands they
cite read ``vixi <subcommand>``.

The terminal UI, the desktop and the dashboard chat show ``tui_gateway/user_messages.py`` text verbatim; the
messaging gateway replies with ``_resolution_failure_reply``. Both quote the provider resolver's own sentence
("Hermes is not connected to any AI provider yet. Run `hermes model`…"), raised here by the real resolver.
"""

from __future__ import annotations

import re

import pytest

from gateway.config import Platform
from gateway.run_turn_runner import _resolution_failure_reply
from hermes_cli.auth import AuthError, resolve_provider
from tui_gateway import user_messages

HERMES = re.compile(r"(?<![\w@./~-])[Hh]ermes(?![\w-]|\s?-?\d)", re.ASCII)

BRANDED_NO_PROVIDER = (
    "Vixi is not connected to any AI provider yet. Run `vixi model` to pick one, type `/login` in chat, "
    "or add a key with `vixi auth add <provider>`. (Advanced: put an API key such as OPENROUTER_API_KEY in "
    "{home}/.env.)")


@pytest.fixture
def no_provider(monkeypatch):
    """The resolver's own error when nothing is configured (no keys, no AWS chain, Vixi's no free tier)."""
    monkeypatch.setattr("agent.bedrock_adapter.has_aws_credentials", lambda env=None, **_kw: False)
    with pytest.raises(AuthError) as raised:
        resolve_provider("auto")
    assert raised.value.code == "no_provider_configured"
    assert str(raised.value).startswith("Hermes is not connected"), "the exception itself stays upstream's"
    return raised.value


def _branded():
    from hermes_constants import display_hermes_home

    return BRANDED_NO_PROVIDER.format(home=display_hermes_home())


def _replies():
    yield user_messages.agent_init_failed_message("Timed out waiting for auth store lock")
    yield user_messages.AGENT_STILL_STARTING
    yield user_messages.AGENT_MISSING_FOR_TURN
    yield user_messages.busy_message("undo")
    yield user_messages.resume_failed_message("Hermes could not read it")
    for code in (*user_messages._TURN_ERROR_CODE_COPY, "local_runtime_unavailable"):
        for recoverable in (True, False):
            yield user_messages.turn_error_text("boom", {"code": code, "retryable": recoverable}, recoverable=recoverable)
    for layer in user_messages._TURN_ERROR_LAYER_COPY:
        yield user_messages.turn_error_text("boom", {"layer": layer})


@pytest.mark.parametrize("reply", list(_replies()))
def test_chat_replies_say_vixi(reply):
    assert not HERMES.search(reply), reply


def test_an_init_failure_quotes_the_branded_resolver_sentence(no_provider):
    message = user_messages.agent_init_failed_message(no_provider)
    assert message == ("Vixi could not start the assistant for this session. Details: " + _branded().rstrip(". ")
                       + ". Check the model and provider with /model, or run `vixi setup` in a terminal to reconfigure.")


def test_the_messaging_reply_quotes_the_branded_resolver_sentence(no_provider):
    assert _resolution_failure_reply(no_provider, Platform.TELEGRAM) == (f"⚠️ {_branded()}", "auth_permanent", False)

