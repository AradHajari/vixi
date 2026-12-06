"""Phone approvals on this computer: install and enable the ``vixi-cloud`` plugin for this profile.

A desktop-local agent signed in to Vixi can send its approval prompts and questions to the owner's
phone (CONTRACT.md "Phone approvals"). The hooks that do it live in the ``vixi-cloud`` general plugin
(``vixi/plugins/vixi_cloud``; without an instance token it installs only those hooks and signs its
requests with this profile's Vixi grant). General plugins are opt-in, so the switch copies the plugin
into the profile's user plugins (``<home>/plugins/vixi-cloud``) and lists it in ``plugins.enabled``
through upstream's own selection writer; turning it off moves it to ``plugins.disabled``. Enabling
again refreshes the copy, so an updated app brings its updated plugin.

The change applies at once where upstream allows it: :func:`hermes_cli.plugins_activation.activate_plugin_now`
loads the plugin in this backend (which runs the desktop's chats) and asks a running gateway to reload,
and a disable re-discovers plugins the same way. ``applied`` says whether that worked (``now``) or the
next chat picks it up (``next_chat``).

On by default for a signed-in Vixi account: :func:`apply_default` enables it once, at sign-in or on the
first read of the switch, unless the person already chose (it is in ``plugins.enabled`` or
``plugins.disabled``).
"""

from __future__ import annotations

import logging
import shutil
from importlib import import_module
from pathlib import Path
from typing import Any, Literal

account = import_module(f"{__package__}.account")

logger = logging.getLogger(__name__)

PLUGIN = "vixi-cloud"
SOURCE = Path(__file__).resolve().parents[2] / "vixi_cloud"

Choice = Literal["on", "off", "unset"]


def _installed_dir() -> Path:
    from hermes_constants import get_hermes_home

    return get_hermes_home() / "plugins" / PLUGIN


def _choice() -> Choice:
    from hermes_cli.config import load_config

    plugins = load_config().get("plugins") or {}
    if PLUGIN in (plugins.get("enabled") or ()):
        return "on"
    if PLUGIN in (plugins.get("disabled") or ()):
        return "off"
    return "unset"


def status() -> dict[str, Any]:
    installed = (_installed_dir() / "plugin.yaml").is_file()
    choice = _choice()
    return {"phone_approvals": {"enabled": installed and choice == "on", "choice": choice, "installed": installed,
                                "available": SOURCE.is_dir()}}


def _signed_in() -> bool:
    return bool(account.load_state())  # never raises: an unreadable store reads as signed out


def _apply_now(enabled: bool) -> Literal["now", "next_chat"]:
    """Load (or unload) the plugin in this backend and the running gateway, as upstream's own
    enable / disable surfaces do. Never raises."""
    try:
        if enabled:
            from hermes_cli.plugins_activation import activate_plugin_now

            activation = activate_plugin_now(PLUGIN).get("activation") or {}
            ok = bool(activation) and not activation.get("load_error") and not activation.get("missing_dependencies")
            return "now" if ok else "next_chat"
        from hermes_cli.plugins import discover_plugins
        from hermes_cli.plugins_activation import reload_running_gateway

        discover_plugins(force=True)
        reload_running_gateway()
        return "now"
    except Exception:
        logger.debug("vixi: phone approvals did not apply in place", exc_info=True)
        return "next_chat"


def set_enabled(enabled: bool) -> dict[str, Any]:
    from hermes_cli.plugins_cmd import _set_plugin_enabled

    if enabled:
        if not SOURCE.is_dir():
            raise account.VixiAccountError("Phone approvals are not part of this install.",
                                           code="phone_approvals_unavailable")
        target = _installed_dir()
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(SOURCE, target, dirs_exist_ok=True, ignore=shutil.ignore_patterns("tests", "__pycache__"))
    _set_plugin_enabled(PLUGIN, enable=enabled)
    result = status()
    result["phone_approvals"]["applied"] = _apply_now(enabled)
    return result


def apply_default() -> dict[str, Any]:
    """Turn phone approvals on for a signed-in account that never chose; otherwise just the status."""
    if SOURCE.is_dir() and _choice() == "unset" and _signed_in():
        try:
            return set_enabled(True)
        except Exception:
            logger.info("vixi: could not turn on phone approvals by default", exc_info=True)
    return status()
