"""``POST /v1/runs/{run_id}/interrupt``: Vixi "Send now" (patch p16).

Owner rule (2026-11-22, after a Send now let a turn keep clicking through a purchase in the background): Send now ENDS the
running turn at once. Nothing it started goes on as an autonomous background turn (the QA-019 detach, p19, is retired:
``vixi_detach.enabled()`` is False). What happens, in order:

1. **The step in flight is left to finish.** Upstream's authority Stop (``stop_run`` -> ``SessionAuthority.interrupt``) hard
   interrupts the turn's agent: the model call is cancelled, every tool call the model had planned but not started gets
   "[Tool execution skipped ... not started]" (``agent/tool_executor.py``), so NO further browser click, payment, send,
   computer action or command starts. The call that was running when the person pressed Send now ends or finishes by
   itself (a click, a page load); a plain shell command that is still running is first handed to the background process
   list (below), so a long install is not killed.
2. **(Owner 2026-11-25, reverting the 2026-11-23 kill rule) A running command is NEVER killed by Send now or by a steer.**
   The app's Send now is a steer now (``vixi_steer.deliver``: upstream ``redirect``, the run goes on); this route stays for
   older clients and is the same graceful path, ending only the model call/steps:
   **Yield a running command.** ``AIAgent.redirect()``'s own mechanism (``tools.context.request_yield``): a foreground
   ``terminal`` command or the plugin's ``node_run`` hands its live process to the process registry and returns
   ("yielded_to_background" + id), visible in the background list with its own Stop. That is a command the person can see and
   stop, not an agent that keeps deciding what to do.
3. **Tell the plugins the turn is stopped.** Upstream's ``agent_loop_stopped`` hook (kwargs ``session_key``, ``session_id``,
   ``run_id``, ``platform``, ``reason="send_now"``) fires, so a plugin that holds a per-turn resource (an open payment
   request waiting for the person's approval) can release it at once. The turn's end fires ``on_session_end`` with
   ``interrupted=True`` as for every ended turn.
4. The person's message runs as the next turn (the client's queue sends it when the run ends ``run.cancelled``); it reads the
   history as the interrupted turn left it: its real tool calls and results, the skipped ones marked as not run.

The app's Stop (``/v1/runs/{id}/stop``) is different: the sidecar closes every cloud background process of the chat
afterwards (hermes_cloud ``Agent.after_forwarded`` -> plugin ``background.stop_chat``), never the laptop's.

Answers 200 ``{run_id, status: "interrupting", backgrounded: n}`` (``backgrounded``: commands handed to the background list),
409 ``run_not_active`` when this process has no live agent for the run (not started yet or already over: the client then just
sends its message when the run ends), 404 like the other run routes for a run the caller does not own.
"""
from __future__ import annotations

import asyncio
import logging
import sys
import threading
import time
from typing import Any

from aiohttp import web

logger = logging.getLogger(__name__)

#: A yielding step (terminal's wait loop polls every <= 0.2 s, node_run's every 0.3 s) takes the request well within this.
TAKE_S = 2.0
#: Then its tool call returns ("yielded_to_background" + id) before the turn is ended, so the result is in the transcript.
SETTLE_S = 2.0


def _worker_tids(agent: Any) -> tuple[Any, Any, list[int]]:
    tracker = getattr(agent, "_tool_worker_threads", None)
    lock = getattr(agent, "_tool_worker_threads_lock", None)
    if tracker is None or lock is None:
        return None, None, []
    with lock:
        return tracker, lock, list(tracker)


def yield_running_steps(agent: Any, *, take_s: float = TAKE_S, settle_s: float = SETTLE_S) -> int:
    """Ask every tool worker of ``agent`` to yield (upstream ``request_yield``, the path a mid-command user message takes)
    and wait until each yielding step handed its work to the background and returned. Returns how many did. Steps that do
    not yield keep the request only until this returns (it is withdrawn), so a later command never yields by surprise."""
    if agent is None:
        return 0
    try:
        from tools.context import _lock as _yield_lock, _yield_threads, consume_yield, request_yield
    except Exception:  # noqa: BLE001 - an upstream without yield: the turn just ends
        return 0

    def is_thread_yield_requested(tid: int) -> bool:  # v0.23.6 dropped the public reader
        with _yield_lock:
            return tid in _yield_threads
    tracker, lock, tids = _worker_tids(agent)
    if not tids:
        return 0
    for tid in tids:
        request_yield(tid)
    pending, took = set(tids), set()
    end = time.monotonic() + take_s
    while pending and time.monotonic() < end:
        for tid in list(pending):
            with lock:
                alive = tid in tracker
            if not is_thread_yield_requested(tid):
                pending.discard(tid)
                if alive:
                    took.add(tid)
            elif not alive:
                pending.discard(tid)
                consume_yield(tid)
        if pending:
            time.sleep(0.02)
    for tid in pending:
        consume_yield(tid)   # not a step that yields (a model call, a browser click): it ends with the turn
    end = time.monotonic() + settle_s
    left = set(took)
    while left and time.monotonic() < end:
        with lock:
            left = {t for t in left if t in tracker}
        if left:
            time.sleep(0.02)
    return len(took)


