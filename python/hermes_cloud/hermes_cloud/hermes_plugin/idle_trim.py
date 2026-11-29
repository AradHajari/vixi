"""Upstream gateway timers that wake an idle instance, made event-driven or slow (perf 2026-11-15, lane 2 batch 2).

Under gVisor every timer wake-up of a sleeping interpreter costs ~0.6-0.9 ms of host CPU (measured on worker-1),
so an idle gateway's cost is roughly its wake-up rate. A probe of an idle staging gateway (``sys.remote_exec``, counting
timer arms by call site for 60 s) found ~1,100 wake-ups a minute, almost all from upstream code polling for things that
either never happen in Vixi or that announce themselves:

======================================  ==========  =========================================================
site                                    per minute  change
======================================  ==========  =========================================================
uvicorn ``Server.main_loop``            600         sleeps UVICORN_TICK_S; ``should_exit = True`` wakes it at once
session housekeeping / stall watchers   120         ``_interruptible_sleep``: one sleep per SLICE_S, not per second
kanban notifier / dispatcher            120         ``_sleep_between_ticks``: same; notifier interval 5 s -> 30 s
platform reconnect watcher              60          idle re-check of failed platforms every RECONNECT_STEP_S
drain-control marker (to_thread)        60          every 15 s (the marker comes from upstream's dashboard/CLI)
cron ticker thread (Vixi p05)           60          waits for an inotify event on cron/ instead of a 1 s stat loop
housekeeping thread (delivery queue)    60          same, on the delivery queue file
handoff watcher (CLI -> gateway)        30          every 15 s (no CLI in the hosted image)
async delegation watcher                30          waits for a completion-queue put (2 s while one is queued)
heartbeat goals poll / loop floor       24          30 s / 60 s
======================================  ==========  =========================================================

Each patch checks its seam and leaves upstream as it is when the seam moved (logged, never raised). Source-level edits
(``_edit``) recompile one method from upstream's own source with an exact, counted string replacement.
"""
from __future__ import annotations

import asyncio
import inspect
import logging
import sys
import textwrap
import threading
import time
from pathlib import Path
from typing import Any, Callable

from . import fsgate

log = logging.getLogger("hermes_cloud.idle_trim")

UVICORN_TICK_S = 10.0       # the Date header and max-requests check run this often; exit is immediate
SLICE_S = 30.0              # longest single sleep inside upstream's "interruptible" waits (tasks are cancelled at stop)
RECONNECT_STEP_S = 10.0
DRAIN_CONTROL_S = 15.0
HANDOFF_S = 15.0
KANBAN_NOTIFY_S = 30.0
HEARTBEAT_POLL_S = 30.0
LOOP_FLOOR_S = 60.0
DELEGATION_IDLE_S = 30.0


# ---------------------------------------------------------------------------------------------- helpers
def _edit(owner: Any, attr: str, edits: list[tuple[str, str]], extra: dict[str, Any] | None = None) -> bool:
    """Recompile ``owner.attr`` from its source with each ``old`` replaced by ``new`` (each must occur exactly once)."""
    fn = inspect.getattr_static(owner, attr, None)
    raw = getattr(fn, "__func__", fn)
    if raw is None or getattr(raw, "_vixi_idle", False):
        return raw is not None
    try:
        src = textwrap.dedent(inspect.getsource(raw))
    except (OSError, TypeError):
        log.warning("idle_trim: no source for %s.%s; left as upstream", getattr(owner, "__name__", owner), attr)
        return False
    if "super()" in src or "__class__" in src:
        return False
    for old, new in edits:
        if src.count(old) != 1:
            log.warning("idle_trim: seam moved in %s.%s (%r x%d); left as upstream", getattr(owner, "__name__", owner),
                        attr, old[:50], src.count(old))
            return False
        src = src.replace(old, new)
    g = raw.__globals__
    for k, v in (extra or {}).items():
        g.setdefault(k, v)
    ns: dict[str, Any] = {}
    exec(compile(src, f"<vixi idle_trim {raw.__qualname__}>", "exec"), g, ns)  # noqa: S102 - upstream's own source
    new = ns[raw.__name__]
    new = getattr(new, "__func__", new)
    new.__qualname__ = raw.__qualname__
    new.__defaults__, new.__kwdefaults__ = raw.__defaults__, raw.__kwdefaults__
    new._vixi_idle = True  # type: ignore[attr-defined]
    setattr(owner, attr, staticmethod(new) if isinstance(fn, staticmethod) else new)
    return True


