"""Stdlib-only client for the hermes-cloud-agent Unix socket.

This module is loaded inside the Hermes gateway process (as part of the ``hermes-cloud`` plugin),
so it must not import anything outside the standard library. The agent holds the instance token
and talks to the control plane; this side never sees the token, and ``vault_get`` values never
enter the model context (only tools call it)."""
from __future__ import annotations

import http.client
import io
import json
import os
import re
import socket
import threading
import time
from typing import Any, Callable
from urllib.parse import quote, urlsplit

DEFAULT_SOCKET = os.environ.get("HERMES_CLOUD_RUN_DIR", "/run/hermes-cloud") + "/agent.sock"
TERMINAL = {"fulfilled", "declined", "expired", "cancelled", "social"}


class AgentUnavailable(RuntimeError):
    pass


class _UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, path: str, timeout: float = 30.0) -> None:
        super().__init__("localhost", timeout=timeout)
        self._path = path

    def connect(self) -> None:  # noqa: D401
        if self._path.startswith("\\\\.\\pipe\\"):
            self.sock = _PipeSock(self._path, self.timeout)
            return
        tcp, token = os.environ.get("HERMES_CLOUD_LOCAL_TCP", ""), os.environ.get("HERMES_CLOUD_LOCAL_TOKEN", "")
        if tcp and token:  # the sidecar's own CLI on Windows (localapi.py TCP mode)
            host, _, port = tcp.rpartition(":")
            sock = socket.create_connection((host, int(port)), timeout=self.timeout)
            sock.sendall(f"VIXI-PEER {token} self\r\n".encode())
            self.sock = sock
            return
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self._path)
        self.sock = sock


class _PipeSock:
    """Windows desktop runner: the node's named pipe to the sidecar (hermes_node.winlink), opened like a file. One
    request then one response per connection, so plain synchronous I/O on one handle is enough."""

    def __init__(self, path: str, timeout: float) -> None:
        deadline = time.monotonic() + min(timeout, 5.0)
        while True:
            try:
                self._f = open(path, "r+b", buffering=0)  # noqa: SIM115
                return
            except OSError as exc:  # ERROR_PIPE_BUSY: every instance taken for a moment
                if getattr(exc, "winerror", None) != 231 or time.monotonic() > deadline:
                    raise
                time.sleep(0.05)

    def sendall(self, data: bytes) -> None:
        view = memoryview(data)
        while view:
            n = self._f.write(view)
            view = view[n or 0:]

    def makefile(self, mode: str = "rb", *a: Any, **kw: Any) -> Any:
        return io.BufferedReader(_NoClose(self._f))

    def settimeout(self, _t: Any) -> None:
        pass

    def close(self) -> None:
        self._f.close()


class _NoClose(io.RawIOBase):
    """The response reader closing must not close the pipe before http.client is done with it (the conn closes it)."""

    def __init__(self, f: Any) -> None:
        super().__init__()
        self._f = f

    def readable(self) -> bool:
        return True

    def readinto(self, b: Any) -> int:
        try:
            return self._f.readinto(b) or 0
        except BrokenPipeError:
            return 0


_CONN_TLS = threading.local()


def _is_poolable(sock_path: str) -> bool:
    if sock_path.startswith("\\\\.\\pipe\\"):
        return False
    if os.environ.get("HERMES_CLOUD_LOCAL_TCP") and os.environ.get("HERMES_CLOUD_LOCAL_TOKEN"):
        return False
    return True


def _close_pooled() -> None:
    conn = getattr(_CONN_TLS, "conn", None)
    _CONN_TLS.conn = None
    _CONN_TLS.path = None
    if conn is not None:
        try:
            conn.close()
        except OSError:
            pass


def socket_path() -> str:
    return os.environ.get("HERMES_CLOUD_SOCKET", DEFAULT_SOCKET)


