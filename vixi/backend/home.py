"""Vixi's own home for the ``vixi`` command: ``~/.vixi`` (macOS, Linux), ``%LOCALAPPDATA%\\vixi`` (Windows).

Upstream's default home, ``~/.hermes``, belongs to a Hermes Agent install. The desktop app resolves the same
home (``apps/desktop/electron/data-paths.mjs``) and passes it to every child as ``HERMES_HOME``; this module
gives the ``vixi`` and ``vixi-acp`` commands (pip entry points and minted launchers) the same default.

Rules, in order:

1. ``VIXI_HOME`` names the home. A ``HERMES_HOME`` inside it (a profile) is kept.
2. A ``HERMES_HOME`` inside a Hermes install's default home (``~/.hermes``, ``%LOCALAPPDATA%\\hermes``,
   exported by a shell profile or set by a Hermes install with ``setx``) is replaced by Vixi's home.
3. Any other ``HERMES_HOME`` is an explicit choice (a dev checkout, a container, the desktop's own) and is kept.
4. Otherwise ``HERMES_HOME`` becomes Vixi's home.

Stdlib only: ``hermes_bootstrap`` imports it before anything else of the checkout is safe to import.
"""

from __future__ import annotations

import os
import re
import sys
from collections.abc import Callable, MutableMapping, Sequence
from pathlib import Path, PurePath, PurePosixPath, PureWindowsPath

VIXI_HOME_ENV = "VIXI_HOME"
HOME_NAME = "vixi"

# A command named vixi, vixi-acp or a channel's vixi-canary (``.exe``, distlib's ``-script.py``).
_VIXI_COMMAND = re.compile(r"^vixi(?:-[a-z0-9]+)*(?:\.exe|-script\.pyw?)?$", re.IGNORECASE)
# The attribute a minted ``vixi`` launcher sets before ``import hermes_bootstrap`` (``hermes_cli/_launchers.py``).
COMMAND_FLAG = "_vixi_command"


def _pure(platform: str) -> type[PurePath]:
    return PureWindowsPath if platform == "win32" else PurePosixPath


def _local_appdata(environ: MutableMapping[str, str] | dict, user_home: Callable[[], Path], pure) -> PurePath:
    base = (environ.get("LOCALAPPDATA") or "").strip()
    return pure(base) if base else pure(str(user_home())) / "AppData" / "Local"


def vixi_default_home(environ=None, platform: str | None = None, user_home: Callable[[], Path] = Path.home) -> PurePath:
    """Vixi's platform default home, with upstream's literal ``HERMES_DATA_DIR_SUFFIX``."""
    environ = os.environ if environ is None else environ
    platform = platform or sys.platform
    pure = _pure(platform)
    suffix = environ.get("HERMES_DATA_DIR_SUFFIX", "")
    if platform == "win32":
        return _local_appdata(environ, user_home, pure) / (HOME_NAME + suffix)
    return pure(str(user_home())) / (f".{HOME_NAME}" + suffix)


def hermes_install_homes(environ=None, platform: str | None = None,
                         user_home: Callable[[], Path] = Path.home) -> tuple[PurePath, ...]:
    """The default homes of a Hermes Agent install on this platform (never Vixi's)."""
    environ = os.environ if environ is None else environ
    platform = platform or sys.platform
    pure = _pure(platform)
    homes = [pure(str(user_home())) / ".hermes"]
    if platform == "win32":
        homes.insert(0, _local_appdata(environ, user_home, pure) / "hermes")
    return tuple(homes)


def _expand(value: str, user_home: Callable[[], Path], pure) -> PurePath:
    raw = os.path.expandvars(value.strip())
    if raw == "~" or raw.startswith(("~/", "~\\")):
        raw = str(user_home()) + raw[1:]
    return pure(raw)


def _within(path: PurePath, root: PurePath, platform: str) -> bool:
    fold = (lambda p: PureWindowsPath(str(p).lower())) if platform == "win32" else (lambda p: p)
    path, root = fold(path), fold(root)
    return path == root or root in path.parents


def resolve_vixi_home(environ=None, platform: str | None = None,
                      user_home: Callable[[], Path] = Path.home) -> str:
    """The ``HERMES_HOME`` a ``vixi`` command runs on (rules in the module docstring)."""
    environ = os.environ if environ is None else environ
    platform = platform or sys.platform
    pure = _pure(platform)
    current_raw = (environ.get("HERMES_HOME") or "").strip()
    current = _expand(current_raw, user_home, pure) if current_raw else None
    override = (environ.get(VIXI_HOME_ENV) or "").strip()
    if override:
        root = _expand(override, user_home, pure)
        return current_raw if current is not None and _within(current, root, platform) else str(root)
    if current is not None and not any(_within(current, home, platform)
                                       for home in hermes_install_homes(environ, platform, user_home)):
        return current_raw
    return str(vixi_default_home(environ, platform, user_home))


def is_vixi_command(argv: Sequence[str]) -> bool:
    """True for a process started as a ``vixi`` command (entry point script or minted launcher)."""
    if getattr(sys, COMMAND_FLAG, False):
        return True
    return bool(argv) and bool(_VIXI_COMMAND.match(Path(str(argv[0])).name))


def pin_for_command(argv: Sequence[str] | None = None, environ=None) -> None:
    """Set ``HERMES_HOME`` to Vixi's home when this process is a ``vixi`` command; a ``hermes`` command
    keeps upstream's default."""
    argv = sys.argv if argv is None else argv
    environ = os.environ if environ is None else environ
    if is_vixi_command(argv):
        environ["HERMES_HOME"] = resolve_vixi_home(environ)
