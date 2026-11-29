"""The cloud browser outlives the turn, so the user can take over a tab (BUG-BFM-7; docs/BROWSER-VIEW.md "Lifecycle").

Upstream closes a chat's Chromium at the end of every turn: ``cleanup_task_resources`` calls
``run_agent.cleanup_browser(task_id)`` (agent/chat_completion_helpers.py, resolved at call time through ``_ra()``), and
``task_id`` is the chat's session id, the same key browser_exec uses for its Chromium (tools/browser_use_cli.py
``_backend_cache_key``; ``<task>@<home>`` under a served profile, ``::local`` for the hybrid sidecar). A tab handed to
the user (browser_handoff) or one they would like to click around in was gone before they could touch it.

``install()`` points ``run_agent.cleanup_browser`` at ``deferred``: the per-turn (and agent-close) cleanup keeps the
browser for ``LINGER_S``, longer while the user holds a handoff or is using the pane, up to ``HANDOFF_MAX_S``. The idle
janitor and shutdown keep upstream's real functions (tools/browser_session_lifecycle.py ``cleanup_inactive_sessions``,
``cleanup_all_browsers``), so the 30-minute inactivity limit still ends everything. Session state is upstream's
tools/browser_session.py (``_active_sessions``, ``_session_last_activity``, ``owner_task_id``). Stdlib only; upstream
modules are imported lazily.
"""
from __future__ import annotations

import contextlib
import logging
import threading
import time
from typing import Any, Callable

from . import client

log = logging.getLogger("hermes_cloud.browser_linger")

LINGER_S = 600          # any tab: the user can take over for 10 minutes after a turn
HANDOFF_MAX_S = 1800    # = config_init.BROWSER_INACTIVITY_S; the idle janitor ends it at the latest
MAX_LINGERING = 2       # browsers kept alive at once (16 GB instance budget; oldest non-handoff reaped first)

_lock = threading.Lock()
_lingering: dict[str, dict[str, Any]] = {}     # task_id -> {"ended_at", "timer"}: browsers kept after their turn
_real: list[Callable[..., Any] | None] = [None]


def _bs():
    from tools import browser_session  # upstream, inside the gateway
    return browser_session


def _lifecycle():
    from tools import browser_session_lifecycle
    return browser_session_lifecycle


def _keys(task_id: str) -> list[str]:
    """Session keys serving ``task_id``: the ones upstream's ``cleanup_browser(task_id)`` would close (its exact key,
    its ``::local`` sidecar, its ``<task>@<home>`` keys). [] when upstream is absent."""
    try:
        bs = _bs()
        with bs._cleanup_lock:  # noqa: SLF001
            return [k for k in bs._active_sessions if k == task_id or bs.owner_task_id(k) == task_id]  # noqa: SLF001
    except Exception:  # noqa: BLE001
        return []


def _used_since(task_id: str, ended_at: float) -> bool:
    """A newer turn drove this browser after the turn that left it (its own end defers again)."""
    try:
        activity = _bs()._session_last_activity  # noqa: SLF001
        return max((float(activity.get(k, 0)) for k in _keys(task_id)), default=0.0) > ended_at + 1
    except Exception:  # noqa: BLE001
        return False


def _state(task_id: str) -> dict[str, Any] | None:
    """This chat's browser as the pane sees it: a handoff on one of its tabs, the user's last input there. Asked per
    Chromium (its debugging port) so another chat's handoff never keeps this one, nor the other way round; instance-wide
    only when the port is unknown. None when the agent is unreachable."""
    from .site_logins import chat_cdp_port
    return client.browser_linger_state(chat_cdp_port(task_id))


def _held(state: dict[str, Any] | None, now: float) -> bool:
    """The user holds this browser: a handoff not yet Done, or input in the pane in the last LINGER_S."""
    if not isinstance(state, dict):
        return False
    return bool(state.get("handoff")) or now - float(state.get("userInputAt") or 0) / 1000 < LINGER_S


def _reap(task_id: str) -> None:
    """Upstream's real cleanup, under the session owner's profile scope like the idle janitor (a timer thread has no
    profile scope of its own)."""
    with _lock:
        entry = _lingering.pop(task_id, None)
    if entry and entry.get("timer"):
        entry["timer"].cancel()
    real = _real[0]
    if real is None:
        return
    keys = _keys(task_id)
    try:
        scope = _lifecycle()._session_owner_scope(keys[0] if keys else task_id)  # noqa: SLF001
    except Exception:  # noqa: BLE001
        scope = contextlib.nullcontext()
    try:
        with scope:
            real(task_id)
    except Exception as exc:  # noqa: BLE001 - the idle janitor retries
        log.warning("browser linger: cleanup of %s failed: %s", task_id, exc)


