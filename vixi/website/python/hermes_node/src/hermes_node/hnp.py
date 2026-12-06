"""HNP (Hermes Node Protocol) dispatcher: JSON-RPC 2.0 methods the node serves (docs/API.md, HANDOFF Part D).

Requests from the instance:
  tool.invoke{call_id, tool, args, cwd, env_allow[], timeout_s, stream, session_id?, agent_id?}
      -> result = tool.result payload {call_id, ok, result, truncated}
         (also sent as a `tool.result` notification when the invoke was itself a notification)
      Idempotent by call_id: a second invoke of a call that is running, or finished in the last 2 minutes, gets that
      call's result and never runs the tool again. Each tool family runs a bounded number of calls at once (error `busy`).
      A result too big for one edge frame is replaced by the error `too_large`.
      while running, `tool.stream{call_id, stream:"stdout"|"stderr", chunk}` notifications
  tool.cancel{call_id} -> {call_id, cancelled}
  policy.get{} -> policy
  coder.detect{} -> {claude_code:{...}, codex:{...}, caps:[...]}
  node.info{} -> the node.register payload
  approval.resolve{request_id, allow, by?} -> {resolved}   the user's phone answered a computer approval this node announced
      with `approval.request` (node -> instance); first answer wins against the Mac sheet. Needs cap `approval.remote`.
  node.stop{} / node.status{} -> the phone's emergency stop and a status refresh for computer control (cap
      `control.remote`); stop denies every pending approval and ends the computer-use session. There is deliberately no
      remote resume: turning control back on is done on the Mac (Vixi AI app), never by the instance.
Coding agents (cap coder.durable): coder.start/events/send/approve/cancel/list run each agent in a detached run host that survives
a node restart (coders/durable.py); coder.run (legacy) is start + tail, streaming tool.stream{stream:"coder.event"}.
Tools: terminal, file.read, file.write, file.list, file.put (chunked binary upload), coder.detect (aliases fs.read/fs.write/fs.list/fs.put); with Safari control
on (macOS, `vixi-node browser enable safari`) also browser.* (docs/BROWSER.md, tools/safari.py) and the caps
`browser`, `browser.safari`. With the Vixi AI Mac app's computer-use driver installed, permissions granted and at least
one app allowed: `computer.<action>` tools and the cap `computer_use` (tools/computer.py). With the driver installed and Screen
Recording granted (Accessibility and allowed apps are not needed to watch), unless config `live_view` is off or the session has
no desktop: `screen.frame` and the cap `screen.view` (the app's live screens pane, tools/screen.py).
"""

from __future__ import annotations

import asyncio
import collections
import json
import os
import sys
import logging
import time
from dataclasses import asdict
from typing import Any, Awaitable, Callable

from hermes_node import CLI, __version__
from hermes_node.approval import CALL_CONTEXT, CALL_FIELDS, ApprovalFn, tty_approval
from hermes_node.config import Config, os_name, safari_enabled
from hermes_node.protect import denied_command, protected_roots
from hermes_node.tools import ToolError
from hermes_node.tools import coder as coder_mod
from hermes_node.tools.computer import Computer
from hermes_node.tools.files import file_list, file_put, file_read, file_write
from hermes_node.tools.paths import Workspaces
from hermes_node.tools.screen import ScreenView
from hermes_node.tools.confine import Scope
from hermes_node.tools.terminal import run_terminal

log = logging.getLogger("hermes_node.hnp")

Notify = Callable[[str, dict[str, Any]], Awaitable[None]]

PARSE_ERROR, INVALID_REQUEST, METHOD_NOT_FOUND, INVALID_PARAMS, INTERNAL = -32700, -32600, -32601, -32602, -32603

BASE_CAPS = ["terminal", "file.read", "file.write", "file.list", "file.put", "tool.cancel", "tool.stream"]


def desktop_downloads() -> bool:
    """S13-B4: only a computer someone browses on has a Downloads folder worth reading (not a headless Linux service)."""
    if sys.platform in ("darwin", "win32"):
        return True
    return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))
