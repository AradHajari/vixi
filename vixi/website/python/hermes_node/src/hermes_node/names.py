"""User-facing command name. The console script is `vixi-node`; `hermes-node` stays installed for existing setups."""

from __future__ import annotations

import os
import sys

CLI = "vixi-node"


def prog() -> str:
    """The name the user typed (vixi-node, or the legacy hermes-node script); hints echo it back. Anything else (python -m) says vixi-node."""
    name = os.path.basename(sys.argv[0]) if sys.argv else ""
    return name if name.endswith("-node") else CLI
