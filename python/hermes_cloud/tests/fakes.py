"""In-process fakes: edge (websockets server), Hermes API server and control plane (raw asyncio HTTP)."""
from __future__ import annotations

import asyncio
import base64
import json
from urllib.parse import unquote
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from websockets.asyncio.server import serve as ws_serve


# --------------------------------------------------------------------------- tiny HTTP server
@dataclass
class Req:
    method: str
    path: str
    headers: dict[str, str]
    body: bytes

    def json(self) -> Any:
        return json.loads(self.body) if self.body else None


Route = Callable[[Req, asyncio.StreamWriter], Awaitable[None]]


class HTTPServer:
    """Routes ``(method, path-prefix)`` to async handlers that write raw HTTP/1.1 responses."""

    def __init__(self) -> None:
        self.routes: list[tuple[str, str, Route]] = []
        self.requests: list[Req] = []
        self.server: asyncio.AbstractServer | None = None
        self.port = 0
        self.disconnects: list[str] = []

    def route(self, method: str, prefix: str, fn: Route) -> None:
        self.routes.append((method, prefix, fn))

    async def start(self) -> "HTTPServer":
        self.server = await asyncio.start_server(self._serve, "127.0.0.1", self.port)
        self.port = self.server.sockets[0].getsockname()[1]
        return self

    @property
    def base(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    async def stop(self) -> None:
        if self.server:
            self.server.close()
            await self.server.wait_closed()

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            head = await reader.readuntil(b"\r\n\r\n")
            lines = head.decode().split("\r\n")
            method, path, _ = lines[0].split(" ", 2)
            headers = {}
            for line in lines[1:]:
                if ":" in line:
                    k, v = line.split(":", 1)
                    headers[k.strip().lower()] = v.strip()
            n = int(headers.get("content-length", "0") or 0)
            body = await reader.readexactly(n) if n else b""
            req = Req(method, path, headers, body)
            self.requests.append(req)
            for m, prefix, fn in self.routes:
                if m == method and path.split("?", 1)[0].startswith(prefix):
                    await fn(req, writer)
                    break
            else:
                await send_json(writer, 404, {"error": {"code": "not_found", "message": path}})
        except (asyncio.IncompleteReadError, ConnectionError):
            pass
        finally:
            try:
                writer.close()
            except Exception:  # noqa: BLE001
                pass


async def send_json(writer: asyncio.StreamWriter, status: int, payload: Any, extra: dict[str, str] | None = None) -> None:
    data = json.dumps(payload).encode()
    hdrs = {"Content-Type": "application/json", "Content-Length": str(len(data)), "Connection": "close", **(extra or {})}
    writer.write(f"HTTP/1.1 {status} X\r\n".encode() + "".join(f"{k}: {v}\r\n" for k, v in hdrs.items()).encode() + b"\r\n" + data)
    await writer.drain()


async def send_stream_head(writer: asyncio.StreamWriter, status: int = 200, ctype: str = "text/event-stream") -> None:
    writer.write(f"HTTP/1.1 {status} OK\r\nContent-Type: {ctype}\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n".encode())
    await writer.drain()


# --------------------------------------------------------------------------- fake Hermes API server
API_KEY = "local-api-key-0123456789abcdef"


def make_fake_api(port: int = 0) -> HTTPServer:
    srv = HTTPServer()
    srv.port = port

    async def health(req: Req, w):
        await send_json(w, 200, {"status": "ok", "platform": "hermes-agent", "version": "fake"})

    async def detailed(req: Req, w):
        if req.headers.get("authorization") != f"Bearer {API_KEY}":
            await send_json(w, 401, {"error": "unauthorized"})
            return
        await send_json(w, 200, {
            "status": "ok", "active_agents": srv.state.get("agents", 0),
            "api_server": {"active_runs": srv.state.get("runs", 0)},
            "readiness": {"checks": {"background_queues": {"active_api_runs": srv.state.get("runs", 0),
                                                           "active_delegations": srv.state.get("delegations", 0)}}},
        })

    async def echo(req: Req, w):
        await send_json(w, 200, {"method": req.method, "path": req.path, "auth": req.headers.get("authorization"),
                                 "cookie": req.headers.get("cookie"), "x-custom": req.headers.get("x-custom"), "x-vixi-via": req.headers.get("x-vixi-via"),
                                 "body": req.body.decode()})

    async def chat_stream(req: Req, w):
        await send_stream_head(w)
        if srv.state.get("script"):  # explicit SSE byte chunks (education stream-guard tests)
            for chunk in srv.state["script"]:
                w.write(chunk)
                await w.drain()
                await asyncio.sleep(srv.state.get("gap", 0.01))
            return
        for i in range(srv.state.get("events", 3)):
            w.write(f"event: assistant.delta\ndata: {{\"i\": {i}}}\n\n".encode())
            await w.drain()
            await asyncio.sleep(srv.state.get("gap", 0.15))
        w.write(b"event: run.completed\ndata: {}\n\n")
        await w.drain()

    async def slow_watch(req: Req, w):
        await send_stream_head(w)
        for i in range(400):
            if w.is_closing() or w.transport.is_closing():
                break
            w.write(f"data: tick {i}\n\n".encode())
            try:
                await w.drain()
            except (ConnectionError, OSError):
                break
            await asyncio.sleep(0.05)
        else:
            return
        srv.disconnects.append(req.path)

    srv.state = {}  # type: ignore[attr-defined]
    srv.route("GET", "/health/detailed", detailed)
    srv.route("GET", "/health", health)
    srv.route("POST", "/api/sessions/s1/chat/stream", chat_stream)
    srv.route("GET", "/v1/runs/slow/events", slow_watch)
    srv.route("GET", "/echo", echo)
    srv.route("POST", "/echo", echo)
    srv.route("GET", "/api/sessions", echo)
    return srv


# --------------------------------------------------------------------------- fake control plane
TOKEN = "instance-token-abc"


def make_fake_control() -> HTTPServer:
    srv = HTTPServer()
    srv.activity = []  # type: ignore[attr-defined]
    srv.creds = {}  # type: ignore[attr-defined]
    srv.token = TOKEN  # type: ignore[attr-defined]  # the instance token control accepts (rotated on a hibernate wake)

    def authed(req: Req) -> bool:
        return req.headers.get("authorization") == f"Instance {srv.token}"

    async def activity(req: Req, w):
        if not authed(req):
            await send_json(w, 401, {"error": {"code": "unauthorized", "message": "bad token"}})
            return
        srv.activity.append(req.json())
        await send_json(w, 200, {"ok": True})

    async def cred_create(req: Req, w):
        if not authed(req):
            await send_json(w, 401, {"error": {"code": "unauthorized", "message": "bad token"}})
            return
        body = req.json()
        # Validates like control (services/control/src/services/credentials.ts + routes/internal.ts).
        scope = body.get("scope")
        if scope is not None and not str(scope).strip():
            await send_json(w, 400, {"error": {"code": "invalid", "message": "scope: String must contain at least 1 character(s)"}})
            return
        if str(scope or "").startswith("connection:"):
            await send_json(w, 400, {"error": {"code": "invalid", "message": "scope can't name a connection"}})
            return
        kind = body.get("kind", "secret")
        if kind == "site_login" and not body.get("origin"):
            await send_json(w, 400, {"error": {"code": "invalid", "message": "origin required for a site login"}})
            return
        if kind != "site_login" and not body.get("fields"):
            await send_json(w, 400, {"error": {"code": "invalid", "message": "fields required"}})
            return
        rid = f"cr_{len(srv.creds) + 1}"
        srv.creds[rid] = {"req": body, "polls": 0, "kind": kind, "origin": body.get("origin"), "status": "pending"}
        await send_json(w, 201, {"id": rid})

    async def cred_get(req: Req, w):
        rid = req.path.rsplit("/", 1)[1]
        c = srv.creds.get(rid)
        if not c or not authed(req):
            await send_json(w, 404, {"error": {"code": "not_found", "message": rid}})
            return
        c["polls"] += 1
        if c["status"] != "pending":
            await send_json(w, 200, {"status": c["status"], "kind": c["kind"]})
        elif c["polls"] < 2 or c["req"]["service"] == "never.answers":
            await send_json(w, 200, {"status": "pending", "kind": c["kind"]})
        elif c["req"]["service"] == "decline.me":
            await send_json(w, 200, {"status": "declined", "kind": c["kind"]})
        elif c["req"]["service"] == "social.me":   # QA-160: "Continue with Google"
            await send_json(w, 200, {"status": "social", "kind": c["kind"], "provider": "google"})
        else:
            c["status"] = "fulfilled"
            await send_json(w, 200, {"status": "fulfilled", "kind": c["kind"], "secretRef": f"vref_{rid}"})

    async def cred_cancel(req: Req, w):
        rid = req.path.split("/")[-2]
        c = srv.creds.get(rid)
        if not c or not authed(req):
            await send_json(w, 404, {"error": {"code": "not_found", "message": rid}})
            return
        srv.cancels.append(rid)
        if c["status"] == "pending":
            c["status"] = "cancelled"
        await send_json(w, 200, {"status": c["status"]})

    srv.vault_values = {  # type: ignore[attr-defined]
        "connection:github": {"access_token": "gho_x"},
        "connection:duffel": {"api_key": DUFFEL_TOKEN},
    }

    async def vault(req: Req, w):
        ref = unquote(req.path.rsplit("/", 1)[1])
        if authed(req) and ref in srv.vault_values:
            await send_json(w, 200, {"values": srv.vault_values[ref], "service": ref.split(":", 1)[1] if ":" in ref else (
                srv.creds.get(ref.removeprefix("vref_"), {}).get("req") or {}).get("service", "")})
            return
        if authed(req) and ref.startswith("connection:"):
            await send_json(w, 404, {"error": {"code": "not_found", "message": "not connected"}})
            return
        if not authed(req) or not ref.startswith("vref_"):
            await send_json(w, 403, {"error": {"code": "forbidden", "message": "no"}})
            return
        await send_json(w, 200, {"values": {"password": "hunter2"}})

    srv.connections = [  # type: ignore[attr-defined]
        {"id": "spotify", "name": "Spotify", "kind": "oauth", "state": "connected", "account": "alex@example.com",
         "unlocks": ["Play, pause and skip on any device"], "configured": True, "credentialRev": "r1"},
        {"id": "google", "name": "Google", "kind": "oauth", "state": "not_connected", "account": None,
         "unlocks": ["Gmail"], "configured": True},
    ]
    srv.connection_list_calls = 0  # type: ignore[attr-defined]

    async def connection_list(req: Req, w):
        if not authed(req):
            await send_json(w, 401, {"error": {"code": "unauthorized", "message": "bad token"}})
            return
        if req.path.split("?", 1)[0] != "/internal/instance/connections":
            await send_json(w, 404, {"error": {"code": "not_found", "message": req.path}})
            return
        srv.connection_list_calls += 1
        await send_json(w, 200, srv.connections)

    install_fake_payments(srv, authed)
    srv.route("GET", "/internal/instance/connections", connection_list)
    srv.route("POST", "/internal/instance/activity", activity)
    srv.route("POST", "/internal/instance/credential-requests/", cred_cancel)   # before the create prefix
    srv.route("POST", "/internal/instance/credential-requests", cred_create)
    srv.route("GET", "/internal/instance/credential-requests/", cred_get)
    srv.cancels = []  # type: ignore[attr-defined]
    srv.route("GET", "/internal/instance/vault/", vault)
    return srv


# --------------------------------------------------------------------------- fake payments (docs/PAYMENTS.md v3 routes)
# Things that must never reach the model; the fake puts them in every payment it returns.
LEAK_SECRET = "pi_3Q_fake_secret_DO_NOT_LEAK"
LEAK_CARD = "4242424242424242"
LEAK_PROCESSOR_ID = "pi_3QprocessorIdXYZ"
# The Shared Payment Token control hands the instance for an approved network_token payment (plugin-only).
SPT = "spt_1QfakeSharedToken0123456789"
DUFFEL_TOKEN = "duffel_test_secret_tok"

_ROUTE_ORDER = (("networkToken", "network_token"), ("merchantApi", "merchant_api"),
                ("merchantAccount", "merchant_account"))


def _route_options(routes: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for key, kind in _ROUTE_ORDER:
        params = routes.get(key)
        if params is None:
            continue
        label = {"network_token": "Card network token", "merchant_api": "Your Duffel balance"}.get(
            kind, f"Your {params.get('account')} account")
        out.append({"kind": kind, "available": True, "reason": None, "label": label, "detail": None, "params": params})
    return out


def install_fake_payments(srv: HTTPServer, authed: Callable[[Req], bool]) -> None:
    """Scripted ``/internal/instance/payments*``. The purpose picks the script the user "follows" (one step per GET):
    "decline" → declined, "expire" → expired, "fail" → failed, "3ds" → requires_action first, else approved.
    The user approves ``srv.route_choice`` (default: the first offered route in the default order). After
    ``complete``: network_token waits for "Stripe" (next GET → succeeded when ``srv.stripe_confirms``); merchant_api
    → succeeded (verified "duffel"); merchant_account → succeeded (verified "hermes"); > approved → 403 over_mandate."""
    import uuid

    srv.payments = {}  # type: ignore[attr-defined]
    srv.payment_bodies = []  # type: ignore[attr-defined]
    srv.complete_bodies = []  # type: ignore[attr-defined]
    srv.route_choice = None  # type: ignore[attr-defined]
    # When set, the merchant_api params the user "approved" differ from the proposal (tests the plugin's own check).
    srv.approved_duffel_params = None  # type: ignore[attr-defined]
    srv.stripe_confirms = True  # type: ignore[attr-defined]
    srv.complete_status = None  # type: ignore[attr-defined]  # e.g. (502, "verification_unavailable")

    def public(p: dict[str, Any]) -> dict[str, Any]:
        out = {k: v for k, v in p.items() if not k.startswith("_")}
        # Fields an over-sharing control could send; the plugin must drop all of them.
        out["nextAction"] = {"type": "use_stripe_sdk", "clientSecret": LEAK_SECRET}
        out["paymentMethodId"] = "pm_fake_123"
        out["processorPaymentIntentId"] = LEAK_PROCESSOR_ID
        out["debug"] = {"card": LEAK_CARD, "cvc": "123"}
        out["metadata"] = f"card {LEAK_CARD}"
        if p["status"] == "authorized" and p["route"] == "network_token":
            out["credential"] = {"type": "shared_payment_token", "id": SPT}
        return out

    async def create(req: Req, w):
        if not authed(req):
            await send_json(w, 401, {"error": {"code": "unauthorized", "message": "bad token"}})
            return
        b = req.json()
        srv.payment_bodies.append(b)
        if b["purpose"] == "over cap":
            await send_json(w, 403, {"error": {"code": "cap_exceeded", "message": "Over your daily payment limit."}})
            return
        if not b.get("routes"):
            await send_json(w, 400, {"error": {"code": "invalid", "message": "routes required"}})
            return
        pid = str(uuid.uuid4())
        purpose = b["purpose"].lower()
        if "decline" in purpose:
            script = ["proposed", "declined"]
        elif "expire" in purpose:
            script = ["proposed", "proposed", "expired"]
        elif "fail" in purpose:
            script = ["proposed", "processing", "failed"]
        elif "never" in purpose:
            script = ["proposed"]
        elif "3ds" in purpose:
            script = ["proposed", "requires_action", "processing", "authorized"]
        else:
            script = ["proposed", "processing", "authorized"]
        p = {"id": pid, "sessionId": b.get("sessionId"), "toolCallId": b.get("toolCallId"), "merchant": b["merchant"],
             "purpose": b["purpose"], "amountMinor": b["amountMinor"], "currency": b["currency"], "items": b["items"],
             "routes": _route_options(b["routes"]), "route": None, "reference": None, "verifiedBy": None,
             "refundable": False,
             "expiresAt": "2026-10-16T12:15:00.000Z", "status": "proposed", "newMerchant": True,
             "cap": {"currency": "CAD", "amountMinor": b["amountMinor"], "fxRate": None},
             "amountCapturedMinor": 0, "amountRefundedMinor": 0, "method": None, "receiptUrl": None,
             "failureReason": None, "approvedAt": None, "approvedVia": None,
             "createdAt": "2026-10-16T12:00:00.000Z", "updatedAt": "2026-10-16T12:00:00.000Z",
             "_script": script, "_step": 0, "_reported": None}
        srv.payments[pid] = p
        # An Auto chat (``auto: true`` from an older plugin) is NOT approved by control (owner rule 2026-11-22): it stays
        # proposed for the user's device, and control only says why.
        auto = None
        if b.get("auto") is True:
            auto = {"approved": False, "reason": "Every payment needs the user's approval on their own device (Face ID, fingerprint "
                    "or passkey), also in Auto mode, so the user approves this payment in the Vixi app."}
        await send_json(w, 201, {**public(p), "auto": auto} if auto else public(p))

    def find(req: Req) -> tuple[dict[str, Any] | None, str]:
        parts = req.path.split("?", 1)[0].split("/")  # ['', 'internal', 'instance', 'payments', id, action?]
        return srv.payments.get(parts[4] if len(parts) > 4 else ""), (parts[5] if len(parts) > 5 else "")

    async def get(req: Req, w):
        p, _ = find(req)
        if not p or not authed(req):
            await send_json(w, 404, {"error": {"code": "not_found", "message": "no such payment"}})
            return
        if p["status"] in ("proposed", "requires_action", "processing") and p["_step"] < len(p["_script"]) - 1:
            p["_step"] += 1
            p["status"] = p["_script"][p["_step"]]
            if p["status"] in ("processing", "authorized", "failed") and p["route"] is None:
                kinds = [r["kind"] for r in p["routes"]]
                p["route"] = srv.route_choice if srv.route_choice in kinds else kinds[0]
                if srv.approved_duffel_params:
                    for r in p["routes"]:
                        if r["kind"] == "merchant_api":
                            r["params"] = {**r["params"], **srv.approved_duffel_params}
                if p["route"] == "network_token":
                    p["method"] = {"brand": "visa", "last4": "4242", "wallet": None}
                p["approvedVia"] = "passkey"
            if p["status"] == "failed":
                p["failureReason"] = "Your card was declined."
            if p["status"] == "declined":
                p["failureReason"] = None
        elif p["status"] == "authorized" and p["_reported"] and p["route"] == "network_token" and srv.stripe_confirms:
            r = p["_reported"]  # "Stripe" saw the token used by the seller
            p.update(status="succeeded", verifiedBy="stripe", reference=r["reference"],
                     amountCapturedMinor=r["amountMinor"], receiptUrl=r.get("receiptUrl"))
        await send_json(w, 200, public(p))

    async def act(req: Req, w):
        p, action = find(req)
        if not p or not authed(req):
            await send_json(w, 404, {"error": {"code": "not_found", "message": "no such payment"}})
            return
        b = req.json() or {}
        if action == "complete":
            srv.complete_bodies.append(b)
            if srv.complete_status:
                code, err = srv.complete_status
                await send_json(w, code, {"error": {"code": err, "message": err}})
                return
            if set(b) - {"reference", "amountMinor", "receiptUrl"}:
                await send_json(w, 400, {"error": {"code": "invalid", "message": "unknown keys"}})
                return
            if "reference" not in b and p["route"] != "merchant_account":
                await send_json(w, 400, {"error": {"code": "invalid", "message": "needs the order reference"}})
                return
            if p["status"] == "succeeded" and p.get("reference") == b.get("reference"):
                await send_json(w, 200, public(p))
                return
            if p["status"] != "authorized":
                await send_json(w, 409, {"error": {"code": "invalid_state", "message": p["status"]}})
                return
            if b["amountMinor"] > p["amountMinor"]:
                await send_json(w, 403, {"error": {"code": "over_mandate", "message": "above the approved amount"}})
                return
            p["_reported"] = b
            if p["route"] in ("merchant_api", "merchant_account"):
                p.update(status="succeeded", reference=b.get("reference"), amountCapturedMinor=b["amountMinor"],
                         receiptUrl=b.get("receiptUrl"),
                         verifiedBy="duffel" if p["route"] == "merchant_api" else "hermes")
        elif action == "cancel":
            if p["status"] not in ("proposed", "requires_action", "authorized"):
                await send_json(w, 409, {"error": {"code": "invalid_state", "message": p["status"]}})
                return
            p["status"] = "canceled"
        else:
            await send_json(w, 404, {"error": {"code": "not_found", "message": action}})
            return
        await send_json(w, 200, public(p))

    srv.route("POST", "/internal/instance/payments/", act)
    srv.route("POST", "/internal/instance/payments", create)
    srv.route("GET", "/internal/instance/payments/", get)


# --------------------------------------------------------------------------- fake edge
@dataclass
class EdgeConn:
    ws: Any
    inbox: asyncio.Queue = field(default_factory=asyncio.Queue)


class FakeEdge:
    def __init__(self, token: str = TOKEN) -> None:
        self.token = token
        self.conns: asyncio.Queue[EdgeConn] = asyncio.Queue()
        self.rejected = 0
        self.server = None
        self.port = 0
        self.auth_headers: list[str | None] = []
        self.closes: list[tuple[int | None, str | None]] = []  # (code, reason) of each accepted tunnel that ended

    async def start(self) -> "FakeEdge":
        async def handler(ws):
            auth = ws.request.headers.get("Authorization")
            self.auth_headers.append(auth)
            if ws.request.path != "/v1/tunnel" or auth != f"Instance {self.token}":
                self.rejected += 1
                await ws.close(code=4401, reason="unauthorized")
                return
            conn = EdgeConn(ws)
            await self.conns.put(conn)
            try:
                async for raw in ws:
                    await conn.inbox.put(json.loads(raw))
            except Exception:  # noqa: BLE001
                pass
            self.closes.append((ws.close_code, ws.close_reason))

        self.server = await ws_serve(handler, "127.0.0.1", 0)
        self.port = self.server.sockets[0].getsockname()[1] if hasattr(self.server, "sockets") else list(self.server.sockets)[0].getsockname()[1]
        return self

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    async def stop(self) -> None:
        if self.server:
            self.server.close()
            await self.server.wait_closed()

    async def next_conn(self, timeout: float = 5) -> EdgeConn:
        return await asyncio.wait_for(self.conns.get(), timeout)


async def next_frame(conn: EdgeConn, rid: str | None = None, types: tuple[str, ...] | None = None, timeout: float = 5) -> dict:
    """Next frame (optionally for a given id / of given types), skipping pings."""
    while True:
        f = await asyncio.wait_for(conn.inbox.get(), timeout)
        if f.get("t") == "ping":
            continue
        if rid is not None and f.get("id") != rid:
            continue
        if types is not None and f.get("t") not in types:
            continue
        return f


async def collect_response(conn: EdgeConn, rid: str, timeout: float = 5) -> tuple[dict, bytes, list[float]]:
    """(res frame, body bytes, arrival times of data frames) until end/err."""
    loop = asyncio.get_running_loop()
    res = await next_frame(conn, rid, timeout=timeout)
    if res["t"] == "err":
        return res, b"", []
    body = b""
    times: list[float] = []
    while True:
        f = await next_frame(conn, rid, timeout=timeout)
        if f["t"] == "data":
            body += base64.b64decode(f["b64"])
            times.append(loop.time())
        elif f["t"] in ("end", "err"):
            return res, body, times
