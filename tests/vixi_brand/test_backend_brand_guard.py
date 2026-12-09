"""Guard: what the Python backend shows people says Vixi, not Hermes, and names Nous only as a provider.

Checks the rendered surfaces, not source: the agent identity and composed system prompt, the SOUL.md
seed, every bundled locale catalog (gateway replies, CLI, TUI), the gateway's own reply constants and
channel cards, core tool descriptions, the CLI banner, skin and ``--help``/``--version``. A new upstream
string that slips past the brand layer (vixi/backend/) fails here. Every exception is listed below with
its reason.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]

# A user-visible product "Hermes": the word, not the Hermes 3/4 model family ("Hermes 4", "Hermes-4"),
# not identifiers ("HermesDesktop", "hermes-agent", "X-Hermes-…"), not paths ("~/.hermes").
HERMES = re.compile(r"(?<![\w@./-])Hermes(?![\w-]|\s?-?\d)", re.ASCII)
# "Nous Portal" is a third-party provider (a model and tool gateway users may pick, like OpenRouter) and
# may be named; any other Nous copy may not.
NOUS = re.compile(r"\bNous\b(?! Portal)|nousresearch\.com", re.ASCII)

# Prompt markers kept on purpose: persisted system prompts are parsed on them
# (agent/surface_switch.py, agent/conversation_loop.py), so renaming them would orphan stored sessions.
PROMPT_ALLOWED = ("# Hermes runtime environment", "<!-- End Hermes runtime environment -->")

# Catalog keys allowed to name Nous or Hermes, by key prefix:
CATALOG_ALLOWED = (
    # Nous Portal account, credits and billing: a third-party provider's own surfaces (another workstream
    # replaces or hides them).
    "gateway.credits.", "gateway.nous_grant.", "gateway.topup.", "gateway.debug.nous_refused",
    "slash.login.", "slash.billing.", "cli.billing.", "cli.startup.first_run_pick_provider", "tips.t308",
    "subscription.", "slashCmd.session.usage.nous", "slashCmd.subscription.", "slashCmd.topup.", "billing.",
    "libText.billingDialog.",
    "tips.t282",  # "skills from trusted repos (NousResearch)": a fact about the skills hub
    # "Nous Research Hermes 3 & 4 models": the model family and its maker.
    "cli.banner.hermes_models_not_agentic",
    # "allow your terminal/Hermes": the rules keep a name after "/" (it is a path segment almost everywhere).
    "cli.voice.mic_silent_macos_hint",
)


def _visible(text: str, allowed: tuple[str, ...] = ()) -> list[str]:
    for marker in allowed:
        text = text.replace(marker, "")
    return [m.group(0) for pattern in (HERMES, NOUS) for m in pattern.finditer(text)]


def test_agent_identity_is_vixi():
    from agent.prompt_builder import DEFAULT_AGENT_IDENTITY

    assert DEFAULT_AGENT_IDENTITY.startswith("You are Vixi, built by Vixi AI. Be direct:")
    assert _visible(DEFAULT_AGENT_IDENTITY) == []


def test_soul_seed_is_vixi_everywhere_it_is_shipped():
    from hermes_cli.default_soul import DEFAULT_SOUL_MD

    assert DEFAULT_SOUL_MD.startswith("You are Vixi, built by Vixi AI.")
    # The container seed (docker/stage2-hook.sh) and the checkout's own SOUL.md carry the same text.
    for seed in (REPO / "docker" / "SOUL.md", REPO / "SOUL.md"):
        assert seed.read_text(encoding="utf-8").strip() == DEFAULT_SOUL_MD.strip(), seed


def test_untouched_hermes_soul_upgrades_and_an_edited_one_stays(tmp_path):
    from hermes_cli.config import _ensure_default_soul_md
    from hermes_cli.default_soul import DEFAULT_SOUL_MD
    from vixi.backend.identity import UPSTREAM_IDENTITY_LEAD

    hermes_seed = DEFAULT_SOUL_MD.replace("You are Vixi, built by Vixi AI.", UPSTREAM_IDENTITY_LEAD, 1)
    (tmp_path / "SOUL.md").write_text(hermes_seed, encoding="utf-8")
    _ensure_default_soul_md(tmp_path)
    assert (tmp_path / "SOUL.md").read_text(encoding="utf-8") == DEFAULT_SOUL_MD

    edited = hermes_seed + "\nAlways answer in French."
    (tmp_path / "SOUL.md").write_text(edited, encoding="utf-8")
    _ensure_default_soul_md(tmp_path)
    assert (tmp_path / "SOUL.md").read_text(encoding="utf-8") == edited


@pytest.mark.parametrize("platform", ["cli", "telegram", "desktop", "tui", "cron"])
def test_composed_system_prompt_and_tools_are_vixi(platform, tmp_path, monkeypatch):
    from agent.system_prompt import build_system_prompt
    from run_agent import AIAgent

    monkeypatch.chdir(tmp_path)
    agent = AIAgent(model="anthropic/claude-sonnet-4", api_key="inspect-only",
                    base_url="https://openrouter.ai/api/v1", quiet_mode=True, save_trajectories=False,
                    platform=platform, skip_context_files=True)
    prompt = build_system_prompt(agent)
    assert prompt.startswith("You are Vixi, built by Vixi AI.")
    assert _visible(prompt, PROMPT_ALLOWED) == []
    for tool in agent.tools or []:
        fn = tool["function"]
        assert _visible(fn.get("description", "")) == [], fn["name"]


def test_core_tool_descriptions_are_vixi():
    import tools.schemas  # discovers the built-in tools
    from tools.registry import registry

    for entry in registry._tools.values():
        if entry.toolset.startswith("mcp-"):
            continue
        assert _visible(entry.schema.get("description", "")) == [], entry.name


def test_every_bundled_catalog_is_vixi():
    from agent import i18n

    found = []
    for lang in i18n.SUPPORTED_LANGUAGES:
        catalogs = {"core": i18n._load_catalog(lang), "tui": i18n.surface_catalog(lang, "tui")}
        for surface, catalog in catalogs.items():
            for key, text in catalog.items():
                if not key.startswith(CATALOG_ALLOWED) and _visible(text):
                    found.append(f"{lang}/{surface} {key}: {text[:100]}")
    assert found == []


def test_gateway_replies_and_channel_cards_are_vixi():
    from gateway.platforms.base_exec_approval import EA_HEADER_TEXT
    from gateway.platforms.whatsapp_common import WhatsAppBehaviorMixin
    from gateway.relay.command_manifest import build_relay_command_manifest
    from gateway.session_ingress import ALREADY_ADMITTED_REPLY
    from gateway.session_settlement_recovery import RESTART_INTERRUPT_NOTICE, SHUTDOWN_INTERRUPT_NOTICE
    from hermes_cli.web_server_messaging import _messaging_platform_catalog

    replies = [EA_HEADER_TEXT, WhatsAppBehaviorMixin.DEFAULT_REPLY_PREFIX, ALREADY_ADMITTED_REPLY,
               RESTART_INTERRUPT_NOTICE, SHUTDOWN_INTERRUPT_NOTICE]
    replies += [cmd["description"] for cmd in build_relay_command_manifest()]
    for card in _messaging_platform_catalog():
        replies += [str(card.get(k) or "") for k in ("name", "description", "docs_url")]
    assert [r for r in replies if _visible(r)] == []


def test_model_facing_notes_are_vixi():
    from types import SimpleNamespace

    from gateway.local_desktop_ui import _PREVIEW_ACTION_BRIDGE_UNAVAILABLE, _THEME_UNANSWERED, _TOUR_BRIDGE_UNAVAILABLE
    from gateway.run_notifications import (
        INTERNAL_NOTIFICATION_FOOTER, UPSTREAM_INTERNAL_NOTIFICATION_FOOTER, _mark_internal_notification)
    from gateway.config import Platform
    from gateway.session import build_channel_continuity_note

    assert "Vixi gateway" in INTERNAL_NOTIFICATION_FOOTER and _visible(INTERNAL_NOTIFICATION_FOOTER) == []
    # A notification stored before the rename is already marked: no second footer.
    stored = "Build finished.\n\n" + UPSTREAM_INTERNAL_NOTIFICATION_FOOTER
    assert _mark_internal_notification(stored) == stored
    note = build_channel_continuity_note(SimpleNamespace(prev_session_id="s1", reset_had_activity=True),
                                         SimpleNamespace(platform=Platform.SLACK, thread_id=None))
    assert "earlier Vixi session (session_id: s1)" in note and _visible(note) == []
    for reply in (_PREVIEW_ACTION_BRIDGE_UNAVAILABLE, str(_THEME_UNANSWERED), _TOUR_BRIDGE_UNAVAILABLE):
        assert _visible(reply) == [], reply


def test_paired_computer_copy_is_vixi():
    """``device="user"``: the offline, turned-off and declined errors, the parameter and the prompt block."""
    import json

    from agent.user_device_prompt import user_device_block
    from tools.user_device import dispatch, schema
    from tools.user_device.routes import DeviceRequestError

    device = {"device_id": "dev12345", "os": "macos", "os_version": "macOS 15.2", "shell": "bash",
              "shell_available": True, "cwd": "/Users/me"}
    for text in (dispatch.NOT_CONNECTED_ERROR, dispatch.WITHDRAWN_ERROR, user_device_block(device),
                 schema.device_property(device)["description"],
                 DeviceRequestError(0, "the Hermes Desktop app is not connected").message):
        assert _visible(text) == [], text
        assert "Vixi app" in text, text
    # A declined call quotes the command: only the product phrase changes.
    refused = json.loads(dispatch._failure("declined: cat ~/Hermes.md in the Hermes Desktop app"))
    assert refused["error"] == "declined: cat ~/Hermes.md in the Vixi app"


def test_desktop_only_tool_errors_are_vixi_and_quoted_data_is_kept():
    import json

    from tools.desktop_ui import emit_or_error
    from tools.registry import tool_error

    off_desktop = json.loads(emit_or_error("pane.reveal", {}, "Failed: ",
                                           "Pane focus is only available in the Hermes desktop app.", {}))
    assert off_desktop["error"] == "Pane focus is only available in the Vixi desktop app."
    assert json.loads(tool_error("tour is only available in the Hermes desktop app."))["error"] == (
        "tour is only available in the Vixi desktop app.")
    # Tool errors quote paths and exceptions: only the product phrases change.
    assert json.loads(tool_error("No such file: Hermes.md"))["error"] == "No such file: Hermes.md"


def test_banner_release_link_opens_vixi_releases(monkeypatch):
    from hermes_cli import banner

    monkeypatch.setattr(banner, "_latest_release_cache", None)
    monkeypatch.setattr(banner.source_check, "_git_stdout", lambda *args, **kwargs: "v2026.12.5")
    monkeypatch.setattr(banner, "_resolve_repo_dir", lambda: REPO)
    assert banner.get_latest_release_tag() == ("v2026.12.5", "https://github.com/AradHajari/vixi/releases")


def test_platform_hints_are_vixi():
    from hermes_cli.web_server_messaging import _messaging_platform_catalog
    from gateway.platform_registry import platform_registry

    _messaging_platform_catalog()  # loads every bundled platform plugin's entry
    found = [entry.name for entry in platform_registry.plugin_entries()
             if _visible(entry.platform_hint) or any(_visible(v) for v in entry.platform_hint_tool_notes.values())]
    assert found == []


def test_dashboard_theme_names_are_vixi():
    """The web dashboard's theme picker lists the server's built-in themes (hermes_cli/web_server_dashboard.py)."""
    from hermes_cli.web_server_dashboard import _BUILTIN_DASHBOARD_THEMES

    assert [t["label"] for t in _BUILTIN_DASHBOARD_THEMES][:3] == ["Vixi", "Vixi (Large)", "Blue"]
    assert [t for t in _BUILTIN_DASHBOARD_THEMES if _visible(t["label"]) or _visible(t["description"])] == []


def test_cli_banner_and_skin_are_vixi():
    from rich.console import Console

    from hermes_cli.banner import HERMES_AGENT_LOGO, build_welcome_banner, format_banner_version_label
    from hermes_cli.skin_engine import load_skin

    console = Console(width=140, record=True, color_system=None)
    build_welcome_banner(console, model="anthropic/claude-sonnet-4", cwd="/tmp", tools=[], enabled_toolsets=["skills"],
                         session_id="s", context_length=200000, provider="anthropic", availability={},
                         skills_by_category={})
    rendered = console.export_text()
    assert "Vixi AI" in rendered and _visible(rendered) == []
    assert format_banner_version_label().startswith("Vixi v")
    assert "██╗   ██╗██╗██╗  ██╗██╗" in HERMES_AGENT_LOGO  # the VIXI wordmark
    from vixi.backend.cli import _ART
    assert _ART["mark"][1] in rendered and "⣿⣿⣇⠸⣿⣿" not in rendered  # the Vixi mark, not the caduceus
    for name in ("default", "mono", "daylight"):
        branding = load_skin(name).branding
        assert branding["agent_name"] == "Vixi" and not any(_visible(v) for v in branding.values()), name


def _hermes_cli(*args: str) -> str:
    env = {**os.environ, "COLUMNS": "120"}
    proc = subprocess.run([sys.executable, "-m", "hermes_cli.main", *args], cwd=REPO, env=env,
                          capture_output=True, text=True, encoding="utf-8", timeout=120, check=False)
    assert proc.returncode == 0, proc.stderr[-2000:]
    return proc.stdout


def test_cli_help_and_version_are_vixi():
    help_text = _hermes_cli("--help")
    assert "Vixi - AI assistant" in help_text and _visible(help_text) == []
    version = _hermes_cli("--version")
    assert version.startswith("Vixi v") and _visible(version) == []