FILE_TOOLS = {"file.read": file_read, "file.write": file_write, "file.list": file_list,
              "fs.read": file_read, "fs.write": file_write, "fs.list": file_list,
              "file.put": file_put, "fs.put": file_put}


# The edge closes a socket that sends a frame over 1 MiB (close 1009). A tool result is measured as the UTF-8 JSON that goes
# on the wire and must leave room for the JSON-RPC envelope.
RESULT_MAX_BYTES = 900_000
# A finished call's result is kept this long for a repeated `tool.invoke` (and the runtime's replay after a reconnect).
FINISHED_TTL_S = 120.0
FINISHED_MAX = 32
# Calls one tool family may run at the same time; one more is answered `busy` instead of spawning without bound.
FAMILY_LIMITS = {"terminal": 8, "file": 16, "screen": 4, "browser": 8, "computer": 16}


def tool_family(tool: str) -> str | None:
    if tool == "terminal":
        return "terminal"
    if tool in FILE_TOOLS:
        return "file"
    head = tool.split(".", 1)[0]
    return head if head in ("screen", "browser", "computer") else None  # coder.* runs are long and few: no family limit


def dumps_wire(obj: Any) -> str:
    """Compact JSON as it goes on the wire: real UTF-8 (escaping every non-ASCII character triples Cyrillic or CJK text)."""
    s = json.dumps(obj, separators=(",", ":"), ensure_ascii=False)
    try:
        s.encode("utf-8")
    except UnicodeEncodeError:      # a lone surrogate (bytes that were not text): only the escaped form can be sent
        s = json.dumps(obj, separators=(",", ":"))
    return s


def wire_size(obj: Any) -> int:
    return len(dumps_wire(obj).encode("utf-8"))


def fit_result(res: dict[str, Any]) -> dict[str, Any]:
    """The tool.result payload, or a `too_large` error in its place when it cannot travel in one frame."""
    size = wire_size(res)
    if size <= RESULT_MAX_BYTES:
        return res
    return {"call_id": res.get("call_id"), "ok": False, "truncated": True, "result": {"error": {
        "code": "too_large",
        "message": f"The result is {size // 1024} KB, more than one message can carry ({RESULT_MAX_BYTES // 1024} KB). "
                   "Ask for less at a time: read a smaller range of the file (offset and length), or make the command print less."}}}


class RpcError(Exception):
    def __init__(self, code: int, message: str, data: Any = None):
        super().__init__(message)
        self.code, self.message, self.data = code, message, data


