"""The Vixi copy rules as the Python backend applies them (vixi/backend/brand.py).

The expectations in vixi/brand/copy-cases.json are shared with the renderer's node tests
(vixi/desktop/brand-transform.test.mjs), so both layers rename exactly the same text.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field

import pytest

from vixi.backend import brand
from vixi.backend.identity import UPSTREAM_IDENTITY_LEAD, brand_default_soul, vixi_identity

CASES = json.loads((brand.RULES_FILE.parent / "copy-cases.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize(("text", "expected"), CASES["renamed"])
def test_renames_the_product_like_the_renderer(text, expected):
    assert brand.rebrand_text(text) == expected


@pytest.mark.parametrize("text", CASES["kept"])
def test_keeps_models_identifiers_paths_and_third_parties_like_the_renderer(text):
    assert brand.rebrand_text(text) == text


@pytest.mark.parametrize(("text", "expected"), CASES["python"]["renamed"])
def test_python_only_rules_repoint_docs_links_and_keep_their_page(text, expected):
    assert brand.rebrand_text(text) == expected


@pytest.mark.parametrize("text", CASES["python"]["kept"])
def test_python_keeps_nous_portal_as_a_provider_name(text):
    """The renderer rewords Nous account copy; the Python side still lists Nous Portal as a provider."""
    assert brand.rebrand_text(text) == text


def test_box_rows_keep_their_width():
    row = "│             ☤ Hermes Agent Setup Wizard                │"
    branded = brand.rebrand_text(row)
    assert "Vixi Setup Wizard" in branded
    assert len(branded) == len(row) and branded.endswith("│")


def test_catalog_values_change_and_keys_never_do():
    catalog = {"gateway.Hermes.header": "📖 **Hermes Commands**", "cli.plain": "no brand here"}
    assert brand.rebrand_catalog(catalog) == {
        "gateway.Hermes.header": "📖 **Vixi Commands**", "cli.plain": "no brand here"}


def test_schema_descriptions_are_branded_in_place_and_names_are_not():
    schema = {"name": "Hermes_tool", "description": "Hermes tool", "parameters": {
        "type": "object", "properties": {"description": {"type": "string", "description": "Hermes field"},
                                         "mode": {"type": "string", "enum": ["Hermes"]}}}}
    assert brand.rebrand_schema(schema) is schema
    assert schema["name"] == "Hermes_tool" and schema["description"] == "Vixi tool"
    props = schema["parameters"]["properties"]
    assert props["description"]["description"] == "Vixi field" and props["mode"]["enum"] == ["Hermes"]


def test_rebrand_names_brands_constants_and_function_output():
    namespace = {"NOTE": "Hermes delivers it", "HINTS": {"tui": "the Hermes TUI"},
                 "line": lambda name: f"Active Hermes profile: {name}"}
    brand.rebrand_names(namespace, ("NOTE", "HINTS", "line"))
    assert namespace["NOTE"] == "Vixi delivers it"
    assert namespace["HINTS"] == {"tui": "the Vixi TUI"}
    assert namespace["line"]("default") == "Active Vixi profile: default"


def test_rebrand_names_refuses_a_name_upstream_renamed():
    with pytest.raises(KeyError, match="upstream renamed it"):
        brand.rebrand_names({}, ("GONE",))
    with pytest.raises(KeyError, match="upstream renamed it"):
        brand.rebrand_call_args({}, ("gone",))


def test_call_args_brand_prose_but_not_values():
    seen = []
    namespace = {"prompt": lambda question, default="", description=None: seen.append((question, default, description))}
    brand.rebrand_call_args(namespace, ("prompt",))
    namespace["prompt"]("Name your Hermes?", default="Hermes", description="Hermes uses it")
    assert seen == [("Name your Vixi?", "Hermes", "Vixi uses it")]


def test_record_fields_are_branded_in_place():
    @dataclass
    class Entry:
        dashboard_description: str = "Use Hermes from Slack."
        notes: dict = field(default_factory=lambda: {"x": "Hermes note"})
        label: str = "Hermes"

    entry = Entry()
    brand.rebrand_fields(entry, ("dashboard_description", "notes"))
    assert entry.dashboard_description == "Use Vixi from Slack."
    assert entry.notes == {"x": "Vixi note"} and entry.label == "Hermes"


def test_identity_swaps_only_the_lead_sentence():
    spec = " Be direct: match the length of your reply to the weight of the ask."
    assert vixi_identity(UPSTREAM_IDENTITY_LEAD + spec) == "You are Vixi, built by Vixi AI." + spec


def test_identity_fails_loudly_when_upstream_rewords_the_lead():
    with pytest.raises(ValueError, match="update vixi/backend/identity.py"):
        vixi_identity("You are Hermes, an agent.")


def test_default_soul_upgrades_upstreams_untouched_seed_and_its_ascii_variant():
    upstream = UPSTREAM_IDENTITY_LEAD + " Plain claims — over adjectives."
    default, legacy = brand_default_soul(upstream, ("older seed",))
    assert default.startswith("You are Vixi, built by Vixi AI.")
    assert legacy == ("older seed", upstream, upstream.replace("—", "--"))


def test_command_example_tables_keep_their_description_column():
    table = ("Examples:\n"
             "    hermes                        Start interactive chat\n"
             "    hermes chat -q \"Hello\"        Single query mode\n"
             "    hermes -s hermes-agent-dev,github-auth\n")
    branded = brand.rebrand_text(table)
    assert branded == ("Examples:\n"
                       "    vixi                          Start interactive chat\n"
                       "    vixi chat -q \"Hello\"          Single query mode\n"
                       "    vixi -s hermes-agent-dev,github-auth\n")
