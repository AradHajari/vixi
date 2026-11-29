"""What the agent-driven tools must never reach: the node's own home (device key, tokens, control token, sockets).

* `protected_roots(home)`: the node home, plus the whole `.../Tavix` support folder when the Mac app owns the home
  (`.../Tavix/node`), because that folder also holds the helper venv and the computer-use driver.
* `overlaps(real, roots)`: true when `real` is inside a root OR contains one (a parent of the node home is as bad as the home).
* `denied_command(command, roots)`: a cheap detect-and-deny for shell commands that name those paths. It is defense in depth
  only (a shell can build a path at run time); the real barrier is the OS sandbox in `tools/terminal.py`.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Iterable, Sequence

# Strings that only make sense when somebody is after the node's control surface.
_NEEDLES = (
    "node.sock", "control.token", "cua.sock", "cua-driver", "tokens.json", "approver.json", "computer.json", "hermes_node_home",
    "hermes_node_cua_driver", "application support/tavix", ".hermes-node", "/.hermes-node", "node.endpoint",
    "appdata\\roaming\\vixi", "%appdata%\\vixi", "$env:appdata\\vixi",
)
# `security find-generic-password` etc. can read the Keychain item that holds the device key.
_KEYCHAIN = re.compile(r"\bsecurity\b(\s+-\S+)*\s+(find-|dump-|export|delete-|add-|set-|import|unlock|authorizationdb|cms)", re.I)


def protected_roots(home: Path | str) -> list[str]:
    real = os.path.realpath(str(home))
    roots = [real]
    p = Path(real)
    if p.name == "node" and p.parent.name in ("Vixi AI", "Vixi"):  # macOS app folder / Windows %APPDATA%\\Vixi
        roots.append(str(p.parent))
    return roots


def inside(real: str, root: str) -> bool:
    return real == root or real.startswith(root.rstrip(os.sep) + os.sep)


def overlaps(real: str, roots: Iterable[str]) -> bool:
    """`real` is a protected path, inside one, or a parent of one."""
    real = os.path.realpath(real)
    return any(inside(real, r) or inside(r, real) for r in roots)


def denied_command(command: str, roots: Sequence[str]) -> str | None:
    """A reason when the command obviously targets the node's control surface, else None."""
    low = command.lower()
    for r in roots:
        if r.lower() in low:
            return "it names the node's own folder"
    for n in _NEEDLES:
        if n in low:
            return f"it refers to the node's control files ({n})"
    if _KEYCHAIN.search(command):
        return "it reads or edits the Keychain"
    return None