def _defaults(fn: Any, **values: float) -> bool:
    """Raise keyword defaults (positional-or-keyword parameters) of ``fn`` to at least ``values``."""
    fn = getattr(fn, "__func__", fn)
    if fn is None or fn.__defaults__ is None:
        return False
    params = [p for p in inspect.signature(fn).parameters.values() if p.default is not inspect.Parameter.empty
              and p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD)]
    if len(params) != len(fn.__defaults__) or not all(n in {p.name for p in params} for n in values):
        return False
    fn.__defaults__ = tuple(max(float(d), values[p.name]) if p.name in values else d
                            for p, d in zip(params, fn.__defaults__))
    return True


def _poke_on_set(ev: threading.Event) -> None:
    """Make ``ev.set()`` also wake fsgate's ``wait_sync`` waiters (they re-check their stop event)."""
    if getattr(ev, "_vixi_poke", False):
        return
    orig = ev.set

    def set_() -> None:
        orig()
        fsgate.poke()

    try:
        ev.set = set_  # type: ignore[method-assign]
        ev._vixi_poke = True  # type: ignore[attr-defined]
    except AttributeError:
        pass


def _watch_files(w: Any, files: list[Path]) -> frozenset[str] | None:
    keys: set[str] = set()
    for f in files:
        try:
            f.parent.mkdir(parents=True, exist_ok=True)
        except OSError:
            return None
        if not w.watch(str(f.parent)):
            return None
        keys.update(str(f) + s for s in ("", "-wal", "-journal"))
    return frozenset(keys)


# ---------------------------------------------------------------------------------------------- uvicorn
class _ExitFlag:
    """``Server.should_exit`` as a data descriptor: setting it True wakes the patched main loop at once."""

    def __get__(self, obj: Any, owner: Any = None) -> Any:
        return self if obj is None else obj.__dict__.get("_vixi_should_exit", False)

    def __set__(self, obj: Any, value: Any) -> None:
        obj.__dict__["_vixi_should_exit"] = value
        ev, loop = obj.__dict__.get("_vixi_exit_ev"), obj.__dict__.get("_vixi_exit_loop")
        if value and ev is not None and loop is not None:
            try:
                loop.call_soon_threadsafe(ev.set)
            except RuntimeError:
                pass


async def _uvicorn_main_loop(self: Any) -> None:
    self.__dict__["_vixi_exit_ev"] = ev = asyncio.Event()
    self.__dict__["_vixi_exit_loop"] = asyncio.get_running_loop()
    counter = 0
    should_exit = await self.on_tick(counter)
    while not should_exit:
        counter = (counter + 10) % 864000   # a multiple of 10: on_tick's once-a-second branch runs every tick
        if not self.should_exit:
            try:
                await asyncio.wait_for(ev.wait(), UVICORN_TICK_S)
            except asyncio.TimeoutError:
                pass
        should_exit = await self.on_tick(counter)


def _uvicorn() -> bool:
    try:
        from uvicorn.server import Server
    except Exception:  # noqa: BLE001
        return False
    if getattr(Server.main_loop, "_vixi_idle", False):
        return True
    try:
        src = inspect.getsource(Server.main_loop)
    except (OSError, TypeError):
        return False
    if "asyncio.sleep(0.1)" not in src or "on_tick(counter)" not in src:
        log.warning("idle_trim: uvicorn Server.main_loop changed; left as upstream")
        return False
    _uvicorn_main_loop._vixi_idle = True  # type: ignore[attr-defined]
    Server.should_exit = _ExitFlag()  # type: ignore[assignment]
    Server.main_loop = _uvicorn_main_loop  # type: ignore[method-assign]
    return True


# ---------------------------------------------------------------------------------------------- event-loop watchers
async def _interruptible_sleep(runner: Any, seconds: float) -> None:
    end = time.monotonic() + float(seconds)
    while getattr(runner, "_running", False):
        left = end - time.monotonic()
        if left <= 0:
            return
        await asyncio.sleep(min(left, SLICE_S))


async def _sleep_between_ticks(self: Any, interval: float) -> None:
    await _interruptible_sleep(self, max(float(interval), 1.0))


