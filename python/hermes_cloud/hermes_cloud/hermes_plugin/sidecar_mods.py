"""The sidecar's stdlib-only modules (``activity``, ``context_meter``) from inside the plugin.

The plugin runs in the gateway, from a standalone copy (/opt/hermes-cloud/plugin) whose venv has no ``hermes_cloud``
package, so ``from .. import activity`` raises ImportError there (it works only in the wheel layout the tests use). It
was swallowed by ``except Exception`` and the context meter silently never recorded and the live state lost its
processes/turns sections (found 2026-11-23, after the factory_policy outage). ``load(name)`` tries the package
layouts first, then loads the sidecar's file by path (cached). None when it cannot be found."""
from __future__ import annotations

import ast
import glob
import importlib
import importlib.util
import os
import sys
import types
from pathlib import Path
from typing import Any

_CACHE: dict[str, Any] = {}


def load(name: str) -> Any:
    if name in _CACHE:
        return _CACHE[name]
    mod = None
    for target in (f"{__package__.rpartition('.')[0]}.{name}" if __package__ and "." in __package__ else "", f"hermes_cloud.{name}"):
        if not target:
            continue
        try:
            mod = importlib.import_module(target)
            break
        except ImportError:
            continue
    if mod is None:
        mod = _by_path(name)
    if mod is not None:
        _CACHE[name] = mod
    return mod


def _by_path(name: str) -> Any:
    root = os.environ.get("HERMES_CLOUD_ROOT", "/opt/hermes-cloud")
    for site in sorted(glob.glob(root + "/venv/lib/python3*/site-packages/hermes_cloud")):
        path = Path(site, f"{name}.py")
        if not path.is_file():
            continue
        pkg = sys.modules.get("vixi_sidecar")
        if pkg is None:
            pkg = types.ModuleType("vixi_sidecar")
            pkg.__path__ = []   # a package, so the sidecar modules' relative imports resolve inside it
            sys.modules["vixi_sidecar"] = pkg
        if "vixi_sidecar.delegation" not in sys.modules:   # activity's lazy `from .delegation import PROMPT`: served from the literal
            try:
                src = Path(site, "delegation.py").read_text(encoding="utf-8")
                prompt = next(ast.literal_eval(n.value) for n in ast.parse(src).body if isinstance(n, ast.Assign)
                              and any(getattr(t, "id", None) == "PROMPT" for t in n.targets))
                stub = types.ModuleType("vixi_sidecar.delegation")
                stub.PROMPT = prompt   # type: ignore[attr-defined]
                sys.modules["vixi_sidecar.delegation"] = stub
            except Exception:  # noqa: BLE001
                pass
        spec = importlib.util.spec_from_file_location(f"vixi_sidecar.{name}", path)
        if spec is None or spec.loader is None:
            continue
        mod = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = mod
        try:
            spec.loader.exec_module(mod)
        except Exception:  # noqa: BLE001
            sys.modules.pop(spec.name, None)
            continue
        return mod
    return None
