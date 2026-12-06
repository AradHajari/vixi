"""Node-originated sessions: `vixi-node chat "<message>"`, `vixi-node stop <session|run>`.

Start a session from this computer's terminal and watch it from any device (docs/handoffs/cross-device-contract.md):
1. `POST /u/api/sessions` (edge passthrough to the user's instance) creates the session,
2. `PUT /u/hermes-cloud/sessions/:id/meta` pins its origin to this node `{kind:"node", deviceId, name, os}`,
3. `POST /u/hermes-cloud/sessions/:id/messages` starts the run (202 {runId}; 409 run_active when one is running),
4. `GET /u/hermes-cloud/sessions/:id/stream?after=<seq>` follows it (SSE `id:`=seq), printing deltas until the run's
   run.completed / run.failed / run.cancelled. A dropped stream reconnects with `Last-Event-ID`.
Ctrl-C detaches: the run keeps going in the cloud (stop is explicit: `--stop`, or `vixi-node stop <session>`, which call
`POST /u/v1/runs/:id/stop`).

Auth: the node's own device access token (the JWT `TokenManager` refreshes with the device key). The edge accepts any valid
access token on `/u/*` (services/edge/src/auth.ts checks only typ/sub/did), so a paired node can call these as its user.
"""

from __future__ import annotations

import asyncio
import json
import sys
from dataclasses import dataclass
from typing import Any, AsyncIterator, Callable, TextIO
from urllib.parse import quote

import httpx

from hermes_node import CLI, __version__
from hermes_node.control import ControlError, TokenManager, require_secure_url

TERMINAL = {"run.completed": 0, "run.failed": 1, "run.cancelled": 4}
RECONNECT_S = 1.0
STREAM_READ_TIMEOUT_S = 60.0  # the sidecar sends `: keepalive` every 15 s


class RunActive(Exception):
    def __init__(self, run_id: str | None):
        super().__init__(f"a run is already active in this session ({run_id})")
        self.run_id = run_id


@dataclass
class SseEvent:
    seq: int | None
    event: str
    data: Any


def _q(s: str) -> str:
    return quote(s, safe="")