def _halt(agent: Any, on: bool) -> None:
    """No planned tool call starts while Send now waits for a running command to yield (``agent/vixi_steer.py``, p58)."""
    if agent is None:
        return
    try:
        from agent import vixi_steer
        vixi_steer.halt(agent, on)
    except Exception:  # noqa: BLE001 - an image without p58: the interrupt flag alone ends the turn
        pass


def announce_stop(session_id: str, run_id: str, reason: str = "send_now") -> None:
    """Fire upstream's ``agent_loop_stopped`` plugin hook (on a thread: a slow plugin never delays the route)."""
    def fire() -> None:
        try:
            from hermes_cli.plugins import invoke_hook
            invoke_hook("agent_loop_stopped", session_key=session_id, session_id=session_id, run_id=run_id,
                        platform="api", reason=reason, invalidation_reason=reason)
        except Exception:  # noqa: BLE001 - a misbehaving plugin never breaks the interrupt
            logger.debug("[vixi] agent_loop_stopped hook failed for run %s", run_id, exc_info=True)
    threading.Thread(target=fire, name="vixi-turn-stopped", daemon=True).start()


def _authority_agent(adapter: Any, run_id: str) -> Any:
    """The agent of the running authority admission ``run_id`` (the one SessionAuthority.interrupt would reach)."""
    try:
        from gateway.platforms.api_server_authority_runs import run_admission
        owned = run_admission(adapter, run_id)
        if owned is None:
            return None
        authority, row = owned
        if row.get("status") != "started":
            return None
        generation, agent = authority.adopted.get(row["target_session_id"], (None, None))
        return agent if generation == row.get("generation") else None
    except Exception:  # noqa: BLE001
        logger.debug("[vixi] no agent for run %s", run_id, exc_info=True)
        return None


async def handle_interrupt(adapter: Any, request: web.Request) -> web.Response:
    from gateway.platforms import api_server_runs as _runs
    api_server = sys.modules["gateway.platforms.api_server"]
    run_id, status, agent, _task, err = _runs._load_owned_run(
        adapter, request, _api_server=api_server, permission="stop", active_fallback=True)
    if err is not None:
        return err
    # Vixi chats are session-authority admissions (api_turn_v1): their agent is not in _active_run_agents. Upstream's
    # authority Stop (stop_run -> SessionAuthority.interrupt) only interrupts the turn's agent, with its claim/adoption
    # races handled, and never reaps background processes (only the legacy SSE path reaps): exactly Send now.
    if (getattr(adapter.gateway_runner, "session_authority", None) is not None
            and not (_task is not None and (status or {}).get("delivery_id"))):
        from gateway.platforms.api_server_authority_runs import run_admission, stop_run, store_error_response
        from persistence.core.errors import AuthorityRefusal as RuntimeStoreError
        owned = run_admission(adapter, run_id)
        if owned is not None and owned[1].get("status") == "terminal":
            # QA-099: the admission is over (Stop, a finished answer, a failure). stop_run would hand back its outcome
            # ("cancelled") and the route would call that "interrupting"; nothing ran, so the client just sends.
            return web.json_response({"error": {"code": "run_not_active", "message": f"Run is not running here: {run_id}"}},
                                     status=409)
        if owned is not None:
            agent = _authority_agent(adapter, run_id)
            _halt(agent, True)      # first act: nothing new starts while a running command is handed to the background
            try:
                moved = await asyncio.to_thread(yield_running_steps, agent)   # owner 2026-11-25: a command survives (background list)
                res = await stop_run(adapter, run_id)
            except RuntimeStoreError as exc:
                return store_error_response(api_server._openai_error, exc)
            finally:
                _halt(agent, False)  # the interrupt flag is set now (upstream skips the remaining calls itself)
            if res.get("status") not in ("stopping", "cancelled"):
                return web.json_response({"error": {"code": "run_not_active", "message": f"Run is not running here: {run_id}"}},
                                         status=409)
            announce_stop(str(owned[1].get("target_session_id") or ""), run_id)
            logger.info("[vixi] run %s interrupted (Send now, authority); %d step(s) moved to the background", run_id, moved)
            return web.json_response({"run_id": run_id, "status": "interrupting", "backgrounded": moved})
    if agent is None or not hasattr(agent, "interrupt") or (status or {}).get("status") not in ("running", "waiting_for_approval"):
        return web.json_response({"error": {"code": "run_not_active", "message": f"Run is not running here: {run_id}"}},
                                 status=409)
    _halt(agent, True)
    try:
        moved = yield_running_steps(agent)   # owner 2026-11-25: a command survives (background list)
        agent.interrupt()
    except Exception as exc:  # noqa: BLE001
        logger.warning("[vixi] interrupt of run %s failed: %s", run_id, type(exc).__name__)
        return web.json_response({"error": {"code": "interrupt_failed", "message": "Could not interrupt the run."}}, status=500)
    finally:
        _halt(agent, False)
    announce_stop(str(getattr(agent, "session_id", "") or ""), run_id)
    logger.info("[vixi] run %s interrupted (Send now); %d step(s) moved to the background", run_id, moved)
    return web.json_response({"run_id": run_id, "status": "interrupting", "backgrounded": moved})


def routes(adapter: Any) -> list[tuple[str, str, Any]]:
    """Rows for ``APIServerAdapter._http_route_table`` (p16)."""
    async def interrupt(request: web.Request) -> web.Response:
        return await handle_interrupt(adapter, request)
    return [("POST", "/v1/runs/{run_id}/interrupt", interrupt)]
