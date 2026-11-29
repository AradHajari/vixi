"""Boot readiness and turn timing (docs/qa/2026-10-29/fixes/wake-cold-start-latency.md).

* ``BootWarmup.wait_ready``: the tunnel's readiness gate. The edge (and so every client) sees the instance as
  ``running`` only once a turn can start warm: the gateway answers ``/health``, the gateway plugin's warm-up wrote its
  marker (``hermes_plugin/warmup.py``: import graph, ``api_server`` tool schemas, model context, model route) and the
  session DB answered once. Bounded by ``HERMES_WARM_BUDGET_S`` (default 15 s after ``/health``): availability beats
  warmth. Only the first connect of the process waits; reconnects check ``/health`` only.
* ``TurnTimers``: one ``turn timing:`` log line per chat turn (time to headers, to the first model call, to the first
  ``assistant.delta``, delta count, ``cold`` for the first turn since boot). The gateway plugin reports the first model
  call through the socket (``POST /turn-mark``).
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import sys
import time
from pathlib import Path
from typing import Any, AsyncIterator, Awaitable, Callable
from urllib.parse import unquote

import httpx

log = logging.getLogger("hermes_cloud.warmup")

MARKER = "gateway-warm.json"
BOOT_APPLIED = "boot-applied.json"
DEFAULT_BUDGET_S = 15.0
# A gateway plugin without the warm-up (older image layer) never writes the marker: stop waiting for it after this.
OLD_PLUGIN_GRACE_S = 2.0
SESSION_PRIME_TIMEOUT_S = 5.0


def warm_budget() -> float:
    try:
        return max(0.0, float(os.environ.get("HERMES_WARM_BUDGET_S", "") or DEFAULT_BUDGET_S))
    except ValueError:
        return DEFAULT_BUDGET_S


def _ms(seconds: float) -> int:
    return int(round(seconds * 1000))


def container_ms(proc: Path = Path("/proc")) -> int | None:
    """Container start (pid 1) to this process's start, from the two start times in ``/proc/<pid>/stat``.
    None when ``/proc`` does not say (gVisor variants, macOS)."""
    try:
        hz = os.sysconf("SC_CLK_TCK")

        def start_ticks(pid: str) -> int:
            raw = (proc / pid / "stat").read_text()
            return int(raw[raw.rindex(")") + 2:].split()[19])  # field 22 (starttime); fields after "comm"

        return max(0, _ms((start_ticks("self") - start_ticks("1")) / hz))
    except (OSError, ValueError, IndexError, AttributeError):
        return None


def pid_alive(pid: Any) -> bool:
    """Does this process exist? POSIX: signal 0. Windows: OpenProcess + GetExitCodeProcess, NEVER ``os.kill(pid, 0)``:
    on Windows that is TerminateProcess(pid, 0), and the marker's pid is the (desktop) gateway this checks on."""
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return False
    if sys.platform == "win32":
        return _win_pid_alive(pid)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def _win_pid_alive(pid: int) -> bool:
    try:
        import ctypes  # noqa: PLC0415

        k32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        h = k32.OpenProcess(0x1000, False, int(pid))   # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return k32.GetLastError() == 5             # ERROR_ACCESS_DENIED: it exists
        try:
            code = ctypes.c_ulong()
            return bool(k32.GetExitCodeProcess(h, ctypes.byref(code))) and code.value == 259   # STILL_ACTIVE
        finally:
            k32.CloseHandle(h)
    except (OSError, AttributeError, ValueError):
        return False


def plugin_has_warmup(plugin_yaml: Path | None) -> bool:
    """The image's gateway plugin declares ``warmup: 1`` once it writes the marker."""
    if plugin_yaml is None:
        return True
    try:
        return any(line.strip() == "warmup: 1" for line in plugin_yaml.read_text(encoding="utf-8").splitlines())
    except OSError:
        return False


