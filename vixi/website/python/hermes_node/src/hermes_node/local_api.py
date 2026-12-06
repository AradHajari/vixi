"""Local control socket for the Vixi AI app (`<home>/node.sock`, mode 0600, JSON lines, same user only).

Windows (asyncio has no Unix sockets there): loopback TCP on a random port, published in `<home>/node.endpoint`
(`{"host":"127.0.0.1","port":N}`, the form apps/desktop/src-tauri/src/nodeapi.rs reads). Any local user can connect to
loopback, so the control token (in the ACL-restricted node home) is what keeps it same-user.

Requests  {"id":1,"op":"status"|"apps.set"|"approval.set"|"folders.set"|"browsers.set"|"stop"|"resume"|"activity"|"approvals.list"|"approvals.resolve"|"apps.installed"|"ping", ...}
Replies   {"id":1,"ok":true,"result":...} | {"id":1,"ok":false,"error":"..."}

Nothing here is reachable from the network. It is how the app shows permissions, edits the allowed apps, and answers the
approval sheet (Touch ID happens in the app before it sends `approvals.resolve`).

Authentication: every op except `ping` must carry `"token": <contents of <home>/control.token>`. The token is random,
regenerated each time the node starts, written 0600, and never put in an environment or argv. Terminal-tool children run
in an OS sandbox that cannot read the node home or connect to this socket (`tools/terminal.py`), so they can neither read
the token nor reach the socket. `approvals.resolve` also needs the per-request `nonce` that only `approvals.list` hands
out, so an answer can only come from a client that listed (and so showed) that request. See docs/handoffs/terminal-isolation.md.
"""

from __future__ import annotations

import asyncio
import contextlib
import hmac
import itertools
import json
import logging
import os
import re
import secrets
import sys
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Protocol

from hermes_node.approval import call_fields
from hermes_node.approver import Approver
from hermes_node.config import SUPPORTED_BROWSERS
from hermes_node.osutil import is_windows
from hermes_node.phone_keys import SKEW_S as PHONE_SKEW_S, PhoneKeys, verify_phone
from hermes_node.store import write_private
from hermes_node.tools import ToolError
from hermes_node.tools.computer import APPROVAL_ALWAYS, APPROVAL_DETAIL, Computer

log = logging.getLogger("hermes_node.local_api")


TOKEN_FILE = "control.token"
OPEN_OPS = {"ping"}


def new_control_token(home: Path) -> str:
    """Create a fresh per-start control token (0600, atomic) and return it."""
    tok = secrets.token_urlsafe(32)
    write_private(home / TOKEN_FILE, tok + "\n")
    return tok


DETAIL_TYPES: dict[str, type] = {"app": str, "bundle_id": str, "role": str, "label": str, "text_length": int, "text_preview": str,
                                 "grant": str}   # "session": Allow covers this app for the session (the sheet offers "Always allow")


def _detail_fields(d: dict[str, Any] | None) -> dict[str, Any]:
    """The structured approval fields the Mac sheet shows (app, bundle_id, role, label, text_length, text_preview)."""
    out: dict[str, Any] = {}
    for k, t in DETAIL_TYPES.items():
        v = (d or {}).get(k)
        if isinstance(v, t) and not isinstance(v, bool):
            out[k] = v[:300] if isinstance(v, str) else v
    return out


class RemoteChannel(Protocol):
    """How a pending computer approval also reaches the user's phone (the runtime implements it over HNP)."""

    def available(self) -> bool: ...
    async def announce(self, entry: dict[str, Any]) -> int: ...   # -> number of the user's devices that got it
    async def cancel(self, request_id: str, outcome: str) -> None: ...


