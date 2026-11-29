"""The store surface lane A2's ``delegation_ext`` calls, in its exact call shapes (positional), over swarm_store.

``swarm.register`` hands this module to ``delegation_ext.set_store`` so A2 never has to load the sidecar's copy of
``hermes_cloud/swarm/store.py`` by path (that copy is a re-export with relative imports). Differences from the plain
store API, all handled here:

- ``record_child_start(run_id, root_session_id, parent_member_id, member_id, child_session_id, goal, node, depth,
  model, board_item) -> run_id``: run_id None = the root chat's active run (created if none).
- ``record_child_finish(member_id, status, summary, result, cost_usd, input_tokens, output_tokens, tool_count)``:
  ``cost_usd`` is the member's OWN spend of this finish (A2 adds it to the run itself with ``add_spend``), so it is
  added to the member's cost without being counted twice; ``result`` may be A2's offload stub ``{ref, preview}``.
- ``add_spend(run_id, usd) -> {spent, budget, warn, stop, ...}``: A2 announces 80 % / 100 % itself, so the store
  stays quiet (``announce=False``); ``warn``/``stop`` are the persistent crossing flags.
- ``get_run(run_id) -> {run, members, board}`` (no messages).
- ``set_run_meta``, ``post_message``, ``emit_event`` (A2's optional hooks).
Every function is fail-soft (None on error); A2 wraps them too.
"""
from __future__ import annotations

import logging
import time
from typing import Any

from . import swarm_events, swarm_store

log = logging.getLogger("hermes_cloud.swarm")


def _s() -> swarm_store.Store:
    return swarm_store.default()


def record_child_start(run_id: str | None, root_session_id: str, parent_member_id: str | None, member_id: str,
                       child_session_id: str | None = None, goal: str = "", node: str | None = None,
                       depth: int | None = None, model: str | None = None, board_item: str | None = None,
                       resume_of: str | None = None, background: bool = False, tier: str | None = None) -> str | None:
    """A helper re-dispatched after a restart (its board item is still owned by an interrupted member) is recorded
    as resuming that member, so the run's interruption clears without A2 passing ``resume_of``."""
    try:
        s = _s()
        if resume_of is None and run_id and board_item:
            it = s.get_item(run_id, board_item)
            prev = s.get_member(run_id, it["owner"]) if it and it.get("owner") else None
            if prev and prev["status"] == "interrupted" and prev["id"] != member_id:
                resume_of = prev["id"]
        if resume_of is None and (parent_member_id or "root") == "root":
            resume_of = _resumes(s, run_id, root_session_id, goal, node)
        r = s.record_child_start(root_session_id, member_id, child_session_id=child_session_id, goal=goal or "",
                                 node=node, model=model, depth=depth, board_item=board_item, run_id=run_id,
                                 parent_id=parent_member_id or "root", resume_of=resume_of, background=background,
                                 tier=tier)
        return r["run_id"]
    except Exception:  # noqa: BLE001
        log.warning("swarm: record_child_start failed", exc_info=True)
        return None