def call(method: str, path: str, body: Any = None, timeout: float = 30.0) -> tuple[int, Any]:
    sock_path = socket_path()
    data = json.dumps(body).encode() if body is not None else None
    poolable = _is_poolable(sock_path)
    headers: dict[str, str] = {"Content-Type": "application/json"} if data is not None else {}
    if poolable:
        headers["Connection"] = "keep-alive"

    if not poolable:
        conn = _UnixHTTPConnection(sock_path, timeout=timeout)
        try:
            conn.request(method, path, body=data, headers=headers)
            resp = conn.getresponse()
            raw = resp.read()
            try:
                payload = json.loads(raw) if raw else None
            except ValueError:
                payload = {"raw": raw.decode(errors="replace")[:500]}
            return resp.status, payload
        except (OSError, http.client.HTTPException) as exc:
            raise AgentUnavailable(f"hermes-cloud-agent unreachable: {exc}") from exc
        finally:
            conn.close()

    for attempt in range(2):
        conn = getattr(_CONN_TLS, "conn", None)
        reused = conn is not None and getattr(_CONN_TLS, "path", None) == sock_path
        if not reused:
            _close_pooled()
            conn = _UnixHTTPConnection(sock_path, timeout=timeout)
            _CONN_TLS.conn = conn
            _CONN_TLS.path = sock_path
        else:
            conn.timeout = timeout
            if conn.sock is not None:
                try:
                    conn.sock.settimeout(timeout)
                except OSError:
                    _close_pooled()
                    conn = _UnixHTTPConnection(sock_path, timeout=timeout)
                    _CONN_TLS.conn = conn
                    _CONN_TLS.path = sock_path
                    reused = False
        try:
            conn.request(method, path, body=data, headers=headers)
            resp = conn.getresponse()
            raw = resp.read()
            status = resp.status
            if resp.will_close:
                _close_pooled()
            try:
                payload = json.loads(raw) if raw else None
            except ValueError:
                payload = {"raw": raw.decode(errors="replace")[:500]}
            return status, payload
        except (OSError, http.client.HTTPException) as exc:
            _close_pooled()
            if reused and attempt == 0:
                continue
            raise AgentUnavailable(f"hermes-cloud-agent unreachable: {exc}") from exc
    raise AgentUnavailable("hermes-cloud-agent unreachable")


