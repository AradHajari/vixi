"""Boot work the Vixi gateway does not need, dropped so a wake reaches its first reply sooner.

Two upstream start-up jobs run on the instance's 2 shared vCPUs (one interpreter lock) while the first chat is waiting:

* **The dashboard mount.** Once the gateway is READY, a supervised gateway imports ``hermes_cli.web_server`` in the
  background (``gateway.run_bootstrap`` -> ``gateway.run_api.warm_gateway_dashboard``): about 690 routes, ~4 s of CPU.
  Vixi never serves that dashboard (the app talks to the sidecar), but the import started at exactly the moment the first
  chat after a wake arrived, and it fought the first turn's SDK import for the interpreter lock (each took ~3 s instead of
  ~1.5 s). Only the eager warm-up is dropped; the mount stays lazy, as in upstream's idle-exit gateway.
* **The OpenAI SDK import.** Upstream's image-generation availability check (``plugins.image_gen._common.openai_importable``)
  does ``import openai`` only to learn whether the SDK is installed, and Vixi's config selects the openai image backend, so
  every boot paid ~1.1 s of CPU (2.5 s of wall under the interpreter lock) importing a ~1,000-module package nothing uses
  until an image is made. ``openai_probe()`` makes that check a ``find_spec``; the real import still happens, on first use.
* **The bundled-skills sync.** ``tools.skills_sync.sync_skills`` walks upstream's whole bundled catalogue at every gateway
  start (~1.5 s of cold-disk scans) to seed skills the profile has opted out of (``.no-bundled-skills``, written by
  010-vixi: Vixi ships its own capability tree via skills_sync.py). It is skipped when that marker is present.

``apply()`` runs from the plugin's ``register()`` in the gateway process only (before either job starts).
"""
from __future__ import annotations

import importlib.util
import logging
import os
import sys
from pathlib import Path

log = logging.getLogger("hermes_cloud.boot_trim")

NO_BUNDLED_SKILLS_MARKER = ".no-bundled-skills"
# What upstream's sync_skills returns when there is no bundled catalogue to read.
_NOTHING_SYNCED = {"copied": [], "updated": [], "skipped": 0, "user_modified": [], "cleaned": [], "suppressed": [],
                   "total_bundled": 0, "optional_provenance_backfilled": []}


def _skip_dashboard(_runner) -> None:
    return None


def _hermes_home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or "/opt/data")


def _skip_skills_sync(quiet: bool = False) -> dict:
    return {k: (list(v) if isinstance(v, list) else v) for k, v in _NOTHING_SYNCED.items()}


def _dashboard() -> bool:
    try:
        from gateway import run_api
    except Exception:  # noqa: BLE001 - outside the gateway (tests, build scripts)
        return False
    if not callable(getattr(run_api, "warm_gateway_dashboard", None)):
        log.warning("boot_trim: gateway.run_api.warm_gateway_dashboard not found; left as upstream")
        return False
    run_api.warm_gateway_dashboard = _skip_dashboard
    return True


def _skills_sync(home: Path | None = None) -> bool:
    if not ((home or _hermes_home()) / NO_BUNDLED_SKILLS_MARKER).exists():
        return False  # a profile that did not opt out keeps upstream's sync
    try:
        from tools import skills_sync
    except Exception:  # noqa: BLE001
        return False
    if not callable(getattr(skills_sync, "sync_skills", None)):
        log.warning("boot_trim: tools.skills_sync.sync_skills not found; left as upstream")
        return False
    skills_sync.sync_skills = _skip_skills_sync
    return True


def _openai_installed() -> bool:
    return importlib.util.find_spec("openai") is not None


def openai_probe() -> bool:
    """Replace upstream's "is the openai SDK importable" check with one that does not import it. The openai image plugin
    binds the function by name (``from ._common import openai_importable``), so every module that already holds the original
    is re-pointed too; a plugin imported later picks up the patched ``_common``."""
    try:
        from plugins.image_gen import _common
    except Exception:  # noqa: BLE001 - outside the gateway (tests, build scripts)
        return False
    original = getattr(_common, "openai_importable", None)
    if not callable(original):
        log.warning("boot_trim: plugins.image_gen._common.openai_importable not found; left as upstream")
        return False
    _common.openai_importable = _openai_installed
    for module in list(sys.modules.values()):
        namespace = getattr(module, "__dict__", None)
        if isinstance(namespace, dict) and namespace.get("openai_importable") is original:
            namespace["openai_importable"] = _openai_installed
    log.info("boot_trim applied: openai_probe")
    return True