class EdgeSessions:
    """The session endpoints of the user's instance, through the edge, with the node's device token."""

    def __init__(self, edge_url: str, tokens: TokenManager, transport: httpx.AsyncBaseTransport | None = None):
        if transport is None:  # a real connection (tests pass their own transport)
            require_secure_url(edge_url, "edge address")
        self.edge_url = edge_url.rstrip("/")
        self.tokens = tokens
        self._http = httpx.AsyncClient(base_url=self.edge_url, transport=transport,
                                       timeout=httpx.Timeout(30.0, read=STREAM_READ_TIMEOUT_S),
                                       headers={"user-agent": f"hermes-node/{__version__}"})

    async def aclose(self) -> None:
        await self._http.aclose()

    async def _auth(self) -> dict[str, str]:
        return {"authorization": f"Bearer {await self.tokens.access_token()}"}

    async def _request(self, method: str, path: str, body: Any = None) -> httpx.Response:
        r = await self._http.request(method, path, json=body, headers=await self._auth())
        if r.status_code == 401:  # expired early / clock skew: one forced device-signed refresh, then retry
            await self.tokens.refresh(force=True)
            r = await self._http.request(method, path, json=body, headers=await self._auth())
        return r

    @staticmethod
    def _check(r: httpx.Response) -> Any:
        if r.status_code >= 400:
            try:
                err = r.json().get("error", {})
            except Exception:  # noqa: BLE001
                err = {}
            if not isinstance(err, dict):
                err = {"message": str(err)}
            raise ControlError(r.status_code, err.get("code", "http_error"), err.get("message", r.reason_phrase))
        return r.json() if r.content else None

    async def create_session(self, title: str | None = None) -> str:
        try:
            r = self._check(await self._request("POST", "/u/api/sessions", {"title": title} if title else {}))
        except ControlError as e:
            # Session titles are unique per instance: on a clash let the instance title it (as the mobile app does).
            if not (title and e.status == 400 and e.code == "invalid_title"):
                raise
            r = self._check(await self._request("POST", "/u/api/sessions", {}))
        s = r.get("session") if isinstance(r, dict) and isinstance(r.get("session"), dict) else r
        sid = (s or {}).get("id") or (s or {}).get("session_id")
        if not isinstance(sid, str) or not sid:
            raise ControlError(502, "bad_response", "the instance did not return a session id")
        return sid

    async def set_origin(self, session_id: str, origin: dict[str, Any]) -> dict[str, Any] | None:
        r = self._check(await self._request("PUT", f"/u/hermes-cloud/sessions/{_q(session_id)}/meta", {"origin": origin}))
        return (r or {}).get("origin")

    async def state(self, session_id: str) -> dict[str, Any]:
        return self._check(await self._request("GET", f"/u/hermes-cloud/sessions/{_q(session_id)}/state")) or {}

    async def send(self, session_id: str, message: str) -> str:
        r = await self._request("POST", f"/u/hermes-cloud/sessions/{_q(session_id)}/messages", {"message": message})
        if r.status_code == 409:
            try:
                err = r.json().get("error", {})
            except Exception:  # noqa: BLE001
                err = {}
            if err.get("code") == "run_active":
                raise RunActive(err.get("run_id"))
        body = self._check(r) or {}
        run_id = body.get("runId") or body.get("run_id")
        if not isinstance(run_id, str) or not run_id:
            raise ControlError(502, "bad_response", "the instance did not return a run id")
        return run_id

    async def stop(self, run_id: str) -> bool:
        r = await self._request("POST", f"/u/v1/runs/{_q(run_id)}/stop", {})
        if r.status_code in (404, 409):
            return False  # already finished
        self._check(r)
        return True

    async def stream(self, session_id: str, after: int = 0, sleep: Callable[[float], Any] = asyncio.sleep) -> AsyncIterator[SseEvent]:
        """Follow the session forever (the server never ends the stream at `done`); reconnect from the last seq."""
        last = after
        path = f"/u/hermes-cloud/sessions/{_q(session_id)}/stream"
        while True:
            try:
                headers = {**await self._auth(), "accept": "text/event-stream", "last-event-id": str(last)}
                async with self._http.stream("GET", path, params={"after": str(last)}, headers=headers) as r:
                    if r.status_code == 401:
                        await self.tokens.refresh(force=True)
                        continue
                    if r.status_code >= 400:
                        await r.aread()
                        self._check(r)
                    async for ev in parse_sse(r.aiter_lines()):
                        if ev.seq is not None:
                            if ev.seq <= last:
                                continue  # replayed twice across a reconnect
                            last = ev.seq
                        yield ev
            except (httpx.TransportError, httpx.RemoteProtocolError):
                pass
            except ControlError as e:
                if e.status < 500 and e.status != 429:
                    raise
            await sleep(RECONNECT_S)


async def parse_sse(lines: AsyncIterator[str]) -> AsyncIterator[SseEvent]:
    seq: int | None = None
    event = "message"
    data: list[str] = []
    async for line in lines:
        line = line.rstrip("\r")
        if line == "":
            if data:
                raw = "\n".join(data)
                try:
                    payload: Any = json.loads(raw)
                except ValueError:
                    payload = raw
                yield SseEvent(seq, event, payload)
            seq, event, data = None, "message", []
            continue
        if line.startswith(":"):
            continue
        name, _, value = line.partition(":")
        value = value[1:] if value.startswith(" ") else value
        if name == "id":
            try:
                seq = int(value)
            except ValueError:
                seq = None
        elif name == "event":
            event = value or "message"
        elif name == "data":
            data.append(value)


def event_type(ev: SseEvent) -> str:
    if ev.event != "message":
        return ev.event
    if isinstance(ev.data, dict):
        return str(ev.data.get("type") or ev.data.get("event") or "message")
    return "message"