def _watchers() -> list[str]:
    done: list[str] = []
    try:
        from gateway import run_watchers
        if callable(getattr(run_watchers, "_interruptible_sleep", None)):
            run_watchers._interruptible_sleep = _interruptible_sleep
            done.append("session_watchers")
    except Exception:  # noqa: BLE001
        pass
    try:
        from gateway.kanban_watchers import GatewayKanbanWatchersMixin as K
        if callable(getattr(K, "_sleep_between_ticks", None)):
            K._sleep_between_ticks = _sleep_between_ticks
            _defaults(K._kanban_notifier_watcher, interval=KANBAN_NOTIFY_S)
            done.append("kanban")
    except Exception:  # noqa: BLE001
        pass
    try:
        from gateway.run_adapters import GatewayAdapterLifecycleMixin as A
        if _edit(A, "_platform_reconnect_watcher", [("await asyncio.sleep(1)", "await asyncio.sleep(_vixi_reconnect_step)")],
                 {"_vixi_reconnect_step": RECONNECT_STEP_S}):
            done.append("reconnect")
        if _defaults(A._handoff_watcher, interval=HANDOFF_S):
            done.append("handoff")
    except Exception:  # noqa: BLE001
        log.debug("idle_trim: run_adapters", exc_info=True)
    try:
        from gateway.run_shutdown import GatewayShutdownMixin as S
        if _defaults(S._drain_control_watcher, interval=DRAIN_CONTROL_S):
            done.append("drain_control")
    except Exception:  # noqa: BLE001
        pass
    try:
        from gateway.run_notifications import GatewayNotificationsMixin as N
        if _edit(N, "_async_delegation_watcher", [("await asyncio.sleep(interval)",
                                                   "await _vixi_completion_wait(interval)")],
                 {"_vixi_completion_wait": _completion_wait}):
            done.append("async_delegation")
    except Exception:  # noqa: BLE001
        log.debug("idle_trim: run_notifications", exc_info=True)
    try:
        from hermes_cli import heartbeat
        if isinstance(getattr(heartbeat, "POLL_SECONDS", None), (int, float)):
            heartbeat.POLL_SECONDS = max(float(heartbeat.POLL_SECONDS), HEARTBEAT_POLL_S)
            done.append("heartbeat_poll")
    except Exception:  # noqa: BLE001
        pass
    try:
        from gateway import shutdown_watchdog as sw
        if _defaults(sw._arm_loop_floor_timer, interval=LOOP_FLOOR_S):
            sw.DEFAULT_LOOP_FLOOR_TIMER_INTERVAL_S = max(sw.DEFAULT_LOOP_FLOOR_TIMER_INTERVAL_S, LOOP_FLOOR_S)
            done.append("loop_floor")
    except Exception:  # noqa: BLE001
        pass
    return done


_completion_ev: asyncio.Event | None = None
_completion_loop: asyncio.AbstractEventLoop | None = None


def _hook_completion_queue() -> bool:
    global _completion_ev, _completion_loop
    from tools.process_registry import process_registry as pr
    q = pr.completion_queue
    if getattr(q, "_vixi_hooked", False):
        return True
    orig = q.put

    def put(item: Any, *a: Any, **k: Any) -> Any:
        r = orig(item, *a, **k)
        ev, loop = _completion_ev, _completion_loop
        if ev is not None and loop is not None:
            try:
                loop.call_soon_threadsafe(ev.set)
            except RuntimeError:
                pass
        return r

    q.put = put
    q._vixi_hooked = True
    return True


async def _completion_wait(interval: float) -> None:
    """The async delegation watcher's pause: ``interval`` while anything is queued, else until a completion is queued
    (or DELEGATION_IDLE_S, for the orphan sweep and anything put without the hook)."""
    global _completion_ev, _completion_loop
    try:
        from tools.process_registry import process_registry as pr
        queued = not pr.completion_queue.empty()
        hooked = _hook_completion_queue()
    except Exception:  # noqa: BLE001
        queued, hooked = True, False
    if queued or not hooked:
        await asyncio.sleep(interval)
        return
    if _completion_ev is None:
        _completion_ev, _completion_loop = asyncio.Event(), asyncio.get_running_loop()
    _completion_ev.clear()
    if not pr.completion_queue.empty():
        return
    try:
        await asyncio.wait_for(_completion_ev.wait(), DELEGATION_IDLE_S)
    except asyncio.TimeoutError:
        pass