# ---------------------------------------------------------------------------------------------- idle (perf 2026-11-15)
# Upstream's Group Chat ("hosted rooms") supervisor re-ensures its worker every 1 s from the gateway's event loop (a worker
# thread hop each time) and the worker re-lists rooms every 5 s (opening shared-state.db and checking its schema). Vixi has
# no Group Chat, and every room write already wakes the worker; on an idle instance these two were about a third of the
# gateway's CPU. The supervisor keeps running (it restarts a dead worker), just every HOSTED_ROOM_WATCH_S; the worker's
# fallback re-list runs every HOSTED_ROOM_IDLE_S. Active rooms keep upstream's 0.25 s polling.
HOSTED_ROOM_WATCH_S = 30.0
HOSTED_ROOM_IDLE_S = 60.0


def _after_import(name: str, fn) -> None:
    """Run ``fn(module)`` once module ``name`` has executed (now, if it already has). Never imports it early."""
    mod = sys.modules.get(name)
    if mod is not None:
        fn(mod)
        return

    import importlib.abc

    class _Hook(importlib.abc.MetaPathFinder):
        def find_spec(self, fullname, path=None, target=None):
            if fullname != name:
                return None
            sys.meta_path.remove(self)
            spec = importlib.util.find_spec(fullname)
            run = getattr(getattr(spec, "loader", None), "exec_module", None)
            if run is None:
                return spec

            def exec_module(module):
                run(module)
                try:
                    fn(module)
                except Exception:  # noqa: BLE001 - upstream keeps its default
                    log.debug("boot_trim: post-import patch of %s failed", name, exc_info=True)

            spec.loader.exec_module = exec_module
            return spec

    sys.meta_path.insert(0, _Hook())


def _hosted_rooms() -> bool:
    try:
        from gateway.run_startup import GatewayStartupMixin
    except Exception:  # noqa: BLE001 - outside the gateway (tests, build scripts)
        return False
    original = getattr(GatewayStartupMixin, "_hosted_room_worker_watcher", None)
    if original is None or getattr(original, "_vixi_slow", False):
        return original is not None

    async def watcher(self, interval: float = HOSTED_ROOM_WATCH_S) -> None:
        return await original(self, max(interval, HOSTED_ROOM_WATCH_S))

    watcher._vixi_slow = True  # type: ignore[attr-defined]
    GatewayStartupMixin._hosted_room_worker_watcher = watcher

    def idle(module) -> None:
        if isinstance(getattr(module, "_HOSTED_ROOM_IDLE_FALLBACK_SECONDS", None), (int, float)):
            module._HOSTED_ROOM_IDLE_FALLBACK_SECONDS = max(module._HOSTED_ROOM_IDLE_FALLBACK_SECONDS, HOSTED_ROOM_IDLE_S)

    _after_import("tui_gateway.hosted_room_service", idle)
    return True


PLANNED_STOP_POLL_S = 5.0


def _patch_planned_stop(run) -> bool:
    fn = getattr(run, "_run_planned_stop_watcher", None)
    kw = getattr(fn, "__kwdefaults__", None)
    if not isinstance(kw, dict) or "poll_interval" not in kw:
        return False
    kw["poll_interval"] = max(float(kw["poll_interval"] or 0), PLANNED_STOP_POLL_S)
    return True


def _planned_stop() -> bool:
    """Upstream polls for a planned-stop marker every 0.5 s for Windows, which has no SIGTERM handler; on Linux the signal
    handler consumes the marker first. 5 s keeps the Windows-style fallback, at a tenth of the wake-ups.

    Never ``import gateway.run`` here: apply() runs inside register(), while gateway.run is still executing (it loads the
    plugins), so the import blocks on that module's import lock until upstream's 5 s plugin deadline drops the whole
    plugin and every Vixi tool and hook with it (staging 2026-11-16, perf/int sha-9443b81). A partly run module is patched
    once it finishes, from a daemon thread (the import there just waits for the main thread)."""
    mod = sys.modules.get("gateway.run")
    if mod is None:
        _after_import("gateway.run", _patch_planned_stop)
        return False   # patched later, once upstream imports it (never early)
    if _patch_planned_stop(mod):
        return True

    def later() -> None:
        try:
            import importlib
            if _patch_planned_stop(importlib.import_module("gateway.run")):
                log.info("boot_trim applied: planned_stop (after gateway.run loaded)")
        except Exception:  # noqa: BLE001 - upstream keeps 0.5 s
            log.debug("boot_trim: planned-stop patch failed", exc_info=True)

    import threading
    threading.Thread(target=later, name="vixi-planned-stop", daemon=True).start()
    return False   # patched by the thread when gateway.run finishes


def apply() -> list[str]:
    """Install the replacements; returns what was changed (for the boot log and tests)."""
    done = [name for name, fn in (("dashboard", _dashboard), ("skills_sync", _skills_sync), ("hosted_rooms", _hosted_rooms),
                                            ("planned_stop", _planned_stop)) if fn()]
    if done:
        log.info("boot_trim applied: %s", ", ".join(done))
    return done