class BootWarmup:
    def __init__(self, *, http: httpx.AsyncClient, api_base: str, api_key_fn: Callable[[], str], run_dir: Path,
                 plugin_yaml: Path | None = None, budget_s: float | None = None, poll_s: float = 0.25,
                 marker_poll_s: float = 0.1, old_plugin_grace_s: float = OLD_PLUGIN_GRACE_S,
                 proc: Path = Path("/proc"), on_done: Callable[[], None] | None = None,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.http = http
        self.api_base = api_base.rstrip("/")
        self.api_key_fn = api_key_fn
        self.marker = run_dir / MARKER
        self.plugin_yaml = plugin_yaml
        self.budget_s = warm_budget() if budget_s is None else budget_s
        self.poll_s = poll_s
        self.marker_poll_s = marker_poll_s
        self.old_plugin_grace_s = old_plugin_grace_s
        self.on_done = on_done
        self.clock = clock
        self.t0 = clock()
        self.marks: dict[str, Any] = {"containerMs": container_ms(proc), "healthMs": None, "gatewayWarmMs": None,
                                      "sessionDbMs": None, "readyMs": None, "partial": False, "steps": {}}
        self.done = False
        self._first = True

    def _since_start(self) -> int:
        return _ms(self.clock() - self.t0)

    def _auth(self) -> dict[str, str]:
        key = self.api_key_fn()
        return {"Authorization": f"Bearer {key}"} if key else {}

    def boot(self) -> dict[str, Any] | None:
        """The boot phases for the activity snapshot (``ActivitySnapshot.boot``), once the gate opened."""
        return dict(self.marks) if self.done else None

    async def wait_ready(self) -> None:
        await self._health()
        if not self._first:
            return  # a reconnect: the gateway is warm already (or never will be on this process)
        self._first = False
        self.marks["healthMs"] = self._since_start()
        deadline = self.clock() + self.budget_s
        warm = await self._gateway_marker(deadline)
        if warm:
            await self._prime_sessions(deadline)
        if not warm or self.marks["sessionDbMs"] is None:
            self.marks["partial"] = True
        self.marks["readyMs"] = self._since_start()
        self.done = True
        log.info("boot timing: %s", json.dumps(self.marks, separators=(",", ":")))
        if self.on_done:
            try:
                self.on_done()
            except Exception:  # noqa: BLE001 - reporting must never hold the tunnel
                log.exception("boot timing: on_done failed")

    async def _health(self) -> None:
        while True:
            try:
                r = await self.http.get(self.api_base + "/health", headers=self._auth(), timeout=3.0)
                if r.status_code < 500:
                    return
            except (httpx.TransportError, OSError):
                pass
            await asyncio.sleep(self.poll_s)

    def _read_marker(self) -> dict[str, Any] | None:
        try:
            d = json.loads(self.marker.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return d if isinstance(d, dict) and pid_alive(d.get("pid")) else None

    async def _gateway_marker(self, deadline: float) -> bool:
        started = self.clock()
        old_plugin = not plugin_has_warmup(self.plugin_yaml)
        while True:
            d = self._read_marker()
            if d is not None:
                self.marks["gatewayWarmMs"] = self._since_start()
                steps = d.get("steps")
                if isinstance(steps, dict):
                    self.marks["steps"] = {str(k): v for k, v in steps.items()
                                           if isinstance(v, (int, float)) and not isinstance(v, bool)}
                if d.get("partial"):
                    self.marks["partial"] = True
                return True
            now = self.clock()
            if old_plugin and now - started >= self.old_plugin_grace_s:
                log.info("warm-up: the gateway plugin predates the warm-up; connecting without it")
                return False
            if now >= deadline:
                log.warning("warm-up not finished after %gs; connecting anyway", self.budget_s)
                return False
            await asyncio.sleep(min(self.marker_poll_s, max(0.0, deadline - now)))

    async def _prime_sessions(self, deadline: float) -> None:
        """One read of the session list: upstream opens its session DB and runs the auth path, so the client's first
        createSession is warm. Reads only."""
        left = deadline - self.clock()
        if left <= 0:
            log.warning("warm-up not finished after %gs; connecting anyway", self.budget_s)
            return
        try:
            r = await self.http.get(self.api_base + "/api/sessions", params={"limit": 1}, headers=self._auth(),
                                    timeout=min(SESSION_PRIME_TIMEOUT_S, left))
            if r.status_code < 500:
                self.marks["sessionDbMs"] = self._since_start()
            else:
                log.warning("warm-up: session list answered %s", r.status_code)
        except (httpx.HTTPError, OSError) as exc:
            log.warning("warm-up: session list failed: %s", type(exc).__name__)


# ---------------------------------------------------------------------------------------------- plugin readiness
PLUGIN_MARKER = "gateway-plugin.json"   # hermes_plugin/warmup.py check_plugin
PLUGIN_POLL_S = 5.0


class PluginReadiness:
    """Did the gateway really load the hermes-cloud plugin (QA r3 #50)? Upstream abandons a plugin whose load overruns
    ``plugins.load_timeout_seconds`` and node_run, the ``vixi`` delegation backend and every other tool vanish without
    an error. The gateway writes what it registered (``gateway-plugin.json``); on a miss this logs an error and, on a
    computer, restarts the gateway ONCE (the node respawns it); a second miss, or a miss in the cloud container, is
    reported as ``needs_attention`` in ``/health`` (``gatewayPlugin``)."""

    def __init__(self, run_dir: Path, *, restart: Callable[[int], Awaitable[bool]] | None = None,
                 poll_s: float = PLUGIN_POLL_S) -> None:
        self.marker = run_dir / PLUGIN_MARKER
        self.restart = restart
        self.poll_s = poll_s
        self.state: dict[str, Any] = {"state": "unknown"}
        self.restarted = False
        self._seen: tuple[Any, Any] | None = None

    def _read(self) -> dict[str, Any] | None:
        try:
            d = json.loads(self.marker.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return d if isinstance(d, dict) else None

    async def check(self) -> dict[str, Any]:
        d = self._read()
        if d is None or (d.get("pid"), d.get("at")) == self._seen:
            return self.state
        self._seen = (d.get("pid"), d.get("at"))
        missing = [k for k in ("nodeRun", "delegation") if d.get(k) is False]
        if not missing:
            self.state = {"state": "ok", "nodeRun": d.get("nodeRun"), "delegation": d.get("delegation")}
            return self.state
        log.error("gateway plugin not loaded: %s missing in gateway pid %s (plugin load abandoned?)",
                  ",".join(missing), d.get("pid"))
        if self.restart is not None and not self.restarted:
            self.restarted = True
            try:
                ok = await self.restart(int(d.get("pid") or 0))
            except Exception:  # noqa: BLE001
                log.exception("gateway plugin: restart failed")
                ok = False
            if ok:
                self.state = {"state": "restarting", "missing": missing}
                return self.state
        self.state = {"state": "needs_attention", "missing": missing}
        return self.state

    async def run(self) -> None:
        while True:
            try:
                await self.check()
            except Exception:  # noqa: BLE001 - a health probe never takes the sidecar down
                log.debug("gateway plugin check failed", exc_info=True)
            await asyncio.sleep(self.poll_s)


# ---------------------------------------------------------------------------------------------- turn timing
STREAM_RE = re.compile(r"/api/sessions/([^/]+)/chat/stream")
DELTA_LINE = b"event: assistant.delta"


def turn_session(path: str, body: bytes = b"") -> str | None:
    p = path.split("?", 1)[0]
    m = STREAM_RE.fullmatch(p)
    if m:
        return unquote(m.group(1))
    if p == "/v1/runs" and body and b"session_id" in body:
        try:
            d = json.loads(body)
        except ValueError:
            return None
        sid = d.get("session_id") if isinstance(d, dict) else None
        return sid if isinstance(sid, str) and sid else None
    return None


class TurnTimer:
    """One chat turn, from the request reaching the instance to the end of its SSE stream."""

    def __init__(self, owner: "TurnTimers", session: str | None, cold: bool) -> None:
        self.owner = owner
        self.session = session
        self.cold = cold
        self.t_in = owner.clock()
        self.wall_in = owner.wall()
        self.t_headers: float | None = None
        self.status: int | None = None
        self.t_llm: float | None = None
        self.t_first_delta: float | None = None
        self.deltas = 0
        self._tail = b""
        self.finished = False

    def headers(self, status: int) -> None:
        if self.t_headers is None:
            self.t_headers = self.owner.clock()
            self.status = status

    def mark_llm(self, at_wall: float) -> None:
        if self.t_llm is None:
            self.t_llm = self.t_in + max(0.0, at_wall - self.wall_in)

    def feed(self, chunk: bytes) -> None:
        """Counts ``event: assistant.delta`` lines in raw SSE bytes (a line may be split across chunks)."""
        data = self._tail + chunk
        lines = data.split(b"\n")
        tail = lines.pop()
        # A partial line already longer than the delta line can never be one: keep a short non-matching stand-in.
        self._tail = tail if len(tail) <= len(DELTA_LINE) + 1 else b"\x00" * (len(DELTA_LINE) + 2)
        for line in lines:
            if line.rstrip(b"\r") == DELTA_LINE:
                self.deltas += 1
                if self.t_first_delta is None:
                    self.t_first_delta = self.owner.clock()

    async def wrap(self, source: AsyncIterator[bytes]) -> AsyncIterator[bytes]:
        try:
            async for chunk in source:
                if chunk:
                    self.feed(chunk)
                yield chunk
        finally:
            aclose = getattr(source, "aclose", None)
            if aclose:
                await aclose()

    def summary(self) -> dict[str, Any]:
        rel = lambda t: None if t is None else _ms(t - self.t_in)  # noqa: E731
        return {"session": self.session, "cold": self.cold, "status": self.status, "headersMs": rel(self.t_headers),
                "llmCallMs": rel(self.t_llm), "firstDeltaMs": rel(self.t_first_delta), "deltas": self.deltas,
                "totalMs": rel(self.owner.clock())}

    def finish(self) -> dict[str, Any] | None:
        if self.finished:
            return None
        self.finished = True
        self.owner._close(self)
        out = self.summary()
        log.info("turn timing: %s", json.dumps(out, separators=(",", ":")))
        return out


class TurnTimers:
    def __init__(self, *, clock: Callable[[], float] = time.monotonic, wall: Callable[[], float] = time.time) -> None:
        self.clock = clock
        self.wall = wall
        self.open: dict[str, TurnTimer] = {}
        self._cold = True

    def start(self, path: str, body: bytes = b"") -> TurnTimer:
        cold, self._cold = self._cold, False
        timer = TurnTimer(self, turn_session(path, body), cold)
        if timer.session:
            self.open[timer.session] = timer
        return timer

    def mark(self, session: Any, at: Any) -> bool:
        """The gateway's first model call of a turn (``POST /turn-mark``). Unknown sessions are ignored."""
        timer = self.open.get(session) if isinstance(session, str) else None
        if timer is None or not isinstance(at, (int, float)) or isinstance(at, bool):
            return False
        timer.mark_llm(float(at))
        return True

    def _close(self, timer: TurnTimer) -> None:
        if timer.session and self.open.get(timer.session) is timer:
            del self.open[timer.session]
