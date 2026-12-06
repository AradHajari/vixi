"""Managed Chrome over CDP: browser control WITHOUT the extension (F11, docs/benchmarks/answers/F11.md).

The node launches the user's installed Chrome (or Chromium / Edge / Brave) with its OWN profile directory
(`Vixi Chrome`, kept between runs so sign-ins persist) and drives it over the Chrome DevTools Protocol. It serves the
same `browser.*` HNP tools as the Chrome extension and the Safari backend (docs/BROWSER.md), so the instance's
`user_browser_*` tools work unchanged: `ManagedChrome().invoke(tool, args, timeout_s)` has the same contract as
`SafariBrowser.invoke`.

Why a separate profile: since Chrome 136 `--remote-debugging-port/-pipe` is ignored for the default user data dir
(it would expose the user's real cookies to any local process). A dedicated `--user-data-dir` is allowed and gives
full CDP control.

Transport (default `pipe`): `--remote-debugging-pipe` on fds 3/4, so no TCP port is opened and no other local process
can attach. `port` mode (`--remote-debugging-port=0`, loopback, random port read from DevToolsActivePort) lets a
restarted node re-attach to the still-open window; any process of the same OS user could attach too.

Page tools reuse the shared page agent (tools/page_agent.js, the same file as the extension) in an ISOLATED world
named `vixi`, so the page's own scripts cannot see or tamper with it. Clicks, keys and text are trusted CDP input.

Run `python -m hermes_node.tools.chrome_cdp --help` for a small CLI (status / call / demo).
"""
from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import os
import re
import shutil
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Callable

from hermes_node.tools import ToolError
from hermes_node.tools.cursor_label import MAX_GLIDE_S, STILL_AFTER_S, STILL_EVERY_S, cursor_message

HERE = Path(__file__).parent
PAGE_JS_PATH = HERE / "page_agent.js"
OVERLAY_JS_PATH = HERE / "vixi_overlay.js"
WORLD = "vixi"
MAX_B64 = 700_000
MAX_EVAL = 64 * 1024
LOAD_TIMEOUT_S = 30.0
SETTLE_S = 0.35
BUF = 500  # console / network entries kept per tab
TAB_PREFIX = "vc"  # Vixi Chrome tab ids: vc1, vc2, ...
DEFAULT_GROUP = "Vixi"          # the group of every tab Vixi opened (the extension's red "Vixi" tab group, as metadata here)
GROUP_COLORS = ("grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange")