class Dispatcher:
    def __init__(self, cfg: Config, notify: Notify, approval: ApprovalFn | None = None, coder_env: dict[str, str] | None = None,
                 safari: Any = None, computer: Computer | None = None, approvals: Any = None):
        self.cfg = cfg
        self.notify = notify
        self.approval = approval or tty_approval
        #: helper_host.HelperHost when this computer can run swarm helper loops (set by the CLI with the runner).
        self.helpers: Any = None
        self.coder_env = coder_env
        self.running: dict[str, asyncio.Event] = {}
        # Why a running call was told to stop ("emergency_stop" from node.stop, "cancel" from tool.cancel): the result says
        # so, so the agent need not guess whether the person pressed Emergency stop.
        self.stop_reason: dict[str, str] = {}
        self._inflight: dict[str, asyncio.Future[dict[str, Any]]] = {}     # call_id -> the result every repeat of it waits for
        self._finished: collections.OrderedDict[str, tuple[float, dict[str, Any]]] = collections.OrderedDict()
        self._busy: collections.Counter[str] = collections.Counter()
        self.resume = False          # set by the runtime: it keeps calls across a short disconnect (node.register `resume`)
        self.coders: dict[str, Any] | None = None
        self.coder_runs: Any = None    # coders.registry.CoderRuns, created on first coder.* call
        self._safari = safari  # injectable (tests); else created on first use when Safari control is on
        self._vixi_chrome: Any = None  # tools/chrome_cdp.ManagedChrome, created on first use when "vixi-chrome" is on
        self.computer = computer if computer is not None else Computer(cfg.home)
        self.computer_ready = False  # cached `Computer.capable()`: the capability is advertised only when it can work
        self.screen_ready = False    # cached: the driver is installed and may record the screen (live view needs no allowed app)
        self.approvals = approvals   # LocalApprovals, when the Mac app's approval queue is wired in (adds the remote caps)
        self.computer_summary: dict[str, Any] | None = None  # cached non-secret status, sent with node.register
        self.screen = ScreenView(self.computer)    # `screen.frame`: the app's live screens pane (docs/SCREEN-VIEW.md)

    @property
    def safari(self) -> Any:
        if self._safari is None:
            from hermes_node.tools.safari import SafariBrowser
            self._safari = SafariBrowser()
        return self._safari

    @property
    def vixi_chrome(self) -> Any:
        if self._vixi_chrome is None:
            from hermes_node.tools.chrome_cdp import ManagedChrome
            self._vixi_chrome = ManagedChrome()
        return self._vixi_chrome

    def vixi_chrome_on(self) -> bool:
        return "vixi-chrome" in self.cfg.browsers

    def browser_for(self, args: dict[str, Any]) -> Any:
        """Safari or the Vixi Chrome window. With both on: a Vixi Chrome tab id ("vc3") or the cloud's `browser` kind
        ("chrome" / "vixi-chrome", set by hands.py for nodes with browser.vixi-chrome) picks Chrome, else Safari. The
        `browser` key is routing only and is removed before the backend sees the args."""
        want = str(args.pop("browser", "") or "").lower()
        if not self.vixi_chrome_on():
            return self.safari
        tab = str(args.get("tab") or "")
        if not self.safari_on() or tab.startswith("vc") or "chrome" in want or "vixi" in want:
            return self.vixi_chrome
        return self.safari

    def safari_on(self) -> bool:
        return "safari" in self.cfg.browsers and (self._safari is not None or safari_enabled(self.cfg))

    # ------------------------------------------------------------ registration
    async def detect_coders(self) -> dict[str, Any]:
        from hermes_node.coders import durable as _durable, runtime as _runtime
        _runtime.warm(_durable.root(self.cfg.home).parent)    # the fast-start copy for coding runs, unpacked once per app version
        self.coders = await coder_mod.detect(self.coder_env)
        from hermes_node.coders import registry
        more = await registry.detect_all(self.coder_env)      # OpenCode, Cursor, Antigravity (Claude and Codex keep their own probes above)
        self.coders.update({k: v for k, v in more.items() if k not in self.coders})
        return self.coders

    async def refresh_computer(self) -> bool:
        """Re-check the computer-use capability; True when it changed (the runtime then registers again)."""
        was, was_summary, was_screen = self.computer_ready, self.computer_summary, self.screen_ready
        st = await self.computer.status()
        self.computer_ready = bool(st["ready"])
        self.computer_summary = summarize_computer(st)
        self.screen_ready = bool(st.get("installed") and st.get("supported") and (st.get("permissions") or {}).get("screen_recording")
                                 and not st.get("stopped"))
        if self.computer_ready and not was:
            self.computer.warm()        # the first action of a run should not pay the cold driver start
        return was != self.computer_ready or was_summary != self.computer_summary or was_screen != self.screen_ready

    def caps(self) -> list[str]:
        caps = list(BASE_CAPS)
        if desktop_downloads():
            caps.append("file.read_downloads")
        if self.cfg.policy.require_local_approval:
            caps.append("approval.local")
        if self.coders:
            caps += coder_mod.coder_caps(self.coders)
            caps += [f"coder.{k}" for k in ("opencode", "cursor", "antigravity", "gemini") if (self.coders.get(k) or {}).get("installed") and (self.coders.get(k) or {}).get("logged_in") is not False]
            if any(c.startswith("coder.") for c in caps):
                caps += ["coder.run", "coder.durable"]     # coder.start/events/send/approve/cancel/list (coders/durable.py)
        if self.safari_on():
            caps += ["browser", "browser.safari"]
        if self.vixi_chrome_on():
            caps += ([] if "browser" in caps else ["browser"]) + ["browser.vixi-chrome"]
        if self.computer_ready:
            caps.append("computer_use")
            if sys.platform == "darwin":          # agents in parallel + Vixi's own desktops (docs/COMPUTER-USE-V2.md); Mac first
                caps.append("computer_parallel")
        if (self.computer_ready or self.screen_ready) and self.cfg.live_view and self.screen.available() is None:
            caps.append("screen.view")      # watching needs Screen Recording only, not Accessibility or an allowed app
        if self.approvals is not None:
            caps += ["approval.remote", "control.remote"]
        if self.helpers is not None and self.helpers.available():
            caps.append("helper_host")      # runs swarm helper loops for the person's primary (helper_host.py)
        return caps

    def register_params(self) -> dict[str, Any]:
        extra: dict[str, Any] = {"computer": self.computer_summary} if self.computer_summary is not None else {}
        # Set by the Vixi AI desktop app that runs this node: Devices tells a self-updating app from an old one by it.
        if app_version := os.environ.get("VIXI_APP_VERSION", "").strip():
            extra["app_version"] = app_version[:32]
        return {
            "node_id": self.cfg.node_id,
            "name": self.cfg.name,
            "os": os_name(),
            "caps": self.caps(),
            "workspaces": list(self.cfg.workspaces),
            "version": __version__,
            "coders": self.coders or {},
            "policy": {"require_local_approval": self.cfg.policy.require_local_approval},
            # the calls still running here: the cloud fails any call it sent that is not listed (a reconnect drops them)
            "calls": sorted(self.running),
            **({"resume": True} if self.resume else {}),
            **({"helper_host": self.helpers.facts()} if self.helpers is not None and self.helpers.available() else {}),
            **extra,
        }

    # ------------------------------------------------------------ JSON-RPC
    async def handle(self, msg: Any) -> dict[str, Any] | None:
        """Handle one incoming JSON-RPC request/notification. Returns the response (None for notifications)."""
        if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(msg.get("method"), str):
            if isinstance(msg, dict) and "id" in msg:
                return _err(msg.get("id"), INVALID_REQUEST, "invalid request")
            return None
        mid = msg.get("id")
        is_note = "id" not in msg
        params = msg.get("params") or {}
        try:
            if not isinstance(params, dict):
                raise RpcError(INVALID_PARAMS, "params must be an object")
            result = await self._call(msg["method"], params, is_note)
        except RpcError as e:
            return None if is_note else _err(mid, e.code, e.message, e.data)
        except Exception as e:  # pragma: no cover - defensive
            log.exception("hnp handler failed")
            return None if is_note else _err(mid, INTERNAL, f"internal error: {type(e).__name__}")
        return None if is_note else {"jsonrpc": "2.0", "id": mid, "result": result}

    async def _call(self, method: str, p: dict[str, Any], is_note: bool) -> Any:
        if method == "tool.invoke":
            res = await self.invoke(p)
            if is_note:
                await self.notify("tool.result", res)
            return res
        if method == "tool.cancel":
            cid = p.get("call_id")
            ev = self.running.get(cid) if isinstance(cid, str) else None
            if ev:
                self.stop_reason.setdefault(cid, "cancel")
                ev.set()
            return {"call_id": cid, "cancelled": bool(ev)}
        if method == "policy.get":
            return asdict(self.cfg.policy)
        if method == "coder.detect":
            d = await self.detect_coders()
            return {**d, "caps": coder_mod.coder_caps(d)}
        if method == "node.info":
            return self.register_params()
        if method == "node.ping":
            return {"ok": True}
        if method.startswith("helper.") and method in ("helper.start", "helper.steer", "helper.stop", "helper.approval", "helper.list"):
            if self.helpers is None:
                raise RpcError(METHOD_NOT_FOUND, f"method not found: {method}")
            return await self.helpers.handle(method, p)
        if method == "approval.resolve":
            rid, allow = p.get("request_id"), p.get("allow")
            if self.approvals is None or not isinstance(rid, str) or not isinstance(allow, bool):
                raise RpcError(INVALID_PARAMS, "approval.resolve needs request_id and allow (boolean)")
            if allow:
                return await self.approvals.resolve_remote_signed(rid, p)   # Allow needs the phone's signature
            return {"resolved": self.approvals.resolve_remote(rid, False)}
        if method == "node.attention":   # the agent tried to use this computer while it is not ready
            if not self.computer.supported():   # a Linux/Windows app has no Privacy pane to open
                return {"ok": True, "opens": False, "app_running": None}
            self.computer.need_attention()
            await self.refresh_computer()
            # S13-B2: the page opens only if the Vixi AI app is running here (it acts on its next poll). Say which, so the
            # agent never tells the user "I asked the app to open the settings" when nothing will open.
            # `opens`: the native Mac app polled (it opens the pane); `app_running`: any Vixi app polled. None: unknown.
            return {"ok": True, "opens": self.computer.opener_running(), "app_running": self.computer.app_running()}
        if method in ("node.stop", "node.status"):
            if self.approvals is None:
                raise RpcError(METHOD_NOT_FOUND, f"method not found: {method}")
            if method == "node.stop":
                self.approvals.deny_all()
                await self.computer.emergency_stop()
                # "Vixi stops what it is doing": every running call on this computer (terminal, files), not only the screen
                for cid, ev in list(self.running.items()):
                    self.stop_reason[cid] = "emergency_stop"
                    ev.set()
            await self.refresh_computer()
            return {"stopped": self.computer.state.stopped, "computer": self.computer_summary}
        raise RpcError(METHOD_NOT_FOUND, f"method not found: {method}")

    def finished(self, call_id: str) -> dict[str, Any] | None:
        """The result of a call that finished within FINISHED_TTL_S."""
        now = time.monotonic()
        while self._finished and now - next(iter(self._finished.values()))[0] > FINISHED_TTL_S:
            self._finished.popitem(last=False)
        hit = self._finished.get(call_id)
        return hit[1] if hit else None

    async def invoke(self, p: dict[str, Any]) -> dict[str, Any]:
        call_id = p.get("call_id")
        tool = p.get("tool")
        if not isinstance(call_id, str) or not call_id or not isinstance(tool, str):
            raise RpcError(INVALID_PARAMS, "tool.invoke needs call_id and tool")
        # The same call sent twice (the instance retried across a reconnect): one run, one result.
        if (flight := self._inflight.get(call_id)) is not None:
            return await asyncio.shield(flight)
        if (done := self.finished(call_id)) is not None:
            return done
        args = p.get("args") or {}
        if not isinstance(args, dict):
            raise RpcError(INVALID_PARAMS, "args must be an object")
        cancel = asyncio.Event()
        flight = asyncio.get_running_loop().create_future()
        self.running[call_id], self._inflight[call_id] = cancel, flight
        ctx = CALL_CONTEXT.set({"call_id": call_id, **{k: p[k] for k in CALL_FIELDS if k != "call_id" and isinstance(p.get(k), str)}})
        res: dict[str, Any] | None = None
        try:
            res = await self._invoke_once(call_id, tool, args, p, cancel)
            why = self.stop_reason.get(call_id)
            if why and isinstance(res.get("result"), dict) and (res["result"].get("cancelled") or not res.get("ok")):
                res["result"]["stopped_by"] = why
            res = fit_result(res)
            return res
        finally:
            CALL_CONTEXT.reset(ctx)
            self.running.pop(call_id, None)
            self.stop_reason.pop(call_id, None)
            self._inflight.pop(call_id, None)
            if res is not None:
                if _error_code(res) != "busy":      # a call refused for load never ran: the same id may be tried again
                    self._finished[call_id] = (time.monotonic(), res)
                    while len(self._finished) > FINISHED_MAX:
                        self._finished.popitem(last=False)
                flight.set_result(res)
            else:
                flight.cancel()     # cancelled or crashed: a repeat of this call is not answered from here

    async def _invoke_once(self, call_id: str, tool: str, args: dict[str, Any], p: dict[str, Any], cancel: asyncio.Event) -> dict[str, Any]:
        def failed(code: str, message: str) -> dict[str, Any]:
            return {"call_id": call_id, "ok": False, "result": {"error": {"code": code, "message": message}}, "truncated": False}

        if getattr(getattr(self.computer, "state", None), "stopped", False):
            # Emergency stop: no tool runs on this computer until the person turns control back on, on the computer itself
            return failed("stopped", "The person stopped Vixi on this computer. It can be turned back on only in the Vixi AI app there.")
        family = tool_family(tool)
        limit = FAMILY_LIMITS.get(family) if family else None
        if limit is not None and self._busy[family] >= limit:
            return failed("busy", f"This computer is already running {limit} {family} calls at once. Wait for one to finish, then try again.")
        if family:
            self._busy[family] += 1
        try:
            result, truncated = await self._run_tool(call_id, tool, args, p, cancel)
            return {"call_id": call_id, "ok": True, "result": result, "truncated": truncated}
        except ToolError as e:
            return failed(e.code, e.message)
        except OSError as e:
            return failed("io_error", e.strerror or str(e))
        finally:
            if family:
                self._busy[family] -= 1

    async def _run_tool(self, call_id: str, tool: str, args: dict[str, Any], p: dict[str, Any], cancel: asyncio.Event) -> tuple[Any, bool]:
        self.cfg.refresh()   # folders added or removed from the CLI / desktop app apply to the next call, no restart
        ws = Workspaces(self.cfg.workspaces, protected_roots(self.cfg.home), open_access=getattr(self.cfg.policy, "terminal_confinement", "strict") == "off")
        cwd_arg = p.get("cwd") if p.get("cwd") is not None else args.get("cwd")
        if tool == "terminal":
            cwd = ws.resolve_dir(cwd_arg)
            pol = self.cfg.policy
            t = p.get("timeout_s", args.get("timeout_s", pol.terminal_default_timeout_s))
            if not isinstance(t, (int, float)) or isinstance(t, bool) or t <= 0:
                t = pol.terminal_default_timeout_s
            timeout = min(float(t), float(pol.terminal_max_timeout_s))
            why = denied_command(str(args.get("command", "")), ws.protected)
            if why:
                raise ToolError("protected_path", f"the command was refused: {why}")
            if pol.require_local_approval:
                cmd = str(args.get("command", ""))
                if not await self.approval(cmd, cwd, pol.approval_timeout_s):
                    raise ToolError("denied_locally", "the command was denied on the node")
            want_stream = p.get("stream", True) is not False

            async def stream(name: str, chunk: str) -> None:
                await self.notify("tool.stream", {"call_id": call_id, "stream": name, "chunk": chunk})

            env_allow = p.get("env_allow") if isinstance(p.get("env_allow"), list) else None
            return await run_terminal(args, cwd, timeout_s=timeout, env_allow=env_allow, stream=stream if want_stream else None, cancel=cancel,
                                      scope=Scope(ws.roots, ws.protected, pol.terminal_confinement))
        if tool in FILE_TOOLS:
            base = ws.resolve_dir(cwd_arg) if cwd_arg else None
            return await asyncio.to_thread(FILE_TOOLS[tool], ws, args, base)
        if tool.startswith("browser."):
            if not self.safari_on() and not self.vixi_chrome_on():
                raise ToolError("unknown_tool", f"browser control is off on this computer ({tool}); turn Safari on with "
                                f"`{CLI} browser enable safari`")
            t = p.get("timeout_s", 30)
            t = float(t) if isinstance(t, (int, float)) and not isinstance(t, bool) and t > 0 else 30.0
            run = asyncio.ensure_future(self.browser_for(args).invoke(tool.split(".", 1)[1], args, min(t, 120.0)))
            stop = asyncio.ensure_future(cancel.wait())
            try:
                done, _ = await asyncio.wait({run, stop}, timeout=min(t, 120.0) + 5,
                                             return_when=asyncio.FIRST_COMPLETED)
            finally:
                stop.cancel()
            if run not in done:
                run.cancel()
                raise ToolError("timeout" if stop not in done else "cancelled", f"{tool} did not finish")
            return run.result(), False
        if tool.startswith("computer."):
            t = p.get("timeout_s", 30)
            t = float(t) if isinstance(t, (int, float)) and not isinstance(t, bool) and t > 0 else 30.0
            self.computer.resolve_path = ws.resolve      # `open`, `export_image`, `clipboard_write file_path`: only folders the user allowed
            return await self.computer.invoke(tool.split(".", 1)[1], args, timeout_s=t, cancel=cancel), False
        if tool == "screen.frame":
            if not self.cfg.live_view:
                raise ToolError("screen_view_off", "the live screen view is turned off on this computer")
            return await self.screen.frame(args), False
        if tool == "coder.detect":
            d = await self.detect_coders()
            return {**d, "caps": coder_mod.coder_caps(d)}, False
        if tool.startswith("coder."):
            return await _coder_tool_impl(self, call_id, tool, args, ws, cwd_arg, cancel), False
        raise ToolError("unknown_tool", f"this node does not provide tool {tool!r}")


