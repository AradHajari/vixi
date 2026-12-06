"""Remote Config in Vixi: no default config plane, so nothing reaches Nous's (config-config.nousresearch.com).

The file backend (config.yaml) stays the default; ``HERMES_CONFIG_BACKEND=remote`` needs a plane the operator
names in ``HERMES_CONFIG_REMOTE_URL`` and fails closed, before any credential is resolved, without one.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from plugins.config_backends.remote import client
from plugins.config_backends.remote.destination import CredentialDestinationError


def test_the_file_backend_is_the_default(monkeypatch):
    from hermes_cli.config_backend import get_config_backend

    monkeypatch.delenv("HERMES_CONFIG_BACKEND", raising=False)
    assert get_config_backend().name == "file"


def test_there_is_no_default_plane(monkeypatch):
    monkeypatch.delenv(client.URL_ENV, raising=False)
    assert client.DEFAULT_URL == ""
    assert client.base_url() == ""


def test_remote_mode_without_a_plane_sends_nothing(monkeypatch):
    monkeypatch.delenv(client.URL_ENV, raising=False)

    def no_token(home):
        raise AssertionError("resolved a plane credential")

    monkeypatch.setattr(client, "plane_token", no_token)
    with pytest.raises(CredentialDestinationError, match="HERMES_CONFIG_REMOTE_URL is not set"):
        client.request("GET", Path("/nonexistent"), "default")
    with pytest.raises(CredentialDestinationError, match="is not set"):
        client.bearer(Path("/nonexistent"))


def test_an_operator_plane_is_used(monkeypatch):
    monkeypatch.setenv(client.URL_ENV, "https://config.example.test/")
    assert client.base_url() == "https://config.example.test"
