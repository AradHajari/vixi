"""Gateway-side warm-up (wake latency, docs/qa/2026-10-29/fixes/wake-cold-start-latency.md).

Upstream builds an ``AIAgent`` per API request, lazily: the first chat after a wake pays for the ``run_agent`` import
graph, the ``api_server`` tool schemas, the model catalog/context lookup and a cold model-proxy connection. Upstream's
own boot warm-up gates only the messaging queue and warms the ``cli`` toolsets. This thread warms exactly what the API
server's ``_create_agent`` uses, then writes ``/run/hermes-cloud/gateway-warm.json``; the sidecar connects the tunnel
(the instance turns ``running``) once that marker exists (hermes_cloud/warmup.py).

Every step is optional (a failure is logged at debug level and skipped) and the whole warm-up is bounded: after
``BUDGET_S`` the marker is written with ``"partial": true`` and the stuck step is left behind on its daemon thread.
Only standard library here besides the upstream modules being warmed.
"""
from __future__ import annotations

import gc
import importlib
import json
import logging
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable

from . import client

log = logging.getLogger("hermes_cloud.warmup")

MARKER = "gateway-warm.json"
# What this gateway actually registered from the plugin (QA r3 #50): upstream abandons a plugin whose import + register()
# overruns plugins.load_timeout_seconds, and every tool it registered is dropped without a trace. The sidecar reads this
# (hermes_cloud/warmup.py PluginReadiness) and restarts the gateway once (computer) or reports needs_attention.
PLUGIN_MARKER = "gateway-plugin.json"
PLUGIN_CHECK_WAIT_S = 180.0   # discovery may legitimately run long on a loaded machine; a miss is final only after it
BUDGET_S = 15.0
PROXY_TIMEOUT_S = 3.0
DISCOVERY_WAIT_S = 20.0


def run_dir() -> Path:
    return Path(os.environ.get("HERMES_CLOUD_RUN_DIR") or Path(client.socket_path()).parent)


def is_gateway_process(environ: dict[str, str] | None = None, argv: list[str] | None = None) -> bool:
    env = os.environ if environ is None else environ
    return env.get("HERMES_S6_SUPERVISED_CHILD") == "1" and "gateway" in (sys.argv if argv is None else argv)


def is_any_gateway_process(environ: dict[str, str] | None = None, argv: list[str] | None = None) -> bool:
    """The gateway on the cloud (s6) OR on a person's computer (the node starts `hermes gateway run` directly with
    HERMES_DESKTOP_RUNNER=1). Work every gateway needs (the swarm control channel) keys on this; cloud-only boot trims
    keep :func:`is_gateway_process`."""
    env = os.environ if environ is None else environ
    args = sys.argv if argv is None else argv
    return is_gateway_process(env, args) or (env.get("HERMES_DESKTOP_RUNNER") == "1" and "gateway" in args)


# ------------------------------------------------------------------------------------------------ steps
def _imports() -> None:
    import model_tools  # noqa: F401
    import run_agent  # noqa: F401  heavy import graph, cached in sys.modules


def _sdk() -> None:
    """The model SDK (hundreds of modules read from a cold disk) and the Relay binding: upstream imports both lazily
    inside the first turn's agent construction, which put ~3 s on the first reply after a wake."""
    _imports()  # a no-op once run_agent is loaded; otherwise waits on its import lock instead of racing it
    from agent.anthropic_adapter import _get_anthropic_sdk

    _get_anthropic_sdk()
    try:
        importlib.import_module("nemo_relay")
    except ImportError:
        pass


def _skills() -> None:
    """The capability tree and its search indexes: the first turn's system prompt reads the tree, and the skill
    pre-open hook searches it before the model call."""
    from . import skills

    skills.live().tree()._build_search()  # noqa: SLF001 - the lazy build, forced


def _tools() -> None:
    import model_tools
    from hermes_cli.config import load_config_readonly
    from hermes_cli.tools_config import _get_platform_tools

    # The toolsets _create_agent (gateway/platforms/api_server.py) builds for every API turn.
    enabled = sorted(_get_platform_tools(load_config_readonly(), "api_server"))
    model_tools.get_tool_definitions(enabled_toolsets=enabled, quiet_mode=True)