def _coder_cwd(args: dict[str, Any], ws: Any, cwd_arg: Any) -> str:
    """~/Vixi/scratch/<chat> needs no workspace; anything else must be inside a folder the user allowed."""
    from hermes_node.coders import scratch as scratch_mod
    want = cwd_arg if cwd_arg is not None else args.get("cwd")
    if want and scratch_mod.inside_scratch(str(want)) and os.path.isdir(os.path.expanduser(str(want))):
        return os.path.realpath(os.path.expanduser(str(want)))
    return str(ws.resolve_dir(want))


def _vixi_tools(self: "Dispatcher") -> dict[str, Any]:
    """What the run's Vixi MCP server may offer: the browser when one is on, the computer when computer use is ready."""
    return {"home": str(self.cfg.home), "browser": bool(self.safari_on() or self.vixi_chrome_on()), "computer": bool(self.computer_ready)}


async def _coder_tool_impl(self: "Dispatcher", call_id: str, tool: str, args: dict[str, Any], ws: Any, cwd_arg: Any,
                           cancel: asyncio.Event | None = None) -> Any:
    """coder.* tools (docs: qa-archive/software-factory/ADAPTER-EVENTS.md). Durable runs (coder.start ...) live in a detached run host
    and survive a node restart; coder.run is start + tail for older clouds, streaming tool.stream{stream:"coder.event", event}."""
    from hermes_node.coders import registry as reg
    from hermes_node.coders.durable import DurableRuns
    if self.coder_runs is None:
        self.coder_runs = reg.CoderRuns(self.coder_env)
    durable = DurableRuns(self.cfg.home, self.coder_env)
    if tool == "coder.agents":
        return await reg.detect_all(self.coder_env)
    if tool in ("coder.start", "coder.run"):
        if args.get("agent") not in reg.ADAPTERS and not str(args.get("agent", "")).startswith("acp:"):
            raise ToolError("bad_agent", "unknown coding agent")
        run_args = {**args, "cwd": _coder_cwd(args, ws, cwd_arg)}
        started = await asyncio.to_thread(durable.start, run_args, vixi=_vixi_tools(self))
        if tool == "coder.start":
            return started
        return await _coder_tail(self, call_id, durable, started["run_id"], cancel)
    if tool == "coder.events":
        return await durable.events(str(args.get("run_id")), int(args.get("after") or 0), float(args.get("wait_s") or 0), int(args.get("limit") or 500))
    if tool == "coder.send":
        return await durable.send(str(args.get("run_id")), str(args.get("text") or ""), args.get("question_id") or None)
    if tool == "coder.list":
        return await asyncio.to_thread(durable.list, bool(args.get("active_only")))
    if tool == "coder.scratch":
        from hermes_node.coders import scratch as scratch_mod
        return await asyncio.to_thread(scratch_mod.make, str(args.get("chat") or ""), status=bool(args.get("status")))
    rid = str(args.get("run_id") or "")
    if tool == "coder.approve":
        if self.coder_runs.approve(rid, str(args.get("id")), str(args.get("decision")), str(args.get("message") or "")[:2000]):
            return {"resolved": True}        # a run still in this process's memory
        if rid in self.coder_runs.runs:
            return {"resolved": False}
        return await durable.approve(rid, str(args.get("id")), str(args.get("decision")), str(args.get("message") or ""))
    if tool == "coder.steer":
        if rid in self.coder_runs.runs:
            return {"steered": await self.coder_runs.steer(rid, str(args.get("text") or ""))}
        return {"steered": (await durable.send(rid, str(args.get("text") or "")))["delivered"]}
    if tool == "coder.cancel":
        if rid in self.coder_runs.runs:
            return {"cancelled": await self.coder_runs.cancel(rid)}
        return {"cancelled": (await durable.cancel(rid))["cancelled"]}
    if tool == "coder.connect":
        return await reg.connect(str(args.get("agent")), self.coder_env)
    if tool == "coder.set_key":
        return {"stored": reg.set_key(str(args.get("agent")), str(args.get("key") or ""), args.get("env") or None)}
    if tool == "coder.clear_key":
        reg.clear_key(str(args.get("agent")))
        return {"cleared": True}
    if tool == "coder.text":
        kind = "commit" if args.get("kind") == "commit" else "title"
        return await reg.cheap_text(kind, str(args.get("text") or args.get("diff") or ""), env=self.coder_env)
    raise ToolError("unknown_tool", f"this node does not provide tool {tool!r}")