CHROME_CANDIDATES = {
    "darwin": [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "~/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ],
    "linux": ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"],
    "win32": [
        r"%PROGRAMFILES%\Google\Chrome\Application\chrome.exe",
        r"%PROGRAMFILES(X86)%\Google\Chrome\Application\chrome.exe",
        r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe",
        r"%PROGRAMFILES(X86)%\Microsoft\Edge\Application\msedge.exe",
    ],
}


def find_chrome() -> str | None:
    env = os.environ.get("VIXI_CHROME")
    if env and Path(env).exists():
        return env
    plat = "win32" if sys.platform.startswith("win") else ("darwin" if sys.platform == "darwin" else "linux")
    for c in CHROME_CANDIDATES[plat]:
        p = os.path.expandvars(os.path.expanduser(c))
        if os.path.isabs(p):
            if Path(p).exists():
                return p
        elif (w := shutil.which(p)):
            return w
    return None


def default_profile_dir() -> Path:
    if sys.platform == "darwin":
        base = Path.home() / "Library/Application Support/Vixi"
    elif sys.platform.startswith("win"):
        base = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "Vixi"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME", str(Path.home() / ".local/share"))) / "vixi"
    return base / "Vixi Chrome"


# ---------------------------------------------------------------------------------------------- keys
MOD = {"Alt": 1, "Control": 2, "Meta": 4, "Shift": 8}
_NAMED = {
    "Enter": ("Enter", "Enter", 13, "\r"), "Tab": ("Tab", "Tab", 9, None), "Escape": ("Escape", "Escape", 27, None),
    "Backspace": ("Backspace", "Backspace", 8, None), "Delete": ("Delete", "Delete", 46, None),
    "ArrowUp": ("ArrowUp", "ArrowUp", 38, None), "ArrowDown": ("ArrowDown", "ArrowDown", 40, None),
    "ArrowLeft": ("ArrowLeft", "ArrowLeft", 37, None), "ArrowRight": ("ArrowRight", "ArrowRight", 39, None),
    "Home": ("Home", "Home", 36, None), "End": ("End", "End", 35, None), "PageUp": ("PageUp", "PageUp", 33, None),
    "PageDown": ("PageDown", "PageDown", 34, None), "Space": (" ", "Space", 32, " "),
}
_ALIAS = {"esc": "Escape", "return": "Enter", "up": "ArrowUp", "down": "ArrowDown", "left": "ArrowLeft",
          "right": "ArrowRight", "del": "Delete", "pgup": "PageUp", "pgdn": "PageDown", "space": "Space"}
_MOD_ALIAS = {"alt": "Alt", "option": "Alt", "opt": "Alt", "ctrl": "Control", "control": "Control", "meta": "Meta",
              "cmd": "Meta", "command": "Meta", "super": "Meta", "win": "Meta", "shift": "Shift"}
_COMMANDS = {"a": "selectAll", "c": "copy", "x": "cut", "v": "paste", "z": "undo"}


def parse_key(spec: str) -> tuple[int, dict[str, Any], list[str]]:
    """'Enter' / 'Shift+Tab' / 'Meta+a' -> (modifiers, keyDown params, editing commands)."""
    s = str(spec or "")
    if not s:
        raise ToolError("invalid", "key is required")
    parts = s.split("+") if len(s) > 1 else [s]
    name = parts.pop()
    if name == "" and s.endswith("+"):
        name, parts = "+", [p for p in parts if p]
    mods = 0
    for m in parts:
        mm = _MOD_ALIAS.get(m.strip().lower())
        if not mm:
            raise ToolError("invalid", f"unknown modifier {m!r} in {s!r}")
        mods |= MOD[mm]
    name = _ALIAS.get(name.lower(), name) if len(name) > 1 else name
    if name in _NAMED:
        key, code, kc, text = _NAMED[name]
    elif len(name) == 1:
        ch = name
        key, kc, text = ch, ord(ch.upper()) if ch.isalnum() else 0, ch
        code = f"Key{ch.upper()}" if ch.isalpha() else (f"Digit{ch}" if ch.isdigit() else "")
    else:
        raise ToolError("invalid", f"unknown key {name!r}")
    cmds = []
    if mods & (MOD["Meta"] | MOD["Control"]) and key.lower() in _COMMANDS:
        cmds = [_COMMANDS[key.lower()]]
    p: dict[str, Any] = {"key": key, "code": code, "windowsVirtualKeyCode": kc, "nativeVirtualKeyCode": kc,
                         "modifiers": mods}
    if text and not (mods & (MOD["Meta"] | MOD["Control"] | MOD["Alt"])):
        p["text"] = p["unmodifiedText"] = text if mods & MOD["Shift"] == 0 or len(text) != 1 else text.upper()
    return mods, p, cmds


# Steps that change what the page shows: while a tab records, each adds one frame (browser.record).
FRAME_TOOLS = frozenset({"click", "type", "press", "select", "scroll", "navigate", "drag", "hover", "form_input", "upload", "dialog",
                         "wait", "evaluate", "emulate"})
MAX_FRAMES = 60


def mod_mask(v: Any) -> int:
    """CDP modifier bitmask for ["shift", "ctrl", "alt", "cmd" ...] (a click's held keys)."""
    if v in (None, "", []):
        return 0
    names = re.split(r"[+,\s]+", v) if isinstance(v, str) else v
    if not isinstance(names, list):
        raise ToolError("invalid", 'modifiers must be a list like ["shift", "cmd"]')
    m = 0
    for n in names:
        mm = _MOD_ALIAS.get(str(n).strip().lower())
        if not mm:
            raise ToolError("invalid", f"unknown modifier {n!r} (use shift, ctrl, alt or cmd)")
        m |= MOD[mm]
    return m


def _regex(v: Any, what: str) -> "re.Pattern[str] | None":
    if v in (None, ""):
        return None
    try:
        return re.compile(str(v)[:300], re.I)
    except re.error as e:
        raise ToolError("invalid", f"{what} is not a valid regular expression: {e}") from None


def key_sequence(key: Any) -> list[str]:
    k = str(key or "")
    return k.split() if k.strip() and re.search(r"\s", k.strip()) else [k]


def script_plan(src: str) -> tuple[str, bool]:
    """(expression, repl_mode): a body with `return` runs inside an async function; top-level `await` uses Chrome's REPL mode."""
    if re.search(r"(^|[;{}\n])\s*return\b", src):
        return "(async()=>{" + src + "\n})()", False
    return src, bool(re.search(r"\bawait\b", src))


# ---------------------------------------------------------------------------------------------- transport
PAGE_LOAD_FAILED = ("The page didn't load (the address may be mistyped or the site is unreachable). Check the address and "
                    "try again.")
_ERROR_PAGE_RE = re.compile(r"showing error page|chrome-error://", re.I)


def load_failed(text: Any) -> bool:
    """A navigation error text that means the address did not load (not a download or a cancelled navigation)."""
    t = str(text or "")
    return bool(t) and "ERR_ABORTED" not in t


def _tool_error(message: str) -> ToolError:
    """ToolError for a CDP failure: Chrome's error page (a mistyped or unreachable address) is page_load_failed."""
    if _ERROR_PAGE_RE.search(message or ""):
        return ToolError("page_load_failed", PAGE_LOAD_FAILED)
    return ToolError("invalid", message)


class CdpError(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code, self.message = code, message


class _Pipe:
    """--remote-debugging-pipe: JSON messages separated by NUL on two OS pipes."""

    def __init__(self, rfd: int, wfd: int):
        self.rfd, self.wfd, self.buf = rfd, wfd, b""
        self.reader: asyncio.StreamReader | None = None
        self.wt: asyncio.WriteTransport | None = None

    async def open(self) -> None:
        loop = asyncio.get_running_loop()
        self.reader = asyncio.StreamReader(limit=64 * 1024 * 1024)
        await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(self.reader), os.fdopen(self.rfd, "rb", 0))
        self.wt, _ = await loop.connect_write_pipe(asyncio.Protocol, os.fdopen(self.wfd, "wb", 0))

    async def send(self, data: str) -> None:
        assert self.wt is not None
        self.wt.write(data.encode() + b"\0")

    async def recv(self) -> str:
        assert self.reader is not None
        chunk = await self.reader.readuntil(b"\0")
        return chunk[:-1].decode()

    async def close(self) -> None:
        if self.wt:
            self.wt.close()


class _Ws:
    def __init__(self, url: str):
        self.url, self.ws = url, None

    async def open(self) -> None:
        import websockets
        self.ws = await websockets.connect(self.url, max_size=None, open_timeout=10, ping_interval=None)

    async def send(self, data: str) -> None:
        await self.ws.send(data)

    async def recv(self) -> str:
        m = await self.ws.recv()
        return m if isinstance(m, str) else m.decode()

    async def close(self) -> None:
        if self.ws:
            await self.ws.close()


class Cdp:
    """One browser-level CDP connection; flat sessions (sessionId on every message)."""

    def __init__(self, transport: Any):
        self.t = transport
        self.next_id = 0
        self.pending: dict[int, asyncio.Future] = {}
        self.handlers: list[Callable[[str, dict[str, Any], str | None], None]] = []
        self.task: asyncio.Task | None = None
        self.closed = asyncio.Event()

    async def start(self) -> None:
        await self.t.open()
        self.task = asyncio.create_task(self._pump())

    async def _pump(self) -> None:
        try:
            while True:
                msg = json.loads(await self.t.recv())
                if "id" in msg:
                    fut = self.pending.pop(msg["id"], None)
                    if fut and not fut.done():
                        if "error" in msg:
                            fut.set_exception(CdpError(msg["error"].get("code", 0), msg["error"].get("message", "")))
                        else:
                            fut.set_result(msg.get("result", {}))
                else:
                    for h in list(self.handlers):
                        try:
                            h(msg.get("method", ""), msg.get("params", {}), msg.get("sessionId"))
                        except Exception:  # a handler bug must never kill the pump
                            pass
        except Exception:
            pass
        finally:
            self.closed.set()
            for f in self.pending.values():
                if not f.done():
                    f.set_exception(CdpError(-1, "browser connection closed"))
            self.pending.clear()

    async def send(self, method: str, params: dict[str, Any] | None = None, session: str | None = None,
                   timeout: float = 30.0) -> dict[str, Any]:
        if self.closed.is_set():
            raise CdpError(-1, "browser connection closed")
        self.next_id += 1
        mid = self.next_id
        fut = asyncio.get_running_loop().create_future()
        self.pending[mid] = fut
        msg: dict[str, Any] = {"id": mid, "method": method, "params": params or {}}
        if session:
            msg["sessionId"] = session
        await self.t.send(json.dumps(msg))
        try:
            return await asyncio.wait_for(fut, timeout)
        except asyncio.TimeoutError:
            self.pending.pop(mid, None)
            raise ToolError("timeout", f"{method} did not answer within {timeout:.0f}s") from None

    async def close(self) -> None:
        if self.task:
            self.task.cancel()
        await self.t.close()


# ---------------------------------------------------------------------------------------------- tabs
class Tab:
    def __init__(self, tid: str, target_id: str):
        self.id, self.target_id = tid, target_id
        self.session: str | None = None
        self.main_frame: str | None = None
        self.ctx: int | None = None          # execution context of the `vixi` isolated world in the main frame
        self.opened = False                  # opened by Vixi
        self.group: str | None = None        # tab group (metadata only): None = the default "Vixi" for a tab Vixi opened, "" = ungrouped
        self.console: list[dict[str, Any]] = []
        self.errors: list[dict[str, Any]] = []
        self.net: dict[str, dict[str, Any]] = {}
        self.dialog: dict[str, Any] | None = None
        self.loads = 0
        self.navigating = False              # main frame started a navigation that has not reached DOMContentLoaded
        self.dcl = 0                         # DOMContentLoaded count (a click settles on this, not on full load)
        self.load_evt = asyncio.Event()
        self.drag_data: dict[str, Any] | None = None   # Input.dragIntercepted payload of the drag in progress
        self.cseq = 0                        # console entry ids (console since=)
        self.nseq = 0                        # request ids in order (network since=)
        self.net_at = 0.0                    # monotonic time of the last network event (wait network_idle)


_SECRET_Q = re.compile(r"([?&](?:token|access_token|key|api_key|apikey|sig|signature|auth|code|password|secret)=)[^&#]*", re.I)


def _redact_url(u: str) -> str:
    return _SECRET_Q.sub(r"\1•••", u or "")


class ManagedChrome:
    """The `browser.*` tools on a Chrome that Vixi launched with its own profile (no extension)."""

    name = "vixi-chrome"

    def __init__(self, profile_dir: str | Path | None = None, executable: str | None = None, headless: bool = False,
                 transport: str = "pipe", window_size: tuple[int, int] = (1280, 900), extra_args: list[str] | None = None,
                 download_dir: str | Path | None = None):
        self.profile = Path(profile_dir) if profile_dir else default_profile_dir()
        self.exe = executable
        self.headless = headless
        self.transport = transport
        self.window_size = window_size
        self.extra_args = list(extra_args or [])
        self.proc: asyncio.subprocess.Process | None = None
        self.cdp: Cdp | None = None
        self.tabs: dict[str, Tab] = {}           # our short id -> Tab
        self.group_colors: dict[str, str] = {DEFAULT_GROUP: "red"}
        self.by_target: dict[str, Tab] = {}
        self.by_session: dict[str, Tab] = {}
        self.seq = 0
        self.agent_src = PAGE_JS_PATH.read_text()
        self._overlay_src: str | None = None     # tools/vixi_overlay.js, read on the first AI cursor
        self._lock = asyncio.Lock()
        self.launched_at: float | None = None
        self.launch_s: float | None = None
        self.version: str | None = None
        self.new_tabs: list[str] = []
        self.upload_dirs: list[Path] = []
        self.rec: dict[str, dict[str, Any]] = {}      # tab id -> recording (browser.record): small frames of a run
        # Downloads land in the user's own Downloads folder (like the extension); guid -> entry
        self.download_dir = Path(download_dir) if download_dir else Path.home() / "Downloads"
        self.downloads: dict[str, dict[str, Any]] = {}
        self.download_evt = asyncio.Event()

    # ------------------------------------------------------------------ lifecycle
    def _args(self) -> list[str]:
        w, h = self.window_size
        a = [f"--user-data-dir={self.profile}", "--no-first-run", "--no-default-browser-check",
             "--disable-features=ChromeWhatsNewUI,PrivacySandboxSettings4", "--disable-search-engine-choice-screen",
             f"--window-size={w},{h}",
             # no --remote-allow-origins: pipe mode has no socket, and our port-mode client sends no Origin header,
             # so web pages (Origin null / http) can never open the loopback DevTools socket.
             # Vixi's tabs work in the background: without these Chrome throttles hidden tabs (timers, frames), so
             # input and load events of a background tab wait seconds for the next frame.
             "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
             "--disable-backgrounding-occluded-windows", "--disable-ipc-flooding-protection"]
        a.append("--remote-debugging-pipe" if self.transport == "pipe" else "--remote-debugging-port=0")
        if self.headless:
            a.append("--headless=new")
        return a + self.extra_args + ["about:blank"]

    async def ensure(self) -> None:
        if self.cdp and not self.cdp.closed.is_set():
            return
        async with self._lock:
            if self.cdp and not self.cdp.closed.is_set():
                return
            await self._connect()

    async def _connect(self) -> None:
        self.tabs.clear(), self.by_target.clear(), self.by_session.clear()
        t0 = time.perf_counter()
        self.profile.mkdir(parents=True, exist_ok=True)
        with contextlib.suppress(OSError):
            os.chmod(self.profile, 0o700)
        if self.transport == "port" and (ws := self._existing_ws()):
            with contextlib.suppress(Exception):
                self.cdp = Cdp(_Ws(ws))
                await self.cdp.start()
                await self._after_connect(t0)
                return
        exe = self.exe or find_chrome()
        if not exe:
            raise ToolError("not_allowed", "No Chrome, Chromium, Edge or Brave is installed on this computer. Install "
                                           "Google Chrome, then try again.")
        if (self.profile / "SingletonLock").is_symlink() and self.transport == "pipe":
            # A Vixi Chrome window left open by an earlier node (or opened by hand) owns the profile: a second launch
            # would only hand the URL to it and exit, so the pipe would never connect.
            pid = os.readlink(self.profile / "SingletonLock").rsplit("-", 1)[-1]
            if pid.isdigit() and _alive(int(pid)):
                raise ToolError("busy", "The Vixi Chrome window is already open without Vixi attached. Close it and try "
                                        "again (Vixi reopens it with your sign-ins).")
        if self.transport == "pipe":
            r1, w1 = os.pipe()   # we write -> chrome reads on fd 3
            r2, w2 = os.pipe()   # chrome writes on fd 4 -> we read

            # Chrome reads commands on fd 3 and writes on fd 4. subprocess can only keep fds at their own numbers,
            # so a POSIX shell moves our pipe ends there and execs Chrome (nothing else inherits them).
            self.proc = await asyncio.create_subprocess_exec(
                "/bin/sh", "-c", f'exec "$0" "$@" 3<&{r1} 4>&{w2} {r1}<&- {w2}>&-', exe, *self._args(),
                stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
                pass_fds=(r1, w2), start_new_session=True)
            os.close(r1), os.close(w2)
            self.cdp = Cdp(_Pipe(r2, w1))
            await self.cdp.start()
        else:
            with contextlib.suppress(FileNotFoundError):
                (self.profile / "DevToolsActivePort").unlink()
            self.proc = await asyncio.create_subprocess_exec(
                exe, *self._args(), stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL, start_new_session=True)
            ws = None
            for _ in range(200):
                if (ws := self._existing_ws()):
                    break
                await asyncio.sleep(0.05)
            if not ws:
                raise ToolError("timeout", "Chrome did not open its DevTools port")
            self.cdp = Cdp(_Ws(ws))
            await self.cdp.start()
        await self._after_connect(t0)

    def _existing_ws(self) -> str | None:
        f = self.profile / "DevToolsActivePort"
        try:
            port, path = f.read_text().split("\n")[:2]
        except (OSError, ValueError):
            return None
        return f"ws://127.0.0.1:{port.strip()}{path.strip()}"

    async def _after_connect(self, t0: float) -> None:
        assert self.cdp
        self.cdp.handlers.append(self._on_event)
        v = await self.cdp.send("Browser.getVersion", timeout=15)
        self.version = v.get("product")
        await self.cdp.send("Target.setDiscoverTargets", {"discover": True})
        with contextlib.suppress(CdpError):
            self.download_dir.mkdir(parents=True, exist_ok=True)
            await self.cdp.send("Browser.setDownloadBehavior", {"behavior": "allow", "downloadPath": str(self.download_dir),
                                                                "eventsEnabled": True})
        for t in (await self.cdp.send("Target.getTargets"))["targetInfos"]:
            if t["type"] == "page":
                self._tab_for(t["targetId"])
        self.launched_at = time.time()
        self.launch_s = round(time.perf_counter() - t0, 3)

    async def close(self) -> None:
        if self.cdp and not self.cdp.closed.is_set():
            with contextlib.suppress(Exception):
                await self.cdp.send("Browser.close", timeout=5)
        if self.cdp:
            await self.cdp.close()
        if self.proc and self.proc.returncode is None:
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self.proc.wait(), 5)
            if self.proc.returncode is None:
                self.proc.kill()
                await self.proc.wait()
        self.cdp = None
        for d in self.upload_dirs:
            shutil.rmtree(d, ignore_errors=True)
        self.upload_dirs.clear()

    # ------------------------------------------------------------------ events
    def _tab_for(self, target_id: str) -> Tab:
        t = self.by_target.get(target_id)
        if t is None:
            self.seq += 1
            t = Tab(f"{TAB_PREFIX}{self.seq}", target_id)   # "vc1": never a Safari "1:2" id, so a node with both routes by tab
            self.tabs[t.id], self.by_target[target_id] = t, t
        return t

    def _on_event(self, method: str, p: dict[str, Any], session: str | None) -> None:
        if method == "Target.targetCreated" and p["targetInfo"]["type"] == "page":
            t = self._tab_for(p["targetInfo"]["targetId"])
            self.new_tabs.append(t.id)
            return
        if method == "Target.targetDestroyed":
            t = self.by_target.pop(p["targetId"], None)
            if t:
                self.tabs.pop(t.id, None)
                if t.session:
                    self.by_session.pop(t.session, None)
            return
        if method == "Browser.downloadWillBegin":
            self.downloads[p["guid"]] = {"id": p["guid"], "url": _redact_url(p.get("url", ""))[:1000],
                                         "filename": p.get("suggestedFilename"), "state": "in_progress",
                                         "path": str(self.download_dir / (p.get("suggestedFilename") or "")),
                                         "started": time.time()}
            self.download_evt.set()
            return
        if method == "Browser.downloadProgress":
            if (e := self.downloads.get(p.get("guid", ""))):
                e["received"], e["total"] = p.get("receivedBytes"), p.get("totalBytes")
                if p.get("state") in ("completed", "canceled"):
                    e["state"] = "complete" if p["state"] == "completed" else "canceled"
                self.download_evt.set()
            return
        if method == "Target.detachedFromTarget":
            t = self.by_session.pop(p.get("sessionId", ""), None)
            if t:
                t.session, t.ctx = None, None
            return
        tab = self.by_session.get(session or "")
        if tab is None:
            return
        if method == "Runtime.executionContextCreated":
            c = p["context"]
            aux = c.get("auxData") or {}
            if c.get("name") == WORLD and aux.get("frameId") == tab.main_frame:
                tab.ctx = c["id"]
        elif method in ("Runtime.executionContextsCleared",):
            tab.ctx = None
        elif method == "Runtime.executionContextDestroyed":
            if p.get("executionContextId") == tab.ctx:
                tab.ctx = None
        elif method == "Page.frameNavigated" and not p["frame"].get("parentId"):
            tab.main_frame = p["frame"]["id"]
        elif method == "Page.frameRequestedNavigation" and p.get("frameId") == tab.main_frame:
            tab.navigating = True
        elif method == "Page.frameStartedNavigating" and p.get("frameId") == tab.main_frame:
            tab.navigating = True
        elif method == "Page.domContentEventFired":
            tab.navigating = False
            tab.dcl += 1
            tab.load_evt.set()
        elif method == "Page.loadEventFired":
            tab.loads += 1
            tab.load_evt.set()
        elif method == "Page.javascriptDialogOpening":
            tab.dialog = {"type": p.get("type"), "message": p.get("message", "")[:2000],
                          "default": p.get("defaultPrompt", "")}
        elif method == "Page.javascriptDialogClosed":
            tab.dialog = None
        elif method == "Input.dragIntercepted":
            tab.drag_data = p.get("data")
        elif method == "Runtime.consoleAPICalled":
            args = [a.get("value", a.get("description", "")) for a in p.get("args", [])]
            tab.cseq += 1
            tab.console.append({"id": tab.cseq, "level": p.get("type"), "text": " ".join(str(x) for x in args)[:2000],
                                "ts": p.get("timestamp")})
            del tab.console[:-BUF]
        elif method == "Runtime.exceptionThrown":
            d = p.get("exceptionDetails", {})
            tab.errors.append({"text": (d.get("exception") or {}).get("description") or d.get("text", ""),
                               "url": _redact_url(d.get("url", "")), "line": d.get("lineNumber"), "ts": p.get("timestamp")})
            del tab.errors[:-BUF]
        elif method == "Network.requestWillBeSent":
            r = p["request"]
            tab.nseq += 1
            tab.net_at = time.monotonic()
            tab.net[p["requestId"]] = {"request_id": p["requestId"], "seq": tab.nseq, "method": r.get("method"),
                                       "url": _redact_url(r.get("url", ""))[:1000], "type": p.get("type"), "done": False}
            if len(tab.net) > BUF:
                tab.net.pop(next(iter(tab.net)))
        elif method == "Network.responseReceived":
            tab.net_at = time.monotonic()
            if (e := tab.net.get(p["requestId"])):
                e["status"] = p["response"].get("status")
                e["mime"] = p["response"].get("mimeType")
        elif method == "Network.loadingFinished":
            tab.net_at = time.monotonic()
            if (e := tab.net.get(p["requestId"])):
                e["done"] = True
        elif method == "Network.loadingFailed":
            tab.net_at = time.monotonic()
            if (e := tab.net.get(p["requestId"])):
                e["failed"] = p.get("errorText", "failed")
                e["done"] = True

    async def _attach(self, tab: Tab) -> str:
        assert self.cdp
        if tab.session:
            return tab.session
        r = await self.cdp.send("Target.attachToTarget", {"targetId": tab.target_id, "flatten": True})
        s = tab.session = r["sessionId"]
        self.by_session[s] = tab
        for m, prm in (("Page.enable", {}), ("Runtime.enable", {}), ("Network.enable", {}),
                       ("Emulation.setFocusEmulationEnabled", {"enabled": True}),
                       ("Page.addScriptToEvaluateOnNewDocument", {"source": self.agent_src, "worldName": WORLD})):
            await self.cdp.send(m, prm, session=s)
        ft = await self.cdp.send("Page.getFrameTree", session=s)
        tab.main_frame = ft["frameTree"]["frame"]["id"]
        return s

    # ------------------------------------------------------------------ helpers
    def _tab(self, a: dict[str, Any]) -> Tab:
        tid = a.get("tab")
        if tid is None or tid == "":
            if not self.tabs:
                raise ToolError("no_tab", "No tab is open in the Vixi Chrome window: open one with browser.open.")
            return list(self.tabs.values())[-1] if not self._active else self.tabs.get(self._active) or list(self.tabs.values())[-1]
        t = self.tabs.get(str(tid))
        if t is None:
            raise ToolError("no_tab", f"no tab {tid!r}; list the tabs again")
        return t

    _active: str | None = None

    async def _session(self, a: dict[str, Any]) -> tuple[Tab, str]:
        await self.ensure()
        tab = self._tab(a)
        s = await self._attach(tab)
        if tab.dialog and a.get("_tool") != "dialog":
            raise ToolError("dialog_open", f"The page shows a {tab.dialog['type']} dialog: {tab.dialog['message']!r}. "
                                           "Answer it with browser.dialog (accept / dismiss) first.")
        return tab, s

    async def _ctx(self, tab: Tab, s: str) -> int:
        assert self.cdp
        if tab.ctx is None:
            if not tab.main_frame:
                tab.main_frame = (await self.cdp.send("Page.getFrameTree", session=s))["frameTree"]["frame"]["id"]
            r = await self.cdp.send("Page.createIsolatedWorld", {"frameId": tab.main_frame, "worldName": WORLD}, session=s)
            tab.ctx = r["executionContextId"]
        return tab.ctx

    async def _eval_ctx(self, tab: Tab, s: str, expr: str, timeout: float) -> Any:
        assert self.cdp
        for attempt in range(3):
            ctx = await self._ctx(tab, s)
            try:
                r = await self.cdp.send("Runtime.evaluate", {"expression": expr, "contextId": ctx, "returnByValue": True,
                                                             "awaitPromise": True}, session=s, timeout=timeout)
            except CdpError as e:
                if "context" in e.message.lower() and attempt < 2:
                    tab.ctx = None
                    await asyncio.sleep(0.15)
                    continue
                raise _tool_error(e.message) from None
            if "exceptionDetails" in r:
                d = r["exceptionDetails"]
                msg = (d.get("exception") or {}).get("description") or d.get("text", "script error")
                if "__hermesAgent" in msg and attempt < 2:
                    await self.cdp.send("Runtime.evaluate", {"expression": self.agent_src, "contextId": ctx}, session=s)
                    continue
                raise _tool_error(msg[:1000])
            return r.get("result", {}).get("value")
        raise ToolError("invalid", "the page kept navigating; try again")

    async def agent(self, tab: Tab, s: str, fn: str, args: dict[str, Any], timeout: float = 30.0) -> dict[str, Any]:
        expr = (f"(typeof window.__hermesAgent==='undefined'?(()=>{{throw new Error('__hermesAgent missing')}})():"
                f"Promise.resolve(window.__hermesAgent.{fn}({json.dumps(json.dumps(args))})))")
        raw = await self._eval_ctx(tab, s, expr, timeout)
        res = json.loads(raw) if isinstance(raw, str) else raw
        if isinstance(res, dict) and isinstance(res.get("error"), dict):
            raise ToolError(res["error"].get("code", "invalid"), res["error"].get("message", ""))
        return res

    async def _wait_load(self, tab: Tab, since: int, timeout: float) -> None:
        end = time.monotonic() + timeout
        while tab.loads <= since and time.monotonic() < end:
            tab.load_evt.clear()
            with contextlib.suppress(asyncio.TimeoutError):
                await asyncio.wait_for(tab.load_evt.wait(), max(0.05, end - time.monotonic()))

    async def _page_info(self, tab: Tab, s: str) -> dict[str, Any]:
        assert self.cdp
        r = await self.cdp.send("Runtime.evaluate", {"expression": "[location.href, document.title]",
                                                     "returnByValue": True}, session=s, timeout=10)
        url, title = (r.get("result", {}).get("value") or ["", ""])
        return {"tab": tab.id, "url": url, "title": title}

    def _keys(self, a: dict[str, Any], *names: str) -> dict[str, Any]:
        return {k: a[k] for k in names if a.get(k) is not None}

    # ------------------------------------------------------------------ the AI cursor (tools/vixi_overlay.js, cursor ops only)
    async def _point(self, tab: Tab, s: str, spec: Any, timeout: float, scroll: bool = True) -> dict[str, Any] | None:
        """Where (viewport CSS px) and what a {ref} / {selector} / {x, y} spec points at; None when it points at nothing."""
        if not isinstance(spec, dict):
            return None
        if spec.get("ref") not in (None, "") or spec.get("selector"):
            r = await self.agent(tab, s, "resolve", {**self._keys(spec, "ref", "selector"), "scroll": scroll}, timeout)
            if isinstance(r.get("x"), (int, float)) and isinstance(r.get("y"), (int, float)):
                return {"x": r["x"], "y": r["y"], "name": r.get("name"), "secret": r.get("secret")}
            return None
        if isinstance(spec.get("x"), (int, float)) and isinstance(spec.get("y"), (int, float)):
            return {"x": spec["x"], "y": spec["y"]}
        return None

    async def _cursor(self, tab: Tab, s: str, kind: str, a: dict[str, Any], at: dict[str, Any] | None = None,
                      to: dict[str, Any] | None = None, wait: bool = True) -> None:
        """Glide the AI cursor to `at` with a plain-words label and wait for it to arrive, so the real input lands as the ripple
        does. Only cursor ops go to the page (no outline, no bar: this is Vixi's own window). Never fails the tool."""
        try:
            if self._overlay_src is None:
                self._overlay_src = OVERLAY_JS_PATH.read_text(encoding="utf-8")
            msg = cursor_message(kind, a, at, to)
            expr = ("(()=>{try{if(!window.__vixiOverlay){" + self._overlay_src + "\n}"
                    "var o=window.__vixiOverlay;var r=o&&o.apply(" + json.dumps(msg) + ");return (r&&r.ms)||0;}catch(e){return 0;}})()")
            ms = await self._eval_ctx(tab, s, expr, 4.0)
            if wait and isinstance(ms, (int, float)) and ms > 0:
                await asyncio.sleep(min(ms / 1000, MAX_GLIDE_S))
        except Exception:  # noqa: BLE001 - the cursor is decoration: never fail the tool over it
            pass

    async def _aim(self, tab: Tab, s: str, kind: str, a: dict[str, Any], timeout: float, *, spec: Any = None, scroll: bool = True,
                   wait: bool = True) -> None:
        """Locate what the call touches, then show the cursor on it (drag: from `spec`, to `a["to"]` or dx / dy)."""
        try:
            at = await self._point(tab, s, a if spec is None else spec, timeout, scroll)
            to = None
            if kind == "drag" and at:
                if isinstance(a.get("to"), dict):
                    to = await self._point(tab, s, a["to"], timeout, False)
                elif isinstance(a.get("dx"), (int, float)) or isinstance(a.get("dy"), (int, float)):
                    to = {"x": at["x"] + (a.get("dx") or 0), "y": at["y"] + (a.get("dy") or 0)}
        except (ToolError, CdpError, asyncio.TimeoutError):
            at = to = None  # nothing to point at (the tool reports its own error): label only
        await self._cursor(tab, s, kind, a, at, to, wait)

    # ------------------------------------------------------------------ dispatch
    async def invoke(self, tool: str, args: dict[str, Any], timeout_s: float = 30.0) -> Any:
        fn = getattr(self, f"t_{tool}", None)
        if fn is None:
            raise ToolError("unknown_tool", f"the Vixi Chrome window does not provide browser.{tool}")
        a = dict(args or {})
        a["_tool"] = tool
        still = asyncio.ensure_future(self._still(a)) if tool != "wait" and a.get("live") is not True else None
        try:
            res = await fn(a, timeout_s)
        except CdpError as e:
            raise _tool_error(e.message) from None
        else:
            if tool in FRAME_TOOLS and a.get("tab") not in (None, "") and (r := self.rec.get(str(a["tab"]))) and not r["stopped"]:
                with contextlib.suppress(Exception):     # a frame is a bonus: never fail the step over it
                    await self._snap(self.tabs[str(a["tab"])], tool)
            return res
        finally:
            if still is not None:
                still.cancel()

    async def _still(self, a: dict[str, Any]) -> None:
        """A step still running after STILL_AFTER_S says "Still working…" at the cursor's rest, repeated while it lasts. Decoration."""
        try:
            await asyncio.sleep(STILL_AFTER_S)
            while True:
                tab, s = await self._session(a)
                await self._cursor(tab, s, "stillWorking", a, wait=False)
                await asyncio.sleep(STILL_EVERY_S)
        except Exception:  # noqa: BLE001 - incl. cancellation when the step ends; the cursor is decoration
            return

    async def diagnose(self) -> dict[str, Any]:
        exe = self.exe or find_chrome()
        return {"supported": True, "chrome": exe, "profile": str(self.profile), "transport": self.transport,
                "running": bool(self.cdp and not self.cdp.closed.is_set()), "version": self.version,
                "fixes": [] if exe else ["Install Google Chrome (or Chromium / Edge / Brave)."]}

    # ------------------------------------------------------------------ tab tools
    async def t_tabs(self, a, timeout):
        await self.ensure()
        assert self.cdp
        infos = {t["targetId"]: t for t in (await self.cdp.send("Target.getTargets"))["targetInfos"] if t["type"] == "page"}
        rows = []
        focused = None
        for tab in list(self.tabs.values()):
            i = infos.get(tab.target_id)
            if not i:
                continue
            win = await self._window_of(tab)
            if tab.id == self._active:
                focused = win
            rows.append({"tab": tab.id, "url": i.get("url"), "title": i.get("title"), "active": tab.id == self._active,
                         "hermes": tab.opened, "window": win, "pinned": False, "audible": None, "group": self._group_of(tab)})
        groups: dict[str, dict[str, Any]] = {}
        for r in rows:
            if r["group"]:
                g = groups.setdefault(r["group"], {"name": r["group"], "color": self.group_colors.get(r["group"], "grey"), "tabs": []})
                g["tabs"].append(r["tab"])
        return {"browser": "vixi-chrome", "tabs": rows, "groups": list(groups.values()), "focused_window": focused,
                "note": "Groups are Vixi's own bookkeeping (the DevTools protocol has no tab strip groups): tabs Vixi opened are in \"Vixi\"; "
                        "group / ungroup (user_browser_tab_action) and open with group change them."}

    def _group_of(self, tab: Tab) -> str | None:
        if tab.group is not None:
            return tab.group or None
        return DEFAULT_GROUP if tab.opened else None

    async def _window_of(self, tab: Tab) -> str | None:
        assert self.cdp
        try:
            return str((await self.cdp.send("Browser.getWindowForTarget", {"targetId": tab.target_id}, timeout=5))["windowId"])
        except CdpError:
            return None

    async def t_open(self, a, timeout):
        await self.ensure()
        assert self.cdp
        url = str(a.get("url") or "about:blank")
        r = await self.cdp.send("Target.createTarget", {"url": "about:blank", "background": not a.get("active")})
        tab = self._tab_for(r["targetId"])
        tab.opened = True
        if a.get("group") not in (None, ""):
            tab.group = str(a["group"]).strip()[:60] or None
        self._active = tab.id
        s = await self._attach(tab)
        if url != "about:blank":
            since = tab.loads
            nav = await self.cdp.send("Page.navigate", {"url": url}, session=s)
            if nav.get("errorText"):
                if load_failed(nav["errorText"]):
                    raise ToolError("page_load_failed", f"{PAGE_LOAD_FAILED} ({nav['errorText']})")
                return {**await self._page_info(tab, s), "error_text": nav["errorText"]}
            await self._wait_load(tab, since, min(timeout, LOAD_TIMEOUT_S))
        return await self._page_info(tab, s)

    async def t_close(self, a, timeout):
        tab, _ = await self._session(a)
        assert self.cdp
        await self.cdp.send("Target.closeTarget", {"targetId": tab.target_id})
        return {"closed": True}

    async def t_activate(self, a, timeout):
        tab, _ = await self._session(a)
        assert self.cdp
        await self.cdp.send("Target.activateTarget", {"targetId": tab.target_id})
        self._active = tab.id
        return {"tab": tab.id}

    async def t_navigate(self, a, timeout):
        tab, s = await self._session(a)
        assert self.cdp
        await self._cursor(tab, s, "navigate", a, wait=False)
        since = tab.loads
        act = a.get("action")
        if a.get("url"):
            nav = await self.cdp.send("Page.navigate", {"url": str(a["url"])}, session=s)
            if nav.get("errorText"):
                if load_failed(nav["errorText"]):
                    raise ToolError("page_load_failed", f"{PAGE_LOAD_FAILED} ({nav['errorText']})")
                return {**await self._page_info(tab, s), "error_text": nav["errorText"]}
        elif act == "reload":
            await self.cdp.send("Page.reload", {"ignoreCache": bool(a.get("hard"))}, session=s)
        elif act in ("back", "forward"):
            h = await self.cdp.send("Page.getNavigationHistory", session=s)
            i = h["currentIndex"] + (-1 if act == "back" else 1)
            if not 0 <= i < len(h["entries"]):
                return {**await self._page_info(tab, s), "note": f"no {act} history"}
            await self.cdp.send("Page.navigateToHistoryEntry", {"entryId": h["entries"][i]["id"]}, session=s)
        else:
            raise ToolError("invalid", "pass url or action (back / forward / reload)")
        await self._wait_load(tab, since, min(timeout, LOAD_TIMEOUT_S))
        self._active = tab.id
        return await self._page_info(tab, s)

    # ------------------------------------------------------------------ page agent tools
    async def _passthrough(self, fn: str, a: dict[str, Any], timeout: float, *keys: str) -> dict[str, Any]:
        tab, s = await self._session(a)
        res = await self.agent(tab, s, fn, self._keys(a, *keys), timeout)
        return {"tab": tab.id, **res} if isinstance(res, dict) else {"tab": tab.id, "value": res}

    async def _look(self, a: dict[str, Any], kind: str) -> None:
        """"Reading the page" / "Looking at the page" ... next to the AI cursor for a step that only looks (no pointer move)."""
        try:
            tab, s = await self._session(a)
            await self._cursor(tab, s, kind, a, wait=False)
        except Exception:  # noqa: BLE001 - decoration
            pass

    async def t_snapshot(self, a, timeout):
        await self._look(a, "reading")
        return await self._passthrough("snapshot", {"max_chars": 20000, **a}, timeout, "max_chars", "ref", "selector", "filter", "depth")

    async def t_text(self, a, timeout):
        await self._look(a, "reading")
        return await self._passthrough("text", {"max_chars": 40000, **a}, timeout, "max_chars", "ref", "selector", "offset", "main")

    async def t_select(self, a, timeout):
        tab, s = await self._session(a)
        await self._aim(tab, s, "select", a, timeout)
        return await self._passthrough("select", a, timeout, "ref", "selector", "value", "label")

    @staticmethod
    def _wheel_of(a: dict[str, Any]) -> tuple[float, float] | None:
        """(dx, dy) CSS px of a scroll with a point: `amount` wheel ticks of 100 px (default 3) in `direction`, or dx / dy."""
        dx, dy = a.get("dx"), a.get("dy")
        if isinstance(dx, (int, float)) or isinstance(dy, (int, float)):
            return float(dx or 0), float(dy or 0)
        px = float(a.get("amount") or 3) * 100
        return {"down": (0.0, px), "up": (0.0, -px), "right": (px, 0.0), "left": (-px, 0.0)}.get(str(a.get("direction")))

    async def t_scroll(self, a, timeout):
        tab, s = await self._session(a)
        await self._aim(tab, s, "scroll", a, timeout, scroll=False, wait=False)
        wheel = self._wheel_of(a) if (a.get("ref") is None and not a.get("selector") and isinstance(a.get("x"), (int, float))
                                     and isinstance(a.get("y"), (int, float))) else None
        if wheel:    # a real wheel at the point (pages that listen to it, virtual lists, maps), then the pane's position
            assert self.cdp
            await self.cdp.send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": a["x"], "y": a["y"],
                                                             "deltaX": wheel[0], "deltaY": wheel[1]}, session=s)
            await asyncio.sleep(0.16)
            res = await self._passthrough("scroll", {"x": a["x"], "y": a["y"], "dy": 0}, timeout, "x", "y", "dy")
            return {**res, "wheel": True}
        res = await self._passthrough("scroll", a, timeout, "ref", "selector", "direction", "dy", "dx", "to", "x", "y", "amount")
        # Let the page's own scroll handlers run (infinite lists append on the next frames) before the agent looks again.
        assert self.cdp
        with contextlib.suppress(CdpError, asyncio.TimeoutError, ToolError):
            await self.cdp.send("Runtime.evaluate", {"expression": "new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(r,50))))",
                                                     "awaitPromise": True}, session=s, timeout=1.5)
        return res

    async def t_find(self, a, timeout):
        await self._look(a, "searching")
        return await self._passthrough("find", a, timeout, "text", "query", "case_sensitive", "limit", "select")

    async def t_form_input(self, a, timeout):
        if "value" not in a or a.get("value") is None:
            raise ToolError("invalid", "value is required (text, number, true / false, or a list for a multi-select)")
        if a.get("ref") is None and not a.get("selector"):
            raise ToolError("invalid", "pass ref (from a snapshot or find) or selector")
        tab, s = await self._session(a)
        await self._aim(tab, s, "type" if isinstance(a["value"], (str, int, float)) and not isinstance(a["value"], bool) else "click", a, timeout)
        return await self._passthrough("form_input", a, timeout, "ref", "selector", "value")

    async def t_dom(self, a, timeout):
        if a.get("mode") != "box":  # "box" is the live view's own measuring, not a step
            await self._look(a, "looking")
        return await self._passthrough("dom", a, timeout, "ref", "selector", "mode", "max_chars", "offset", "properties", "limit")

    async def t_storage(self, a, timeout):
        return await self._passthrough("storage", a, timeout, "kind", "keys", "limit")

    async def t_drag(self, a, timeout):
        """Trusted drag: the mouse presses on `from`, moves and releases on `to` (or dx / dy away). A page that starts an HTML5
        drag gets the real drag events (Input.setInterceptDrags); sliders, handles and pointer-based lists get a real pointer."""
        tab, s = await self._session(a)
        assert self.cdp
        pa = await self._point(tab, s, a.get("from"), timeout)
        if pa is None:
            raise ToolError("invalid", "from is required: {ref}, {selector} or {x, y}")
        if isinstance(a.get("to"), dict):
            pb = await self._point(tab, s, a["to"], timeout, False)
        elif isinstance(a.get("dx"), (int, float)) or isinstance(a.get("dy"), (int, float)):
            pb = {"x": pa["x"] + (a.get("dx") or 0), "y": pa["y"] + (a.get("dy") or 0)}
        else:
            raise ToolError("invalid", "pass to ({ref}, {selector} or {x, y}), or dx / dy")
        if pb is None:
            raise ToolError("no_element", "the drag target (to) points at nothing: take a new snapshot")
        await self._cursor(tab, s, "drag", a, pa, pb)
        n = a.get("steps")
        steps = max(2, min(int(n) if isinstance(n, (int, float)) and not isinstance(n, bool) else 10, 40))
        tab.drag_data = None
        send = self.cdp.send
        with contextlib.suppress(CdpError):
            await send("Input.setInterceptDrags", {"enabled": True}, session=s)
        try:
            await send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": pa["x"], "y": pa["y"]}, session=s)
            await send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": pa["x"], "y": pa["y"], "button": "left", "buttons": 1, "clickCount": 1}, session=s)
            for i in range(1, steps + 1):
                await send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": pa["x"] + (pb["x"] - pa["x"]) * i / steps,
                                                        "y": pa["y"] + (pb["y"] - pa["y"]) * i / steps, "button": "left", "buttons": 1}, session=s)
                if i == 1:
                    await asyncio.sleep(0.04)            # let dragIntercepted arrive
            data = tab.drag_data
            if data:
                for typ in ("dragEnter", "dragOver", "drop"):
                    await send("Input.dispatchDragEvent", {"type": typ, "x": pb["x"], "y": pb["y"], "data": data}, session=s)
            await send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": pb["x"], "y": pb["y"], "button": "left", "buttons": 0, "clickCount": 1}, session=s)
        finally:
            with contextlib.suppress(CdpError):
                await send("Input.setInterceptDrags", {"enabled": False}, session=s)
        return {"dragged": True, "mode": "html5" if data else "pointer", "from": {"x": round(pa["x"]), "y": round(pa["y"])},
                "to": {"x": round(pb["x"]), "y": round(pb["y"])}}

    async def t_upload(self, a, timeout):
        files = a.get("files")
        if not isinstance(files, list) or not files:
            raise ToolError("invalid", "files is required: [{name, mime, data_b64}]")
        tab, s = await self._session(a)
        assert self.cdp
        if a.get("ref") is None and not a.get("selector") and isinstance(a.get("x"), (int, float)) and isinstance(a.get("y"), (int, float)):
            # A drop target by coordinates: the page agent fills the input at that point or fires the drop events.
            ids = []
            for f in files[:10]:
                b64 = str(f.get("data_b64") or "")
                if not b64:
                    raise ToolError("invalid", "each file needs data_b64")
                fid = f"u{int(time.time() * 1000):x}{len(ids)}"
                chunk = 600_000
                total = max(1, -(-len(b64) // chunk))
                nm, mime = str(f.get("name") or "file"), str(f.get("mime") or "application/octet-stream")
                for i in range(total):
                    await self.agent(tab, s, "put_file", {"id": fid, "name": nm, "mime": mime, "index": i, "total": total,
                                                          "data_b64": b64[i * chunk:(i + 1) * chunk]}, timeout)
                ids.append({"id": fid, "name": nm, "mime": mime})
            return await self.agent(tab, s, "upload", {"x": a["x"], "y": a["y"], "files": ids}, timeout)
        # Real files through DOM.setFileInputFiles (trusted, like a user picking them). Chrome reads them only when the
        # form is sent, so they stay until the browser closes (or a failed call).
        d = Path(tempfile.mkdtemp(prefix="vixi-upload-"))
        self.upload_dirs.append(d)
        try:
            paths = []
            for f in files[:10]:
                p = d / Path(str(f.get("name") or "file")).name
                p.write_bytes(base64.b64decode(str(f.get("data_b64") or "")))
                paths.append(str(p))
            sel = a.get("selector")
            if a.get("ref") is not None:
                sel = (await self.agent(tab, s, "dom", {"ref": a["ref"], "mode": "path"}, timeout)).get("path")
            doc = await self.cdp.send("DOM.getDocument", {"depth": 0}, session=s)
            root = doc["root"]["nodeId"]
            node = {}
            if isinstance(sel, str) and sel.strip():
                node = await self.cdp.send("DOM.querySelector", {"nodeId": root, "selector": sel}, session=s)
            if not node.get("nodeId"):
                # No (usable) target given: the page's only file input, as a person would pick it. Several: say so.
                found = (await self.cdp.send("DOM.querySelectorAll", {"nodeId": root, "selector": "input[type=file]"},
                                             session=s)).get("nodeIds") or []
                if len(found) != 1:
                    raise ToolError("no_element", "file input not found; pass the ref of the file input from a snapshot"
                                    if not found else f"{len(found)} file inputs on the page; pass the ref of the one to use")
                node = {"nodeId": found[0]}
            await self.cdp.send("DOM.setFileInputFiles", {"files": paths, "nodeId": node["nodeId"]}, session=s)
            return {"uploaded": [Path(p).name for p in paths]}
        except Exception:
            shutil.rmtree(d, ignore_errors=True)
            raise

    # ------------------------------------------------------------------ record (a filmstrip of a run; the cloud assembles the GIF)
    def _note_click(self, tab: Tab, x: float, y: float) -> None:
        r = self.rec.get(tab.id)
        if r and not r["stopped"]:
            r["click"] = {"x": round(x), "y": round(y)}

    async def _snap(self, tab: Tab, tool: str) -> dict[str, Any]:
        r = self.rec.get(tab.id)
        if not r or r["stopped"]:
            raise ToolError("invalid", "this tab is not recording: call record action=start first")
        assert self.cdp
        s = await self._attach(tab)
        m = await self.cdp.send("Page.getLayoutMetrics", session=s)
        vp = m.get("cssVisualViewport") or m["layoutViewport"]
        vw, vh = int(vp.get("clientWidth", 0)) or 1, int(vp.get("clientHeight", 0)) or 1
        sc = min(1.0, r["width"] / vw)
        shot = await self.cdp.send("Page.captureScreenshot", {"format": "jpeg", "quality": 50, "clip": {
            "x": vp.get("pageX", 0), "y": vp.get("pageY", 0), "width": vw, "height": vh, "scale": sc}}, session=s, timeout=15)
        f = {"index": 0, "data": shot["data"], "width": int(vw * sc), "height": int(vh * sc), "vw": vw, "vh": vh, "tool": tool,
             "at_ms": int((time.monotonic() - r["t0"]) * 1000)}
        if r.get("click"):
            f["click"], r["click"] = r["click"], None
        if len(r["frames"]) >= r["max"]:
            del r["frames"][len(r["frames"]) // 2]       # the first and last frames stay
        r["frames"].append(f)
        for i, x in enumerate(r["frames"]):
            x["index"] = i
        return f

    async def t_record(self, a, timeout):
        tab, _ = await self._session(a)
        act = a.get("action") or "status"
        r = self.rec.get(tab.id)

        def status() -> dict[str, Any]:
            return {"recording": bool(r and not r["stopped"]), "frames": len(r["frames"]) if r else 0,
                    **({"max": r["max"]} if r else {})}
        if act == "start":
            mx = a.get("max_frames")
            w = a.get("width")
            r = self.rec[tab.id] = {"frames": [], "t0": time.monotonic(), "stopped": False, "click": None,
                                    "max": max(2, min(int(mx) if isinstance(mx, (int, float)) and not isinstance(mx, bool) else 40, MAX_FRAMES)),
                                    "width": max(320, min(int(w) if isinstance(w, (int, float)) and not isinstance(w, bool) else 640, 1000))}
            await self._snap(tab, "start")
            return {**status(), "recording": True, "note": "Every step that changes the page now adds a frame. Call record action=export when done."}
        if act == "status":
            return status()
        if act == "clear":
            self.rec.pop(tab.id, None)
            return {"cleared": True}
        if r is None:
            raise ToolError("invalid", "this tab has no recording: call record action=start first")
        if act == "stop":
            r["stopped"] = True
            return {"recording": False, "frames": len(r["frames"])}
        if act == "frame":
            i = a.get("index")
            i = int(i) if isinstance(i, (int, float)) and not isinstance(i, bool) else 0
            if not 0 <= i < len(r["frames"]):
                raise ToolError("invalid", f"no frame {i} (there are {len(r['frames'])})")
            return dict(r["frames"][i])
        raise ToolError("invalid", "action must be start, stop, export, status or clear")

    async def t_wait(self, a, timeout):
        tab, s = await self._session(a)
        await self._cursor(tab, s, "waiting", a, wait=False)
        tmo = float(a.get("timeout_ms") or 10000) / 1000
        if a.get("network_idle"):
            t0 = time.monotonic()
            while True:
                pending = [e for e in tab.net.values() if not e.get("done")]
                quiet = not pending and time.monotonic() - max(tab.net_at, t0) > 0.6
                if quiet or time.monotonic() - t0 >= tmo:
                    out = {"found": quiet, "waited_ms": int((time.monotonic() - t0) * 1000), "inflight": len(pending)}
                    break
                await asyncio.sleep(0.1)
            rest = self._keys(a, "text", "selector", "gone")
            if out["found"] and rest:          # then the page conditions, in what is left of the time
                left = max(0.5, tmo - (time.monotonic() - t0))
                out = {**await self.agent(tab, s, "wait", {**rest, "timeout_ms": int(left * 1000)}, left + 5), "inflight": 0}
            return out
        if a.get("url_contains"):
            t0 = time.monotonic()
            while time.monotonic() - t0 < tmo:
                if str(a["url_contains"]) in (await self._page_info(tab, s))["url"]:
                    return {"found": True, "waited_ms": int((time.monotonic() - t0) * 1000)}
                await asyncio.sleep(0.1)
            return {"found": False, "waited_ms": int(tmo * 1000)}
        return await self.agent(tab, s, "wait", self._keys(a, "text", "selector", "ms", "timeout_ms", "gone"), tmo + 5)

    # ------------------------------------------------------------------ trusted input
    async def _settle(self, tab: Tab, s: str, since_dcl: int, new_before: int) -> dict[str, Any]:
        """After an input: short pause; if it started a navigation, wait (max 10 s) for the new DOM to be ready."""
        await asyncio.sleep(SETTLE_S)
        end = time.monotonic() + 10
        while time.monotonic() < end:
            if tab.navigating and tab.dcl == since_dcl:
                tab.load_evt.clear()
                with contextlib.suppress(asyncio.TimeoutError):
                    await asyncio.wait_for(tab.load_evt.wait(), 0.5)
                continue
            with contextlib.suppress(Exception):
                r = await self.cdp.send("Runtime.evaluate", {"expression": "document.readyState", "returnByValue": True},
                                        session=s, timeout=3)
                if r.get("result", {}).get("value") != "loading":
                    break
            tab.load_evt.clear()
            with contextlib.suppress(asyncio.TimeoutError):
                await asyncio.wait_for(tab.load_evt.wait(), 0.5)
        out = await self._page_info(tab, s)
        new = [t for t in self.new_tabs[new_before:] if t in self.tabs]
        if new:
            out["new_tabs"] = new
        return out

    async def _guard(self, tab: Tab, coro: Any) -> dict[str, Any] | None:
        """Run an input step; a JS dialog it opens blocks Chrome's answer until the dialog is handled, so return as soon
        as one shows ({"dialog": ...}) instead of hanging. The pending input finishes when browser.dialog answers it."""
        task = asyncio.ensure_future(coro)
        while not task.done():
            if tab.dialog:
                task.add_done_callback(lambda t: t.exception() if not t.cancelled() else None)
                return {"dialog": tab.dialog, "note": "The page opened a dialog: answer it with browser.dialog "
                                                      "(accept / dismiss, text for a prompt)."}
            await asyncio.wait({task}, timeout=0.05)
        task.result()
        return None

    async def _mouse(self, s: str, x: float, y: float, button: str = "left", count: int = 1, modifiers: int = 0) -> None:
        assert self.cdp
        await self.cdp.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y, "modifiers": modifiers}, session=s)
        for c in range(1, count + 1):
            for typ in ("mousePressed", "mouseReleased"):
                await self.cdp.send("Input.dispatchMouseEvent", {"type": typ, "x": x, "y": y, "button": button,
                                                                 "clickCount": c, "modifiers": modifiers}, session=s)

    async def t_click(self, a, timeout):
        tab, s = await self._session(a)
        modifiers = mod_mask(a.get("modifiers"))        # validated first: a bad name must not click
        n = a.get("clicks")
        count = max(1, min(3, int(n))) if isinstance(n, (int, float)) and not isinstance(n, bool) and n >= 1 else (2 if a.get("double") else 1)
        at: dict[str, Any] | None = None
        if a.get("x") is not None and a.get("y") is not None:
            x, y = float(a["x"]), float(a["y"])
            at = {"x": x, "y": y}
        else:
            if a.get("ref") is None and not a.get("selector"):
                raise ToolError("invalid", "pass ref, selector or x,y")
            r = await self.agent(tab, s, "resolve", self._keys(a, "ref", "selector"), timeout)
            x, y = r["x"], r["y"]
            at = {"x": x, "y": y, "name": r.get("name"), "secret": r.get("secret")}
        await self._cursor(tab, s, "click", a, at)
        since, nb = tab.dcl, len(self.new_tabs)
        self._note_click(tab, x, y)
        if (d := await self._guard(tab, self._mouse(s, x, y, str(a.get("button") or "left"), count, modifiers))):
            return {"clicked": True, "tab": tab.id, **d}
        return {"clicked": True, **await self._settle(tab, s, since, nb)}

    async def t_hover(self, a, timeout):
        tab, s = await self._session(a)
        assert self.cdp
        at: dict[str, Any] | None = None
        if a.get("x") is not None and a.get("y") is not None:
            x, y = float(a["x"]), float(a["y"])
            at = {"x": x, "y": y}
        else:
            r = await self.agent(tab, s, "resolve", self._keys(a, "ref", "selector"), timeout)
            x, y = r["x"], r["y"]
            at = {"x": x, "y": y, "name": r.get("name"), "secret": r.get("secret")}
        await self._cursor(tab, s, "hover", a, at)
        await self.cdp.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y}, session=s)
        await asyncio.sleep(min(float(a.get("duration_ms") or 400), 3000) / 1000)
        info = await self.agent(tab, s, "hover_info", self._keys(a, "ref", "selector"), timeout) \
            if (a.get("ref") is not None or a.get("selector")) else {}
        return {"hovered": True, **info}

    async def _press(self, s: str, spec: str) -> None:
        assert self.cdp
        mods, p, cmds = parse_key(spec)
        down = {**p, "type": "keyDown" if "text" in p else "rawKeyDown"}
        if cmds:
            down["commands"] = cmds
        await self.cdp.send("Input.dispatchKeyEvent", down, session=s)
        await self.cdp.send("Input.dispatchKeyEvent", {**{k: v for k, v in p.items() if k not in ("text", "unmodifiedText")},
                                                       "type": "keyUp"}, session=s)

    async def _press_seq(self, s: str, keys: list[str], repeat: int) -> None:
        for _ in range(repeat):
            for k in keys:
                await self._press(s, k)

    async def t_press(self, a, timeout):
        tab, s = await self._session(a)
        keys = key_sequence(a.get("key"))
        for k in keys:
            parse_key(k)       # validate every key before pressing any
        n = a.get("repeat")
        repeat = max(1, min(100, int(n))) if isinstance(n, (int, float)) and not isinstance(n, bool) else 1
        await self._cursor(tab, s, "press", a, wait=False)
        since, nb = tab.dcl, len(self.new_tabs)
        extra = {"repeat": repeat} if repeat > 1 else {}
        if (d := await self._guard(tab, self._press_seq(s, keys, repeat))):
            return {"pressed": True, "tab": tab.id, **extra, **d}
        return {"pressed": True, **extra, **await self._settle(tab, s, since, nb)}

    async def t_type(self, a, timeout):
        tab, s = await self._session(a)
        assert self.cdp
        clear = a.get("clear", True) is not False
        await self._aim(tab, s, "type", a, timeout)
        await self.agent(tab, s, "focus", {**self._keys(a, "ref", "selector"), "clear": clear}, timeout)
        text = str(a.get("text") or "")
        if text:
            await self.cdp.send("Input.insertText", {"text": text}, session=s)
        out: dict[str, Any] = {"typed": True}
        if a.get("submit"):
            since, nb = tab.dcl, len(self.new_tabs)
            if (d := await self._guard(tab, self._press(s, "Enter"))):
                return {**out, "tab": tab.id, **d}
            out.update(await self._settle(tab, s, since, nb))
        return out

    # ------------------------------------------------------------------ CDP-only tools
    async def t_screenshot(self, a, timeout):
        tab, s = await self._session(a)
        assert self.cdp
        if a.get("live") is not True:
            await self._cursor(tab, s, "viewing", a, wait=False)
        p: dict[str, Any] = {"format": "jpeg", "quality": 70}
        if a.get("full_page"):
            p["captureBeyondViewport"] = True
            m = await self.cdp.send("Page.getLayoutMetrics", session=s)
            cs = m.get("cssContentSize") or m["contentSize"]
            p["clip"] = {"x": 0, "y": 0, "width": cs["width"], "height": min(cs["height"], 8000), "scale": 1}
        elif isinstance(a.get("clip"), dict):
            c = a["clip"]
            # a zoom: enlarged to about 900 px wide (at most 3x) unless `scale` says otherwise
            zoom = min(3.0, max(1.0, 900 / max(1.0, float(c["width"]))))
            p["clip"] = {"x": c.get("x", 0), "y": c.get("y", 0), "width": c["width"], "height": c["height"], "scale": zoom}
        elif a.get("ref") is not None or a.get("selector"):
            b = await self.agent(tab, s, "dom", {**self._keys(a, "ref", "selector"), "mode": "box"}, timeout)
            box = b.get("box") or b
            p["clip"] = {"x": box.get("x", 0), "y": box.get("y", 0), "width": max(1, box.get("width", 1)),
                         "height": max(1, box.get("height", 1)), "scale": 1}
        sc = a.get("scale")
        if isinstance(sc, (int, float)) and not isinstance(sc, bool):
            if "clip" not in p:    # the visible part at `scale` pixels per CSS pixel
                mm = await self.cdp.send("Page.getLayoutMetrics", session=s)
                v0 = mm.get("cssVisualViewport") or mm["layoutViewport"]
                p["clip"] = {"x": v0.get("pageX", 0), "y": v0.get("pageY", 0), "width": v0.get("clientWidth", 0), "height": v0.get("clientHeight", 0), "scale": 1}
            p["clip"]["scale"] = min(4.0, max(0.1, float(sc)))
        data = None
        m = await self.cdp.send("Page.getLayoutMetrics", session=s)
        vp = m.get("cssVisualViewport") or m["layoutViewport"]
        vw, vh = int(vp.get("clientWidth", 0)), int(vp.get("clientHeight", 0))
        # The live view (docs/SCREEN-VIEW.md) asks for a small picture of the visible part: max_w px wide, `quality`, <= max_b64.
        live = a.get("live") is True and "clip" not in p and vw > 0
        limit, quals = MAX_B64, (70, 50, 35)
        if live:
            max_w = a.get("max_w") if isinstance(a.get("max_w"), (int, float)) and not isinstance(a.get("max_w"), bool) else 960
            q0 = a.get("quality") if isinstance(a.get("quality"), (int, float)) and not isinstance(a.get("quality"), bool) else 55
            mb = a.get("max_b64") if isinstance(a.get("max_b64"), (int, float)) and not isinstance(a.get("max_b64"), bool) else 270_000
            limit, quals = min(MAX_B64, int(mb)), (int(min(90, max(20, q0))), 45, 35)
            p["clip"] = {"x": vp.get("pageX", 0), "y": vp.get("pageY", 0), "width": vw, "height": vh, "scale": min(1.0, max(0.1, float(max_w) / vw))}
        for q in quals:
            p["quality"] = q
            data = (await self.cdp.send("Page.captureScreenshot", p, session=s, timeout=min(timeout, 30)))["data"]
            if len(data) <= limit:
                break
            if live or ("clip" in p and p["clip"].get("scale", 1) > 1):
                p["clip"] = {**p["clip"], "scale": p["clip"]["scale"] * 0.8}
        out = {"mime": "image/jpeg", "data": data, "width": vw, "height": vh}
        if "clip" in p and not live:
            out.update(width=int(p["clip"]["width"] * p["clip"]["scale"]), height=int(p["clip"]["height"] * p["clip"]["scale"]),
                       scale=round(float(p["clip"]["scale"]), 2))
        if live:
            w_px = int(vw * p["clip"]["scale"])
            out.update(width=w_px, height=int(vh * p["clip"]["scale"]), viewport={"w": vw, "h": vh}, cursor_in_frame=True)
        return out

    async def t_evaluate(self, a, timeout):
        tab, s = await self._session(a)
        assert self.cdp
        await self._cursor(tab, s, "checking", a, wait=False)
        expr, repl = script_plan(str(a.get("expression") or ""))
        r = await self.cdp.send("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True, "userGesture": True,
                                                     **({"replMode": True} if repl else {})}, session=s, timeout=timeout)
        if "exceptionDetails" in r:
            d = r["exceptionDetails"]
            raise ToolError("invalid", ((d.get("exception") or {}).get("description") or d.get("text", "error"))[:2000])
        v = r.get("result", {}).get("value")
        if len(json.dumps(v, default=str)) > MAX_EVAL:
            raise ToolError("invalid", "the result is over 64 KB; return less")
        return {"value": v}

    async def t_console(self, a, timeout):
        tab, _ = await self._session(a)
        pat = _regex(a.get("pattern"), "pattern")
        lv = a.get("level")
        levels = None if not lv or lv == "all" else {x.strip() for x in str(lv).split(",")}
        if levels and "error" in levels:
            levels |= {"exception", "violation", "assert"}
        since = a.get("since") if isinstance(a.get("since"), (int, float)) and not isinstance(a.get("since"), bool) else None
        rows = [r for r in tab.console if (levels is None or r["level"] in levels)
                and (since is None or r["id"] > since)
                and (not a.get("contains") or str(a["contains"]).lower() in r["text"].lower()) and (pat is None or pat.search(r["text"]))]
        lim = a.get("limit") if isinstance(a.get("limit"), (int, float)) and not isinstance(a.get("limit"), bool) else 100
        shown = rows[-max(1, min(int(lim), 500)):]
        if a.get("clear"):
            tab.console.clear()
        return {"entries": shown, "total": len(rows), "last_id": tab.cseq, "truncated": len(rows) > len(shown),
                "note": "recorded since Vixi attached to this tab; pass since=last_id for only newer entries"}

    async def t_errors(self, a, timeout):
        tab, _ = await self._session(a)
        rows = list(tab.errors)
        if a.get("clear"):
            tab.errors.clear()
        return {"errors": rows[-200:]}

    async def t_network(self, a, timeout):
        tab, s = await self._session(a)
        assert self.cdp
        rows = list(tab.net.values())
        if a.get("url_contains"):
            rows = [r for r in rows if str(a["url_contains"]) in r["url"]]
        if (pat := _regex(a.get("url_pattern"), "url_pattern")) is not None:
            rows = [r for r in rows if pat.search(r["url"])]
        if a.get("failed_only"):
            rows = [r for r in rows if r.get("failed") or (r.get("status") or 0) >= 400]
        if a.get("method"):
            rows = [r for r in rows if str(r.get("method") or "").upper() == str(a["method"]).upper()]
        if a.get("type"):
            rows = [r for r in rows if str(r.get("type") or "").lower() == str(a["type"]).lower()]
        if a.get("status") not in (None, ""):
            w = str(a["status"]).lower()
            rows = [r for r in rows if (str(r.get("status") or "")[:1] == w[:1] if re.fullmatch(r"\dxx", w) else str(r.get("status") or "") == w)]
        if isinstance(a.get("since"), (int, float)) and not isinstance(a.get("since"), bool):
            rows = [r for r in rows if r.get("seq", 0) > a["since"]]
        if a.get("request_id") and a.get("body"):
            with contextlib.suppress(CdpError):
                b = await self.cdp.send("Network.getResponseBody", {"requestId": a["request_id"]}, session=s)
                body = b.get("body", "")
                return {"request_id": a["request_id"], "body": body[:64 * 1024], "base64": b.get("base64Encoded")}
        if a.get("clear"):
            tab.net.clear()
            return {"cleared": True}
        lim = a.get("limit") if isinstance(a.get("limit"), (int, float)) and not isinstance(a.get("limit"), bool) else 50
        shown = rows[-max(1, min(int(lim), 300)):]
        return {"requests": [{k: v for k, v in r.items() if k != "done"} for r in shown], "total": len(rows), "last_seq": tab.nseq,
                "truncated": len(rows) > len(shown)}

    async def t_dialog(self, a, timeout):
        tab, s = await self._session(a)
        assert self.cdp
        act = a.get("action") or "status"
        if act == "status":
            return {"open": bool(tab.dialog), **(tab.dialog or {})}
        if not tab.dialog:
            return {"open": False}
        p: dict[str, Any] = {"accept": act == "accept"}
        if a.get("text") is not None:
            p["promptText"] = str(a["text"])
        await self.cdp.send("Page.handleJavaScriptDialog", p, session=s)
        tab.dialog = None
        return {"handled": act}

    async def t_emulate(self, a, timeout):
        tab, s = await self._session(a)
        assert self.cdp
        if a.get("reset"):
            for m in ("Emulation.clearDeviceMetricsOverride", "Emulation.clearGeolocationOverride"):
                await self.cdp.send(m, session=s)
            await self.cdp.send("Emulation.setEmulatedMedia", {"features": []}, session=s)
            return {"reset": True}
        if a.get("width") and a.get("height"):
            await self.cdp.send("Emulation.setDeviceMetricsOverride", {
                "width": int(a["width"]), "height": int(a["height"]), "deviceScaleFactor": float(a.get("dpr") or 1),
                "mobile": bool(a.get("mobile"))}, session=s)
        if a.get("user_agent"):
            await self.cdp.send("Emulation.setUserAgentOverride", {"userAgent": str(a["user_agent"])}, session=s)
        if a.get("color_scheme"):
            await self.cdp.send("Emulation.setEmulatedMedia", {"features": [
                {"name": "prefers-color-scheme", "value": str(a["color_scheme"])}]}, session=s)
        if a.get("timezone"):
            await self.cdp.send("Emulation.setTimezoneOverride", {"timezoneId": str(a["timezone"])}, session=s)
        if isinstance(a.get("geolocation"), dict):
            g = a["geolocation"]
            await self.cdp.send("Emulation.setGeolocationOverride", {"latitude": g.get("latitude"),
                                "longitude": g.get("longitude"), "accuracy": g.get("accuracy", 50)}, session=s)
        return {"emulated": True}

    async def t_pdf(self, a, timeout):
        tab, s = await self._session(a)
        assert self.cdp
        await self._cursor(tab, s, "finishing", a, wait=False)
        r = await self.cdp.send("Page.printToPDF", {"landscape": bool(a.get("landscape")), "printBackground": True},
                                session=s, timeout=min(timeout, 60))
        return {"mime": "application/pdf", "data": r["data"]}

    async def _window_tabs(self, win: str) -> list[Tab]:
        return [t for t in list(self.tabs.values()) if await self._window_of(t) == win]

    async def t_window(self, a, timeout):
        await self.ensure()
        assert self.cdp
        act = a.get("action") or "list"
        if act == "list":
            wins: dict[str, dict[str, Any]] = {}
            for tab in list(self.tabs.values()):
                with contextlib.suppress(CdpError):
                    w = await self.cdp.send("Browser.getWindowForTarget", {"targetId": tab.target_id})
                    wins.setdefault(str(w["windowId"]), {"window": str(w["windowId"]), "bounds": w["bounds"],
                                                         "state": w["bounds"].get("windowState"), "tabs": []})["tabs"].append(tab.id)
            return {"windows": list(wins.values())}
        if act == "new":
            r = await self.cdp.send("Target.createTarget", {"url": str(a.get("url") or "about:blank"), "newWindow": True})
            tab = self._tab_for(r["targetId"])
            tab.opened = True
            self._active = tab.id
            return {"tab": tab.id, "window": await self._window_of(tab)}
        win = str(a.get("window") or "")
        if not win and a.get("tab") not in (None, ""):     # the window of a tab (resize_window: this tab's window)
            win = await self._window_of(self._tab({"tab": a["tab"]})) or ""
        tabs = await self._window_tabs(win)
        if not tabs:
            raise ToolError("invalid", f"no window {win!r} in the Vixi Chrome window list; call window action=list")
        if act == "close":
            if not all(t.opened for t in tabs):
                raise ToolError("not_allowed", "That window holds tabs Vixi did not open; close only the tabs Vixi opened.")
            for t in tabs:
                await self.cdp.send("Target.closeTarget", {"targetId": t.target_id})
            return {"closed": True, "window": win}
        if act == "focus":
            await self.cdp.send("Target.activateTarget", {"targetId": tabs[0].target_id})
            self._active = tabs[0].id
            return {"window": win, "tab": tabs[0].id}
        bounds: dict[str, Any] = {}
        if act == "state":
            bounds["windowState"] = a.get("state") or "normal"
        else:   # move / resize: Chrome only applies bounds to a normal window
            await self.cdp.send("Browser.setWindowBounds", {"windowId": int(win), "bounds": {"windowState": "normal"}})
            for k in ("left", "top", "width", "height"):
                if isinstance(a.get(k), (int, float)) and not isinstance(a.get(k), bool):
                    bounds[k] = int(a[k])
            if not bounds:
                raise ToolError("invalid_args", f"window {act} needs left/top or width/height")
        await self.cdp.send("Browser.setWindowBounds", {"windowId": int(win), "bounds": bounds})
        b = (await self.cdp.send("Browser.getWindowBounds", {"windowId": int(win)}))["bounds"]
        return {"window": win, "bounds": b}

    def _tab_group(self, a: dict[str, Any], tab: Tab, act: str) -> dict[str, Any]:
        """The extension's `group` / `ungroup`, as metadata (the DevTools protocol has no tab strip): same parameters (tab, tabs, title,
        color) and the same answer shape (`group` is the name or null), so the model sees one interface on every backend."""
        members = [tab]
        for t in a.get("tabs") or []:
            m = self.tabs.get(str(t))
            if m is None:
                raise ToolError("no_tab", f"no tab {t!r}; list the tabs again")
            if m not in members:
                members.append(m)
        name = str(a.get("title") or a.get("name") or "").strip()[:60] or "Group"
        for m in members:
            m.group = name if act == "group" else ""
        out: dict[str, Any] = {"tab": tab.id, "tabs": [m.id for m in members], "group": name if act == "group" else None, "emulated": True}
        if act == "group":
            color = str(a.get("color") or "")
            if color in GROUP_COLORS:
                self.group_colors[name] = color
            out["color"] = self.group_colors.get(name, "grey")
        return out

    async def t_tab_action(self, a, timeout):
        tab, _ = await self._session(a)
        assert self.cdp
        act = a.get("action")
        if act == "duplicate":
            info = (await self.cdp.send("Target.getTargetInfo", {"targetId": tab.target_id}))["targetInfo"]
            r = await self.cdp.send("Target.createTarget", {"url": info.get("url") or "about:blank", "background": True})
            t = self._tab_for(r["targetId"])
            t.opened = True
            return {"tab": t.id, "duplicate_of": tab.id}
        if act in ("group", "ungroup"):
            return self._tab_group(a, tab, act)
        if act == "move" and a.get("window") not in (None, "") and a.get("index") is None:
            # Chrome's DevTools protocol cannot re-parent a tab; a move to a new window reopens the page there.
            raise ToolError("not_allowed", "The Vixi Chrome window cannot move a tab between windows; open the address "
                                           "in the other window with window action=new instead.")
        raise ToolError("not_allowed", f"tab {act} needs Chrome's tab strip, which only the Vixi extension can reach "
                                       "(the DevTools protocol has no pin, mute or reorder). Nothing was done.")

    async def t_downloads(self, a, timeout):
        await self.ensure()
        wait = min(float(a.get("wait_ms") or 0) / 1000, max(0.0, timeout - 1))
        end = time.monotonic() + wait
        while time.monotonic() < end and (not self.downloads or any(d["state"] == "in_progress" for d in self.downloads.values())):
            self.download_evt.clear()
            with contextlib.suppress(asyncio.TimeoutError):
                await asyncio.wait_for(self.download_evt.wait(), max(0.05, end - time.monotonic()))
        rows = sorted(self.downloads.values(), key=lambda d: d["started"], reverse=True)
        limit = int(a.get("limit") or 50)
        return {"downloads": [{k: v for k, v in d.items() if k != "started"} for d in rows[:limit]],
                "folder": str(self.download_dir)}


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


