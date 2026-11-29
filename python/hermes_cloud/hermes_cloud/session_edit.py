"""Edit an earlier message / branch a chat from it (``/hermes-cloud/sessions/:id/{rewind,branch}``; upstream ``/rewind``).

The transcript work is the gateway's (patch p12, ``gateway/platforms/vixi_session_edit.py``: ``SessionDB.rewind_user_turn``
and upstream's fork). This side keeps everything the sidecar holds about a chat consistent with it:

rewind (``{"message_id"}``, then the app sends the edited text as an ordinary turn)
    refused while the chat's helpers still work (409 ``helpers_running``: their results would land in a turn that no
    longer exists); after the cut, the run outcomes of the cut turns are dropped (a resend of the same words would pair
    with the old "Stopped"), their swarm runs are no longer listed for the chat (they would show as loose Run cards), a
    restart record for a cut turn is dropped (Continue would resume it), and control's index row is refreshed.
    A rewind supersedes everything the cut turns set going (context DESIGN, continuity): their pending wakes are
    cancelled (a ``[VIXI WAKE]`` about a request that is no longer in the chat would make the agent redo it), and the
    gateway plugin is asked (``.hermes-cloud/bg-rewind/<chat>``, ``background.rewind_chat``) to stop their Send-now
    background turns and background processes and to drop their undelivered notices. Earlier turns' work is untouched.
branch (``{"message_id", "title"?, "through"?}``)
    the new chat runs where the original runs (its origin is copied: a chat on your Mac branches on your Mac) and both
    rows are reported to control's index. The original is untouched. Without ``through`` the branch holds what is before
    the message (it is then the composer's text); with ``through: true`` it holds that message's turn, answer included
    ("Fork chat from here" under an answer). Only the transcript text is carried: a coding agent's or a helper's runs
    stay with the original chat (the swarm store, outcomes and restart records are keyed by the chat and not copied).

``agent`` provides ``s.hermes_home``, ``gateway_post(path, body) -> (status, payload)``, ``session_meta``,
``session_reporter`` and ``swarm.store``.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
from pathlib import Path
from typing import Any
from urllib.parse import quote

from . import events_journal, outcomes

log = logging.getLogger("hermes_cloud.session_edit")

#: run.started is journaled a moment before the gateway stores the turn's user row: a cut at that row's time still
#: covers its own run (the previous turn ended before this message was sent, so it is never caught).
RUN_LEAD_S = 2.0


def _bad(code: str, message: str, status: int = 400) -> tuple[int, dict[str, Any]]:
    return status, {"error": {"code": code, "message": message}}


def _message_id(body: bytes) -> tuple[dict[str, Any] | None, tuple[int, dict[str, Any]] | None]:
    try:
        d = json.loads(body) if body else {}
    except ValueError:
        d = None
    if not isinstance(d, dict) or type(d.get("message_id")) is not int or d["message_id"] <= 0:
        return None, _bad("invalid", "message_id must be the stored id of one of your messages")
    out: dict[str, Any] = {"message_id": d["message_id"]}
    if isinstance(d.get("title"), str) and d["title"].strip():
        out["title"] = d["title"].strip()[:200]
    if d.get("through") is True:
        out["through"] = True   # branch: keep the message's answer too (see the gateway patch); older clients omit it
    return out, None


def _epoch(v: Any) -> float | None:
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 else None


WAKE_REASON = "the person edited an earlier message: the turn that set it is no longer in the chat"


def cancel_cut_wakes(store: Any, sid: str, since: float) -> list[int]:
    """Cancel the chat's pending wakes that a cut turn set (created at/after ``since``). Earlier wakes, a reminder the
    person asked for before the edited message, stay. Fail-open (an older swarm.db without the table: nothing)."""
    try:
        from .hermes_plugin import swarm_wake
        rows = [w for w in swarm_wake.pending(store, sid) if float(w.get("created_at") or 0) >= since]
        if rows:
            swarm_wake.settle_rows(store, rows, "cancelled", reason=WAKE_REASON)
        return [int(w["id"]) for w in rows]
    except Exception:  # noqa: BLE001
        log.warning("rewind %s: pending wakes not checked", sid[:12], exc_info=True)
        return []


def request_background_rewind(home: Path, sid: str, since: float) -> bool:
    """Ask the gateway plugin (``background.rewind_chat``, it owns the live background turns and processes) to supersede
    what the cut turns started. A request file, like the Stop requests (``bg-stop-chat``): written atomically."""
    if not sid or "/" in sid or sid.startswith("."):
        return False
    d = Path(home) / ".hermes-cloud" / "bg-rewind"
    try:
        d.mkdir(parents=True, exist_ok=True)
        tmp = d / f"{sid}.tmp"
        tmp.write_text(json.dumps({"since": since}), encoding="utf-8")
        os.replace(tmp, d / sid)
        return True
    except OSError:
        log.warning("rewind %s: background request not written", sid[:12], exc_info=True)
        return False


class SessionEditor:
    def __init__(self, agent: Any):
        self.a = agent

    def _helpers_running(self, sid: str) -> bool:
        store = self.a.swarm.store
        return bool(store.exists() and store.active_run(sid))

    async def rewind(self, sid: str, body: bytes) -> tuple[int, Any]:
        d, err = _message_id(body)
        if err:
            return err
        if await asyncio.to_thread(self._helpers_running, sid):
            return _bad("helpers_running", "Vixi's helpers are still working in this chat. Stop them first.", 409)
        status, payload = await self.a.gateway_post(f"/api/sessions/{quote(sid, safe='')}/rewind", d)
        if status != 200 or not isinstance(payload, dict):
            return status, payload
        at = _epoch(payload.get("target_timestamp"))
        if at is not None:
            await asyncio.to_thread(self._forget_cut_turns, sid, at - RUN_LEAD_S)
        self.a.session_reporter.touch(sid)
        return 200, payload

    def _forget_cut_turns(self, sid: str, since: float) -> None:
        home = self.a.s.hermes_home
        outcomes.drop_from(home, sid, since)
        events_journal.drop_interrupted(home, sid)
        store = self.a.swarm.store
        if store.exists():
            store.rewind_from(sid, since)
            cancel_cut_wakes(store, sid, since)
        request_background_rewind(home, sid, since)

    async def branch(self, sid: str, body: bytes) -> tuple[int, Any]:
        d, err = _message_id(body)
        if err:
            return err
        status, payload = await self.a.gateway_post(f"/api/sessions/{quote(sid, safe='')}/branch", d)
        child = ((payload or {}).get("session") or {}).get("id") if isinstance(payload, dict) else None
        if status != 201 or not isinstance(child, str):
            return status, payload
        origin = await asyncio.to_thread(self.a.session_meta.get, sid)
        if origin:
            try:
                await asyncio.to_thread(self.a.session_meta.set_origin, child, origin)
            except ValueError as exc:   # an origin from an older version that no longer validates: the branch is a cloud chat
                log.info("branch %s: origin not copied (%s)", child[:12], exc)
        await asyncio.to_thread(self.a.session_meta.copy_devices, sid, child)   # the branch keeps the chat's devices
        self.a.session_reporter.forked(child, sid)   # control: the fork joins the chat's workspace and project with its first row
        return 201, payload
