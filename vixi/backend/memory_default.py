"""Vixi's default memory provider: scoped memory (vixi/plugins/memory/vixi_scoped) for new installs and cloud agents.

``hermes_cli/config_defaults.py`` sets ``memory.provider`` to :data:`DEFAULT_PROVIDER` (upstream: ``""``, built-in
only). Upstream's built-in MEMORY.md/USER.md stay on under it. A home that was already in use before this default
keeps what it had: :func:`keep_existing_choice` runs once per home at boot (``hermes_cli/boot_bootstrap.py``) and,
when config.yaml names no provider, writes the old ``""`` there. A provider someone chose is never touched.
vixi/UPSTREAM-EDITS.md lists both edits; ``tests/vixi_scoped_memory/test_memory_default.py`` covers them.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path

logger = logging.getLogger(__name__)

DEFAULT_PROVIDER = "vixi_scoped"
MARKER = Path("vixi") / "memory-default.json"
# Signs a home was used before the marker existed: sessions or built-in memory on disk.
_PRIOR_USE = ("state.db", "sessions", "memories")


def _used_before(home: Path) -> bool:
    return any((home / name).exists() for name in _PRIOR_USE)


def keep_existing_choice(home: Path) -> str:
    """Once per home: pin ``memory.provider: ""`` for a home in use before the scoped default, unless one is set.

    Returns what happened (``"done"``, ``"new"``, ``"chosen"``, ``"kept"``). Never raises."""
    marker = home / MARKER
    if marker.exists():
        return "done"
    try:
        outcome = "new"
        if _used_before(home):
            from hermes_cli.config import read_raw_config, save_config

            raw = read_raw_config()
            memory = raw.get("memory") if isinstance(raw.get("memory"), dict) else {}
            if "provider" in memory:
                outcome = "chosen"
            else:
                raw["memory"] = {**memory, "provider": ""}
                save_config(raw)
                outcome = "kept"
        marker.parent.mkdir(parents=True, exist_ok=True)
        marker.write_text(json.dumps({"outcome": outcome, "default": DEFAULT_PROVIDER}) + "\n", encoding="utf-8")
        return outcome
    except Exception:  # health: allow BLE001 -- a boot step never stops a start
        logger.warning("memory default: could not check this home", exc_info=True)
        return "error"
