"""Sidecar HTTP for swarms (docs/SWARM.md §7, §10) and the plugin's socket routes.

Public (through the tunnel, edge-authenticated; the app calls ``/u/hermes-cloud/swarm/...``):

- ``GET  runs?session=<root>`` -> ``{runs}``; ``GET runs/<id>`` -> ``{run, members, board, messages}`` (last 100)
- ``POST runs/<id>/stop``; ``POST runs/<id>/members/<mid>/stop``; ``POST runs/<id>/members/<mid>/steer {text}``
- ``POST runs/<id>/answer {message_id, text}``; ``POST runs/<id>/messages {to, text}``
- ``GET  members/<mid>/transcript?run=<id>`` -> the child session's messages (the gateway's own shape)
- ``POST runs/<id>/resume``; ``PATCH runs/<id> {budget_usd}``
- ``POST|DELETE sessions/<id>/watch`` ("notify me when this chat finishes")
- ``POST runs/<id>/approvals {request_id, choice}``: answer a helper's approval card through lane A2's
  ``delegation_ext.resolve_approval`` in the gateway (after the root turn ended); ``GET runs/<id>`` lists them as
  ``approvals``
- ``GET  asks`` -> ``{asks}``: every open helper ask (approvals with their tree path, questions) across the person's
  chats (§14.2; asks.py)
- ``POST runs/<id>/inbox``: control posts an AI teammate's answer (§10, lane D) through the edge with a minted user
  token; idempotent on ``task_id`` (``Idempotency-Key: swarm-reply:<taskId>``)

Socket (gateway plugin only; agent.handle_socket already refuses other callers): ``POST /swarm/event`` (a live event
for the tunnel's ``swarm.event`` frame, §14.2), ``GET /swarm/sessions``,
``POST /swarm/session-send``, ``POST /swarm/session-watch``, ``POST /swarm/runs/<id>/save-workflow``.

Stop and steer happen in the gateway (upstream's subagent registry lives there): the request is queued in swarm.db's
``control`` table and the plugin's channel thread does it within ~250 ms (hermes_plugin/swarm.py); the answer is
waited for ``CONTROL_WAIT_S``. With no live gateway (no fresh heartbeat) the children are already gone, so the rows
are settled here. Events the sidecar raises go through the same channel (the gateway puts them on the root's live
queue, so the sender's open response carries them) and straight to the journal when the gateway is down.

Every store call runs in a worker thread (sqlite may wait up to busy_timeout); a store error answers 503
``swarm_unavailable`` and never touches any other route.
"""
from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
import time
from pathlib import Path
from typing import Any, Awaitable, Callable
from urllib.parse import parse_qs, quote, unquote

from .. import events_journal
from ..hermes_plugin import swarm_events, swarm_feed, swarm_wake
from . import store as st
from .asks import AskBook
from .watcher import SwarmWatcher

log = logging.getLogger("hermes_cloud.swarm")

PUBLIC = "/hermes-cloud/swarm/"
CONTROL_WAIT_S = 3.0
STEER_TAKE_S = 1.5   # a steer that did not land live: how long to see whether a blocked wait took it (``delivered``)
REPLY_WAIT_S = 600.0
# "Save as workflow" targets (§10), agent-socket paths (handle_socket): org users -> lane D's workflows
# (work_proxy -> control /internal/workflows/from-run); personal users -> Automations (feat/time, /automations/from-run).
# Control answers 403 upgrade_required {hint: "automation"} for a caller without an org, which also falls back.
ORG_WORKFLOW_PATH = "/work/workflows/from-run"
PERSONAL_AUTOMATION_PATH = "/automations/from-run"


def workflow_target(in_org: bool, schedule: str | None) -> tuple[str, str]:
    """``(agent socket path, what it makes)`` for a saved run. The single place the integrator wires."""
    return (ORG_WORKFLOW_PATH, "workflow") if in_org else (PERSONAL_AUTOMATION_PATH, "automation")


SESSION_PREFIX = "[Message from another of your chats ({sid})] "
TRANSCRIPT_WINDOW = 500   # the gateway's latest-page size (/api/sessions/<id>/messages)


def _float(v: Any) -> float | None:
    if isinstance(v, bool):
        return None
    try:
        return float(v) if v is not None and v != "" else None
    except (TypeError, ValueError):
        return None


def helper_tip(home: Path, session_id: str, max_hops: int = 100) -> str:
    """The live tip of a helper session's OWN compression chain, read-only from state.db (the session id when none).

    The gateway's resolver does not follow it: a helper's continuation inherits its ``_delegate_from`` marker (the
    worker publish copies it) and the chain step there wants no marker at all, so a compacted helper's transcript
    stopped at its first compaction (instance.md §1.1). Here a hop is a ``subagent`` child of a session that ended with
    ``compression`` whose markers do not name that parent (upstream's own binding rule, ``_non_continuation_child_sql``):
    a helper the session itself delegated names it in ``_delegate_from`` and is never taken."""
    db = home / "state.db"
    if not session_id or not db.is_file():
        return session_id
    try:
        conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=2.0)
    except sqlite3.Error:
        return session_id
    cur, seen = session_id, {session_id}
    try:
        conn.execute("PRAGMA busy_timeout=2000")
        for _ in range(max_hops):
            row = conn.execute(
                "SELECT c.id FROM sessions p JOIN sessions c ON c.parent_session_id = p.id "
                "WHERE p.id = ? AND p.end_reason = 'compression' AND COALESCE(c.source, '') = 'subagent' "
                "AND COALESCE(json_extract(c.model_config, '$._delegate_from'), '') != p.id "
                "AND COALESCE(json_extract(c.model_config, '$._branched_from'), '') != p.id "
                "AND COALESCE(json_extract(c.model_config, '$._reset_from'), '') != p.id "
                "ORDER BY CASE WHEN c.end_reason = 'compression' THEN 0 WHEN c.ended_at IS NULL THEN 1 ELSE 2 END, "
                "c.started_at DESC, c.id DESC LIMIT 1", (cur,)).fetchone()
            if row is None or not row[0] or row[0] in seen:
                break
            cur = str(row[0])
            seen.add(cur)
    except sqlite3.Error:
        pass
    finally:
        conn.close()
    return cur