def node_origin(device_id: str | None, name: str, os_kind: str) -> dict[str, Any]:
    return {"kind": "node", "deviceId": device_id, "name": name, "os": os_kind}


class Printer:
    """Deltas to stdout as they arrive; tools, approvals and the end of the run to stderr."""

    def __init__(self, out: TextIO | None = None, err: TextIO | None = None, as_json: bool = False):
        self.out, self.err, self.as_json = out or sys.stdout, err or sys.stderr, as_json
        self._mid_line = False

    def _note(self, text: str) -> None:
        # The answer on stdout stays byte-exact (pipeable); a note mid-line starts on its own line on stderr.
        self.err.write(("\n" if self._mid_line else "") + text + "\n")
        self.err.flush()

    def show(self, ev: SseEvent) -> None:
        t = event_type(ev)
        d = ev.data if isinstance(ev.data, dict) else {}
        if self.as_json:
            self.out.write(json.dumps({"seq": ev.seq, "event": t, "data": ev.data}) + "\n")
            self.out.flush()
            return
        if t == "assistant.delta":
            text = str(d.get("delta") or d.get("text") or d.get("content") or "")
            if text:
                self.out.write(text)
                self.out.flush()
                self._mid_line = not text.endswith("\n")
        elif t == "tool.started":
            self._note(f"[tool] {d.get('tool_name') or d.get('name') or d.get('tool') or 'tool'}")
        elif t == "tool.failed":
            self._note(f"[tool failed] {d.get('tool_name') or d.get('name') or 'tool'}")
        elif t == "approval.request":
            self._note(f"[approval needed] {d.get('command') or d.get('description') or ''} (answer in the Vixi app on any device)")
        elif t == "run.failed":
            self._note(f"[failed] {d.get('error') or d.get('message') or ''}".rstrip())
        elif t == "run.cancelled":
            # A restart of Vixi (gateway patch p05 stamps `restarted`), not a Stop: the instance picks the turn up again.
            self._note(RESTARTED if d.get("restarted") is True else "[stopped]")
        elif t == "run.completed":
            if self._mid_line:
                self.out.write("\n")
                self.out.flush()
                self._mid_line = False

    def note(self, text: str) -> None:
        self._note(text)


LOST_RUN = "Vixi lost track of this run. Try again."
RESTARTED = "[restarted] Vixi restarted while working; it picks this up again, following that run."
RESUME_WAIT_S = 90.0  # how long a restarted turn is followed for the instance's automatic resume to start
IDLE_CHECK_S = 30.0   # a quiet stream this long asks the instance whether the run is still going
LOST_GRACE_S = 2.0    # then the terminal event may still be on its way; this long, and no longer


async def follow_run(api: EdgeSessions, session_id: str, run_id: str | None, after: int, printer: Printer, *,
                     idle_s: float = IDLE_CHECK_S, grace_s: float = LOST_GRACE_S, resume_wait_s: float = RESUME_WAIT_S) -> int:
    """Print the session's events from `after` until `run_id` (or, when None, the next run) ends. Returns the exit code.

    The stream reconnects for ever, so a run that died without a terminal event would hang this call. After `idle_s`
    without an event it asks the instance for the session state; a run that is no longer active ends here as failed
    (exit 1) unless its terminal event shows up within `grace_s`."""
    events = api.stream(session_id, after).__aiter__()
    nxt: asyncio.Future[SseEvent] | None = None
    lost_at: float | None = None
    resume_by: float | None = None   # a restart cut the run off: wait until then for the resumed run to start
    loop = asyncio.get_running_loop()
    try:
        while True:
            if nxt is None:
                nxt = asyncio.ensure_future(events.__anext__())
            wait = idle_s if lost_at is None else max(0.0, lost_at + grace_s - loop.time())
            if resume_by is not None:
                wait = max(0.0, resume_by - loop.time())
            done, _ = await asyncio.wait({nxt}, timeout=wait)
            if not done:
                if resume_by is not None:
                    printer.note("[restarted] Vixi did not pick this up again; send your message again.")
                    return 1
                if lost_at is not None:
                    printer.show(SseEvent(None, "run.failed", {"run_id": run_id, "code": "run_lost", "error": LOST_RUN}))
                    return 1
                if run_id is not None and await _run_gone(api, session_id, run_id):
                    lost_at = loop.time()
                continue
            ev = nxt.result()
            nxt = None
            printer.show(ev)
            t = event_type(ev)
            if t in TERMINAL:
                ev_run = ev.data.get("run_id") if isinstance(ev.data, dict) else None
                if run_id is None or ev_run in (None, run_id):
                    if t == "run.cancelled" and isinstance(ev.data, dict) and ev.data.get("restarted") is True:
                        run_id, resume_by = None, loop.time() + resume_wait_s   # follow the automatic resume
                        continue
                    return TERMINAL[t]
            elif t == "run.started" and resume_by is not None:
                resume_by = None   # the resumed run began: follow it to its end
    except StopAsyncIteration:  # pragma: no cover - the stream only ends by raising
        return 1
    finally:
        if nxt is not None:
            nxt.cancel()
            await asyncio.gather(nxt, return_exceptions=True)
        await events.aclose()  # type: ignore[attr-defined]