def _env_probe_enabled() -> bool:
    from hermes_cli.config import load_config_readonly

    agent_cfg = load_config_readonly().get("agent")
    return not isinstance(agent_cfg, dict) or bool(agent_cfg.get("environment_probe", True))


def _env_probe() -> None:
    from agent.environment_probe import get_environment_probe_line  # was tools.env_probe (upstream v0.23.6)

    get_environment_probe_line()


def _model_context() -> None:
    from gateway.run import _resolve_gateway_model_context

    _resolve_gateway_model_context()


def _proxy() -> None:
    """One ``GET /v1/models`` on the model proxy with the instance's key: DNS/TLS and LiteLLM's key cache warm, no
    tokens, no model call. Any answer is fine; a 401 means the model key is missing or wrong."""
    base = os.environ.get("HERMES_MODEL_PROXY_URL", "").strip().rstrip("/")
    if not base:
        return
    key = ""
    try:
        from gateway.run import _resolve_runtime_agent_kwargs

        key = str(_resolve_runtime_agent_kwargs().get("api_key") or "")
    except Exception:  # noqa: BLE001
        log.debug("warm-up: runtime key not resolved", exc_info=True)
    key = key or os.environ.get("HERMES_MODEL_KEY", "")
    from . import http_pool
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    status, _raw = http_pool.request("GET", base + "/v1/models", headers=headers, timeout=PROXY_TIMEOUT_S)
    if status == 401:
        log.warning("warm-up: the model proxy refused the instance's key (401): check the model key")


STEPS: list[tuple[str, Callable[[], None], Callable[[], bool] | None]] = [
    ("imports", _imports, None),
    ("tools", _tools, None),
    ("envProbe", _env_probe, _env_probe_enabled),
    ("modelContext", _model_context, None),
    ("proxy", _proxy, None),
]


# A second lane, run at the same time as STEPS: these are mostly file reads (cold disk after a wake), which overlap with
# the first lane's work instead of adding to the boot.
SIDE_STEPS: list[tuple[str, Callable[[], None], Callable[[], bool] | None]] = [
    ("sdk", _sdk, None),
    ("skills", _skills, None),
]


def run_steps(steps: list[tuple[str, Callable[[], None], Callable[[], bool] | None]], out: dict[str, int]) -> None:
    for name, fn, enabled in steps:
        try:
            if enabled is not None and not enabled():
                continue
            t = time.monotonic()
            fn()
            out[name] = int(round((time.monotonic() - t) * 1000))
        except Exception:  # noqa: BLE001 - one failed step only skips that step
            log.debug("warm-up step %s failed", name, exc_info=True)


def write_marker(path: Path, payload: dict[str, Any]) -> None:
    tmp = path.with_name(path.name + f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(payload), encoding="utf-8")
    os.replace(tmp, path)


def plugin_registered() -> dict[str, bool | None]:
    """Is the plugin's work visible to the gateway? ``nodeRun``: node_run in the tool registry; ``delegation``: the
    ``vixi`` delegation backend registered (None where upstream has no pluggable delegation)."""
    out: dict[str, bool | None] = {"nodeRun": None, "delegation": None}
    try:
        from tools.registry import registry
        out["nodeRun"] = registry.get_entry("node_run") is not None
    except Exception:  # noqa: BLE001
        pass
    try:
        from agent import delegation_registry
        from . import model_tiers
        out["delegation"] = delegation_registry.get_provider(model_tiers.BACKEND) is not None
    except Exception:  # noqa: BLE001
        pass
    return out