def record_child_finish(member_id: str, status: str = "done", summary: str | None = None, result: Any = None,
                        cost_usd: float | None = None, input_tokens: int | None = None,
                        output_tokens: int | None = None, tool_count: int | None = None) -> dict[str, Any] | None:
    try:
        s = _s()
        m = s.find_member(member_id)
        if m is None:
            return None
        total = float(m.get("cost_usd") or 0) + max(0.0, float(cost_usd or 0))
        ref = None
        if isinstance(result, dict) and isinstance(result.get("ref"), str) and set(result) <= {"ref", "preview", "status"}:
            ref = result["ref"]
        out = s.record_child_finish(member_id, run_id=m["run_id"], status=status, summary=summary, result=result,
                                    cost_usd=total, input_tokens=input_tokens, output_tokens=output_tokens,
                                    tool_count=tool_count, count_spend=False)
        if ref is None:   # every helper's whole result is a file now (HLP-1): the row points at it for board_read
            ref = _result_file(m["run_id"], member_id)
        if ref:
            with s.tx() as c:
                c.execute("UPDATE members SET result_ref=? WHERE run_id=? AND id=?", (ref, m["run_id"], member_id))
        if (m.get("parent_id") or "root") == "root":
            # A root that blocks in wait_for_message for its helpers wakes up (upstream re-enters background results
            # only between turns, so a root waiting inside its turn would otherwise never see them). The status the
            # store settled on (a stop the person asked for ends "stopped" whatever upstream called it).
            final = ((out or {}).get("member") or {}).get("status") or status
            try:
                s.send(m["run_id"], member_id, "root", swarm_events.clip(f"Finished ({final}): {summary or ''}", 600),
                       kind="system", resolve=False)
            except Exception:  # noqa: BLE001
                pass
        return out
    except Exception:  # noqa: BLE001
        log.warning("swarm: record_child_finish failed", exc_info=True)
        return None


def _result_file(run_id: str, member_id: str) -> str | None:
    try:
        import os
        from pathlib import Path
        from .delegation_ext import result_ref
        rel = result_ref(run_id, member_id)
        return rel if (Path(os.environ.get("HERMES_HOME", "/opt/data")) / rel).is_file() else None
    except Exception:  # noqa: BLE001
        return None


def _resumes(s: swarm_store.Store, run_id: str | None, root_session_id: str, goal: str | None,
             node: str | None) -> str | None:
    """A top-level helper started while the chat's run has interrupted helpers not yet re-dispatched is the resume
    turn's re-dispatch (watcher.RESUME_PROMPT asks for exactly those): the one with the same goal, else the same
    device, else the oldest. The model may leave ``resume_of`` out (it is not in upstream's task schema)."""
    run = s.get_run(run_id) if run_id else s.active_run(root_session_id)
    if not run:
        return None
    todo = s.interrupted_members(run["id"])
    if not todo:
        return None
    g = " ".join(str(goal or "").split()).lower()
    for pick in (lambda m: " ".join(str(m.get("goal") or "").split()).lower() == g,
                 lambda m: bool(node) and m.get("node") == node, lambda m: True):
        hit = next((m for m in todo if pick(m)), None)
        if hit:
            return hit["id"]
    return None


def stop_requested(run_id: str, member_id: str) -> bool:
    """The person (or the plan limit) asked this member to stop: its run's Stop or its own (``members.stop_requested``)."""
    try:
        return bool(_s().stop_requested(run_id, member_id))
    except Exception:  # noqa: BLE001
        return False


def run_budget(run_id: str) -> float | None:
    try:
        run = _s().get_run(run_id)
        return float(run["budget_usd"]) if run and run.get("budget_usd") else None
    except Exception:  # noqa: BLE001
        return None


def member_progress(member_id: str, run_id: str | None = None, step: str | None = None,
                    tool_count: int | None = None, status: str | None = None) -> None:
    try:
        _s().member_progress(member_id, run_id=run_id, step=step, tool_count=tool_count, status=status)
    except Exception:  # noqa: BLE001
        pass


def find_member(member_id: str) -> dict[str, Any] | None:
    """A member row by id alone (newest run first): a resumed helper's predecessor (delegation_ext.where_you_left_off)."""
    try:
        return _s().find_member(str(member_id))
    except Exception:  # noqa: BLE001
        return None


def lineage_root(session_id: str | None) -> str | None:
    return swarm_store.lineage_root(session_id)


def member_for_session(session_id: str | None) -> dict[str, Any] | None:
    return swarm_store.member_for_session(session_id)


def add_spend(run_id: str, usd: float) -> dict[str, Any] | None:
    try:
        st = _s().add_spend(run_id, usd, announce=False)
    except Exception:  # noqa: BLE001
        log.warning("swarm: add_spend failed", exc_info=True)
        return None
    budget = st.get("budget_usd")
    return {**st, "spent": st["spent_usd"], "budget": budget, "warn": bool(budget) and st["spent_usd"] >= 0.8 * budget,
            "stop": bool(st.get("over"))}