async def _run_gone(api: EdgeSessions, session_id: str, run_id: str) -> bool:
    """True when the instance says `run_id` is no longer the session's active run."""
    try:
        st = await api.state(session_id)
    except (ControlError, httpx.HTTPError):
        return False  # cannot tell: keep waiting
    return (st.get("activeRunId") or None) != run_id


async def chat(api: EdgeSessions, *, message: str | None, session_id: str | None, origin: dict[str, Any], title: str | None,
               stop_on_interrupt: bool, printer: Printer) -> int:
    """`vixi-node chat`: new node-origin session (or `--session`), send, follow. Ctrl-C detaches (or stops with --stop)."""
    run_id: str | None = None
    created = session_id is None
    try:
        after = 0
        if created:
            session_id = await api.create_session(title or (message or "")[:60] or None)
            await api.set_origin(session_id, origin)
            printer.note(f"[session {session_id}] on {origin.get('name')} (follow it from any device)")
        else:
            st = await api.state(session_id)  # type: ignore[arg-type]
            after = int(st.get("lastSeq") or 0)
            run_id = st.get("activeRunId") or None
        if message:
            try:
                run_id = await api.send(session_id, message)  # type: ignore[arg-type]
            except RunActive as e:
                printer.note(f"[busy] a run is already going in this session ({e.run_id}); following it instead. "
                             f"Send again when it ends, or stop it: {CLI} stop {session_id}")
                run_id = e.run_id
        elif not run_id:
            printer.note("[idle] nothing is running in this session")
            return 0
        return await follow_run(api, session_id, run_id, after, printer)  # type: ignore[arg-type]
    except asyncio.CancelledError:
        # Ctrl-C (asyncio.run cancels the main task). Detach, or stop when asked; returning swallows the interrupt.
        if stop_on_interrupt and run_id:
            try:
                await asyncio.wait_for(api.stop(run_id), 10)
                printer.note(f"[stopped] run {run_id}")
            except Exception as e:  # noqa: BLE001
                printer.note(f"[stop failed] {e}")
            return 130
        printer.note(f"[detached] still running; follow: {CLI} chat --session {session_id}   stop: {CLI} stop {session_id}")
        return 130


async def stop(api: EdgeSessions, target: str, printer: Printer) -> int:
    """`vixi-node stop <session id | run id>`: run ids are used as they are; a session's active run is looked up."""
    run_id = target if target.startswith("run_") else None
    if run_id is None:
        st = await api.state(target)
        run_id = st.get("activeRunId")
        if not run_id:
            printer.note(f"nothing is running in session {target}")
            return 0
    ok = await api.stop(run_id)
    printer.note(f"stopped run {run_id}" if ok else f"run {run_id} had already finished")
    return 0