def _coder_live(home: Path, run_id: str, member_id: str) -> str:
    try:
        from ..hermes_plugin import swarm_transcripts
        return swarm_transcripts.read_live(run_id, member_id, home=home)
    except Exception:  # noqa: BLE001
        return ""


def _remote_transcript(home: Path, run_id: str, member_id: str, after: str | None):
    """Lane remote's kept transcript of a helper that ran on another computer (shared interface 4), or None (no
    module yet, nothing kept for this member)."""
    try:
        from ..hermes_plugin import swarm_transcripts  # type: ignore[attr-defined]
    except ImportError:
        return None
    try:
        cur = int(after) if after not in (None, "") else None
    except (TypeError, ValueError):
        cur = None
    try:
        msgs, cursor, truncated = swarm_transcripts.read(run_id, member_id, after=cur, home=home)
    except Exception:  # noqa: BLE001 - a broken file reads as "not kept"
        return None
    if not msgs and not cursor:
        return None
    return list(msgs), cursor, bool(truncated)


def _resp(status: int, payload: Any) -> tuple[int, dict[str, str], bytes]:
    return status, {"content-type": "application/json"}, json.dumps(payload, default=str).encode()


def _err(status: int, code: str, message: str) -> tuple[int, Any]:
    return status, {"ok": False, "error": {"code": code, "message": message}}