def check_plugin(path: Path, *, wait_s: float = PLUGIN_CHECK_WAIT_S, poll_s: float = 1.0,
                 check: Callable[[], dict[str, bool | None]] = plugin_registered,
                 discovered: Callable[[float], bool] | None = None) -> dict[str, Any]:
    """After the plugin sweep: write what is registered. A miss is re-checked until ``wait_s`` (the sweep may still be
    committing); the file is written once with the final answer."""
    t0 = time.monotonic()
    done = (discovered or wait_for_plugin_discovery)(wait_s)
    res = check()
    while not all(v is not False for v in res.values()) and time.monotonic() - t0 < wait_s:
        time.sleep(poll_s)
        res = check()
    payload = {"pid": os.getpid(), "at": time.time(), "discovered": bool(done), **res}
    if not all(v is not False for v in res.values()):
        log.error("hermes-cloud plugin not fully registered in this gateway: %s (plugin load abandoned? see "
                  "plugins.load_timeout_seconds)", json.dumps(res))
    try:
        write_marker(path, payload)
    except OSError:
        log.debug("plugin check: marker not written", exc_info=True)
    return payload


def wait_for_plugin_discovery(timeout_s: float = DISCOVERY_WAIT_S) -> bool:
    """Block until upstream's plugin sweep (which holds the manager's discovery lock while it loads every plugin) is
    done, so the heavy imports below never compete with a plugin's 5 s load deadline (ours or a later one's)."""
    try:
        from hermes_cli import plugins

        lock = getattr(plugins._plugin_manager, "_discovery_lock", None)  # noqa: SLF001
        if lock is not None and lock.acquire(timeout=timeout_s):
            lock.release()
            return True
        return lock is None
    except Exception:  # noqa: BLE001 - no upstream here (tests): nothing to wait for
        log.debug("warm-up: discovery wait skipped", exc_info=True)
        return True


def warm(marker: Path, *, steps=None, side_steps=None, budget_s: float = BUDGET_S, wait_discovery: bool = False,
         freeze: bool = False) -> dict[str, Any]:
    """Run the steps on a worker thread, wait at most ``budget_s``, then write the marker. Returns its payload.

    ``freeze``: after the steps, ``gc.freeze()`` the ~250k objects the boot just built (modules, tool schemas, SDK classes
    that live as long as the process). Upstream's housekeeping runs a full ``gc.collect()`` (~270 ms, interpreter lock held)
    on its first tick, which lands on the first chat after a wake, and again after every turn; with the boot heap frozen
    each of those scans only what the turns allocated."""
    t0 = time.monotonic()
    timings: dict[str, int] = {}
    done = threading.Event()

    def work() -> None:
        try:
            if wait_discovery:
                wait_for_plugin_discovery()
            side = threading.Thread(target=run_steps, args=(SIDE_STEPS if side_steps is None and steps is None else side_steps or [], timings),
                                    name="vixi-warmup-side", daemon=True)
            side.start()
            run_steps(STEPS if steps is None else steps, timings)
            side.join(budget_s)
        finally:
            done.set()

    threading.Thread(target=work, name="vixi-warmup-steps", daemon=True).start()
    finished = done.wait(budget_s)
    if freeze:
        gc.freeze()
    payload: dict[str, Any] = {"pid": os.getpid(), "ms": int(round((time.monotonic() - t0) * 1000)), "steps": dict(timings)}
    if not finished:
        payload["partial"] = True
        log.warning("warm-up: not finished after %gs (done: %s)", budget_s, ",".join(timings) or "none")
    try:
        write_marker(marker, payload)
    except OSError:
        log.debug("warm-up: marker not written", exc_info=True)
    log.info("warm-up: %s", json.dumps(payload, separators=(",", ":")))
    return payload


def start_gateway_warmup() -> threading.Thread | None:
    """Called from the plugin's register(); does nothing outside a gateway process. Runs in the desktop gateway too:
    the node's sidecar waits for this marker before it connects the tunnel (without it every desktop boot waited the
    sidecar's full budget)."""
    if not is_any_gateway_process():
        return None
    marker = run_dir() / MARKER
    try:
        marker.unlink(missing_ok=True)  # a gateway restart in a running container starts cold again
    except OSError:
        pass
    t = threading.Thread(target=warm, args=(marker,), kwargs={"wait_discovery": True, "freeze": True}, name="vixi-warmup", daemon=True)
    t.start()
    pm = run_dir() / PLUGIN_MARKER
    try:
        pm.unlink(missing_ok=True)
    except OSError:
        pass
    threading.Thread(target=check_plugin, args=(pm,), name="vixi-plugin-check", daemon=True).start()
    return t
