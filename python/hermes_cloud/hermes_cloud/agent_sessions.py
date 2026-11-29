"""Session listing, change-feed, and chat-turn driving mixin for Agent (PY-19)."""
from __future__ import annotations

import asyncio
import json
import logging
import time
from datetime import datetime, timezone
from typing import Any
from urllib.parse import parse_qs, quote, unquote

import httpx

from . import events_journal, outcomes
from .activity import BACKGROUND_BANNER, iso_z
from .idempotency import header as _header_value
from .hermes_plugin import session_devices
from .sessions import unlisted_on_gateway
from . import sessions as session_live

log = logging.getLogger("hermes_cloud.agent")


def _json_resp(status: int, payload: Any) -> tuple[int, dict[str, str], bytes]:
    return status, {"content-type": "application/json"}, json.dumps(payload).encode()


def _epoch_s(v: Any) -> float | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return v / 1000 if v > 1e11 else float(v) if v > 0 else None
    if isinstance(v, str) and v:
        try:
            return float(v) if v.replace(".", "", 1).isdigit() else datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp()
        except ValueError:
            return None
    return None


def _describe_event(ev: Any) -> str:
    if not isinstance(ev, dict):
        return type(ev).__name__
    kind = ev.get("type") or ev.get("event") or ev.get("status")
    return f"{kind if isinstance(kind, str) and len(kind) < 40 else '?'}[{','.join(sorted(map(str, ev))[:12])}]"