# ---------------------------------------------------------------------------------------------- CLI
async def _cli(argv: list[str]) -> int:
    import argparse
    ap = argparse.ArgumentParser(prog="python -m hermes_node.tools.chrome_cdp",
                                 description="Drive a Vixi-managed Chrome profile over CDP (no extension).")
    ap.add_argument("--profile", help="profile dir (default: the Vixi Chrome profile)")
    ap.add_argument("--headless", action="store_true")
    ap.add_argument("--transport", choices=["pipe", "port"], default="pipe")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status")
    c = sub.add_parser("call", help="run browser.<tool> calls: call open '{\"url\":\"https://example.com\"}' snapshot '{}'")
    c.add_argument("pairs", nargs="+")
    ns = ap.parse_args(argv)
    b = ManagedChrome(ns.profile, headless=ns.headless, transport=ns.transport)
    if ns.cmd == "status":
        print(json.dumps(await b.diagnose(), indent=2))
        return 0
    try:
        it = iter(ns.pairs)
        for tool in it:
            args = json.loads(next(it, "{}"))
            t0 = time.perf_counter()
            res = await b.invoke(tool, args, 60)
            if isinstance(res, dict) and isinstance(res.get("data"), str) and len(res["data"]) > 200:
                res = {**res, "data": f"<{len(res['data'])} b64 chars>"}
            print(json.dumps({"tool": tool, "ms": round((time.perf_counter() - t0) * 1000), "result": res})[:4000])
    finally:
        await b.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(_cli(sys.argv[1:])))
