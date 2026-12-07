"""The desktop app's names on disk, for the Python side: the counterpart of ``apps/desktop/product-identity.cjs``.

Upstream's CLI finds its desktop app by the literal name ``Hermes`` (``Hermes.app``, ``Hermes.exe``,
``linux-unpacked/hermes``), which a Vixi build never writes. electron-builder names every artifact after the
variant's ``displayName`` (product-identity.cjs), and the variants are named from the brand tokens
(vixi/brand/tokens.json ``identity.pascal``; vixi/desktop/identity.test.mjs pins the two together, and
tests/vixi_brand/test_desktop_names.py pins these to both):

- :data:`SOURCE_BUILD`, "Vixi Dev": the default variant, what ``vixi desktop`` and the installers'
  ``--include-desktop`` build from a checkout (``release/mac-*/Vixi Dev.app``, ``win-unpacked/Vixi Dev.exe``,
  ``linux-unpacked/Vixi Dev``);
- :data:`RELEASE`, "Vixi": the bundled variant the GitHub release ships (``/Applications/Vixi.app``, the NSIS
  install under ``Programs/Vixi``);
- :data:`LIGHT`, "Vixi Light": the remote-only client.

Upstream modules ask these functions at call time (vixi/UPSTREAM-EDITS.md "Desktop app names"); :data:`NAMES_ENV`
gives upstream's tests upstream's ``Hermes`` names.
"""

from __future__ import annotations

import os
from pathlib import Path

RELEASE = "Vixi"
SOURCE_BUILD = f"{RELEASE} Dev"
LIGHT = f"{RELEASE} Light"
#: Every variant's ``displayName``, the checkout's own build first.
APP_NAMES: tuple[str, ...] = (SOURCE_BUILD, RELEASE, LIGHT)
#: Every variant's ``appId`` (tokens.json ``identity.appId``; the Chromium cache folders on macOS are keyed by it).
APP_IDS: tuple[str, ...] = ("dev.tavix.vixi-dev", "dev.tavix.vixi", "dev.tavix.vixi-light")

#: ``upstream`` answers with upstream's ``Hermes`` names: upstream's tests build ``Hermes.app`` fixtures, in-process
#: and in the CLIs they start (tests/conftest.py sets it).
NAMES_ENV = "VIXI_DESKTOP_NAMES"
_UPSTREAM = {"release": "Hermes", "source_build": "Hermes", "names": ("Hermes",), "ids": ("com.nousresearch.hermes",)}


def _upstream() -> bool:
    return os.environ.get(NAMES_ENV) == "upstream"


def release() -> str:
    """The release app's name (``/Applications/Vixi.app``, its userData folder, the NSIS install folder)."""
    return _UPSTREAM["release"] if _upstream() else RELEASE


def source_build() -> str:
    """The app a checkout builds (``vixi desktop``, ``--include-desktop``)."""
    return _UPSTREAM["source_build"] if _upstream() else SOURCE_BUILD


def app_names() -> tuple[str, ...]:
    """Every variant's name, the checkout's own build first."""
    return _UPSTREAM["names"] if _upstream() else APP_NAMES


def app_ids() -> tuple[str, ...]:
    """Every variant's app id."""
    return _UPSTREAM["ids"] if _upstream() else APP_IDS


def mac_bundles() -> tuple[str, ...]:
    """``<name>.app`` for each name."""
    return tuple(f"{name}.app" for name in app_names())


def mac_executable(bundle: Path) -> Path:
    """The executable inside a macOS bundle: electron-builder names it after the bundle."""
    return bundle / "Contents" / "MacOS" / bundle.stem


def mac_executable_suffixes() -> tuple[str, ...]:
    """Path endings of a running app's executable (``/<name>.app/Contents/MacOS/<name>``)."""
    return tuple(f"/{name}.app/Contents/MacOS/{name}" for name in app_names())


def windows_executables() -> tuple[str, ...]:
    """``<name>.exe`` for each name (``win.executableName`` is the displayName outside commit builds)."""
    return tuple(f"{name}.exe" for name in app_names())


def linux_executables() -> tuple[str, ...]:
    """The unpacked Linux binary: the displayName (``executableName``), and its lowercase spelling."""
    return tuple(dict.fromkeys(spelling for name in app_names() for spelling in (name, name.lower())))
