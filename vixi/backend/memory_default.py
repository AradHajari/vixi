"""Vixi's default memory provider: scoped memory (vixi/plugins/memory/vixi_scoped) for new homes, cloud agents included.

Upstream's default ``memory.provider`` stays ``""`` (built-in only) in ``DEFAULT_CONFIG``; nothing is ever written to
config.yaml or a config backend. ``hermes_cli/config.py`` reads the defaults through :func:`with_home_default`, so the
effective value is: the config's own ``memory.provider`` if set, else this home's recorded default. That default is
decided once per home and kept in Vixi's marker (``$HERMES_HOME/vixi/memory-default.json``): a home already in use
when it is first decided (state.db, a saved session, or built-in MEMORY.md/USER.md) keeps built-in memory (``""``); any other gets
:data:`DEFAULT_PROVIDER`. Upstream's built-in MEMORY.md/USER.md stay on either way.
vixi/UPSTREAM-EDITS.md lists the hook; ``tests/vixi_scoped_memory/test_memory_default.py`` covers it.
"""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

DEFAULT_PROVIDER = "vixi_scoped"
MARKER = Path("vixi") / "memory-default.json"
#: Disabled by default so new homes use stock Hermes built-in memory (MEMORY.md/USER.md).
#: Scoped memory remains available opt-in via ``memory.provider: vixi_scoped`` in config.yaml.
#: ``hermes_cli/config.py`` no longer hooks :func:`with_home_default`; this module stays for reference/tests.
ENABLED = False
ENABLED_ENV = "VIXI_SCOPED_MEMORY_DEFAULT"


def enabled() -> bool:
    return ENABLED and os.environ.get(ENABLED_ENV, "1") != "0"
# Signs a home was used before its default was first decided (the home skeleton creates the empty folders).
_PRIOR_USE = ("state.db", "memories/MEMORY.md", "memories/USER.md")


def _used_before(home: Path) -> bool:
    if any((home / name).exists() for name in _PRIOR_USE):
        return True
    try:
        return any((home / "sessions").iterdir())
    except OSError:
        return False


def home_default(home: Path) -> str:
    """The provider this home uses when its config names none. Decided once, then read from the marker."""
    marker = home / MARKER
    try:
        recorded = json.loads(marker.read_text(encoding="utf-8")).get("provider")
        if isinstance(recorded, str):
            return recorded
    except (OSError, ValueError, AttributeError):
        pass
    legacy = _used_before(home)
    provider = "" if legacy else DEFAULT_PROVIDER
    try:
        marker.parent.mkdir(parents=True, exist_ok=True)
        tmp = marker.with_suffix(".tmp")
        tmp.write_text(json.dumps({"provider": provider, "legacy": legacy}) + "\n", encoding="utf-8")
        tmp.replace(marker)
    except OSError:  # a read-only home decides the same way next time
        logger.debug("memory default: could not record the decision", exc_info=True)
    return provider


def with_home_default(defaults: dict[str, Any], home: Path) -> dict[str, Any]:
    """*defaults* with ``memory.provider`` set to this home's default (a shallow copy; *defaults* is untouched)."""
    if not enabled():
        return defaults
    memory = defaults.get("memory")
    if not isinstance(memory, dict):
        return defaults
    return {**defaults, "memory": {**memory, "provider": home_default(home)}}