# ---------------------------------------------------------------------------------------------- threads
def _housekeeping() -> bool:
    try:
        from gateway import run_delivery_queue_watch as m
    except Exception:  # noqa: BLE001
        return False
    original = getattr(m, "wait_for_next_tick", None)
    if original is None or getattr(original, "_vixi_idle", False):
        return original is not None

    def wait_for_next_tick(stop_event, interval, watch, chore) -> None:
        w = fsgate.watcher()
        if watch is None or w is None:
            return original(stop_event, interval, watch, chore)
        try:
            from cron.delivery_queue import queue_path
            watch.refresh_homes()
            keys = _watch_files(w, [Path(queue_path(h)) for h in watch._served])
        except Exception:  # noqa: BLE001
            keys = None
        if not keys:
            return original(stop_event, interval, watch, chore)
        _poke_on_set(stop_event)
        deadline = time.monotonic() + interval
        while not stop_event.is_set():
            left = deadline - time.monotonic()
            if left <= 0:
                return
            w.wait_sync(keys, left, stop_event)
            if stop_event.is_set():
                return
            if watch.changed():
                chore(m.DRAIN_LABEL, watch.drain)

    wait_for_next_tick._vixi_idle = True  # type: ignore[attr-defined]
    m.wait_for_next_tick = wait_for_next_tick
    return True


class _CronStop:
    """The cron ticker's stop event, whose ``wait`` also ends when a watched cron/jobs.json changes (inotify)."""

    def __init__(self, ev: threading.Event, w: Any, keys: frozenset[str]) -> None:
        self._ev, self._w, self._keys = ev, w, keys

    def is_set(self) -> bool:
        return self._ev.is_set()

    def wait(self, timeout: float | None = None) -> bool:
        if timeout is None:
            timeout = 3600.0
        self._w.wait_sync(self._keys, timeout, self._ev)
        return self._ev.is_set()


def _cron() -> bool:
    try:
        from cron import vixi_cron_wake as m
    except Exception:  # noqa: BLE001
        return False
    original = getattr(m, "wait_until_due", None)
    if original is None or getattr(original, "_vixi_idle", False) or not isinstance(getattr(m, "STEP_S", None), float):
        return original is not None and getattr(original, "_vixi_idle", False)

    def wait_until_due(stop_event: Any, deadline: float, homes_fn: Callable | None = None, *,
                       clock: Callable[[], float] = time.monotonic) -> None:
        w = fsgate.watcher()
        keys = None
        if w is not None:
            try:
                keys = _watch_files(w, [Path(h) / "cron" / "jobs.json" for h in (homes_fn() if homes_fn else m._default_homes())])
            except Exception:  # noqa: BLE001
                keys = None
        if not keys or not isinstance(stop_event, threading.Event):
            return original(stop_event, deadline, homes_fn, clock=clock)
        _poke_on_set(stop_event)
        step = m.STEP_S
        m.STEP_S = 3600.0   # the ticker's deadline and the next job's due time still bound every wait
        try:
            return original(_CronStop(stop_event, w, keys), deadline, homes_fn, clock=clock)
        finally:
            m.STEP_S = step

    wait_until_due._vixi_idle = True  # type: ignore[attr-defined]
    m.wait_until_due = wait_until_due
    return True


def apply() -> list[str] | None:
    """Install the patches, never from inside upstream's plugin load.

    register() runs while ``gateway.run`` is still executing (it loads the plugins); importing gateway modules there can
    block on that module's import lock until upstream's 5 s plugin deadline drops the whole plugin (staging 2026-11-16,
    see boot_trim._planned_stop). So when ``gateway.run`` is in sys.modules the patches go in from a daemon thread whose
    ``import gateway.run`` simply waits for the main thread to finish it; the watchers, the API server loop and the
    housekeeping/cron threads all start later in ``GatewayRunner.start()`` or look the patched names up on every tick.
    Returns None when deferred."""
    if "gateway.run" in sys.modules:
        def later() -> None:
            try:
                import importlib
                importlib.import_module("gateway.run")
                apply_now()
            except Exception:  # noqa: BLE001 - upstream keeps its timers
                log.warning("idle_trim: deferred apply failed", exc_info=True)

        threading.Thread(target=later, name="vixi-idle-trim", daemon=True).start()
        return None
    return apply_now()


def apply_now() -> list[str]:
    """Install every patch whose seam is where it was; returns their names (for the boot log and tests)."""
    done: list[str] = []
    for name, fn in (("uvicorn", _uvicorn), ("housekeeping_thread", _housekeeping), ("cron_thread", _cron)):
        try:
            if fn():
                done.append(name)
        except Exception:  # noqa: BLE001 - never block the gateway's start
            log.warning("idle_trim: %s failed; left as upstream", name, exc_info=True)
    try:
        done += _watchers()
    except Exception:  # noqa: BLE001
        log.warning("idle_trim: watchers failed", exc_info=True)
    if done:
        log.info("idle_trim applied: %s", ", ".join(done))
    return done
