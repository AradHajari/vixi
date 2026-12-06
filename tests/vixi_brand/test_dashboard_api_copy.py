"""Guard: the prose the dashboard API serves says Vixi, and names Nous only as the Nous Portal service.

The web dashboard's Config, Keys, Channels, Plugins, Skills and System pages (and the desktop's settings) show
descriptions from these routes; vixi/backend/dashboard_copy.py brands them where they leave the server. Driven
through the real FastAPI app. The plugin catalog is the in-tree one (the test network fence blocks the live fetch),
so a catalog entry an upstream merge adds is checked too. Exceptions are listed with their reasons.
"""

from __future__ import annotations

import re

import pytest
from fastapi.testclient import TestClient

from hermes_cli.web_server import _SESSION_TOKEN, app
from vixi.backend.dashboard_copy import HIDDEN_CONFIG_FIELDS, HIDDEN_ENV_VARS, ROUTES

HERMES = re.compile(r"(?<![\w@./-])Hermes(?![\w-]|\s?-?\d)", re.ASCII)
NOUS = re.compile(r"\bNous\b(?! Portal)", re.ASCII)

# Keys whose values are names, not prose: plugin titles and maintainers are what the plugin is called and who
# keeps it (third parties), and stay as published.
NAME_KEYS = frozenset({"title", "maintainer", "name"})
# Third-party names and attributions inside catalog prose, removed before matching.
THIRD_PARTY = (
    "Nous-Girl",  # a VRM avatar asset's name (CGIC-AI/nous-girl-vrm)
    "Nous Atelier",  # a third-party desktop theme's name
    "Nous Research logo artwork",  # that theme's own disclaimer
    "Nous Research's own Contrastive Neuron Attribution",  # a paper's authors
    "Nous Research / Vixi ecosystem",  # a feed reader's subject
    "Nous Cloud",  # the upstream maker's hosted agents, named in a plugin's known issue
)

client = TestClient(app)
HEADERS = {"X-Hermes-Session-Token": _SESSION_TOKEN}


def _named(value, key="", path=""):
    if isinstance(value, str):
        if key in NAME_KEYS:
            return
        text = value
        for name in THIRD_PARTY:
            text = text.replace(name, "")
        if HERMES.search(text) or NOUS.search(text):
            yield f"{path}: {value[:160]}"
    elif isinstance(value, dict):
        for k, item in value.items():
            yield from _named(item, k, f"{path}.{k}")
    elif isinstance(value, list):
        for i, item in enumerate(value):
            yield from _named(item, key, f"{path}[{i}]")


@pytest.mark.parametrize("route", sorted(ROUTES))
def test_dashboard_api_prose_is_vixi(route):
    response = client.get(route, headers=HEADERS)
    if response.status_code != 200:
        pytest.skip(f"{route} answered {response.status_code} in this environment")
    data = response.json()
    for entry in data.get("entries", []) if isinstance(data, dict) else []:
        # The install prompt's summary opens with the plugin's name and maintainer (names, as above).
        head = f"{entry.get('name')} ({entry.get('tier')}, maintained by {entry.get('maintainer')})"
        if isinstance(entry.get("capability_summary"), str) and entry["capability_summary"].startswith(head):
            entry["capability_summary"] = entry["capability_summary"][len(head):]
    found = list(_named(data))
    assert found == [], f"{len(found)} values still name Hermes or Nous:\n" + "\n".join(found[:40])


def test_nous_free_tier_settings_are_not_offered():
    env = client.get("/api/env", headers=HEADERS).json()
    fields = client.get("/api/config/schema", headers=HEADERS).json()["fields"]
    assert not HIDDEN_ENV_VARS & set(env)
    assert not HIDDEN_CONFIG_FIELDS & set(fields)
    assert fields["nous.keepalive_interval_seconds"]["description"].startswith("Nous Portal")


def test_sign_in_commands_name_the_vixi_cli():
    """The provider cards' "Run this command" lines: our CLI is ``vixi``; another program's command is kept."""
    payload = client.get("/api/providers/oauth", headers=HEADERS).json()
    providers = payload.get("providers", payload) if isinstance(payload, dict) else payload
    commands = {p["id"]: p["cli_command"] for p in providers if isinstance(p, dict) and p.get("cli_command")}
    assert commands, "no provider card carries a command"
    assert not [c for c in commands.values() if c.split()[0] == "hermes"], commands
    assert commands.get("anthropic") == "vixi auth add anthropic"
    assert any(not c.startswith("vixi") for c in commands.values()), "a third-party CLI's command was renamed"


def test_names_and_keys_are_data():
    """Env var names (keys) and catalog titles stay as they are."""
    env = client.get("/api/env", headers=HEADERS).json()
    assert "TOOL_GATEWAY_USER_TOKEN" in env
    assert "Nous Portal subscriber" in env["TOOL_GATEWAY_USER_TOKEN"]["description"]
    catalog = client.get("/api/dashboard/plugins/catalog", headers=HEADERS).json()["entries"]
    assert any(entry.get("title", "").startswith("Hermes") for entry in catalog)