class SwarmHTTP:
    def __init__(self, home: Path, *, start_message: Callable[[str, bytes], Awaitable[tuple[int, Any]]],
                 gateway_get: Callable[[str], Awaitable[tuple[int, Any]]] | None = None,
                 control_proxy: Callable[..., Awaitable[tuple[int, Any]]] | None = None,
                 push: Callable[[str, dict[str, Any]], Awaitable[Any]] | None = None,
                 instance_token: Callable[[], str] = lambda: "",
                 title: Callable[[str], Awaitable[str | None]] | None = None,
                 on_activity: Callable[[], None] | None = None, store: st.Store | None = None,
                 in_org: Callable[[], Awaitable[bool]] | None = None,
                 remote_stop: Callable[[str, str], Awaitable[Any]] | None = None,
                 remote_steer: Callable[[str, str], Awaitable[bool | None]] | None = None,
                 release_screen: Callable[[str], Any] | None = None,
                 screen_leases: Callable[[], dict[str, Any]] | None = None,
                 socket_call: Callable[[str, str, Any], Awaitable[tuple[int, Any]]] | None = None):
        self.home = home
        self.store = store or st.Store(home / "swarm.db", emitter=swarm_events.Emitter(self._sink))
        if store is None:
            st.set_default(self.store)
        self.start_message, self.gateway_get, self.control_proxy = start_message, gateway_get, control_proxy
        self.instance_token, self.title, self.on_activity = instance_token, title, on_activity
        self.in_org = in_org
        # a helper whose loop runs on another computer: its stop goes there directly too (remote_helpers.py)
        self.remote_stop = remote_stop
        # steer for a helper on another computer: straight to it (None = not a remote helper: the gateway's registry)
        self.remote_steer = remote_steer
        self.socket_call = socket_call         # agent.handle_socket: /work/... (control) and /automations/... routes
        self.release_screen = release_screen   # lane A2's hands.release_screen(holder): leases of settled helpers
        self.screen_leases = screen_leases     # {device id: {holder, holder_goal, since} | None} (hands, this process)
        self._screen_ctx: dict[str, tuple[str, str | None, str | None]] = {}   # device -> (root chat, run, member)
        self.watcher = SwarmWatcher(self.store, home, start_message, push=push, title=title, stop_member=remote_stop)
        # Open helper asks + the swarm.event relay, from the events journal (asks.py; agent.py wires the tunnel, the
        # session reporter and the answer timer onto it and runs its loop).
        self.asks = AskBook(home, push=push, store=self.store)
        self.asks.gateway_list = self.gateway_approvals   # the book checks itself against the gateway (§14.2)

    # ------------------------------------------------------------------ events from the sidecar
    def _sink(self, session_id: str, name: str, payload: dict[str, Any]) -> None:
        """Through the gateway (live queue) while it is up, else straight into the journal."""
        try:
            if self.store.gateway_alive():
                self.store.control_request("emit", body={"session": session_id, "name": name, "payload": payload})
                return
        except Exception:  # noqa: BLE001
            pass
        swarm_events.journal_append(session_id, name, payload, h=self.home)

    async def on_screen(self, payload: dict[str, Any]) -> None:
        """``hands.on_screen``: a screen lease changed (§5) -> ``swarm.screen`` on the holder's ROOT chat (through the
        gateway's live queue while it is up, else the journal). ``holder`` is the calling session (a helper's own
        session, or a chat using its computer directly); a release goes to the chat that held it."""
        device = str(payload.get("node") or "")
        holder = payload.get("holder")
        if not device:
            return
        if holder:
            m = await self._t(self.store.member_for_session, str(holder))
            ctx = (m["root_session_id"], m["run_id"], m["member_id"]) if m else (str(holder), None, None)
            self._screen_ctx[device] = ctx
        else:
            ctx = self._screen_ctx.pop(device, None)
            if ctx is None:
                return
        root, run, member = ctx
        body: dict[str, Any] = {"node": device, "holder": holder or None,
                                "holder_goal": (payload.get("holder_goal") or None) if holder else None}
        if run:
            body["run_id"] = run          # -> swarm_run_id on the stream
        if member and holder:
            body["member_id"] = member
        await self._t(self.store.emit, root, "swarm.screen", body, force=True)

    async def _run_screens(self, members: list[dict[str, Any]]) -> dict[str, Any]:
        """Leases held by this run's helpers (snapshot ``screens``, keyed by device id)."""
        if self.screen_leases is None:
            return {}
        try:
            leases = self.screen_leases() or {}
        except Exception:  # noqa: BLE001
            return {}
        by_session = {m["session_id"]: m["id"] for m in members if m.get("session_id")}
        return {d: {**info, "member_id": by_session[info["holder"]]} for d, info in leases.items()
                if isinstance(info, dict) and info.get("holder") in by_session}

    async def loop(self) -> None:
        await self.watcher.loop()

    async def _t(self, fn: Callable[..., Any], *a: Any, **kw: Any) -> Any:
        return await asyncio.to_thread(fn, *a, **kw)

    # ------------------------------------------------------------------ public routes
    async def handle_public(self, method: str, path: str, headers: dict, body: bytes):
        status, payload = await self.route_public(method, path, headers or {}, body)
        return _resp(status, payload)

    async def route_public(self, method: str, path: str, headers: dict, body: bytes) -> tuple[int, Any]:
        p = path.split("?", 1)[0].rstrip("/")
        q = parse_qs(path.split("?", 1)[1]) if "?" in path else {}
        parts = [unquote(x) for x in p[len(PUBLIC):].split("/")] if p.startswith(PUBLIC) else []
        try:
            data = json.loads(body) if body else {}
        except ValueError:
            return _err(400, "invalid", "invalid JSON")
        if not isinstance(data, dict):
            data = {}
        # A watch lease (renewed every 15 s by an open helper view, §14.3) is passive like a GET: never user activity.
        passive = method == "GET" or (len(parts) == 5 and parts[0] == "runs" and parts[2] == "members"
                                      and parts[4] == "watch")
        if not passive and self.on_activity:
            self.on_activity()
        try:
            return await self._public(method, parts, q, headers, data)
        except st.SwarmError as e:
            return e.status, e.payload()
        except Exception as exc:  # noqa: BLE001
            log.warning("swarm http %s %s failed: %s: %s", method, p, type(exc).__name__, exc)
            return _err(503, "swarm_unavailable", "The run store is unavailable right now.")

    async def _public(self, method: str, parts: list[str], q: dict, headers: dict, d: dict) -> tuple[int, Any]:
        n = len(parts)
        if parts == ["asks"] and method == "GET":
            return 200, {"asks": await self.open_asks()}
        if parts == ["runs"] and method == "GET":
            sid = (q.get("session") or [""])[0]
            if not sid:
                return _err(400, "invalid", "session is required")
            return 200, {"runs": await self._t(lambda: self.store.runs_for(sid, shown=True))}
        if n >= 2 and parts[0] == "runs":
            rid = parts[1]
            if n == 2 and method == "GET":
                snap = await self._t(self.store.snapshot, rid)
                # Helpers' open approval asks of this run (§14.1): answerable with POST approvals during or after the
                # root turn; the ask book's copy, checked against the gateway at most every 30 s (stale: true when it
                # does not answer, never a silent []).
                snap["approvals"] = await self.run_approvals(snap["run"]["root_session_id"], rid)
                snap["screens"] = await self._run_screens(snap["members"])
                return 200, snap
            if n == 2 and method == "PATCH":
                budget = d.get("budget_usd")
                if budget is not None and not isinstance(budget, (int, float)):
                    return _err(400, "invalid", "budget_usd must be a number")
                return 200, {"run": await self._t(self.store.patch_run, rid, budget_usd=budget,
                                                  title=d.get("title") if isinstance(d.get("title"), str) else None)}
            if await self._t(self.store.get_run, rid) is None:
                return _err(404, "not_found", "No such run.")
            if n == 3 and parts[2] == "stop" and method == "POST":
                return 200, await self.stop(rid, None)
            if n == 5 and parts[2] == "members" and parts[4] == "stop" and method == "POST":
                return 200, await self.stop(rid, parts[3])
            if n == 5 and parts[2] == "members" and parts[4] == "steer" and method == "POST":
                return await self.steer(rid, parts[3], str(d.get("text") or ""))
            if n == 3 and parts[2] == "answer" and method == "POST":
                try:
                    mid = int(d.get("message_id"))
                except (TypeError, ValueError):
                    return _err(400, "invalid", "message_id is required")
                text = str(d.get("text") or "").strip()
                if not text:
                    return _err(400, "invalid", "text is required")
                return 200, {"ok": True, "message": await self._t(self.store.answer, rid, mid, text)}
            if n == 3 and parts[2] == "approvals" and method == "POST":
                proof = next((v for k, v in (headers or {}).items() if str(k).lower() == "x-hermes-approval-proof"), None)
                return await self.approve(rid, d, proof=proof if isinstance(proof, str) else None)
            if n == 3 and parts[2] == "messages" and method == "POST":
                sent = await self._t(self.store.send, rid, "user", str(d.get("to") or "root"), str(d.get("text") or ""))
                return 200, {"ok": True, "messages": sent}
            if n == 3 and parts[2] == "resume" and method == "POST":
                run = await self._t(self.store.get_run, rid)
                return await self.watcher.resume(run, by_user=True)
            if n == 3 and parts[2] == "inbox" and method == "POST":
                return await self.inbox(rid, headers, d)
            if n == 5 and parts[2] == "members" and parts[4] == "watch" and method in ("POST", "DELETE"):
                # §14.3 live text while watched; one lease per screen (body or query ``watch_id``)
                return await self.member_watch(rid, parts[3], method == "POST",
                                               d.get("watch_id") or (q.get("watch_id") or [None])[0])
        if n == 3 and parts[0] == "members" and parts[2] == "transcript" and method == "GET":
            return await self.transcript((q.get("run") or [""])[0], parts[1], (q.get("after") or [""])[0] or None)
        if n == 3 and parts[0] == "sessions" and parts[2] == "watch":
            sid = parts[1]
            if method == "POST":
                return 200, await self.watch("user", sid, None)
            if method == "DELETE":
                return 200, {"ok": True, "removed": await self._t(self.store.drop_watch, "user", sid)}
        return _err(404, "not_found", "/".join(parts))

    # ------------------------------------------------------------------ actions
    async def stop(self, run_id: str, member_id: str | None, *, notice: str = "Stopped.") -> dict[str, Any]:
        """Stop a run (or one helper). ``notice``: what the run card and the chat say (the plan-limit stop explains it)."""
        run = None
        why = "stopped by the person" if notice == "Stopped." else f"run stopped: {swarm_events.clip(notice, 120)}"
        if member_id is None:
            run = await self._t(self.store.get_run, run_id)
            if run and run["status"] in st.RUN_TERMINAL:   # a finished run stays as it ended (done is not stopped)
                return {"ok": True, "members": [], "gateway": None, "pending": False, "status": run["status"]}
            if run:
                # Its wake-ups go with it, first (review #20; #4 of the third review): helpers end "stopped" (and mail
                # root) during the gateway round trip and the remote stops below while the run still reads running,
                # so cancelling after them let a "[VIXI WAKE] … Carry on" turn start right after the Stop. Before the
                # status moves, so the root member's waiting_on clears while it is still active.
                await self._t(swarm_wake.cancel_chat, self.store, run["root_session_id"], run_id=run_id, reason=why)
        ids = await self._t(self.store.request_stop, run_id, member_id)
        if member_id and not ids:
            raise st.SwarmError("not_found", "No such helper in this run.", status=404)
        res: Any = None
        if ids:
            # Always ask the gateway (an idle gateway's heartbeat can be up to a minute old); a request nobody took is
            # withdrawn, and then the threads are gone with their process: settle the rows here.
            alive = await self._t(self.store.gateway_alive)
            req = await self._t(self.store.control_request, "stop", run_id=run_id, body={"ids": ids})
            res = await self._t(self.store.control_result, req, CONTROL_WAIT_S if alive else 1.0)
            if res is None and await self._t(self.store.control_cancel, req):
                for mid in ids:
                    await self._t(self.store.record_child_finish, mid, run_id=run_id, status="stopped")
                    await self._release(run_id, mid)
                res = {"ok": True, "stopped": [], "not_running": ids, "gateway": False}
        if ids and self.remote_stop is not None:
            # Never leave work running on another computer after the person pressed stop (the gateway's thread forwards
            # it too; this also covers a gateway that is busy or restarting). Idempotent on the host.
            for mid in ids:
                try:
                    await self.remote_stop(mid, notice)
                except Exception:  # noqa: BLE001
                    log.warning("swarm: remote stop %s failed", mid, exc_info=True)
        if member_id is None:
            if run:   # one the root set meanwhile (no timed one an hour later either)
                await self._t(swarm_wake.cancel_chat, self.store, run["root_session_id"], run_id=run_id, reason=why)
            await self._t(self.store.set_run_status, run_id, "stopped", notice=notice)
        return {"ok": True, "members": ids, "gateway": res, "pending": res is None and bool(ids)}

    async def _release(self, run_id: str, member_id: str) -> None:
        """The screen lease of a helper settled here (its gateway is gone, so nobody else releases it)."""
        if self.release_screen is None:
            return
        m = await self._t(self.store.get_member, run_id, member_id)
        if m and m.get("session_id"):
            try:
                res = self.release_screen(m["session_id"])
                if asyncio.iscoroutine(res):
                    await res
            except Exception:  # noqa: BLE001 - the lease lapses 45 s after the last call anyway
                pass

    async def approvals(self, root_session: str) -> list[dict[str, Any]]:
        """Helpers' open approval asks under this chat (lane A2, in the gateway); [] when it does not answer fast."""
        return await self.gateway_approvals(root_session) or []

    async def gateway_approvals(self, root_session: str) -> list[dict[str, Any]] | None:
        """The gateway's own list of the asks it waits on under this chat; None when it does not answer in 1.5 s."""
        if not await self._t(self.store.gateway_alive):
            return None
        req = await self._t(self.store.control_request, "approvals", body={"root_session": root_session})
        res = await self._t(self.store.control_result, req, 1.5)
        if res is None:
            await self._t(self.store.control_cancel, req)
            return None
        rows = res.get("approvals") if isinstance(res, dict) else None
        return [a for a in rows if isinstance(a, dict)] if isinstance(rows, list) else []

    async def _reconcile_asks(self, root: str) -> bool:
        """Check the ask book against the gateway when due (asks.py ``reconcile_chat``; the book's loop does it too):
        asks it no longer waits on (its process restarted) are expired on every screen. False when the gateway did not
        answer (stale)."""
        return await self.asks.reconcile_chat(root)

    async def run_approvals(self, root: str, run_id: str) -> list[dict[str, Any]]:
        """Snapshot ``approvals[]`` of one run (protocol SwarmApproval, §14.1)."""
        await self.asks.step()   # caught up with the journal: an answer journaled a moment ago is already off the list
        fresh = await self._reconcile_asks(root)
        return [self.asks.snapshot_row(a, stale=not fresh) for a in self.asks.approvals_of(root)
                if a.get("swarm_run_id") in ("", None, run_id) and a.get("request_id")]

    async def open_asks(self) -> list[dict[str, Any]]:
        """``GET asks``: every open helper ask across the person's chats (§14.2), each chat checked like a snapshot."""
        await self.asks.step()
        roots = {a["session_id"] for a in self.asks.asks() if a.get("kind") == "approval"}
        stale = {r for r in roots if not await self._reconcile_asks(r)}
        return [{**a, **({"stale": True} if a["session_id"] in stale and a.get("kind") == "approval" else {})}
                for a in self.asks.asks()]

    async def approve(self, run_id: str, d: dict, *, via: str | None = None, after_s: int | None = None,
                      proof: str | None = None) -> tuple[int, Any]:
        """Answer a helper's approval card (its only answer route: the gateway resolves it on the helper's own queue and
        journals ``approval.responded``). ``via``/``after_s``: who answered when nobody tapped (the answer timer); never
        taken from a request body."""
        rid = str(d.get("request_id") or "").strip()
        choice = {"approve": "once", "approved": "once", "allow": "once", "always": "session"}.get(
            str(d.get("choice") or "").strip().lower(), str(d.get("choice") or "").strip().lower())
        if not rid or choice not in ("once", "session", "deny"):
            return _err(400, "invalid", "request_id and choice (once|session|deny) are required")
        body: dict[str, Any] = {"request_id": rid, "choice": choice, "reason": d.get("reason")}
        if proof and not via:   # the edge-signed answer (as the person sent it): control stores an "Allow for project" rule only with it
            body["answer"] = {"requestId": rid, "choice": str(d.get("choice") or ""), "proof": proof}
        if via:
            body.update({"via": via, **({"after_s": int(after_s)} if after_s is not None else {})})
        req = await self._t(self.store.control_request, "approval", run_id=run_id, body=body)
        res = await self._t(self.store.control_result, req, CONTROL_WAIT_S)
        if res is None:
            await self._t(self.store.control_cancel, req)
            return _err(503, "gateway_unavailable", "Vixi is restarting; try again in a moment.")
        if res.get("refused"):   # the gateway's own entry: a floor, or Auto would not run it (review-instance #0)
            return 409, {"ok": False, "error": {"code": "refused", "reason": str(res["refused"])[:40],
                                                "message": "This approval waits for you."}}
        if not res.get("resolved"):
            # Not waiting any more. An answer journaled meanwhile settles it properly; an ask this gateway process never
            # had (it restarted) is expired now; anything else is checked against the gateway's list at once (review #3).
            await self.asks.step()
            if res.get("known") is False:
                await self.asks.expire(rid, "gone")
            elif (root := self.asks.check_soon(rid)) is not None:
                await self.asks.reconcile_chat(root)
            return 404, {"ok": False, "error": {"code": "not_pending", "message": "That approval is no longer waiting."}}
        return 200, {"ok": True, "resolved": res["resolved"]}

    async def steer(self, run_id: str, member_id: str, text: str) -> tuple[int, Any]:
        """§14.4: ``{ok, message, live, delivered}``. Live first (upstream's registry in the gateway, or the remote
        host): it lands at the helper's next step, and a wait it is blocked in returns at once. The record is written
        after (``record_steer``: already read when it landed live, so its mail never repeats it; unread otherwise, so a
        blocked wait returns the text at once). ``delivered``: its model sees it at its next step, or a blocked wait
        took it. A helper that already finished answers 409 ``finished``: nothing is stored or routed (never to its
        parent's model), also when it finished (or closed steering to finish) while the live attempt ran.

        A request the gateway took but did not answer in time is waited for again (it is being applied: its answer
        decides); only a request withdrawn before anyone took it is stored unread. One taken and still unanswered
        after that is stored as delivered live (``pending: true``), never as an unread second copy. A remote helper
        (``remote_steer``) follows the same rules: the node's answer lost after sending is ``pending``, a host that
        already ended it is 409 ``finished``."""
        text = text.strip()
        if not text:
            return _err(400, "invalid", "text is required")
        m = await self._t(self.store.get_member, run_id, member_id)
        if m is None or m["kind"] == "root":
            return _err(404, "not_found", "No such helper in this run.")
        if m["status"] not in st.MEMBER_ACTIVE:
            return self._steer_finished(m["status"])
        remote = None
        if self.remote_steer is not None:
            try:
                remote = await self.remote_steer(member_id, text)
            except Exception:  # noqa: BLE001
                log.warning("swarm: remote steer %s failed", member_id, exc_info=True)
                remote = False
        finishing = pending = False
        if remote == "finished":
            # its host already ended it (the result is on the way): nothing stored, nobody would read it
            now = await self._t(self.store.get_member, run_id, member_id)
            return self._steer_finished(now["status"] if now and now["status"] not in st.MEMBER_ACTIVE else "done")
        if remote is not None:
            # "pending": sent, the node's answer lost: it may be in the helper already, so delivered live, never unread
            pending = remote == "pending"
            live = pending or remote is True
        else:
            alive = await self._t(self.store.gateway_alive)
            req = await self._t(self.store.control_request, "steer", run_id=run_id, member_id=member_id,
                                body={"text": text})
            res = await self._t(self.store.control_result, req, CONTROL_WAIT_S if alive else 1.0)
            if res is None and not await self._t(self.store.control_cancel, req):
                # the gateway took it (it is applying it now): its answer decides, never a second unread copy
                res = await self._t(self.store.control_result, req, CONTROL_WAIT_S)
                pending = res is None
            live = pending or bool(isinstance(res, dict) and res.get("live"))
            finishing = bool(isinstance(res, dict) and res.get("finishing"))
        if not live:
            now = await self._t(self.store.get_member, run_id, member_id)
            if finishing or now is None or now["status"] not in st.MEMBER_ACTIVE:
                # it finished (or closed steering to finish) meanwhile: nobody would ever read an unread copy
                return self._steer_finished(now["status"] if now and now["status"] not in st.MEMBER_ACTIVE else "done")
        msg = await self._t(self.store.record_steer, run_id, "user", member_id, text, live=live)
        delivered = live and not pending
        if not live:
            # Decided from the row (taken = read), never from the member's status after the record: a wait it was
            # blocked in takes the unread copy at once and it runs again. Blocked when asked: give the wait a moment.
            delivered = await self._t(self._taken, int(msg["id"]), STEER_TAKE_S if now["status"] == "waiting" else 0.0)
        out = {"ok": True, "message": msg, "live": live, "delivered": delivered}
        if pending:
            out["pending"] = True
        return 200, out

    @staticmethod
    def _steer_finished(status: str) -> tuple[int, Any]:
        return 409, {"ok": False, "status": status, "error": {
            "code": "finished", "message": "This helper already finished.", "hint": "Send it to the main chat instead."}}

    def _taken(self, message_id: int, timeout_s: float) -> bool:
        deadline = time.monotonic() + timeout_s
        while True:
            m = self.store.get_message(message_id)
            if m is not None and m.get("read_at"):
                return True
            left = deadline - time.monotonic()
            if left <= 0:
                return False
            self.store._pause(min(0.1, left))

    async def inbox(self, run_id: str, headers: dict, d: dict) -> tuple[int, Any]:
        """A teammate's answer (lane D): control posts it through the edge with a minted user token (the edge has
        authenticated the caller as this user), ``Idempotency-Key: swarm-reply:<taskId>``. Idempotent on ``task_id``:
        a retry after a lost 2xx answers the first delivery's message id. Body ``{from: "teammate:<id>", to: <member>,
        kind: "answer", text, status, result, task_id, teammate: {id, name}, in_reply_to}``."""
        text = str(d.get("text") or d.get("summary") or "").strip()
        if not text:
            return _err(400, "invalid", "text is required")
        key = next((str(v) for k, v in (headers or {}).items() if str(k).lower() == "idempotency-key"), "")
        task_id = str(d.get("task_id") or (key[len("swarm-reply:"):] if key.startswith("swarm-reply:") else "")).strip()
        if task_id:
            dup = await self._t(self.store.find_message, run_id, "task_id", task_id[:100])
            if dup:
                return 200, {"ok": True, "message_id": dup["id"], "duplicate": True}
        mate = d.get("teammate") if isinstance(d.get("teammate"), dict) else {}
        # Only an answer to a request this run sent (send_to("teammate:<name>")) is accepted, and the sender and the
        # recipient come from that request, never from the body: the caller is the person's own token (QA-044).
        try:
            reply_to = int(d.get("in_reply_to"))
        except (TypeError, ValueError):
            reply_to = None
        asked = await self._t(self.store.get_message, reply_to) if reply_to is not None else None
        if not asked or asked["run_id"] != run_id or not str(asked["to"]).startswith("teammate:"):
            return _err(403, "forbidden", "The run mailbox only takes a teammate's answer to a request from this run.")
        first = await self._t(self.store.find_message, run_id, "answers", asked["id"])
        if first:   # one answer per request
            return 200, {"ok": True, "message_id": first["id"], "duplicate": True}
        frm = str(asked["to"])[:200]
        to = str(asked["from"])
        result = d.get("result")
        body = text if result in (None, {}, []) else f"{text}\n\nResult: {json.dumps(result, ensure_ascii=False, default=str)}"
        meta = {"teammate": {"id": mate.get("id"), "name": mate.get("name")} if mate else frm.split(":", 1)[1],
                "status": d.get("status"), "task_id": task_id[:100] or None, "answers": asked["id"]}
        kind = "answer" if d.get("kind") == "answer" else "text"
        (msg,) = await self._t(self.store.send, run_id, frm, to, body, kind=kind, reply_to=reply_to,
                               meta={k: v for k, v in meta.items() if v is not None}, resolve=False)
        return 200, {"ok": True, "message_id": msg["id"]}

    async def transcript(self, run_id: str, member_id: str, after: str | None = None) -> tuple[int, Any]:
        """§14.3 ``{session_id, messages, cursor, source, live_text, status, truncated?}`` (protocol SwarmTranscriptReply).

        - ``source: "remote"``: a helper whose loop ran on another computer; the primary keeps its messages (lane
          remote's ``swarm_transcripts``, the last 500). Without that module or file: an empty local session with a
          ``node`` is read as remote too.
        - ``source: "gateway"``: the child session's messages from the gateway, from the TIP of the helper's own
          compression chain (``helper_tip``), so the gateway returns the whole lineage root to tip (latest 500): a
          compacted helper keeps its history.
        - ``cursor``: the newest message's ``timestamp`` (epoch seconds, decimal string). ``after=<cursor>`` returns only
          messages with a later timestamp. Upstream stamps a session's rows strictly increasing, and compaction copies
          keep their original timestamp, so a refetch neither repeats nor skips a message across a compaction (a
          row id would: the copies are new rows with higher ids).
        - ``live_text``: a running helper's reply text not persisted yet, from the gateway's in-memory ring (patch
          p31 route ``/api/vixi/subagents/<mid>/live``; asked only while the member is active, remote helpers too:
          their kept copy has a reply only once it ended). With its position when the gateway has one: ``live_gen``
          (the ring's generation) and ``live_end`` (UTF-16 units of that generation so far; ``live_text`` is the newest of
          them), so a screen splices ``subagent.text {gen, at}`` onto it with nothing doubled or lost.
        - ``truncated``: older messages exist than the ones returned (the 500-row window)."""
        m = await self._t(self.store.get_member, run_id, member_id) if run_id else \
            await self._t(self.store.find_member, member_id)
        if m is None:
            return _err(404, "not_found", "No such helper.")
        after_ts = _float(after)
        out: dict[str, Any] = {"session_id": m.get("session_id"), "status": m.get("status"), "live_text": None}
        await self._live_text(m, out)   # before the messages: text persisted in between shows twice, never not at all
        remote = await self._t(_remote_transcript, self.home, m["run_id"], m["id"], after)
        if remote is not None:
            msgs, cursor, truncated = remote
            out.update(messages=msgs, cursor=str(cursor) if cursor else after, source="remote")
            if truncated:
                out["truncated"] = True
            return 200, out
        if not m.get("session_id"):
            if str(m.get("id") or "").startswith("coder:"):   # a coding agent that has not written its first row yet: empty, not "gone"
                out.update(messages=[], cursor=after, source="remote")
                return 200, out
            return _err(404, "no_transcript", "This helper has no transcript (yet).")
        if self.gateway_get is None:
            return _err(503, "unavailable", "gateway not reachable")
        sid = await self._t(helper_tip, self.home, m["session_id"])
        status, body = await self.gateway_get(f"/api/sessions/{quote(sid, safe='')}/messages?inline_images=false")
        if status != 200:
            return status, body
        # One shape for the app: {messages: [...]} (the gateway answers {data}, {messages}, {items} or a bare list)
        rows = body if isinstance(body, list) else next(
            (body[k] for k in ("messages", "data", "items") if isinstance(body, dict) and isinstance(body.get(k), list)), [])
        stamps = [ts for ts in (_float(r.get("timestamp")) for r in rows if isinstance(r, dict)) if ts is not None]
        newest = max(stamps) if stamps else None
        if after_ts is not None:
            rows = [r for r in rows if not isinstance(r, dict) or (_float(r.get("timestamp")) or float("inf")) > after_ts]
        out.update(messages=rows, cursor=repr(newest) if newest is not None else after,
                   source="remote" if not rows and after_ts is None and m.get("node") else "gateway")
        if len(stamps) >= TRANSCRIPT_WINDOW and (after_ts is None or (stamps and min(stamps) > after_ts)):
            out["truncated"] = True
        return 200, out

    async def _live_text(self, m: dict[str, Any], out: dict[str, Any]) -> None:
        """An active member's not-yet-persisted reply from the gateway's ring into ``out`` (with its position)."""
        if m.get("status") not in st.MEMBER_ACTIVE:
            return
        if str(m.get("id") or "").startswith("coder:"):    # a coding agent's reply so far (coder_feed writes it as it streams)
            txt = await self._t(_coder_live, self.home, m["run_id"], m["id"])
            if txt:
                out["live_text"] = txt
            return
        if self.gateway_get is None:
            return
        ls, lb = await self.gateway_get(f"/api/vixi/subagents/{quote(m['id'], safe='')}/live")
        if ls != 200 or not isinstance(lb, dict):
            return
        if isinstance(lb.get("live_text"), str) and lb["live_text"]:
            out["live_text"] = lb["live_text"]
        gen, end = lb.get("live_gen"), lb.get("live_end")
        if isinstance(gen, int) and not isinstance(gen, bool) and isinstance(end, int) and not isinstance(end, bool):
            out.update(live_gen=gen, live_end=end)

    async def member_watch(self, run_id: str, member_id: str, on: bool, watch_id: Any = None) -> tuple[int, Any]:
        """§14.3 ``POST|DELETE runs/<id>/members/<mid>/watch``: one lease per watching screen in kv ``watch:<mid>``.

        - POST ``{watch_id?}`` -> ``{ok, ttl_s, watch_id}``: starts a lease (no ``watch_id``) or renews the caller's own
          (every 15 s by an open helper view; one with more than 10 s left is answered without a write, ``ttl_s`` =
          what is left). A member that is no longer queued / running / waiting answers 404 (the view's loop stops).
        - DELETE ``?watch_id=`` (or body) -> ``{ok, ttl_s: 0, removed}``: only the caller's lease goes; without one
          (an older client) nothing is removed and the lease runs out by itself within 20 s.
        The gateway re-reads the rows when swarm.db changes and posts that helper's live text (``subagent.text``) only
        while a lease is in force. Passive: never counts as user activity."""
        m = await self._t(self.store.get_member, run_id, member_id)
        if m is None or m["kind"] == "root":
            return _err(404, "not_found", "No such helper in this run.")
        if on:
            if m["status"] not in st.MEMBER_ACTIVE:
                return 404, {"ok": False, "status": m["status"], "error": {
                    "code": "not_running", "message": "This helper is not running any more."}}
            wid, until = await self._t(swarm_feed.set_watch, self.store, member_id, watch_id=watch_id)
            return 200, {"ok": True, "ttl_s": max(1, int(round(until - time.time()))), "watch_id": wid}
        return 200, {"ok": True, "ttl_s": 0,
                     "removed": await self._t(swarm_feed.clear_watch, self.store, member_id, watch_id)}

    async def watch(self, from_session: str, to_session: str, run_id: str | None) -> dict[str, Any]:
        row = await self._t(events_journal.run_row, self.home, to_session)
        if row is None and not await self._known_session(to_session):
            raise st.SwarmError("not_found", "No such chat.", status=404)
        active = bool(row and row[1] in ("running", "waiting_for_approval"))
        body = {"chat_run_id": row[0] if active else None, "idle_run_id": None if active or not row else row[0]}
        link = await self._t(self.store.add_link, from_session, to_session, "watch", body, run_id)
        return {"ok": True, "watch_id": link, "running": active,
                "note": None if active else "That chat is not running now; the notice comes when its next turn ends."}

    async def _known_session(self, session_id: str) -> bool:
        """A chat of this instance that never ran a turn has no journal row; the gateway still knows it."""
        if not session_id or self.gateway_get is None:
            return False
        status, _ = await self.gateway_get(f"/api/sessions/{quote(session_id, safe='')}")
        return status == 200

    # ------------------------------------------------------------------ socket routes (gateway plugin)
    async def handle_socket(self, method: str, target: str, data: Any) -> tuple[int, Any]:
        p = target.split("?", 1)[0].rstrip("/")
        q = parse_qs(target.split("?", 1)[1]) if "?" in target else {}
        d = data if isinstance(data, dict) else {}
        try:
            if p == "/swarm/event" and method == "POST":
                # A live event the gateway never journals (subagent.text, §14.3): straight to the person's screens.
                ev = d.get("event")
                sent = await self.asks.frame(str(d.get("session_id") or ""), ev if isinstance(ev, dict) else {})
                return 200, {"ok": True, "sent": sent}
            if p == "/swarm/sessions" and method == "GET":
                return 200, await self.sessions(bool((q.get("running_only") or [""])[0] in ("1", "true")))
            if p == "/swarm/session-send" and method == "POST":
                return await self.session_send(d)
            if p == "/swarm/session-watch" and method == "POST":
                to = str(d.get("to_session") or "")
                if not to:
                    return _err(400, "invalid", "to_session is required")
                return 200, await self.watch(str(d.get("from_session") or ""), to, d.get("run_id"))
            if p.startswith("/swarm/runs/") and p.endswith("/save-workflow") and method == "POST":
                return await self.save_workflow(unquote(p[len("/swarm/runs/"):-len("/save-workflow")]), d)
        except st.SwarmError as e:
            return e.status, e.payload()
        except Exception as exc:  # noqa: BLE001
            log.warning("swarm socket %s failed: %s: %s", p, type(exc).__name__, exc)
            return _err(503, "swarm_unavailable", "The run store is unavailable right now.")
        return _err(404, "not_found", p)

    async def sessions(self, running_only: bool) -> dict[str, Any]:
        if self.gateway_get is None:
            raise st.SwarmError("unavailable", "The chat list is not reachable.", status=503)
        status, body = await self.gateway_get("/api/sessions?limit=50")
        rows = body.get("data") if isinstance(body, dict) else None
        if status != 200 or not isinstance(rows, list):
            raise st.SwarmError("unavailable", "The chat list is not reachable right now.", status=503)
        out = []
        for r in rows:
            if not isinstance(r, dict) or not r.get("id"):
                continue
            run = await self._t(events_journal.run_row, self.home, str(r["id"]))
            running = bool(run and run[1] in ("running", "waiting_for_approval"))
            if running_only and not running:
                continue
            out.append({"id": r["id"], "title": r.get("title"), "running": running,
                        "last_active": r.get("last_active") or r.get("updated_at") or r.get("started_at"),
                        "source": r.get("source")})
        return {"ok": True, "sessions": out[:50]}

    async def session_send(self, d: dict) -> tuple[int, Any]:
        frm, to, text = str(d.get("from_session") or ""), str(d.get("to_session") or ""), str(d.get("text") or "")
        if not (frm and to and text.strip()):
            return _err(400, "invalid", "from_session, to_session and text are required")
        link = await self._t(self.store.add_link, frm, to, "message", {"text": swarm_events.clip(text, 2000)},
                             d.get("run_id"))
        msg = {"message": SESSION_PREFIX.format(sid=frm) + text, "metadata": {"vixi_origin": f"session:{frm}"}}
        status, payload = await self.start_message(to, json.dumps(msg).encode())
        if status == 409:
            return 200, {"ok": False, "error": {"code": "session_busy", "message": "That chat is in the middle of a turn.",
                                                "hint": "session_watch it, then send when it is done."}}
        if status != 202:
            return 200, {"ok": False, "error": {"code": "not_sent", "message": f"The chat did not start ({status})."},
                         "detail": payload}
        await self._t(self.store.deliver_link, link)
        chat_run = (payload or {}).get("runId")
        if not d.get("wait_reply"):
            return 200, {"ok": True, "sent": True, "chat_run_id": chat_run}
        deadline = time.monotonic() + REPLY_WAIT_S
        state = "running"
        while time.monotonic() < deadline:
            row = await self._t(events_journal.run_row, self.home, to)
            if row and (not chat_run or row[0] == chat_run) and row[1] in ("completed", "failed", "cancelled"):
                state = row[1]
                break
            await asyncio.sleep(0.5)
        else:
            return 200, {"ok": True, "sent": True, "chat_run_id": chat_run, "reply": None, "timed_out": True,
                         "hint": "It is still working: session_watch it to be told when it is done."}
        reply = await self._t(self.watcher._last_answer, to)
        return 200, {"ok": True, "sent": True, "chat_run_id": chat_run, "state": state,
                     "reply": swarm_events.clip(reply, 8000)}

    def run_spec(self, run_id: str) -> dict[str, Any]:
        """``runSpec`` for lane D / Automations: ``{goal, members: [{goal, node?}], budget_usd?}`` (re-dispatched
        resume copies and duplicate goals left out)."""
        snap = self.store.snapshot(run_id, messages=0)
        run = snap["run"]
        seen, members = set(), []
        for m in snap["members"]:
            if m["kind"] != "child" or m.get("resume_of") or not m.get("goal"):
                continue
            if m["goal"] in seen:
                continue
            seen.add(m["goal"])
            members.append({"goal": m["goal"], **({"node": m["node"]} if m.get("node") else {})})
        spec: dict[str, Any] = {"goal": run.get("title") or (run.get("spec") or {}).get("goal") or
                                (members[0]["goal"] if members else ""), "members": members[:10]}
        if run.get("budget_usd"):
            spec["budget_usd"] = run["budget_usd"]
        return spec

    async def save_workflow(self, run_id: str, d: dict) -> tuple[int, Any]:
        run = await self._t(self.store.get_run, run_id)
        if run is None:
            return _err(404, "not_found", "No such run.")
        if self.socket_call is None:
            return _err(503, "unavailable", "not wired")
        name = str(d.get("name") or "")[:120]
        schedule = str(d["schedule"])[:200] if d.get("schedule") else None
        spec = await self._t(self.run_spec, run_id)
        org = False
        if self.in_org is not None:
            try:
                org = bool(await self.in_org())
            except Exception:  # noqa: BLE001
                org = False
        path, what = workflow_target(org, schedule)
        if what == "workflow":
            body: dict[str, Any] = {"name": name, "runSpec": spec, "from": {"runId": run_id,
                                                                         "sessionId": run["root_session_id"]}}
            if schedule:
                body["schedule"] = schedule
            if d.get("timezone"):
                body["timezone"] = str(d["timezone"])[:64]
            status, payload = await self.socket_call("POST", path, body)
            err = (payload or {}).get("error") if isinstance(payload, dict) else None
            if status == 403 and isinstance(err, dict) and ((err.get("details") or {}).get("hint") == "automation"
                                                            or err.get("code") == "upgrade_required"):
                path, what = workflow_target(False, schedule)      # not in an org after all: an Automation
            else:
                return self._saved(status, payload, what)
        body = {"name": name, "schedule": schedule, "runSpec": spec, "sourceSessionId": run["root_session_id"]}
        if d.get("timezone"):
            body["tz"] = str(d["timezone"])[:64]
        status, payload = await self.socket_call("POST", path, body)
        if status in (404, 405):
            return 200, {"ok": False, "error": {"code": "not_available",
                                                "message": "Saving a run as an automation is not available yet.",
                                                "hint": "Tell the person; they can ask again in this chat to rerun it."}}
        return self._saved(status, payload, what)

    @staticmethod
    def _saved(status: int, payload: Any, what: str) -> tuple[int, Any]:
        if status >= 300:
            err = (payload or {}).get("error") if isinstance(payload, dict) else None
            return 200, {"ok": False, "error": err or {"code": "not_saved", "message": f"answered {status}"}}
        return 200, {"ok": True, "saved_as": what, **(payload if isinstance(payload, dict) else {})}
