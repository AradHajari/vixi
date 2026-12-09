"""Guard: the prose the dashboard API serves says Vixi, and names Nous only as the Nous Portal service.

The web dashboard's Config, Keys, Channels, Plugins, Skills and System pages (and the desktop's settings) show
descriptions from these routes; vixi/backend/dashboard_copy.py brands them where they leave the server. Driven
through the real FastAPI app. The plugin catalog is the in-tree one (the test network fence blocks the live fetch),
so a catalog entry an upstream merge adds is checked too. Exceptions are listed with their reasons.
"""

from __future__ import annotations

import json
import re

import pytest
from fastapi.testclient import TestClient

from hermes_cli.web_server import _SESSION_TOKEN, app
from vixi.backend.brand import RULES_FILE
from vixi.backend.dashboard_copy import (
    HIDDEN_CONFIG_FIELDS, HIDDEN_ENV_VARS, ROUTES, _plugin_catalog, dashboard_text, is_official, record_names)

HERMES = re.compile(r"(?<![\w@./-])Hermes(?![\w-]|\s?-?\d)", re.ASCII)
NOUS = re.compile(r"\bNous\b(?! Portal)", re.ASCII)

# Keys whose values are names, not prose: a third-party plugin's title and maintainer are what it is called and
# who keeps it, and stay as published (an official entry's title is checked: it is the product's own).
NAME_KEYS = frozenset({"title", "maintainer", "name"})
# Third-party names and attributions inside catalog prose, removed before matching.
THIRD_PARTY = (
    "Nous-Girl",  # a VRM avatar asset's name (CGIC-AI/nous-girl-vrm)
    "Nous Atelier",  # a third-party desktop theme's name
    "Nous Research logo artwork",  # that theme's own disclaimer
    "Nous Research's own Contrastive Neuron Attribution",  # a paper's authors
    "Nous Research / Vixi ecosystem",  # a feed reader's subject
    "Nous Cloud",  # the upstream maker's hosted agents, named in a plugin's known issue
    "Nous Research's registered Desktop client configuration from the Nous Portal",  # the google plugin's data-flow disclosure
)

client = TestClient(app)
HEADERS = {"X-Hermes-Session-Token": _SESSION_TOKEN}


def _named(value, key="", path="", own=(), names=NAME_KEYS):
    """Values that name Hermes or Nous; ``own`` holds the enclosing records' own names, which their prose keeps."""
    if isinstance(value, str):
        if key in names:
            return
        text = value
        for name in (*own, *THIRD_PARTY):
            text = text.replace(name, "")
        if HERMES.search(text) or NOUS.search(text):
            yield f"{path}: {value[:160]}"
    elif isinstance(value, dict):
        own = (*record_names(value), *own)
        names = NAME_KEYS - {"title"} if is_official(value) else NAME_KEYS
        for k, item in value.items():
            yield from _named(item, k, f"{path}.{k}", own, names)
    elif isinstance(value, list):
        for i, item in enumerate(value):
            yield from _named(item, key, f"{path}[{i}]", own, names)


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


CASES = json.loads((RULES_FILE.parent / "copy-cases.json").read_text(encoding="utf-8"))["dashboard"]


@pytest.mark.parametrize(("text", "expected"), CASES["renamed"])
def test_dashboard_rules_name_nous_services_as_the_nous_portal(text, expected):
    assert dashboard_text(text) == expected


@pytest.mark.parametrize("text", CASES["kept"])
def test_dashboard_rules_keep_third_party_names(text):
    assert dashboard_text(text) == text


@pytest.mark.parametrize(("names", "text", "expected"), CASES["kept_names"])
def test_a_records_own_name_stays_in_its_prose(names, text, expected):
    assert dashboard_text(text, tuple(names)) == expected


def test_catalog_entries_keep_their_title_in_their_description():
    entry = {"name": "hermes-gazette", "title": "Hermes Gazette", "tier": "community", "maintainer": "Hermes Monitor",
             "description": "The Hermes Gazette — news for your Hermes agent. Hermes Monitor approved.",
             "capability_summary": "hermes-gazette (community, maintained by Hermes Monitor) The Hermes Gazette for Hermes."}
    data = _plugin_catalog({"entries": [entry]})["entries"][0]
    assert data["title"] == "Hermes Gazette" and data["maintainer"] == "Hermes Monitor"
    assert data["description"] == "The Hermes Gazette — news for your Vixi agent. Hermes Monitor approved."
    assert data["capability_summary"] == (
        "hermes-gazette (community, maintained by Hermes Monitor) The Hermes Gazette for Vixi.")


CATALOG = json.loads((RULES_FILE.parent / "copy-cases.json").read_text(encoding="utf-8"))["catalog"]["entries"]


@pytest.mark.parametrize(("entry", "title", "description"), CATALOG)
def test_official_entries_are_the_products_and_third_parties_keep_their_names(entry, title, description):
    """Shared with the desktop galleries (apps/desktop/src/vixi/catalog-copy.test.ts)."""
    served = _plugin_catalog({"entries": [dict(entry)]})["entries"][0]
    assert (served["title"], served["description"]) == (title, description)
    assert served["maintainer"] == entry["maintainer"]