def normalize_fields(fields: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for f in fields or []:
        if isinstance(f, str):
            out.append({"name": f, "label": f.replace("_", " ").title(), "secret": True})
        elif isinstance(f, dict) and f.get("name"):
            out.append({"name": str(f["name"]), "label": str(f.get("label") or f["name"]),
                        "secret": bool(f.get("secret", True))})
    if not out:
        raise ValueError("fields must name at least one value to collect")
    return out


_HOST = re.compile(r"[a-z0-9.-]+\.[a-z]{2,}(:\d+)?", re.I)


def _wants_password(fields: Any) -> bool:
    for f in fields or []:
        name = f if isinstance(f, str) else (f.get("name") if isinstance(f, dict) else "")
        if str(name or "").lower() in ("password", "passwd", "pass"):
            return True
    return False


def _host_of(site: str) -> str:
    s = site.strip()
    host = urlsplit(s if "://" in s else f"https://{s}").hostname or ""
    return host.lower()


def cancel_credential_request(rid: str) -> None:
    """Best effort: the sheet closes on the user's devices and the request can't be fulfilled later."""
    try:
        call("POST", f"/credential-requests/{quote(str(rid), safe='')}/cancel", {}, timeout=5.0)
    except Exception:  # noqa: BLE001 - control expires it after 15 minutes anyway
        pass


def credential_timeout() -> float:
    """How long request_credential waits for the user (seconds); HERMES_CLOUD_CREDENTIAL_TIMEOUT, default 10 minutes."""
    try:
        return max(1.0, float(os.environ.get("HERMES_CLOUD_CREDENTIAL_TIMEOUT", "600")))
    except ValueError:
        return 600.0


def request_credential(service: str, fields: Any, reason: str, scope: str = "", *, site: str | None = None,
                       kind: str = "", should_stop: Callable[[], bool] | None = None, timeout: float | None = None,
                       poll_interval: float = 2.0) -> dict[str, Any]:
    """Create a secure credential request (B6), wait for the user, return ``{status, secret_ref}``.
    The values go from the user's device straight to the vault; they are never returned here.

    A website login (``site`` set, or a password for a service that is a host name) is a ``site_login``: control
    decides its fields and saves it into Saved site logins for that site; the agent applies it to browser_vault before
    this returns ``fulfilled``. The request is cancelled when the wait ends without an answer (timeout, the run was
    stopped, an error), so it never pops up on the user's devices after the run that asked is gone.

    ``kind="code"`` asks for a one-time sign-in code (browser_vault enter_code): control decides the single masked
    field, the code is read once with ``vault_get(secret_ref)["code"]`` and is deleted by that read."""
    if timeout is None:
        timeout = credential_timeout()
    service = str(service or "").strip()
    code = kind == "code"
    origin = "" if code else (str(site).strip() if site else (
        service if _HOST.fullmatch(service) and _wants_password(fields) else ""))
    body: dict[str, Any] = {"service": service or _host_of(origin), "reason": str(reason)}
    if code:   # control caps these (80 / 500); a long host name must not fail the request
        body.update(service=body["service"][:80], reason=body["reason"][:500], kind="code")
    elif origin:
        body.update(kind="site_login", origin=origin)
    else:
        body["fields"] = normalize_fields(fields)
    if str(scope or "").strip():
        body["scope"] = str(scope).strip()
    status, payload = call("POST", "/credential-requests", body)
    if status not in (200, 201) or not isinstance(payload, dict) or not payload.get("id"):
        return {"status": "error", "error": _err(payload, status)}
    rid = str(payload["id"])
    deadline = time.monotonic() + timeout
    answered = False
    try:
        while True:
            if should_stop is not None and should_stop():
                return {"status": "cancelled", "request_id": rid}
            status, payload = call("GET", f"/credential-requests/{quote(rid, safe='')}")
            if status == 200 and isinstance(payload, dict):
                st = str(payload.get("status") or "pending")
                if st in TERMINAL:
                    answered = True
                    out: dict[str, Any] = {"status": st, "request_id": rid}
                    if origin:
                        if st == "fulfilled":
                            out.update(site=_host_of(origin), next="browser_vault fill")
                        elif st == "social":   # "Continue with Google / Apple": nothing saved, the user signs in themselves
                            out.update(site=_host_of(origin), provider=str(payload.get("provider") or ""))
                        return out
                    ref = payload.get("secretRef") or payload.get("secret_ref")
                    if st == "fulfilled" and ref:
                        out["secret_ref"] = ref
                    return out
            elif status >= 400 and status != 404:
                return {"status": "error", "request_id": rid, "error": _err(payload, status)}
            if time.monotonic() >= deadline:
                return {"status": "timeout", "request_id": rid}
            time.sleep(poll_interval)
    finally:
        if not answered:
            cancel_credential_request(rid)


def vault_get(secret_ref: str) -> dict[str, str]:
    """Resolve a ``secret_ref`` to its values inside the instance (audited by control).
    For tool code only (fill_secret, coding engines); never return the result to the model."""
    status, payload = call("GET", f"/vault/{quote(str(secret_ref), safe='')}")
    if status != 200 or not isinstance(payload, dict) or not isinstance(payload.get("values"), dict):
        raise PermissionError(f"vault_get failed: {_err(payload, status)}")
    return {str(k): str(v) for k, v in payload["values"].items()}


def report_auth_failure(connection: str) -> None:
    """Best effort: tell control the provider rejected this connection's credential (its card then asks to reconnect)."""
    try:
        call("POST", f"/connections/{quote(str(connection), safe='')}/auth-failed", {}, timeout=5.0)
    except Exception:  # noqa: BLE001 - reporting must never break the tool call
        pass


def nodes_list() -> dict[str, Any]:
    status, payload = call("GET", "/nodes")
    if status != 200 or not isinstance(payload, dict):
        return {"ok": False, "error": _err(payload, status)}
    return {"ok": True, "nodes": payload.get("nodes", []), "inflight": payload.get("inflight", [])}


def node_action(action: str, body: dict[str, Any]) -> dict[str, Any]:
    """POST /nodes/<run|read|write|list>; blocks until the node answers (or the call times out)."""
    try:
        timeout_s = float(body.get("timeout_s") or 120)
    except (TypeError, ValueError):
        timeout_s = 120.0
    lease_wait = SCREEN_WAIT_S if action == "computer" else 0.0   # the call may queue for the screen first (hands.py §5)
    status, payload = call("POST", f"/nodes/{action}", {k: v for k, v in body.items() if v is not None},
                           timeout=min(timeout_s, 3600) + 60 + lease_wait)
    if status != 200 or not isinstance(payload, dict):
        return {"ok": False, "error": _err(payload, status)}
    return payload


SCREEN_WAIT_S = 120.0  # hands.SCREEN_WAIT_S: how long a call may queue behind another holder of the same screen


def browser_action(tool: str, body: dict[str, Any], timeout: float = 90.0 + SCREEN_WAIT_S) -> dict[str, Any]:
    """POST /browser/<tool> (docs/BROWSER.md); blocks until the user's browser answers (≤ ~50 s)."""
    status, payload = call("POST", f"/browser/{quote(tool, safe='')}",
                           {k: v for k, v in body.items() if v is not None}, timeout=timeout)
    if isinstance(payload, dict) and (status == 200 or isinstance(payload.get("error"), dict)):
        if status != 200:
            payload = {"ok": False, **payload}
        return payload
    return {"ok": False, "error": {"code": "agent_error", "message": _err(payload, status)}}


def browsers_list(timeout: float = 4.0) -> list[dict[str, Any]] | None:
    """The user's browser nodes (from GET /nodes, those with a `browser` field), or None."""
    status, payload = call("GET", "/nodes", timeout=timeout)
    if status != 200 or not isinstance(payload, dict) or not isinstance(payload.get("nodes"), list):
        return None
    return [n for n in payload["nodes"] if isinstance(n, dict) and n.get("browser")]


def connections_list(timeout: float = 4.0, fresh: bool = False) -> list[dict[str, Any]] | None:
    """The user's connections (id, name, kind, state, account, unlocks, connectUrl; never credentials), or None.
    The agent caches the list for up to 30 s; ``fresh`` re-reads it from control (the Connect card's continuation)."""
    status, payload = call("GET", "/connections?fresh=1" if fresh else "/connections", timeout=timeout)
    if status != 200 or not isinstance(payload, dict) or not isinstance(payload.get("connections"), list):
        return None
    return [c for c in payload["connections"] if isinstance(c, dict)]


def shopify_status(timeout: float = 4.0) -> dict[str, Any] | None:
    """Connected Shopify stores and coding agents (``GET /shopify/status``), or None."""
    status, payload = call("GET", "/shopify/status", timeout=timeout)
    if status != 200 or not isinstance(payload, dict):
        return None
    return payload


def agent_json(method: str, path: str, body: Any = None, timeout: float = 60.0) -> dict[str, Any]:
    """Call an agent socket endpoint; errors come back as ``{"ok": False, "error": {...}}``."""
    status, payload = call(method, path, body, timeout=timeout)
    if status != 200 or not isinstance(payload, dict):
        return {"ok": False, "error": {"code": "agent_error", "message": _err(payload, status)}}
    return payload


def hold_awake(minutes: float, reason: str = "") -> dict[str, Any]:
    status, payload = call("POST", "/pin", {"minutes": float(minutes), "reason": str(reason)})
    if status != 200:
        return {"ok": False, "error": _err(payload, status)}
    return payload if isinstance(payload, dict) else {"ok": True}


def browser_handoff(message: str, tab: str | None = None, site: str | None = None,
                    provider: str | None = None) -> dict[str, Any]:
    """Leave a cloud-browser tab open for the user (docs/BROWSER-VIEW.md). ``site`` / ``provider`` mark it a sign-in whose
    cookies are kept when the user taps Done (QA-160)."""
    body: dict[str, Any] = {"message": str(message)}
    if tab:
        body["tab"] = str(tab)
    if site:
        body["site"] = str(site)
    if provider:
        body["provider"] = str(provider)
    status, payload = call("POST", "/browser/handoff", body, timeout=20)
    if status != 200:
        return {"ok": False, "error": _err(payload, status)}
    return payload if isinstance(payload, dict) else {"ok": True}


def browser_restore_session(site: str, port: int | None = None, timeout: float = 8.0) -> int:
    """Put the kept sign-in for ``site`` back into the chat's cloud browser; how many cookies were restored (0 = none)."""
    body: dict[str, Any] = {"site": site}
    if port:
        body["port"] = int(port)
    try:
        status, payload = call("POST", "/browser/session/restore", body, timeout=timeout)
    except AgentUnavailable:
        return 0
    return int(payload.get("restored") or 0) if status == 200 and isinstance(payload, dict) else 0


def browser_page_state(port: int | None = None, timeout: float = 2.5) -> dict[str, Any] | None:
    """Is the chat's cloud-browser tab a sign-in page? ``{login, password, otp, captcha, origin, host, handoff}``,
    ``{}`` when the agent can't tell, None when the agent is unreachable. ``port``: the chat's Chromium debugging port
    (without it the agent answers only while a single browser runs)."""
    try:
        status, payload = call("GET", "/browser/page-state" + (f"?port={int(port)}" if port else ""), timeout=timeout)
    except AgentUnavailable:
        return None
    return payload if status == 200 and isinstance(payload, dict) else None


def browser_controls(port: int | None, sel: list[str], pts: list[list[float]], timeout: float = 4.0) -> dict[str, Any] | None:
    """What the chat's current cloud-browser tab would do when acted on, for the Auto-mode floor (browser_risk.py):
    ``{url, controls, sel, pts, active}``, ``{}`` when the agent can't tell, None when the agent is unreachable."""
    body: dict[str, Any] = {"sel": sel, "pts": pts}
    if port:
        body["port"] = int(port)
    try:
        status, payload = call("POST", "/browser/controls", body, timeout=timeout)
    except AgentUnavailable:
        return None
    return payload if status == 200 and isinstance(payload, dict) else None


def browser_linger_state(port: int | None = None, timeout: float = 5.0) -> dict[str, Any] | None:
    """``{tabs, handoff, userInputAt}`` of one chat's cloud browser (``port``: its Chromium debugging port; every
    browser when None), for browser_linger.py. None when the agent is unreachable."""
    try:
        status, payload = call("GET", "/browser/linger-state" + (f"?port={int(port)}" if port else ""), timeout=timeout)
    except AgentUnavailable:
        return None
    return payload if status == 200 and isinstance(payload, dict) else None


def browser_scrub(text: str) -> str | None:
    """``text`` with the values the user typed into the live pane masked (None if the agent can't say)."""
    status, payload = call("POST", "/browser/scrub", {"text": text}, timeout=5)
    if status == 200 and isinstance(payload, dict) and isinstance(payload.get("text"), str):
        return payload["text"]
    return None


def connector_request(service: str, reason: str, url: str | None = None) -> dict[str, Any]:
    """File a connector request (the user wants a service Vixi has no connector for): ``{ok, created, request}``."""
    body: dict[str, Any] = {"service": str(service), "reason": str(reason)}
    if url:
        body["url"] = str(url)
    status, payload = call("POST", "/connector-requests", body)
    if status not in (200, 201) or not isinstance(payload, dict) or not payload.get("id"):
        return {"ok": False, "error": {"code": "request_failed", "message": _err(payload, status)}}
    # notify: "email" when control emails the user once the connector ships; anything else promises nothing.
    return {"ok": True, "created": status == 201, "request": payload, "notify": payload.get("notify")}


def _err(payload: Any, status: int) -> str:
    if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
        return f"{status} {payload['error'].get('code', '')}: {payload['error'].get('message', '')}".strip()
    return f"HTTP {status}"
