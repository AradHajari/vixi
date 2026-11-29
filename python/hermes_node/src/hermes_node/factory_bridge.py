"""Loopback HTTP bridge to the node's factory ops, for the web app and the desktop webview.

`POST /op {"op": "projects.git.status", "repo": "...", ...}` -> the op's result (projects.*, git.*, usage.*), confined to the
allowed folders. `POST /coder/run` streams the coder events (docs ADAPTER-EVENTS.md) as server-sent events; `/coder/approve`
and `/coder/cancel` answer them. Binds to 127.0.0.1 only; every call needs `Authorization: Bearer <token>`; CORS answers only
the origins in `--origin`. The token is generated at start and written to `<home>/factory-bridge.json` (0600).

    python -m hermes_node.factory_bridge --root ~/dev --origin http://localhost:3000 [--port N]
"""
from __future__ import annotations

import argparse
import asyncio
import hmac
import json
import os
import secrets
import shutil
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from hermes_node.osutil import default_home
from hermes_node.tools import ToolError
from hermes_node.tools.paths import Workspaces


class Bridge:
    def __init__(self, roots: list[str], origins: list[str], token: str, coder_env: dict[str, str] | None = None, home: Path | None = None):
        self.home = home or default_home()
        self.ws = Workspaces(roots)
        self.roots = [os.path.realpath(r) for r in roots]
        self.origins = origins
        self.token = token
        from hermes_node.coders.registry import CoderRuns
        self.coder_env = coder_env
        self.runs = CoderRuns(coder_env)
        self.loop = asyncio.new_event_loop()
        threading.Thread(target=self.loop.run_forever, daemon=True).start()

    def _detect(self) -> dict[str, Any]:
        from hermes_node import coding_sync
        from hermes_node.coders import registry
        from hermes_node.tools import coder as coder_mod

        async def go() -> dict[str, Any]:
            found = await coder_mod.detect(self.coder_env)
            more = await registry.detect_all(self.coder_env)
            found.update({k: v for k, v in more.items() if k not in found})
            return found

        found = asyncio.run_coroutine_threadsafe(go(), self.loop).result(30)
        return {"agents": coding_sync.build_report(found, "")["agents"]}

    def op(self, req: dict[str, Any]) -> Any:
        from hermes_node import projects
        op = str(req.get("op") or "")
        if op == "coder.detect":   # which coding agents this computer has, asked live (the Coding agents card must not wait for the periodic report)
            return self._detect()
        if op in ("coder.connect", "coder.open_terminal"):   # Sign in on the project page: the tool's own login, started on this computer
            from hermes_node.coders import registry as reg
            agent = str(req.get("agent") or "")
            if op == "coder.connect":
                return asyncio.run_coroutine_threadsafe(reg.connect(agent, self.coder_env), self.loop).result(30)
            key = agent.replace("-", "_")
            exe = shutil.which(reg.BINARY.get(key, ""), path=(self.coder_env or os.environ).get("PATH")) if key in reg.LOGIN_ARGV else None
            if not exe:
                raise ValueError(f"{agent} is not installed on this computer.")
            try:
                asyncio.run_coroutine_threadsafe(reg.open_terminal_login(exe, reg.LOGIN_ARGV[key], self.coder_env), self.loop).result(15)
            except OSError as e:
                raise ValueError(str(e)) from e
            return {"opened": True, "command": reg.login_command(key, exe)}
        if op == "usage.meters":   # each agent's limit windows, read on this computer (usage_meter.py); the account menu shows them fresh
            from hermes_node.local_api import _factory_op
            from hermes_node import usage_meter
            usage_meter.warm_async()   # Claude prints its limit window only through one tiny turn of its own CLI (~20-90 s): refresh in the background, answer from the cache now
            return _factory_op(op, {"probe": False})
        from hermes_node import projects_browse as PB
        if op in PB.OPS:   # folder names under a root the person allowed; picking a folder adds exactly it (projects_browse.py)
            res = PB.handle(op, req, self.home, self.roots)
            if op == "projects.adopt":
                self.roots = sorted({*self.roots, res["path"]})
                self.ws = Workspaces(self.roots)
            return res
        if op == "projects.clone" and isinstance(req.get("dest"), str):   # the destination may be a new folder inside a granted place
            dest = PB.allowed_new(self.home, req["dest"], self.roots)
            res = projects.dispatch(op, {**req, "dest": dest}, None)
            real = PB.adopt(self.home, res["path"], self.roots)
            self.roots = sorted({*self.roots, real})
            self.ws = Workspaces(self.roots)
            return res
        if op.startswith("projects."):
            return projects.dispatch(op, req, self.ws.resolve)
        if op.startswith("git."):
            from hermes_node.local_api import _factory_op
            repo = os.path.realpath(str(req.get("repo") or ""))
            if not any(repo == r or repo.startswith(r + os.sep) for r in self.roots):
                return {"error": "That folder is not one Vixi may use on this computer."}
            return _factory_op(op, req)
        raise ToolError("unknown_op", f"unknown op {op}")