def get_run(run_id: str) -> dict[str, Any] | None:
    try:
        snap = _s().snapshot(run_id, messages=0)
    except Exception:  # noqa: BLE001
        return None
    snap.pop("messages", None)
    return snap


def set_run_meta(run_id: str, title: str | None = None, budget_usd: float | None = None, call_id: str | None = None,
                 **_: Any) -> dict[str, Any] | None:
    """Title only when the run has none; budget only when the run has none (A2 sends its plan default each time a
    later turn's delegate_task joins the chat's active run, which must not undo a budget the person set with PATCH);
    ``call_id`` = the opening delegate_task tool call (first one wins)."""
    try:
        s = _s()
        run = s.get_run(run_id)
        if run is None:
            return None
        if call_id:
            s.set_call_id(run_id, str(call_id))
        return s.patch_run(run_id, title=title if title and not run.get("title") else None,
                           budget_usd=float(budget_usd) if budget_usd and run.get("budget_usd") is None else None)
    except Exception:  # noqa: BLE001
        log.warning("swarm: set_run_meta failed", exc_info=True)
        return None


def post_message(run_id: str, from_id: str, to_id: str, body: str, kind: str = "text") -> dict[str, Any] | None:
    try:
        msgs = _s().send(run_id, from_id, to_id, body, kind=kind if kind in swarm_store.MESSAGE_KINDS else "system",
                         resolve=False)
        return msgs[0] if msgs else None
    except Exception:  # noqa: BLE001
        return None


def emit_event(root_session_id: str, name: str, payload: dict[str, Any]) -> None:
    """A2's events go out the same way as A1's (live queue, else journal; ``run_id`` -> ``swarm_run_id``)."""
    for attempt in (1, 2):
        try:
            _s().emit(root_session_id, name, dict(payload or {}), force=True)   # Store.emit keeps notices on the run
            return
        except Exception:  # noqa: BLE001
            if attempt == 2:
                log.warning("swarm: event %s for %s not delivered", name, str(root_session_id)[:8], exc_info=True)
            else:
                time.sleep(0.05)


def set_waiting(*args: Any, run_id: str | None = None, status: str | None = None, **kw: Any) -> bool:
    """§14.3 ``waiting_on`` of a member: ``set_waiting(member_id, waiting_on)`` (A2's shape, the run looked up by id) or
    the store's ``set_waiting(run_id, member_id, waiting_on)``; None clears it; ``status`` moves the member in the same
    write. Fail-soft: False on any error."""
    try:
        if len(args) >= 3:
            run_id, member_id, waiting_on = args[0], args[1], args[2]
        else:
            member_id, waiting_on = args[0], args[1] if len(args) > 1 else kw.get("waiting_on")
        s = _s()
        if not run_id:
            m = s.find_member(str(member_id))
            if m is None:
                return False
            run_id = m["run_id"]
        return bool(s.set_waiting(str(run_id), str(member_id), waiting_on, status=status))
    except Exception:  # noqa: BLE001
        log.warning("swarm: set_waiting failed", exc_info=True)
        return False


def install() -> bool:
    """Point delegation_ext (lane A2) at this module and our emitter. False when A2's module is not there."""
    try:
        from . import delegation_ext  # type: ignore[attr-defined]
    except Exception:  # noqa: BLE001
        return False
    try:
        import sys
        delegation_ext.set_store(sys.modules[__name__])
        if hasattr(delegation_ext, "set_emitter"):
            delegation_ext.set_emitter(emit_event)
        return True
    except Exception:  # noqa: BLE001
        return False


__all__ = ["record_child_start", "record_child_finish", "member_progress", "run_budget", "stop_requested", "lineage_root", "member_for_session", "add_spend", "get_run",
           "set_run_meta", "post_message", "emit_event", "install"]