class LocalApprovals:
    """Pending approvals the app shows. `ask` is the node's ApprovalFn for computer actions.

    With a `remote` channel the same request is also announced to the user's phone (`approval.request`); the first
    answer wins: the Mac sheet (`resolve`) or the phone (`resolve_remote`). The loser is dismissed, never double-applied.
    Fail closed everywhere: no sheet and no phone, timeout, announce error, emergency stop all mean deny.
    """

    def __init__(self, wait_for_ui_s: float = 5.0):
        self._ids = itertools.count(1)
        self.pending: dict[int, dict[str, Any]] = {}
        self._futs: dict[int, asyncio.Future[bool]] = {}
        self._winner: dict[int, str] = {}
        self.last_poll = 0.0
        self.wait_for_ui_s = wait_for_ui_s
        self.remote: RemoteChannel | None = None
        # Phone answers: Allow must be signed by the phone's biometric payment key (phone_keys.py). Fail closed without them.
        self.phone_keys: PhoneKeys | None = None
        self.device_id: Callable[[], str | None] = lambda: None
        self.clock: Callable[[], float] = time.time
        self._phone_seen: set[str] = set()

    def ui_connected(self) -> bool:
        return time.monotonic() - self.last_poll < 15.0

    def remote_available(self) -> bool:
        return self.remote is not None and self.remote.available()

    async def ask(self, summary: str, kind: str, timeout_s: int) -> bool:
        remote = self.remote if self.remote_available() else None
        if not self.ui_connected() and remote is None:
            await asyncio.sleep(0)  # no app to ask: fail closed rather than hang
            return False
        n = next(self._ids)
        fut: asyncio.Future[bool] = asyncio.get_running_loop().create_future()
        now = time.time()
        entry = {"id": n, "request_id": uuid.uuid4().hex, "nonce": secrets.token_hex(16), "summary": summary, "kind": kind, "ts": now,
                 "timeout_s": timeout_s, "expires_at": now + timeout_s, "phone_nonce": secrets.token_urlsafe(16),   # `nonce` is local-only: never announced to the phone
                 **_detail_fields(APPROVAL_DETAIL.get()),
                 **call_fields()}   # session_id / agent_id / call_id of the tool call that asks, when the instance sent them
        self.pending[n], self._futs[n] = entry, fut
        announce = asyncio.ensure_future(self._announce(remote, entry, fut)) if remote else None
        try:
            ok = await asyncio.wait_for(fut, timeout_s)
            if ok:
                APPROVAL_ALWAYS.set(bool(entry.get("always")))   # read by Computer.invoke in this same task
            return ok
        except asyncio.TimeoutError:
            self._winner.setdefault(n, "timeout")
            return False
        finally:
            winner = self._winner.pop(n, "local")
            self.pending.pop(n, None)
            self._futs.pop(n, None)
            if announce is not None:
                if winner != "remote":
                    # Dismiss it on the phone (sent after the announce settled so the order is right).
                    asyncio.ensure_future(self._dismiss(remote, announce, entry["request_id"], winner))
                else:
                    announce.cancel()

    async def _announce(self, remote: RemoteChannel | None, entry: dict[str, Any], fut: asyncio.Future[bool]) -> None:
        delivered = 0
        try:
            delivered = int(await remote.announce({k: v for k, v in entry.items() if k != "nonce"}))  # type: ignore[union-attr]
        except Exception as e:  # noqa: BLE001 - old instance, offline, timeout: the Mac sheet stays the only approver
            log.info("remote approval not delivered: %s", type(e).__name__)
        if delivered <= 0 and not self.ui_connected() and not fut.done():
            fut.set_result(False)

    async def _dismiss(self, remote: RemoteChannel | None, announce: asyncio.Future[Any], request_id: str, outcome: str) -> None:
        try:
            await asyncio.wait_for(asyncio.shield(announce), 5.0)
        except Exception:  # noqa: BLE001
            pass
        try:
            await remote.cancel(request_id, outcome)  # type: ignore[union-attr]
        except Exception:  # noqa: BLE001
            pass

    def list(self) -> list[dict[str, Any]]:
        self.last_poll = time.monotonic()
        return list(self.pending.values())

    def resolve(self, n: int, allow: bool, nonce: str | None = None, always: bool = False) -> bool:
        """The Mac sheet answered. `nonce` (from `list()`) must match: an answer for a request nobody was shown is refused."""
        f = self._futs.get(n)
        e = self.pending.get(n)
        if f is None or f.done() or e is None:
            return False
        if not isinstance(nonce, str) or not hmac.compare_digest(nonce, e["nonce"]):
            return False
        self._winner[n] = "local"
        e["always"] = bool(allow and always and e.get("grant") == "session")   # only where the sheet offered it
        f.set_result(bool(allow))
        return True

    def resolve_remote(self, request_id: str, allow: bool) -> bool:
        """The phone answered (HNP `approval.resolve`). False when it is unknown or the Mac sheet already won."""
        for n, e in self.pending.items():
            if e["request_id"] == request_id:
                f = self._futs.get(n)
                if f is None or f.done():
                    return False
                self._winner[n] = "remote"
                f.set_result(bool(allow))
                return True
        return False

    async def resolve_remote_signed(self, request_id: str, proof: dict[str, Any]) -> dict[str, Any]:
        """The phone says Allow. Honoured only with a fresh signature by one of the user's biometric payment keys over
        (request id, this node's device id, decision, timestamp, nonce). Anything else leaves the request pending."""
        no = lambda why: {"resolved": False, "reason": why}  # noqa: E731
        entry = next((e for e in self.pending.values() if e["request_id"] == request_id), None)
        if entry is None:
            return no("unknown")
        sig, ts, signer, nonce = proof.get("sig"), proof.get("ts"), proof.get("signer"), proof.get("nonce")
        if self.phone_keys is None or not (self.device_id() or ""):
            return no("signature_unsupported")
        if not (isinstance(sig, str) and isinstance(signer, str) and isinstance(nonce, str) and isinstance(ts, int) and not isinstance(ts, bool)):
            return no("signature_required")
        if abs(self.clock() - ts) > PHONE_SKEW_S or not hmac.compare_digest(nonce, entry["phone_nonce"]):
            return no("signature_stale")
        key = await self.phone_keys.key_for(signer)
        if key is None:
            return no("unknown_signer")
        if not verify_phone(key, request_id, self.device_id() or "", True, ts, nonce, sig):
            return no("signature_invalid")
        if sig in self._phone_seen:
            return no("signature_replayed")
        self._phone_seen.add(sig)
        if len(self._phone_seen) > 512:
            self._phone_seen.pop()
        return {"resolved": self.resolve_remote(request_id, True)}

    def deny_all(self) -> None:
        for n, f in list(self._futs.items()):
            if not f.done():
                self._winner[n] = "stop"
                f.set_result(False)