def make_handler(b: Bridge):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a: Any) -> None:
            pass

        def _cors(self) -> None:
            o = self.headers.get("Origin", "")
            if o in b.origins:
                self.send_header("Access-Control-Allow-Origin", o)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Headers", "authorization, content-type")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Private-Network", "true")

        def _json(self, code: int, body: Any) -> None:
            raw = json.dumps(body).encode()
            self.send_response(code)
            self._cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _authed(self) -> bool:
            got = self.headers.get("Authorization", "")
            return hmac.compare_digest(got, f"Bearer {b.token}")

        def _body(self) -> dict[str, Any]:
            n = int(self.headers.get("Content-Length") or 0)
            if n > 8_000_000:
                raise ToolError("too_large", "request too large")
            v = json.loads(self.rfile.read(n) or b"{}")
            return v if isinstance(v, dict) else {}

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self._cors()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self) -> None:
            if self.path == "/ping":
                self._json(200, {"ok": True, "bridge": 1})
            else:
                self._json(404, {"error": {"code": "not_found", "message": "unknown path"}})

        def do_POST(self) -> None:
            if not self._authed():
                return self._json(401, {"error": {"code": "unauthorized", "message": "bad token"}})
            try:
                req = self._body()
                if self.path == "/op":
                    return self._json(200, {"result": b.op(req)})
                if self.path == "/coder/run":
                    return self._run(req)
                if self.path == "/coder/approve":
                    async def approve() -> bool:   # resolves a future that belongs to the bridge loop: must run on it
                        return b.runs.approve(str(req.get("run_id")), str(req.get("id")), str(req.get("decision")))
                    return self._json(200, {"ok": asyncio.run_coroutine_threadsafe(approve(), b.loop).result(15)})
                if self.path == "/coder/cancel":
                    return self._json(200, {"ok": asyncio.run_coroutine_threadsafe(b.runs.cancel(str(req.get("run_id"))), b.loop).result(15)})
                self._json(404, {"error": {"code": "not_found", "message": "unknown path"}})
            except ToolError as e:
                self._json(400, {"error": {"code": getattr(e, "code", "error"), "message": str(e)}})
            except (ValueError, KeyError) as e:
                self._json(400, {"error": {"code": "invalid_args", "message": str(e)[:200]}})
            except Exception as e:  # noqa: BLE001 - a bridge call never takes the server down
                self._json(500, {"error": {"code": "internal", "message": type(e).__name__}})

        def _run(self, req: dict[str, Any]) -> None:
            cwd = b.ws.resolve(str(req.get("cwd") or ""))
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True

            def send(ev: Any) -> None:
                try:
                    self.wfile.write(f"data: {json.dumps(ev)}\n\n".encode())
                    self.wfile.flush()
                except OSError:
                    pass

            async def emit(ev: dict[str, Any]) -> None:
                send(ev)

            fut = asyncio.run_coroutine_threadsafe(b.runs.run({**req, "cwd": cwd}, emit), b.loop)
            try:
                res = fut.result()
                send({"type": "bridge.done", "result": res})
            except Exception as e:  # noqa: BLE001
                send({"type": "error", "code": "other", "message": str(e)[:300], "retryable": False})

    return H


def serve(roots: list[str], origins: list[str], port: int = 0, token: str | None = None, home: Path | None = None) -> tuple[ThreadingHTTPServer, str]:
    token = token or secrets.token_urlsafe(24)
    extra = os.environ.get("VIXI_BRIDGE_CODER_PATH")
    b = Bridge(roots, origins, token, {"PATH": f"{extra}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", "HOME": str(Path.home())} if extra else None, home)
    srv = ThreadingHTTPServer(("127.0.0.1", port), make_handler(b))
    srv.daemon_threads = True
    h = home or default_home()
    h.mkdir(parents=True, exist_ok=True)
    f = h / "factory-bridge.json"
    f.write_text(json.dumps({"host": "127.0.0.1", "port": srv.server_address[1], "token": token}))
    os.chmod(f, 0o600)
    return srv, token


_RUNNING: dict[str, Any] = {}


def ensure(roots: list[str], origins: list[str], home: Path | None = None) -> dict[str, Any]:
    """Start the bridge inside this process once (the desktop app asks for it through the node's local API) and return what the
    page needs: `{url, token}`. The same token is kept while the process lives; when the allowed folders or origins change the
    server is replaced on the same port so the page's saved URL stays valid."""
    roots = sorted(os.path.realpath(r) for r in roots)
    origins = sorted(set(origins))
    cur = _RUNNING.get("srv")
    if cur is not None and _RUNNING["roots"] == roots and _RUNNING["origins"] == origins:
        return {"url": _RUNNING["url"], "token": _RUNNING["token"]}
    port = 0
    token = _RUNNING.get("token")
    if cur is not None:
        port = cur.server_address[1]
        cur.shutdown()
        cur.server_close()
    else:
        # A node restart (every app install) used to pick a new port and token, so the window's saved address answered "connection
        # refused" and project creation said "This computer is not reachable right now". Reuse the last port and token when free.
        try:
            old = json.loads(((home or default_home()) / "factory-bridge.json").read_text())
            port, token = int(old.get("port") or 0), (old.get("token") or None)
        except Exception:  # noqa: BLE001
            port = 0
    try:
        srv, token = serve(roots, origins, port, token, home)
    except OSError:   # the old port is taken by something else: any free port, same token
        srv, token = serve(roots, origins, 0, token, home)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{srv.server_address[1]}"
    _RUNNING.update(srv=srv, roots=roots, origins=origins, token=token, url=url)
    return {"url": url, "token": token}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", action="append", required=True)
    ap.add_argument("--origin", action="append", default=[])
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--token")
    a = ap.parse_args()
    srv, _ = serve(a.root, a.origin, a.port, a.token)
    print(f"factory bridge on 127.0.0.1:{srv.server_address[1]} (token in factory-bridge.json)", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
