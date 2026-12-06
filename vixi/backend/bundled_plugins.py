"""Vixi's own bundled general plugins (``vixi/plugins/bundled/<name>/``).

Upstream discovers bundled plugins only under its ``plugins/`` tree; Vixi keeps its own under
``vixi/`` and the upstream readers that list, load, mount or credential bundled plugins also read
this root (vixi/UPSTREAM-EDITS.md). They are ``bundled`` like upstream's: trusted, in-process, never
copied into a home. The ones in :data:`DEFAULT_ON` load without a ``plugins.enabled`` entry, so a
fresh Vixi has them; ``hermes plugins disable <name>`` (``plugins.disabled``) still turns them off.

The root sits beside upstream's bundled tree (``<repo>/plugins`` -> ``<repo>/vixi/plugins/bundled``),
the way ``providers._bundled_plugin_dirs`` finds Vixi's model providers, so it follows whatever
bundled tree this process uses: every source-layout install (the desktop bundle, ``install.sh``, the
Docker image's ``COPY . .``) has it; a wheel, or a substituted bundled tree with no ``vixi/`` beside
it (tests that point upstream at a temporary tree), has none.
"""

from __future__ import annotations

import os
from pathlib import Path


#: Manifest names active without a ``plugins.enabled`` entry. Everything else is off by default.
DEFAULT_ON: frozenset[str] = frozenset({"vixi-planner"})
#: Replaces :data:`DEFAULT_ON` when set: comma-separated manifest names, empty for none. Upstream's own
#: tests run with it empty (``_upstream_nous_defaults`` in tests/conftest.py), and the processes they start inherit it.
DEFAULT_ON_ENV = "VIXI_DEFAULT_ON_PLUGINS"


def default_on_names() -> frozenset[str]:
    """The manifest names on by default in this process (:data:`DEFAULT_ON`, or :data:`DEFAULT_ON_ENV`)."""
    raw = os.environ.get(DEFAULT_ON_ENV)
    if raw is None:
        return DEFAULT_ON
    return frozenset(name.strip() for name in raw.split(",") if name.strip())


def bundled_root() -> Path:
    """``vixi/plugins/bundled`` beside the bundled plugins dir this process reads."""
    from hermes_cli import plugins as _plugins  # resolved per call: tests and packagers substitute it
    return _plugins.get_bundled_plugins_dir().parent / "vixi" / "plugins" / "bundled"


def memory_root() -> Path:
    """``vixi/plugins/memory`` beside the bundled plugins dir: Vixi's memory providers (``vixi_scoped``).
    ``plugins.memory`` discovers them as bundled providers and the dashboard mounts their routes; they
    ship the way the general root does."""
    from hermes_cli import plugins as _plugins
    return _plugins.get_bundled_plugins_dir().parent / "vixi" / "plugins" / "memory"


def dashboard_roots() -> list[Path]:
    """Every Vixi root whose plugins may carry ``dashboard/`` routes, memory providers first."""
    memory = memory_root()
    return ([memory] if memory.is_dir() else []) + roots()


def roots() -> list[Path]:
    """The Vixi bundled-plugin roots that exist in this install."""
    root = bundled_root()
    return [root] if root.is_dir() else []


def is_vixi_bundled(path: str | Path | None) -> bool:
    """*path* is a plugin directory directly under a Vixi bundled root."""
    if not path:
        return False
    try:
        return Path(path).resolve().parent in {r.resolve() for r in roots()}
    except OSError:
        return False


def default_on(path: str | Path | None, name: str | None = None) -> bool:
    """A Vixi bundled plugin that is on unless disabled: *path* under a Vixi root and its manifest
    name (or, without *name*, the manifest read from *path*) in :data:`DEFAULT_ON`."""
    if not is_vixi_bundled(path):
        return False
    if name is None:
        name = _manifest_name(Path(path))  # type: ignore[arg-type]
    return name in default_on_names()


def _manifest_name(path: Path) -> str:
    for file in (path / "plugin.yaml", path / "plugin.yml"):
        try:
            for line in file.read_text(encoding="utf-8").splitlines():
                if line.startswith("name:"):
                    return line.split(":", 1)[1].strip().strip("'\"")
        except OSError:
            continue
    return ""