class LocalApi:
    def __init__(self, home: Path, computer: Computer, approvals: LocalApprovals, info: dict[str, Any] | None = None,
                 approver: Approver | None = None, config: Any = None):
        self.config = config
        self.home = home
        self.approver = approver
        # Started by the Vixi AI app (it sets VIXI_APP_VERSION): weakening ops need its Touch ID proof, enrolled or not (fails
        # closed). A CLI-only node has no app to sign: there `resume` needs a proof only once a key is enrolled.
        self.app_managed = bool(os.environ.get("VIXI_APP_VERSION"))
        self.token = ""
        self.path = home / "node.sock"
        self.endpoint = home / "node.endpoint"
        self.computer, self.approvals = computer, approvals
        self.info = info if info is not None else {}
        self._server: asyncio.AbstractServer | None = None
        # Called with True after an op that changes what this computer advertises (folders, apps, approval): the runtime re-registers.
        self.on_change: Callable[[bool], None] | None = None
        self.runner: Any = None   # runner.DeviceRunner when this computer may run the agent
        self.dispatcher: Any = None   # hnp.Dispatcher: `browser.invoke` uses its browser (Safari or the Vixi Chrome window)

    async def start(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.token = new_control_token(self.home)
        if is_windows():
            self._server = await asyncio.start_server(self._client, host="127.0.0.1", port=0)
            port = self._server.sockets[0].getsockname()[1]
            write_private(self.endpoint, json.dumps({"host": "127.0.0.1", "port": port}) + "\n")
            return
        check_socket_path(self.home)
        if self.path.exists():
            if _socket_answers(self.path):
                # A running node owns it. `vixi-node run` holds <home>/node.lock, so this is only reached by something
                # that skipped the lock: never take a live node's socket away.
                raise SocketInUse(f"another Vixi AI helper is already serving {self.path}")
            self.path.unlink()      # left behind by a node that crashed
        self._server = await asyncio.start_unix_server(self._client, path=str(self.path))
        os.chmod(self.path, 0o600)
        self._ino = self.path.stat().st_ino

    async def close(self) -> None:
        if self._server:
            self._server.close()
            await self._server.wait_closed()
        for p in (self.path, self.endpoint):
            with contextlib.suppress(OSError):
                # only our own file: a node restarted meanwhile has put its own socket here (same path, another inode)
                if p == self.path and getattr(self, "_ino", None) is not None and p.stat().st_ino != self._ino:
                    continue
                p.unlink()

    def authorized(self, req: Any) -> bool:
        if not isinstance(req, dict):
            return False
        if req.get("op") in OPEN_OPS:
            return True
        tok = req.get("token")
        return bool(self.token) and isinstance(tok, str) and hmac.compare_digest(tok.encode(), self.token.encode())

    async def _client(self, r: asyncio.StreamReader, w: asyncio.StreamWriter) -> None:
        failures = 0
        try:
            while line := await r.readline():
                try:
                    req = json.loads(line)
                    if not self.authorized(req):
                        failures += 1
                        await asyncio.sleep(0.25)
                        w.write((json.dumps({"id": _req_id(req), "ok": False, "error": "unauthorized"}) + "\n").encode())
                        await w.drain()
                        if failures >= 5:
                            return
                        continue
                    res = await self.handle(req)
                    out = {"id": req.get("id"), "ok": True, "result": res}
                except ToolError as e:
                    out = {"id": _id(line), "ok": False, "error": e.message, "code": e.code}
                except Exception as e:  # noqa: BLE001 - never crash the daemon on a bad client line
                    out = {"id": _id(line), "ok": False, "error": f"bad request: {type(e).__name__}"}
                w.write((json.dumps(out) + "\n").encode())
                await w.drain()
        except (ConnectionError, asyncio.IncompleteReadError):
            pass
        finally:
            w.close()

    def _folders(self) -> list[dict[str, Any]]:
        cfg = self.config
        if cfg is None:
            return []
        cfg.refresh()
        return [{"path": p, "on": True} for p in cfg.workspaces] + [{"path": p, "on": False} for p in cfg.paused_workspaces]

    def _browsers(self) -> list[str]:
        cfg = self.config
        return list(cfg.browsers) if cfg is not None else []

    async def handle(self, req: dict[str, Any]) -> Any:
        res = await self._handle(req)
        if req.get("op") in ADVERTISED_OPS and self.on_change is not None:
            self.on_change(True)
        return res

    async def _handle(self, req: dict[str, Any]) -> Any:
        op, c = req.get("op"), self.computer
        if isinstance(op, str) and op.startswith("projects."):   # software factory (docs/proposals/FACTORY-API.md); same-user token already checked
            from hermes_node import projects
            from hermes_node.tools.paths import Workspaces
            cfg = self.config
            if cfg is None:
                raise ToolError("no_workspaces", "this computer has no folder settings")
            cfg.refresh()
            return await asyncio.to_thread(projects.dispatch, op, req, Workspaces(cfg.workspaces).resolve)
        if op == "ping":
            return {"ok": True, **self.info}
        if isinstance(op, str) and op.startswith("coder."):   # Settings > Coding agents: API keys live only here (Keychain)
            return await _coder_key_op(op, req)
        if op == "factory.bridge":   # the page's loopback bridge (factory_bridge.py): URL + token for this app's own window
            from hermes_node import factory_bridge
            cfg = self.config
            if cfg is not None:
                cfg.refresh()
            roots = [f["path"] for f in self._folders() if f["on"]]   # may be empty on a fresh install: the first folder is added by the person's pick (projects.adopt / the native picker)
            origins = bridge_origins(req.get("origins"))
            return await asyncio.to_thread(factory_bridge.ensure, roots, origins, self.home)
        if isinstance(op, str) and (op.startswith("usage.") or op.startswith("git.")):   # factory: usage meters and git ops 
            if op.startswith("git."):   # only inside a folder the user allowed on this computer
                repo = os.path.realpath(str(req.get("repo") or ""))
                if not any(f["on"] and (repo == os.path.realpath(f["path"]) or repo.startswith(os.path.realpath(f["path"]) + os.sep)) for f in self._folders()):
                    return {"error": "That folder is not one Vixi may use on this computer. Allow it in Settings first."}
            return await asyncio.to_thread(_factory_op, op, req)
        if op == "status":
            # A Vixi app's poll; only one that says `attention: true` (the native Mac app) opens what node.attention asks for.
            c.app_seen(opens=req.get("attention") is True)
            return {**self.info, "folders": self._folders(), "browsers": self._browsers(), "computer": await c.status(fresh=req.get("fresh", True) is not False), "pending_approvals": len(self.approvals.pending),
                    "remote_approvals": self.approvals.remote_available(),
                    "approver": self.approver.status() if self.approver else {"enrolled": False, "required": False, "key_id": None},
                    # Who watches this screen right now (tray "Being viewed from ..."); where the tokens are kept (warning
                    # when only the 0600 file is available).
                    "screen_viewing": _screen_viewing(self.dispatcher), "secret_store": _secret_store()}
        if op == "approver.challenge":
            if not self.approver:
                raise ToolError("unsupported", "this helper has no approval key support")
            return {"challenge": self.approver.new_challenge()}
        if op == "approver.enroll":
            if not self.approver:
                raise ToolError("unsupported", "this helper has no approval key support")
            return self.approver.enroll(req)
        if op == "apps.set":
            apps = req.get("apps")
            if not isinstance(apps, list):
                raise ToolError("invalid_args", "apps must be a list")
            if self.approver:
                have = {a.lower() for a in c.state.apps}
                if any(str(a).lower() not in have for a in apps):   # allowing a new app weakens protection; removing one does not
                    self.approver.verify_op("apps.set", req)
            return {"apps": await c.set_apps([str(a) for a in apps])}
        if op == "folders.set":
            cfg = self.config
            path, on = req.get("path"), req.get("on") is True
            if cfg is None or not isinstance(path, str):
                raise ToolError("invalid_args", "folders.set needs a folder path")
            cfg.refresh()   # keep a folder the CLI just added instead of overwriting the file with a stale copy
            if on and self.approver:   # allowing a folder again weakens protection; switching one off does not
                self.approver.verify_op("folders.set", req)
            if not cfg.set_workspace_enabled(path, on):
                raise ToolError("unknown_folder", "that folder is not in the list")
            cfg.save()
            return {"folders": self._folders()}
        if op == "browsers.set":
            # The Mac app's Safari switch (replaces `hermes-node browser enable safari`). The running session reads the
            # same Config, and the app restarts the helper so the browser capability is advertised again.
            cfg = self.config
            browser, on = req.get("browser"), req.get("on") is True
            if cfg is None or browser not in SUPPORTED_BROWSERS:
                raise ToolError("invalid_args", f"browsers.set needs one of: {', '.join(SUPPORTED_BROWSERS)}")
            if on and self.approver:   # letting Vixi use a browser weakens protection; switching it off does not
                self.approver.verify_op("browsers.set", req)
            if on and browser not in cfg.browsers:
                cfg.browsers.append(browser)
            if not on and browser in cfg.browsers:
                cfg.browsers.remove(browser)
            cfg.save()
            return {"browsers": self._browsers()}
        if op == "approval.set":
            if self.approver and req.get("on") is not True:
                self.approver.verify_op("approval.set", req)
            c.set_approval(bool(req.get("on")))
            return {"approval": c.state.approval}
        if op == "stop":
            self.approvals.deny_all()
            await c.emergency_stop()
            return {"stopped": True}
        if op == "resume":
            if self.approver and (self.approver.enrolled or self.app_managed):
                self.approver.verify_op("resume", req)
            c.resume()
            return {"stopped": False}
        if op == "runner.status":       # Settings > "Run Vixi on this computer" (docs/perf/on-device-offload.md)
            r = self.runner
            return r.snapshot() if r else {"enabled": False, "state": "unsupported", "detail": ""}
        if op == "runner.set":
            cfg = self.config
            on = req.get("on") is True if "on" in req else bool(getattr(cfg, "local_runner", True))
            pref = req.get("preferred") if isinstance(req.get("preferred"), bool) else None
            if cfg is not None:
                cfg.local_runner = on
                if pref is not None:
                    cfg.runner_preferred = pref
                cfg.save()
            if self.runner:
                if pref is not None:
                    self.runner.preferred = pref
                self.runner.set_enabled(on)
            return self.runner.snapshot() if self.runner else {"enabled": on, "state": "unsupported", "detail": ""}
        if op == "activity":
            return c.activity()
        if op == "computer.now":           # what each agent is doing this moment (cursor caption + live view)
            return {"agents": c.now()}
        if op == "approvals.list":
            return self.approvals.list()
        if op == "approvals.resolve":
            n, allow = int(req.get("approval_id", -1)), req.get("allow") is True
            entry = self.approvals.pending.get(n)
            if allow and entry is not None and self.approver and (self.approver.required or self.approver.enrolled):
                if not isinstance(req.get("nonce"), str) or not hmac.compare_digest(req["nonce"], entry["nonce"]):
                    return {"resolved": False}
                self.approver.verify_approval(entry, req)   # raises: the request stays pending for a correct answer
            return {"resolved": self.approvals.resolve(n, allow, req.get("nonce"), always=req.get("always") is True)}
        if op == "apps.installed":     # Windows / Linux: the apps the Computer page lists to allow (macOS scans /Applications itself)
            return {"apps": await c.installed_apps()}
        if op == "apps.untrust":       # taking a privilege away needs no proof
            return {"trusted_apps": await c.untrust(str(req.get("bundle_id") or ""))}
        if op == "handoff.set":        # Vixi AI > Computer: short hand-offs on this Mac while the user is idle ("auto") or never
            return {"handoff": c.set_handoff(str(req.get("mode") or ""))}
        if op == "computer.invoke":     # the acceptance flows drive the node through here, as the cloud's calls do (token-gated, same user)
            action, args = req.get("action"), req.get("args")
            if not isinstance(action, str) or not isinstance(args, dict):
                raise ToolError("invalid_args", "computer.invoke needs action (string) and args (object)")
            args = dict(args)
            if req.get("approval_mode") in ("manual", "smart", "auto"):
                args["approval_mode"] = req["approval_mode"]
            t = req.get("timeout_s")
            return await c.invoke(action, args, timeout_s=float(t) if isinstance(t, (int, float)) and not isinstance(t, bool) and t > 0 else 60.0)
        if op == "browser.invoke":      # a coding agent's vixi_browser tool (coders/mcp_server.py): the same browser the cloud's calls use
            action, args, d = req.get("action"), req.get("args"), self.dispatcher
            if not isinstance(action, str) or not isinstance(args, dict):
                raise ToolError("invalid_args", "browser.invoke needs action (string) and args (object)")
            if d is None or not (d.safari_on() or d.vixi_chrome_on()):
                raise ToolError("browser_off", "browser control is off on this computer: turn it on in Vixi AI > Settings")
            if getattr(c.state, "stopped", False):
                raise ToolError("stopped", "The person stopped Vixi on this computer.")
            t = req.get("timeout_s")
            t = min(float(t), 120.0) if isinstance(t, (int, float)) and not isinstance(t, bool) and t > 0 else 60.0
            args = dict(args)
            return await d.browser_for(args).invoke(action, args, t)
        raise ToolError("unknown_op", f"unknown op {op!r}")


class SocketInUse(RuntimeError):
    pass


class SocketPathTooLong(RuntimeError):
    pass


def check_socket_path(home: Path) -> None:
    """Raise SocketPathTooLong when `<home>/node.sock` cannot be a Unix socket here (`run` binds it; `login` checks first, so
    a home that could never run is not paired in the account for nothing). Windows uses loopback TCP: no limit."""
    if is_windows():
        return
    limit = 103 if sys.platform == "darwin" else 107        # sun_path: 104 / 108 bytes with the NUL
    if len(os.fsencode(str(home / "node.sock"))) > limit:
        raise SocketPathTooLong(f"the folder {home} is too long for the local control socket "
                                f"(at most {limit - len('/node.sock')} characters on this system); use a shorter --home")


async def call_local(home: Path, op: str, timeout: float = 5.0, **fields: Any) -> dict[str, Any] | None:
    """One request to the node running on `home` (the CLI's way in, as the app's): its answer {ok, result | error}, or None
    when no node answers. Authenticated with the per-start control token the node wrote into the home."""
    try:
        tok = (home / TOKEN_FILE).read_text().strip()
        if (home / "node.endpoint").is_file():      # Windows: loopback TCP
            ep = json.loads((home / "node.endpoint").read_text())
            r, w = await asyncio.wait_for(asyncio.open_connection(ep["host"], int(ep["port"])), timeout)
        else:
            r, w = await asyncio.wait_for(asyncio.open_unix_connection(str(home / "node.sock")), timeout)
        try:
            w.write((json.dumps({"id": 1, "op": op, "token": tok, **fields}) + "\n").encode())
            await w.drain()
            got = json.loads(await asyncio.wait_for(r.readline(), timeout))
            return got if isinstance(got, dict) else None
        finally:
            w.close()
    except (OSError, ValueError, KeyError, asyncio.TimeoutError, AttributeError, NotImplementedError):
        return None


def _screen_viewing(dispatcher: Any) -> dict[str, Any] | None:
    screen = getattr(dispatcher, "screen", None) if dispatcher is not None else None
    try:
        return screen.viewing() if screen is not None and hasattr(screen, "viewing") else None
    except Exception:  # noqa: BLE001 - status must always answer
        return None


def _secret_store() -> dict[str, Any]:
    from hermes_node import secretstore
    return secretstore.storage_status()


def _socket_answers(path: Path) -> bool:
    """Does something accept connections on this Unix socket right now?"""
    import socket
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(0.5)
    try:
        s.connect(str(path))
        return True
    except OSError:
        return False
    finally:
        s.close()


# Ops after which the registration (folders, allowed apps, approval/stop state) is out of date.
ADVERTISED_OPS = frozenset({"apps.set", "folders.set", "approval.set", "resume", "stop", "apps.untrust"})


def _req_id(req: Any) -> Any:
    return req.get("id") if isinstance(req, dict) else None


def _id(line: bytes) -> Any:
    try:
        return json.loads(line).get("id")
    except (ValueError, AttributeError):
        return None


def bridge_origins(raw: Any) -> list[str]:
    """The page origins the loopback bridge answers (CORS). tauri://localhost is the desktop webview's own origin on macOS and
    Linux: without it the bridge refused every call from the app, so coder.detect never reached the cards (they showed control's stale copy)."""
    return [o for o in (raw or []) if isinstance(o, str) and re.fullmatch(r"(https?|tauri)://[\w.\-]+(:\d+)?", o)]


def _factory_op(op: str, req: dict[str, Any]) -> Any:
    """usage.meters {probe?}, usage.record {agent, usage, project?, key?}, git.status/branch/commit/push {repo, ...}."""
    from hermes_node import git_ops, usage_meter
    try:
        if op == "usage.meters":
            return usage_meter.meters(probe=req.get("probe") is True)
        if op == "usage.record":
            usage_meter.record(str(req["agent"]), dict(req.get("usage") or {}), req.get("project"), req.get("key"))
            return {"ok": True}
        repo = str(req.get("repo") or "")
        if op == "git.status":
            return git_ops.status(repo)
        if op == "git.branch":
            return git_ops.branch(repo, str(req.get("name") or ""), req.get("base"))
        if op == "git.commit":
            return git_ops.commit(repo, str(req.get("message") or ""), req.get("paths"))
        if op == "git.push":
            return git_ops.push(repo, req.get("token"), req.get("remote") or "origin", req.get("branch"))
    except git_ops.GitError as e:
        return {"error": str(e)}
    return {"error": f"unknown op {op}"}


async def _coder_key_op(op: str, req: dict[str, Any]) -> Any:
    """coder.keys -> {agent: bool}; coder.set_key {agent, key}; coder.clear_key {agent}; coder.check {agent}: one tiny real turn
    with the stored key put into that one child's environment. The key is never returned, logged or sent anywhere else."""
    from hermes_node import coding_sync
    from hermes_node.coders import registry as reg
    agent = str(req.get("agent") or "").replace("-", "_")
    if op == "coder.keys":
        return {a.replace("_", "-"): v for a, v in reg.keys_present().items()}   # marker file: no Keychain read
    if agent not in reg.KEY_ENV:
        raise ToolError("invalid_args", "This agent does not take an API key.")
    if op == "coder.set_key":
        key = str(req.get("key") or "").strip()
        if not key or len(key) > 4096 or any(ch.isspace() or ord(ch) < 32 for ch in key):
            raise ToolError("invalid_args", "That does not look like an API key.")
        if not await asyncio.to_thread(reg.set_key, agent, key):
            raise ToolError("no_keychain", "This computer's secure storage is not available, so the key was not saved.")
        return {"stored": True}
    if op == "coder.clear_key":
        await asyncio.to_thread(reg.clear_key, agent)
        return {"cleared": True}
    if op == "coder.check":
        key = await asyncio.to_thread(reg.get_key, agent)
        if not key:
            return {"ok": False, "ms": None, "message": "No API key is saved for this agent on this computer."}
        env = dict(os.environ)
        env[reg.KEY_ENV[agent]] = key
        return await coding_sync.run_check(agent.replace("_", "-"), env)
    raise ToolError("unknown_op", f"unknown op {op}")
