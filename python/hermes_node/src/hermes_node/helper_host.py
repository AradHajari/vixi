"""Helper host: this computer runs swarm helper loops for the person's primary runner (docs/handoffs/multi-device.md).

The primary (the cloud container, or another of the person's computers) places a helper here with `helper.start`. We
start the runtime pack's `helper_host.py` in this computer's sandbox, with the model endpoint and key control hands this
computer (`GET /v1/runner/helper-env`, so the key never transits the primary), and relay:

* its events as `helper.event {member_id, seq, event}` notifications (kept, by seq, and re-sent after a reconnect; the
  primary drops duplicates),
* its end as `helper.done` (a request, retried until the primary answers: a laptop that loses Wi-Fi delivers the result
  when it is back),
* its swarm tool calls as `swarm.tool` requests (executed by the primary as that member).

`helper.steer` / `helper.stop` go to its stdin. The helper's own tools (terminal, files) run here, locally, in the
sandbox: nothing it does on this computer goes through the edge.

Capacity: `slots` = max(1, cores // 4) capped at 6; halved on battery; 0 below 20 % battery (contract §2). Over the slots,
`helper.start` answers `busy` and the primary keeps the member queued.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import random
import shutil
import signal
import subprocess
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable

log = logging.getLogger("hermes_node.helper_host")

EVENTS_KEEP = 500
DONE_RETRY_S = (1, 2, 5, 10, 20, 30)   # each jittered (x0.5..1.5): hosts that lost the same primary do not retry in step
DONE_GIVE_UP_S = 900.0      # wall clock: past the primary's own keep (remote_helpers DONE_KEEP_S 600 s, LOST_AFTER_S
                            # 105 s) nobody there is waiting for this result; stop pinning its state and pack version
LOST_AFTER_S = 105.0        # = remote_helpers.LOST_AFTER_S: offline this long, the primary has settled our helpers lost
STOP_GRACE_S = 15.0
ENV_TTL_S = 600.0
REPLAY_BATCH = 64
START_DEADLINE_S = 55.0     # under the primary's helper.start timeout (60 s)


def _safe(mid: str) -> str:
    return "".join(ch for ch in mid if ch.isalnum() or ch in "-_")[:64] or "helper"


def _settled_there(e: BaseException) -> bool:
    """The primary refused a call because it no longer runs this helper (remote_helpers._mine: forgotten or never
    placed; _on_swarm_tool: its member row settled). Its HandsError reaches us as -32000 with the message only."""
    msg = str(getattr(e, "message", "") or e)
    return any(s in msg for s in ("not_yours", "No such helper", "This helper was stopped"))


def power() -> dict[str, Any]:
    try:
        from hermes_node.tools.computer import hostos
        p = hostos.power() or {}
        return {"on_battery": bool(p.get("on_battery")), "battery_pct": p.get("percent")}
    except Exception:  # noqa: BLE001 - unknown power = assume mains
        return {"on_battery": False, "battery_pct": None}


def slots_for(cores: int, pw: dict[str, Any]) -> int:
    n = max(1, min(6, cores // 4))
    if pw.get("on_battery"):
        pct = pw.get("battery_pct")
        if isinstance(pct, (int, float)) and pct < 20:
            return 0
        n = max(1, n // 2)
    return n


@dataclass
class _Helper:
    member_id: str
    proc: asyncio.subprocess.Process
    workdir: Path
    started: float = field(default_factory=time.time)
    seq: int = 0
    events: list[dict[str, Any]] = field(default_factory=list)
    done: dict[str, Any] | None = None
    done_sent: bool = False
    tasks: list[asyncio.Task[Any]] = field(default_factory=list)
    state: Path | None = None           # its HERMES_HOME + helper.log, always under HelperHost.root (never the person's folder)
    version: str | None = None          # the runtime pack it runs from (held in PackStore.in_use)
    stopping: bool = False              # we stopped it ourselves because the primary no longer runs it (no replay)
    ready: asyncio.Future[dict[str, Any] | None] | None = None   # its `ready` line (None: it ended before sending one)
    gate: bool = False                  # it asks the primary before every tool call (its ready line says so)
    refused: bool = False               # killed at start (no gate confirmed): no result goes to the primary


def model_endpoint(env: dict[str, str]) -> dict[str, str]:
    """control's helper-env (routes/runner.ts helperEnv) -> the helper's base_url/api_key: the same model proxy and key
    the primary uses (HERMES_MODEL_PROXY_URL / HERMES_MODEL_KEY), never an instance token."""
    env = dict(env)
    env.setdefault("base_url", (env.get("HERMES_MODEL_PROXY_URL") or env.get("HERMES_MODEL_BASE_URL") or "").rstrip("/"))
    env.setdefault("api_key", env.get("HERMES_MODEL_KEY") or env.get("HERMES_MODEL_API_KEY") or "")
    return env


def platform_hosts_helpers() -> bool:
    """Windows: the AppContainer launcher has no stdio pipes for the helper protocol yet, so a Windows computer is a
    primary runner but never a helper host (its helpers run in the primary's own loop). Follow-up: pipe transport.
    The runner's facts use it too, so control's placement never labels such a computer a helper."""
    return sys.platform != "win32"


class HelperHost:
    """`runner` gives the pack (`packs.ensure()`), control calls (`_api`) and the sandbox (`box_helper`)."""

    def __init__(self, runner: Any, request: Callable[..., Awaitable[Any]], notify: Callable[[str, dict[str, Any]], Awaitable[None]],
                 *, cores: int | None = None, room: Callable[[], Awaitable[bool]] | None = None) -> None:
        self.runner = runner
        self.request = request
        self.notify = notify
        self.room = room            # NodeRuntime.drain_room: lets a replay burst wait for the socket's queue
        self.cores = cores or os.cpu_count() or 4
        self.helpers: dict[str, _Helper] = {}
        self._starting: dict[str, asyncio.Future[dict[str, Any]]] = {}   # helper.start in flight (holds a slot)
        self._env: tuple[float, dict[str, str]] | None = None
        self.root = Path(runner.cfg.home) / "helpers"
        self._offline_since: float | None = None    # wall clock (counts a laptop's sleep, unlike monotonic on macOS)

    # ------------------------------------------------------------------ facts
    def available(self) -> bool:
        st = getattr(self.runner, "status", None)
        if not platform_hosts_helpers():
            return False
        return bool(getattr(st, "enabled", False)) and self.runner.sandbox_kind() != "none"

    def facts(self) -> dict[str, Any]:
        pw = power()
        return {"slots": slots_for(self.cores, pw), "running": self.running(), "sandbox": self.runner.sandbox_kind(), **pw}

    def running(self) -> int:
        return sum(1 for h in self.helpers.values() if h.done is None) + len(self._starting)

    # ------------------------------------------------------------------ RPC from the primary
    async def handle(self, method: str, p: dict[str, Any]) -> dict[str, Any]:
        mid = str(p.get("member_id") or "")
        if method == "helper.list":
            return {"helpers": [{"member_id": h.member_id, "state": "done" if h.done else "running", "seq": h.seq}
                                for h in self.helpers.values()]}
        if not mid:
            return {"ok": False, "error": {"code": "invalid", "message": "member_id required"}}
        if method == "helper.start":
            return await self.start(mid, p)
        h = self.helpers.get(mid)
        if h is None or h.done is not None:
            return {"ok": False, "error": {"code": "not_running", "message": "No such helper running here."}}
        if method == "helper.steer":
            return {"ok": self._send(h, {"op": "steer", "text": str(p.get("text") or "")[:20000]})}
        if method == "helper.approval":     # an approval answer, or the primary's gate verdict (+ why it blocked)
            msg = {"op": "approval_result", "id": str(p.get("id") or ""), "choice": str(p.get("choice") or "deny")}
            if p.get("message"):
                msg["message"] = str(p["message"])[:4000]
            return {"ok": self._send(h, msg)}
        if method == "helper.stop":
            self._send(h, {"op": "stop", "reason": str(p.get("reason") or "")[:200]})
            h.tasks.append(asyncio.create_task(self._kill_later(h)))
            return {"ok": True}
        return {"ok": False, "error": {"code": "invalid", "message": method}}

    async def start(self, mid: str, p: dict[str, Any]) -> dict[str, Any]:
        h = self.helpers.get(mid)
        if h is not None:
            return {"ok": True, "pid": h.proc.pid, "again": True, "gate": h.gate}      # idempotent: a retried start
        if mid in self._starting:                                      # a retry while the first is still preparing
            return await asyncio.shield(self._starting[mid])
        if not self.available():
            return {"ok": False, "error": {"code": "not_eligible", "message": "This computer cannot run helpers right now."}}
        f = self.facts()
        if self.running() >= f["slots"]:
            return {"ok": False, "error": {"code": "busy", "message": f"This computer is running {self.running()} helper(s)."}}
        # Reserve the slot before the first await: concurrent starts all passed the check above while each awaited the
        # pack, and every one of them spawned.
        fut: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
        self._starting[mid] = fut
        res: dict[str, Any] = {"ok": False, "error": {"code": "failed", "message": "The helper did not start."}}
        try:
            res = await self._start(mid, p)
            return res
        finally:
            self._starting.pop(mid, None)
            if not fut.done():
                fut.set_result(res)

    async def _start(self, mid: str, p: dict[str, Any]) -> dict[str, Any]:
        # The primary gives up after its own timeout (remote_helpers: 60 s) and fails the member; a helper spawned after
        # that would run a full paid agent loop that nobody listens to.
        deadline = time.monotonic() + (float(p["deadline_ms"]) / 1000 if isinstance(p.get("deadline_ms"), (int, float)) else START_DEADLINE_S)
        try:
            env = await self._helper_env()
            pack = await self.runner.packs.ensure()
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "error": {"code": "no_runtime", "message": str(e)[:200]}}
        if time.monotonic() > deadline:
            log.info("helper %s: start took too long; not spawning (the primary has given up on it)", mid)
            return {"ok": False, "error": {"code": "timeout", "message": "This computer took too long to get ready."}}
        # Held from here (not after the spawn): another ensure() that installs a newer pack meanwhile must not delete it.
        hold, release = getattr(self.runner.packs, "hold", None), getattr(self.runner.packs, "release", None)
        if hold:
            hold(pack.version)
        try:
            return await self._spawn_helper(mid, p, env, pack, deadline=deadline)
        except BaseException:
            if release:
                release(pack.version)
            shutil.rmtree(self.root / _safe(mid), ignore_errors=True)   # its state (and a work folder we made)
            raise

    async def _spawn_helper(self, mid: str, p: dict[str, Any], env: dict[str, str], pack: Any,
                            deadline: float | None = None) -> dict[str, Any]:
        workdir = self._workdir(mid, p)
        state = self.root / _safe(mid)
        state.mkdir(parents=True, exist_ok=True)
        spec = {k: p.get(k) for k in ("member_id", "goal", "system_prompt", "model", "provider", "api_mode", "reasoning_config",
                                      "request_overrides", "toolsets", "disabled_toolsets", "max_iterations", "swarm_schemas",
                                      "spend_tags", "pre_tool_gate")}
        spec.update(base_url=env["base_url"], api_key=env["api_key"])
        argv = [str(pack.agent_python), "-P", str(pack.cloud_root / "helper_host.py")]
        # its HERMES_HOME is outside the work folder (never in the person's folder), so the box must let it write there too
        box = self.runner.box_helper(argv, pack, write=[str(workdir), str(state / ".home")])
        child_env = {**self.runner._base_env(pack), "PYTHONPATH": str(pack.agent_root), "HERMES_HOME": str(state / ".home"),
                     "HERMES_QUIET": "1", "TERM": "dumb",
                     # upstream's terminal tool takes its folder from TERMINAL_CWD (else a backend default), not the
                     # process cwd: run the helper's shell in its work folder, on this computer, in this box
                     "TERMINAL_CWD": str(workdir), "TERMINAL_ENV": "local"}
        (state / ".home").mkdir(parents=True, exist_ok=True)
        try:
            with open(state / "helper.log", "ab") as errlog:
                proc = await asyncio.create_subprocess_exec(
                    *box.argv, cwd=str(workdir), env=child_env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                    stderr=errlog, pass_fds=box.pass_fds, preexec_fn=box.preexec,
                    start_new_session=sys.platform != "win32", limit=16 * 1024 * 1024)
        finally:
            box.cleanup()
        assert proc.stdin is not None
        proc.stdin.write((json.dumps(spec) + "\n").encode())
        await proc.stdin.drain()
        h = self.helpers[mid] = _Helper(mid, proc, workdir, state=state, version=pack.version)   # releases the hold in _cleanup
        h.ready = asyncio.get_running_loop().create_future()
        h.tasks.append(asyncio.create_task(self._pump(h)))
        log.info("helper %s started (pid %s) in %s", mid, proc.pid, workdir)
        if not (p.get("pre_tool_gate") or (p.get("swarm_schemas") or {}).get("_pre_tool_gate")):
            return {"ok": True, "pid": proc.pid}     # an older primary: answered at once, as before
        # The primary asked for the tool gate, which lives in the runtime pack's helper_host: only its own ready line can
        # confirm it (`gate`). A pack that does not is stopped before its first model call ends, never run ungated.
        wait = max(1.0, (deadline if deadline is not None else time.monotonic() + START_DEADLINE_S) - time.monotonic())
        try:
            ready = await asyncio.wait_for(asyncio.shield(h.ready), wait)
        except asyncio.TimeoutError:
            ready = None
            why = {"code": "timeout", "message": "This computer took too long to get ready."}
        else:
            why = {"code": "failed", "message": f"The helper process ended (exit {proc.returncode})."}
        h.gate = isinstance(ready, dict) and ready.get("gate") is True
        if not h.gate:
            if isinstance(ready, dict):
                why = {"code": "no_gate", "message": "This computer's Vixi runtime is too old to ask before each step."}
            self._refuse(h)
            log.info("helper %s refused: %s", mid, why["message"])
            return {"ok": False, "error": why}
        return {"ok": True, "pid": proc.pid, "gate": True}

    def _refuse(self, h: _Helper) -> None:
        """Kill a helper the primary will not use (no gate confirmed) at once; it frees its slot now and sends no result."""
        h.refused = h.stopping = True
        if self.helpers.get(h.member_id) is h:
            self.helpers.pop(h.member_id, None)
        with contextlib.suppress(OSError, ProcessLookupError):
            if h.proc.returncode is None:
                if sys.platform != "win32":
                    os.killpg(h.proc.pid, signal.SIGKILL)
                else:
                    h.proc.kill()

    def _workdir(self, mid: str, p: dict[str, Any]) -> Path:
        cwd = p.get("cwd")
        folders = [Path(w).resolve() for w in getattr(self.runner.cfg, "workspaces", [])]
        if isinstance(cwd, str) and cwd:
            c = Path(cwd).expanduser().resolve()
            if any(c == f or f in c.parents for f in folders) and c.is_dir():
                return c        # inside a folder the person shared with Vixi
        d = self.root / _safe(mid) / "work"
        d.mkdir(parents=True, exist_ok=True)
        return d

    async def _helper_env(self) -> dict[str, str]:
        if self._env and time.monotonic() - self._env[0] < ENV_TTL_S:
            return self._env[1]
        r = await self.runner._api("GET", "/v1/runner/helper-env")
        if r.status_code != 200:
            code, _ = self.runner._err(r)
            raise RuntimeError(f"helper env: {code}")
        env = {str(k): str(v) for k, v in (r.json().get("env") or r.json()).items()}
        env = model_endpoint(env)
        if not env["base_url"] or not env["api_key"]:
            raise RuntimeError("helper env: no model endpoint")
        self._env = (time.monotonic(), env)
        return env

    # ------------------------------------------------------------------ process I/O
    @staticmethod
    def _send(h: _Helper, msg: dict[str, Any]) -> bool:
        if h.proc.stdin is None or h.proc.stdin.is_closing() or h.proc.returncode is not None:
            return False
        h.proc.stdin.write((json.dumps(msg) + "\n").encode())
        return True

    async def _pump(self, h: _Helper) -> None:
        assert h.proc.stdout is not None
        try:
            async for line in h.proc.stdout:
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                t = msg.get("t")
                if t == "event" and isinstance(msg.get("event"), dict):
                    await self._event(h, msg["event"])
                elif t == "swarm":
                    h.tasks.append(asyncio.create_task(self._swarm(h, msg)))
                elif t == "done" and isinstance(msg.get("result"), dict):
                    h.done = msg["result"]
                elif t == "ready" and h.ready is not None and not h.ready.done():
                    h.ready.set_result(msg)
        finally:
            with contextlib.suppress(Exception):
                await asyncio.wait_for(h.proc.wait(), 10)
            if h.done is None:
                h.done = {"failed": True, "error": f"The helper process ended (exit {h.proc.returncode})."}
            if h.ready is not None and not h.ready.done():
                h.ready.set_result(None)    # it ended before its ready line (it could not install its gates)
            log.info("helper %s ended (exit %s)", h.member_id, h.proc.returncode)
            if h.refused:
                self._cleanup(h)            # its start was answered with the refusal: nobody waits for a result
            else:
                await self._deliver_done(h)

    async def _event(self, h: _Helper, ev: dict[str, Any]) -> None:
        h.seq += 1
        item = {"seq": h.seq, "event": ev}
        h.events.append(item)
        if len(h.events) > EVENTS_KEEP:
            del h.events[: len(h.events) - EVENTS_KEEP]
        with contextlib.suppress(Exception):
            await self.notify("helper.event", {"member_id": h.member_id, **item})

    async def _swarm(self, h: _Helper, msg: dict[str, Any]) -> None:
        try:
            res = await self.request("swarm.tool", {"member_id": h.member_id, "tool": msg.get("tool"), "args": msg.get("args") or {}},
                                     timeout=float((msg.get("args") or {}).get("timeout_s") or 0) + 90)
        except Exception as e:  # noqa: BLE001
            if _settled_there(e):
                # The primary settled this helper (stopped, lost, restarted): it acts for nobody, stop spending on it.
                self._stop(h, "The main chat no longer runs this helper.")
            res = {"ok": False, "error": {"code": "unreachable", "message": f"The main chat is not reachable ({type(e).__name__})."}}
        self._send(h, {"op": "swarm_result", "id": msg.get("id"), "result": res})

    def _stop(self, h: _Helper, reason: str) -> None:
        if h.done is None and not h.stopping:
            h.stopping = True
            self._send(h, {"op": "stop", "reason": reason[:200]})
            h.tasks.append(asyncio.create_task(self._kill_later(h)))

    async def _deliver_done(self, h: _Helper) -> None:
        give_up = time.time() + DONE_GIVE_UP_S
        i = 0
        # Also for a helper we stopped as lost: a primary that settled it keeps its own result (its _settle keeps the
        # first) or has forgotten it (not_yours, one call); one that did not get to settle it (it was not polling while
        # we were away) would otherwise wait for this helper forever.
        while True:
            try:
                await self.request("helper.done", {"member_id": h.member_id, "seq": h.seq + 1, "result": h.done}, timeout=30)
                h.done_sent = True
                break
            except Exception as e:  # noqa: BLE001
                if _settled_there(e):
                    break           # the primary forgot it (it settled the helper as lost): nobody to tell
                wait = DONE_RETRY_S[min(i, len(DONE_RETRY_S) - 1)] * random.uniform(0.5, 1.5)
                i += 1
                if time.time() + wait > give_up:
                    log.info("helper %s: the primary did not take its result for %d s; dropping it", h.member_id, DONE_GIVE_UP_S)
                    break
                await asyncio.sleep(wait)
        self._cleanup(h)

    def _cleanup(self, h: _Helper) -> None:
        for d in (h.state, h.workdir):     # its own state, and a work folder we made (never the person's folder)
            if d is not None and self.root in d.parents:
                shutil.rmtree(d, ignore_errors=True)
        if h.version and hasattr(self.runner.packs, "release"):
            self.runner.packs.release(h.version)
            h.version = None
        self.helpers.pop(h.member_id, None)

    async def _kill_later(self, h: _Helper) -> None:
        try:
            await asyncio.wait_for(h.proc.wait(), STOP_GRACE_S)
        except asyncio.TimeoutError:
            with contextlib.suppress(OSError, ProcessLookupError):
                if sys.platform != "win32":
                    os.killpg(h.proc.pid, signal.SIGKILL)
                else:
                    h.proc.kill()

    def on_disconnect(self, since: float | None = None) -> None:
        """The edge socket went away (NodeRuntime.on_disconnected): start counting how long the primary cannot hear us,
        from `since` (wall clock: before a sleep the drop was only noticed after) or now."""
        if self._offline_since is None:
            self._offline_since = min(since, time.time()) if since is not None else time.time()

    async def on_reconnect(self, registered: Any = None) -> None:
        """Registered with the primary again: re-send what it may have missed (it drops seq it saw). Paced: up to
        6 helpers x 500 events would overflow the socket's queue (outbox_full drops the very socket we replay on).
        `registered`: the node.register answer. A primary that says what it holds (`helper_seq: {member_id: last seq}`)
        gets only the newer events; an older one (no `helper_seq`) gets every kept event, as before.

        Away for LOST_AFTER_S or more: the primary settled our running helpers as lost (host_lost) and its resume re-runs
        that work itself, ignoring their results. Stop them instead of letting them spend tokens and act for nobody. The
        primary counts from the last time it heard us, never later than our socket drop (or the start of a sleep), so
        it has had the time to settle them; their helper.done still goes out in case it did not look meanwhile."""
        since, self._offline_since = self._offline_since, None
        if since is not None and time.time() - since >= LOST_AFTER_S:
            for h in list(self.helpers.values()):
                if h.done is None:
                    log.info("helper %s: away %d s, the primary settled it as lost; stopping it", h.member_id, time.time() - since)
                    self._stop(h, "This computer was offline too long; the main chat took the work back.")
        held = registered.get("helper_seq") if isinstance(registered, dict) else None
        held = held if isinstance(held, dict) else {}
        sent = 0
        for h in [h for h in self.helpers.values() if not h.stopping]:
            have = held.get(h.member_id)
            have = have if isinstance(have, int) and not isinstance(have, bool) else 0
            for item in list(h.events):
                if item["seq"] <= have:
                    continue
                if sent % REPLAY_BATCH == 0 and sent:
                    await asyncio.sleep(0)
                    if self.room is not None and not await self.room():
                        return          # the socket went away: the next register replays again
                sent += 1
                with contextlib.suppress(Exception):
                    await self.notify("helper.event", {"member_id": h.member_id, **item})

    def child_groups(self) -> list[int]:
        """The process groups of the running helper loops (each in its own session)."""
        return [h.proc.pid for h in list(self.helpers.values())
                if getattr(h, "proc", None) is not None and h.proc.returncode is None and isinstance(h.proc.pid, int)]

    async def stop_all(self) -> None:
        for h in list(self.helpers.values()):
            if h.done is None:
                self._send(h, {"op": "stop", "reason": "The computer's Vixi app is quitting."})
        await asyncio.sleep(0)
        await asyncio.gather(*(self._kill_later(h) for h in list(self.helpers.values())))