class AgentSessionsMixin:
    """Session-index, change-feed, and background chat-turn driving mixin for :class:`hermes_cloud.agent.Agent`."""

    async def _post_sessions(self, body: dict[str, Any]) -> int:
        status, _ = await self.control_proxy("POST", "/internal/instance/sessions", body, timeout=10.0)
        return status

    def _gateway_headers(self) -> dict[str, str]:
        key = self.s.local_api_key()
        return {"Authorization": f"Bearer {key}"} if key else {}

    async def _session_info(self, session_id: str) -> dict[str, Any] | None:
        """What the gateway says about one chat: ``{"gone": True}`` when it is deleted (404), else ``{"gone": False,
        "unlisted": archived, hidden or a helper's session (``unlisted_on_gateway``), "title": ..., "lastActive": epoch s or None}``;
        None when it can't tell (error, restart)."""
        try:
            r = await self.http.get(self.s.api_base + f"/api/sessions/{quote(session_id, safe='')}", timeout=5.0,
                                    headers=self._gateway_headers())
        except httpx.HTTPError:
            return None
        if r.status_code == 404:
            return {"gone": True}
        if r.status_code != 200:
            return None
        try:
            s = (r.json() or {}).get("session") or {}
        except ValueError:
            return None
        title = s.get("title")
        return {"gone": False, "unlisted": unlisted_on_gateway(s),
                "title": title.strip() if isinstance(title, str) and title.strip() else None,
                "lastActive": _epoch_s(s.get("last_active")) or _epoch_s(s.get("ended_at")) or _epoch_s(s.get("started_at"))}

    async def gateway_post(self, path: str, body: Any, timeout: float = 30.0) -> tuple[int, Any]:
        """JSON POST to the gateway's API server; (status, parsed body). 502 when it can't be reached."""
        return await self._gateway_send("POST", path, body, timeout=timeout)

    async def _gateway_send(self, method: str, path: str, body: Any, timeout: float = 15.0) -> tuple[int, Any]:
        """A JSON request to the gateway's API server; (502, error) when it can't be reached."""
        try:
            r = await self.http.request(method, self.s.api_base + path, json=body, timeout=timeout,
                                        headers=self._gateway_headers())
            return r.status_code, (r.json() if r.content else None)
        except (httpx.HTTPError, ValueError) as exc:
            return 502, {"error": {"code": "gateway_unavailable", "message": type(exc).__name__}}

    async def _gateway_get(self, path: str) -> tuple[int, Any]:
        try:
            r = await self.http.get(self.s.api_base + path, timeout=15.0, headers=self._gateway_headers())
            return r.status_code, (r.json() if r.content else None)
        except (httpx.HTTPError, ValueError) as exc:
            return 502, {"error": {"code": "gateway_unavailable", "message": type(exc).__name__}}

    async def _in_org(self) -> bool:
        status, ctx = await self.work.context()
        return status == 200 and isinstance(ctx, dict) and isinstance(ctx.get("org"), dict) and bool(ctx["org"].get("id"))

    async def _session_title(self, session_id: str) -> str | None:
        return ((await self._session_info(session_id)) or {}).get("title")

    async def _get_session_index(self) -> list[dict[str, Any]] | None:
        """Control's index of this instance's chats (reconcile)."""
        status, payload = await self.control_proxy("GET", "/internal/instance/sessions", timeout=10.0)
        if status != 200 or not isinstance(payload, dict) or not isinstance(payload.get("sessions"), list):
            return None
        return payload["sessions"]

    def _active_members(self, ids: list[str]) -> set[str]:
        """Which of these helper ids still run (swarm.db row queued / running / waiting); for HelperLeases.prune."""
        from .hermes_plugin.swarm_store import MEMBER_ACTIVE
        out = set()
        for mid in ids:
            m = self.swarm.store.find_member(mid)
            if m is not None and m.get("status") in MEMBER_ACTIVE:
                out.add(mid)
        return out

    async def _list_gateway_sessions(self, *, page: int = 200, cap: int = 1000) -> list[dict[str, Any]] | None:
        """Every chat the gateway lists (200 per page upstream, at most ``cap``); None if any page fails."""
        out: list[dict[str, Any]] = []
        offset = 0
        while len(out) < cap:
            try:
                r = await self.http.get(self.s.api_base + f"/api/sessions?limit={page}&offset={offset}", timeout=10.0,
                                        headers=self._gateway_headers())
                body = r.json() if r.status_code == 200 else None
            except (httpx.HTTPError, ValueError):
                return None
            data = body.get("data") if isinstance(body, dict) else None
            if not isinstance(data, list):
                return None
            out.extend(d for d in data if isinstance(d, dict))
            # Pinned rows are back-filled past the limit, so a page can be longer than asked: trust has_more.
            if not data or not body.get("has_more", len(data) >= page):
                break
            offset += page
        return out

    async def _warm_connections(self) -> None:
        """One bounded fetch at boot so the gateway's first prompt build reads a warm cache (fail-soft: lazy as before)."""
        try:
            await asyncio.wait_for(self.connections.connections(max_age=0), timeout=5.0)
        except Exception:  # noqa: BLE001
            log.info("connections: warm-up skipped")
        try:  # and the Devices names, which the same prompt build reads through /nodes
            await asyncio.wait_for(self.hands.refresh_names(max_age=0), timeout=5.0)
        except Exception:  # noqa: BLE001
            log.info("devices: names warm-up skipped")

    async def sessions_route(self, method: str, path: str, sid: str, action: str, headers: dict, body: bytes):
        """``/hermes-cloud/sessions/:id/{stream,state,meta,messages,runs,resume,rewind,branch}`` (contract, Sidecar section)."""
        if action == "stream" and method == "GET":
            q = parse_qs(path.split("?", 1)[1]) if "?" in path else {}
            last_id = next((v for k, v in (headers or {}).items() if str(k).lower() == "last-event-id"), None)
            try:
                cursor = session_live.cursor_from((q.get("after") or ["0"])[0], last_id)
            except ValueError as exc:
                return _json_resp(400, {"error": {"code": "invalid", "message": str(exc)}})
            return 200, {"content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no"}, \
                session_live.stream(self.s.hermes_home, sid, cursor)
        if action == "state" and method == "GET":
            await self.swarm.asks.step()   # helper asks caught up with the journal
            return _json_resp(200, await asyncio.to_thread(session_live.state, self.s.hermes_home, self.session_meta, sid,
                                                           self.swarm.asks.cards(sid)))
        if action == "meta" and method in ("PUT", "GET"):
            if method == "GET":
                return _json_resp(200, {"origin": self.session_meta.get(sid)})
            try:
                origin, wrote = self.session_meta.set_origin(sid, (json.loads(body) if body else {}).get("origin"))
            except (ValueError, AttributeError) as exc:
                return _json_resp(400, {"error": {"code": "invalid", "message": str(exc)}})
            if wrote:
                self.session_reporter.touch(sid)
            return _json_resp(200, {"origin": origin})
        if action == "messages" and method == "POST":
            status, payload = await self.start_message(sid, body, device=_header_value(headers, "x-hermes-device"))
            if status == 202:  # the user moved on: a turn a restart cut off here is no longer continued (resume.py)
                await asyncio.to_thread(events_journal.drop_interrupted, self.s.hermes_home, sid)
            return _json_resp(status, payload)
        if action == "resume" and method == "POST":  # Continue on a turn a restart cut off (resume.py)
            return _json_resp(*await self.resumer.resume_now(sid))
        if action in ("rewind", "branch") and method == "POST":  # edit an earlier message / branch from it (session_edit.py)
            self.on_user_activity()
            return _json_resp(*await (self.session_edit.rewind if action == "rewind" else self.session_edit.branch)(sid, body))
        if action == "runs" and method == "GET":
            # runs: turns that did not complete normally (stopped / interrupted / failed): history renders them as such.
            # timings: every recorded run's server start / end, for "Worked for" after a reload or a Stop.
            runs, timings = await asyncio.to_thread(
                lambda: (outcomes.list_for(self.s.hermes_home, sid), outcomes.timings_for(self.s.hermes_home, sid)))
            return _json_resp(200, {"runs": runs, "timings": timings})
        known = ("stream", "state", "meta", "messages", "runs", "resume", "rewind", "branch")
        return _json_resp(405 if action in known else 404,
                          {"error": {"code": "invalid" if action in known else "not_found",
                                     "message": f"{method} {path.split('?', 1)[0]}"}})

    async def session_changes_route(self, method: str, path: str, sid: str, cid: str | None, action: str | None, body: bytes):
        """``/hermes-cloud/sessions/:id/changes[/:cid/{diff,undo,redo}]``: the chat's file change history (docs/CODING.md)."""
        from .hermes_plugin import changes  # noqa: PLC0415 - stdlib only, shared with the gateway plugin

        def busy() -> bool:
            try:
                return bool(session_live.state(self.s.hermes_home, self.session_meta, sid).get("activeRunId"))
            except Exception:  # noqa: BLE001
                return False

        if cid is None and method == "GET":
            def listing() -> dict:
                b = busy()
                if not b:  # a turn that was stopped (no turn end in the gateway) is closed here
                    changes.finish_open(sid)
                return {"changes": changes.list_changes(sid, busy=b)}
            return _json_resp(200, await asyncio.to_thread(listing))
        if action == "diff" and method == "GET":
            q = parse_qs(path.split("?", 1)[1]) if "?" in path else {}
            return _json_resp(*await asyncio.to_thread(changes.diff, sid, cid or "", (q.get("path") or [""])[0]))
        if action in ("undo", "redo") and method == "POST":
            try:
                d = json.loads(body) if body else {}
            except ValueError:
                d = {}
            d = d if isinstance(d, dict) else {}
            if await asyncio.to_thread(busy):
                return _json_resp(409, {"error": {"code": "busy", "message": "Vixi is still working in this chat."}})
            self.on_user_activity()
            return _json_resp(*await asyncio.to_thread(changes.undo_redo, sid, cid or "", action == "undo",
                                                       bool(d.get("cascade")), bool(d.get("force"))))
        return _json_resp(405, {"error": {"code": "invalid", "message": f"{method} {path.split('?', 1)[0]}"}})

    async def session_devices_route(self, method: str, sid: str, device_id: str | None, body: bytes):
        """``/hermes-cloud/sessions/:id/devices[/:deviceId]`` (devices-live contract A): GET the chat's devices, PUT
        connects one (``{default?: true}`` makes it the default), DELETE disconnects it. Only the user's paired
        computers can be connected (else 404 ``not_found``)."""
        if device_id is None:
            if method != "GET":
                return _json_resp(405, {"error": {"code": "invalid", "message": f"{method} not allowed"}})
            return _json_resp(200, await asyncio.to_thread(self.session_meta.devices, sid))
        if method not in ("PUT", "DELETE"):
            return _json_resp(405, {"error": {"code": "invalid", "message": f"{method} not allowed"}})
        n = self.hands.nodes.get(device_id) or next(
            (x for x in self.hands.nodes.values() if x.device_id.lower() == device_id.lower()), None)
        if n is None or not n.is_computer():
            return _json_resp(404, {"error": {"code": "not_found", "message": "No paired computer with that id."}})
        self.on_user_activity()
        if method == "PUT":
            try:
                d = json.loads(body) if body else {}
            except ValueError:
                d = None
            if not isinstance(d, dict) or not isinstance(d.get("default", False), bool):
                return _json_resp(400, {"error": {"code": "invalid", "message": "body is {default?: boolean}"}})
            out = await asyncio.to_thread(self.session_meta.connect, sid, n.device_id, default=bool(d.get("default")))
        else:
            out = await asyncio.to_thread(self.session_meta.disconnect, sid, n.device_id)
        self.session_reporter.touch(sid)
        return _json_resp(200, out)

    async def start_message(self, sid: str, body: bytes, *, wait_s: float = 60.0, device: str | None = None,
                            user_activity: bool = True) -> tuple[int, Any]:
        """Start a turn on the gateway for a client that will follow it on ``/stream``: 202 ``{runId}`` once the run
        started (the turn's bytes are drained here and dropped), or the gateway's error (409 ``run_active``).
        ``user_activity``: the person sent it (it counts as their activity for the idle sleep). Turns Vixi starts by
        itself (a wake-up, a resume, a background notice, another chat's message) pass False, or every automatic turn
        and each of its retries would hold the instance for the whole idle window (review #7)."""
        try:
            d = json.loads(body) if body else None
        except ValueError:
            d = None
        if not isinstance(d, dict) or not d.get("message"):
            return 400, {"error": {"code": "invalid", "message": "message is required"}}
        out = {"message": d["message"], **{k: d[k] for k in ("attachments", "metadata") if d.get(k) is not None}}
        path = f"/api/sessions/{quote(sid, safe='')}/chat/stream"
        timer = self.turn_timers.start(path)
        raw = await self.rewrite_body("POST", path, json.dumps(out).encode())
        if isinstance(raw, tuple):  # a FileError response (status, headers, body)
            timer.finish()
            try:
                return raw[0], json.loads(raw[2])
            except (ValueError, TypeError, IndexError):
                return 400, {"error": {"code": "invalid", "message": "attachments rejected"}}
        if user_activity:
            self.on_user_activity()
        try:
            await self.resumer.release_before_send(sid)   # a crashed turn's fenced execution must not fail this message
        except Exception:  # noqa: BLE001 - never block a send on the release
            log.warning("start_message: release of a lost execution failed for %s", sid, exc_info=True)
        started: asyncio.Future = asyncio.get_running_loop().create_future()
        # The sender's device (edge-stamped): kept once the run started, dropped if the gateway refused the turn.
        turn = self.turn_origins.begin(sid, device)
        if turn is not None:
            started.add_done_callback(lambda f: turn.accept() if not f.cancelled() and f.exception() is None and f.result()[0] == 202 else turn.release())
        task = asyncio.create_task(self._drive_chat(path, raw, started, timer))
        self._message_tasks.add(task)
        task.add_done_callback(self._message_tasks.discard)
        try:
            return await asyncio.wait_for(asyncio.shield(started), timeout=wait_s)
        except asyncio.TimeoutError:
            return 504, {"error": {"code": "timeout", "message": "the run did not start in time"}}

    async def background_notice(self, d: dict) -> tuple[int, Any]:
        """``POST /background/notice`` (gateway plugin, hermes_plugin/background.py): start a hidden notice turn in the
        chat a background process belongs to, through the normal send path (live view on every device, push). 409
        ``run_active`` while the chat is mid-turn: the plugin keeps the notice (the turn may take it at its next tool
        result) and asks again; it is never queued twice here."""
        sid, text = d.get("session"), d.get("text")
        if not isinstance(sid, str) or not sid or "/" in sid or not isinstance(text, str) \
                or not text.lstrip().startswith(BACKGROUND_BANNER):
            return 400, {"error": {"code": "invalid", "message": "session and a background notice text are required"}}
        run = await asyncio.to_thread(events_journal.run_row, self.s.hermes_home, sid)
        if run is not None and run[1] in ("running", "waiting_for_approval"):
            return 409, {"error": {"code": "run_active", "run_id": run[0], "message": "This chat is already running."}}
        return await self.start_message(sid, json.dumps({"message": text}).encode(), wait_s=60.0, user_activity=False)

    async def start_vixi_turn(self, sid: str, body: bytes, *, wait_s: float = 60.0) -> tuple[int, Any]:
        """``start_message`` for a turn Vixi starts by itself (swarm wake-ups, auto resume, another chat's message):
        never the person's activity. The swarm watcher and its routes get this one."""
        return await self.start_message(sid, body, wait_s=wait_s, user_activity=False)

    async def _drive_chat(self, path: str, raw: bytes, started: asyncio.Future, timer: Any = None) -> None:
        key = self.s.local_api_key()
        headers = {"Content-Type": "application/json", "Accept": "text/event-stream"}
        if key:
            headers["Authorization"] = f"Bearer {key}"
        mark = f"messages:{id(started)}"
        marked = False

        def _done(status: int, payload: Any) -> None:
            if not started.done():
                started.set_result((status, payload))
        try:
            async with self.http.stream("POST", self.s.api_base + path, content=raw, headers=headers,
                                        timeout=httpx.Timeout(30.0, read=None)) as r:
                if timer is not None:
                    timer.headers(r.status_code)
                if r.status_code != 200:
                    data = await r.aread()
                    try:
                        payload = json.loads(data) if data else None
                    except ValueError:
                        payload = {"error": {"code": "upstream", "message": data[:300].decode(errors="replace")}}
                    _done(r.status_code, payload)
                    return
                self.on_stream_change(mark, True)
                marked = True
                buf = b""
                first: str | None = None      # what the gateway's first event was (its type and field names only, never message text)
                async for chunk in r.aiter_bytes():
                    if timer is not None:
                        timer.feed(chunk)
                    if started.done():
                        continue  # drain and drop: clients follow the run through /stream
                    buf += chunk
                    while b"\n" in buf and not started.done():
                        line, buf = buf.split(b"\n", 1)
                        if line.startswith(b"data:"):
                            try:
                                ev = json.loads(line[5:].strip())
                                rid = ev.get("run_id")
                            except (ValueError, AttributeError):
                                ev, rid = None, None
                            if first is None:
                                first = _describe_event(ev)
                            if rid:
                                _done(202, {"runId": rid})
                if not started.done():
                    log.warning("chat stream ended before run start: first_event=%s status=%s", first or "none", r.status_code)
                    said = f" (it said: {first})" if first else ""
                    _done(502, {"error": {"code": "upstream", "message": f"the chat stream ended before the run started{said}"}})
        except httpx.HTTPError as exc:
            _done(502, {"error": {"code": "instance_unavailable", "message": type(exc).__name__}})
        finally:
            if marked:
                self.on_stream_change(mark, False)
            if timer is not None:
                timer.finish()

    async def _device_names(self) -> dict[str, str] | None:
        """{device_id: name} for the user's computers and browsers as named in Devices; None when control can't say
        (so the names we have are kept)."""
        status, payload = await self.control_proxy("GET", "/internal/instance/devices", timeout=5.0)
        rows = payload.get("devices") if status == 200 and isinstance(payload, dict) else None
        if not isinstance(rows, list):
            return None
        return {str(d["id"]): str(d["name"]) for d in rows
                if isinstance(d, dict) and isinstance(d.get("id"), str) and isinstance(d.get("name"), str)}

    async def _emit_event(self, kind: str, body: dict[str, Any]) -> int:
        """Nudge the user's clients through control (`events` frame). Returns the sockets reached; 0 if control is down."""
        status, payload = await self.control_proxy("POST", "/internal/instance/events", {"kind": kind, "body": body}, timeout=5.0)
        if status >= 300 or not isinstance(payload, dict):
            return 0
        n = payload.get("sockets")
        return n if isinstance(n, int) and not isinstance(n, bool) and n >= 0 else 0

