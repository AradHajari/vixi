"""cua's GNOME Shell helper (winrects@cua) on the user's GNOME Wayland desktop.

A Wayland client cannot see other windows, so on GNOME the driver needs its own small Shell extension (shipped next to the driver in
`wayland-helper/`): window geometry and stacking, the focused window, verified activation of one exact window, per-window capture and
the agent cursor drawn by the compositor. Without it the user's desktop shows Vixi nothing it can act on (Vixi's own desktop, an X
display, does not need it).

The node installs it per user exactly as cua's install.sh does (a newer copy that another app installed is kept; the extension is
added to `enabled-extensions`, never removing others). GNOME Shell loads extensions only when the user logs in, so the first time the
user is asked to log out and back in once. Nothing here restarts the user's session or touches their other extensions.
"""

from __future__ import annotations

import ast
import json
import logging
import os
import re
import shutil
import subprocess
from pathlib import Path

from hermes_node.tools.computer import linuxos

log = logging.getLogger("hermes_node.computer")

UUID = "winrects@cua"
RELOGIN = ("log out of your computer and back in once to finish setting up screen control on GNOME (Vixi added cua's small GNOME "
           "helper that lets it see and work in windows)")
NO_HELPER = "screen control on GNOME needs cua's GNOME helper, which this install of Vixi AI does not include (reinstall Vixi AI)"


def is_gnome_wayland() -> bool:
    return linuxos.is_wayland() and "gnome" in (os.environ.get("XDG_CURRENT_DESKTOP", "") + os.environ.get("DESKTOP_SESSION", "")).lower()


def _version(meta: Path) -> int:
    try:
        return int(json.loads(meta.read_text()).get("version") or 0)
    except (OSError, ValueError, TypeError, AttributeError):
        return 0


def dest_dir() -> Path:
    data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return data / "gnome-shell" / "extensions" / UUID


def install(driver_binary: Path) -> bool:
    """Copy the bundled extension (unless a newer one is there) and add it to the enabled set. True when it is in place."""
    src = driver_binary.parent / "wayland-helper" / UUID
    if not (src / "metadata.json").is_file():
        return False
    dst = dest_dir()
    if _version(dst / "metadata.json") <= _version(src / "metadata.json"):
        dst.mkdir(parents=True, exist_ok=True)
        for f in ("metadata.json", "extension.js"):
            shutil.copyfile(src / f, dst / f)
    gs = shutil.which("gsettings")
    if gs:
        try:
            cur = subprocess.run([gs, "get", "org.gnome.shell", "enabled-extensions"], capture_output=True, text=True, timeout=5).stdout
            items = ast.literal_eval(re.sub(r"^@as\s*", "", cur.strip()) or "[]")
            if UUID not in items:
                subprocess.run([gs, "set", "org.gnome.shell", "enabled-extensions", str([*items, UUID])], capture_output=True, timeout=5)
        except (OSError, subprocess.SubprocessError, ValueError, SyntaxError):
            return False
    log.info("computer: installed cua's GNOME helper %s v%d", UUID, _version(dst / "metadata.json"))
    return True


def gap(driver_binary: Path | None) -> str | None:
    """None when the user's desktop needs nothing more (not GNOME Wayland, or the helper answers). Else what the user must do,
    as one plain sentence; installs the helper first when it is missing."""
    if not is_gnome_wayland() or linuxos.helper_active():
        return None
    if (dest_dir() / "metadata.json").is_file():
        return RELOGIN                       # installed, not loaded yet (or the user turned it off in Extensions)
    if driver_binary is not None and install(driver_binary):
        return RELOGIN
    return NO_HELPER