def _drop(task_id: str, ended_at: float | None = None) -> None:
    """Not lingering any more (a turn owns the browser again): forget it without closing anything. ``ended_at`` only
    drops that entry, never one a later turn end has just made."""
    with _lock:
        cur = _lingering.get(task_id)
        if cur is None or (ended_at is not None and cur["ended_at"] != ended_at):
            return
        entry = _lingering.pop(task_id)
    if entry and entry.get("timer"):
        entry["timer"].cancel()


def _arm(task_id: str, ended_at: float) -> threading.Timer:
    t = threading.Timer(LINGER_S, _check, (task_id, ended_at))
    t.daemon = True
    t.start()
    return t


def turn_started(task_id: str | None = None, session_id: str | None = None, **_: Any) -> None:
    """``pre_llm_call`` (once per turn): the chat's browser belongs to this turn now, so it is no longer lingering and
    is never evicted for MAX_LINGERING. Its end defers again. Returns None (no context for the model)."""
    for tid in {task_id, session_id} - {None, ""}:
        _drop(str(tid))
    return None


def _evict(keep: str) -> None:
    """Over MAX_LINGERING: reap the oldest lingering browsers the user does not hold. A browser a newer turn is using
    leaves the list first (never closed mid-turn, and it does not count); one with a handoff or recent input stays even
    past the cap."""
    with _lock:
        if len(_lingering) <= MAX_LINGERING:
            return
        others = sorted((e["ended_at"], k) for k, e in _lingering.items() if k != keep)
    for ended_at, k in others:
        if _used_since(k, ended_at):
            _drop(k, ended_at)
    now = time.time()
    for ended_at, k in others:
        with _lock:
            if len(_lingering) <= MAX_LINGERING:
                return
            entry = _lingering.get(k)
            if entry is None or entry["ended_at"] != ended_at:
                continue
        if not _held(_state(k), now):
            _reap(k)


def deferred(task_id: str | None = None) -> None:
    """Stands in for ``run_agent.cleanup_browser`` at turn end: keep the chat's browser for the user."""
    real = _real[0]
    tid = task_id or "default"
    if real is None:
        return
    keys = _keys(tid)
    if not keys:
        real(task_id)    # nothing to keep: the real thing is cheap
        return
    try:
        lifecycle = _lifecycle()
        for key in keys:   # the 30-minute janitor counts from the turn end
            lifecycle.update_session_activity(key)
    except Exception:  # noqa: BLE001
        pass
    now = time.time()
    _drop(tid)
    with _lock:
        _lingering[tid] = {"ended_at": now, "timer": None}
    _evict(tid)
    with _lock:
        if tid in _lingering and _lingering[tid]["ended_at"] == now:
            _lingering[tid]["timer"] = _arm(tid, now)


def _check(task_id: str, ended_at: float) -> None:
    with _lock:
        entry = _lingering.get(task_id)
        if entry is None or entry["ended_at"] != ended_at:
            return   # reaped, or a newer turn ended and re-deferred
    if not _keys(task_id):
        _drop(task_id, ended_at)
        return
    if _used_since(task_id, ended_at):
        _drop(task_id, ended_at)
        return   # a turn is using it now; its own end defers again
    state = _state(task_id)
    if state is None:
        _reap(task_id)
        return
    now = time.time()
    if _held(state, now) and now - ended_at < HANDOFF_MAX_S:
        with _lock:
            if _lingering.get(task_id) is entry:
                entry["timer"] = _arm(task_id, ended_at)
        return
    _reap(task_id)


def install() -> bool:
    """run_agent.cleanup_browser -> deferred(); upstream resolves it at call time (_ra().cleanup_browser in
    agent/chat_completion_helpers.py ``cleanup_task_resources``, ``from run_agent import cleanup_browser`` in
    agent/client_lifecycle.py ``_close_task_resources``), so per-turn and agent-close cleanups are deferred while the idle
    janitor / shutdown keep the real one (run_agent re-exports tools/browser_session_lifecycle.py ``cleanup_browser``;
    the janitor and ``cleanup_all_browsers`` call ``cleanup_single_session`` directly). False (and upstream's
    behaviour) when the names moved."""
    try:
        import run_agent
    except Exception:  # noqa: BLE001
        log.warning("browser linger: run_agent not importable; the browser closes at turn end")
        return False
    cur = getattr(run_agent, "cleanup_browser", None)
    if cur is deferred:
        return True
    if not callable(cur):
        log.warning("browser linger: run_agent.cleanup_browser is missing; the browser closes at turn end")
        return False
    _real[0] = cur
    run_agent.cleanup_browser = deferred
    return True