async def _coder_tail(self: "Dispatcher", call_id: str, durable: Any, run_id: str, cancel: asyncio.Event | None) -> dict[str, Any]:
    """Legacy coder.run: follow a durable run to its end, streaming every event; tool.cancel cancels the run."""
    after, stop = 0, asyncio.ensure_future(cancel.wait()) if cancel else None
    try:
        while True:
            poll = asyncio.ensure_future(durable.events(run_id, after, 10.0, 500))
            done, _ = await asyncio.wait({poll, *([stop] if stop else [])}, return_when=asyncio.FIRST_COMPLETED)
            if poll not in done:
                poll.cancel()
                await durable.cancel(run_id)
                stop = None
                continue
            r = poll.result()
            for ev in r["events"]:
                await self.notify("tool.stream", {"call_id": call_id, "stream": "coder.event", "event": ev})
            after = r["cursor"]
            if r["state"] == "finished" and "result" in r:
                res = r["result"]
                return {"run_id": run_id, **{k: res.get(k) for k in ("outcome", "session_id", "cost_usd", "summary", "files_changed")}}
            if r["state"] == "lost":
                return {"run_id": run_id, "outcome": "failed", "session_id": None, "cost_usd": None, "summary": "", "files_changed": 0}
    finally:
        if stop:
            stop.cancel()


def _error_code(res: dict[str, Any]) -> str | None:
    r = res.get("result")
    e = r.get("error") if isinstance(r, dict) else None
    return e.get("code") if isinstance(e, dict) and res.get("ok") is False else None


def _err(mid: Any, code: int, message: str, data: Any = None) -> dict[str, Any]:
    e: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        e["data"] = data
    return {"jsonrpc": "2.0", "id": mid, "error": e}


def summarize_computer(st: dict[str, Any]) -> dict[str, Any]:
    """The non-secret computer-control status the phone shows (no window titles, no activity, only counts and flags)."""
    return {"installed": bool(st.get("installed")), "permissions": dict(st.get("permissions") or {}),
            "apps": len(st.get("apps") or []), "approval": bool(st.get("approval")),
            "stopped": bool(st.get("stopped")), "ready": bool(st.get("ready")),
            "supported": st.get("supported", True) is not False}
