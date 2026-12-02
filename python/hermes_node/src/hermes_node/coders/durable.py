"""Durable coder runs, the node's side: start a detached run host (coders/host.py), then read and steer it through its run dir.

Every call here is stateless over `<node home>/coder-runs/<run_id>/`: a restarted node serves old runs with no memory. The only
in-memory things are caches (the events index, the Popen handles that reap our own children).

  start   {agent, prompt, cwd, ...}           -> {run_id, state: "running", agent, cwd, dir}   (returns once the host is spawned)
  events  {run_id, after, wait_s, limit}      -> {run_id, events, cursor, state, result?, pending}
  send    {run_id, text, question_id?}        -> {delivered, how: live | resume | answer | queued}
  approve {run_id, id, decision, message?}    -> {resolved}
  cancel  {run_id}                            -> {cancelled}
  list    {active_only?}                      -> {runs: [...]} newest first, at most 50
States: running, waiting (an approval or question is pending), finished (result.json), lost (the host died without a result).
"""

from __future__ import annotations

import asyncio
import bisect
import contextlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path
from typing import Any

from .host import Tail, read_json, write_json

RUNS_DIR = "coder-runs"
KEEP_RUNS, KEEP_DAYS = 100, 14
WAIT_MAX_S, LIMIT_MAX = 25.0, 500
STALE_S = 120.0          # a heartbeat this old with the pid still there: the Mac slept, or the pid was reused (checked once more)
ACK_WAIT_S = 3.0         # send / approve wait this long for the host to say it took the command
_children: dict[int, subprocess.Popen] = {}
_index: dict[str, tuple[int, int, list[int], list[int]]] = {}   # events path -> (inode, bytes indexed, seqs, offsets)
_SEQ = re.compile(rb'\{"v":\d+,"seq":(\d+)')      # used with match(data, pos): anchored at each line start


def root(home: Path | None = None) -> Path:
    if home is None:
        from hermes_node.store import default_home
        home = default_home()
    return Path(home).expanduser().absolute() / RUNS_DIR      # absolute: the host and the MCP server run with cwd = the run dir


def frozen_argv(*args: str, home: Path | None = None) -> list[str]:
    """How to start this package again: the app's unpacked runtime when it is ready (coders/runtime.py: no per-start unpacking,
    ~0.1 s instead of 2-8 s), else the PyInstaller onefile itself; from source, `python -m hermes_node`."""
    if getattr(sys, "frozen", False):
        if home is not None:
            from . import runtime
            fast = runtime.argv(home)
            if fast:
                return [*fast, *args]
        return [sys.executable, *args]
    return [sys.executable, "-m", "hermes_node", *args]


def run_dir(run_id: str, home: Path | None = None) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9_-]{4,64}", run_id or ""):
        from hermes_node.tools import ToolError
        raise ToolError("not_found", "unknown run")
    d = root(home) / run_id
    if not (d / "spec.json").is_file():
        from hermes_node.tools import ToolError
        raise ToolError("not_found", f"no run {run_id} on this computer")
    return d


def pid_alive(pid: Any) -> bool:
    for p in list(_children.values()):
        p.poll()                      # reap our own finished hosts, or they stay zombies that answer kill(0)
        if p.returncode is not None:
            _children.pop(p.pid, None)
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def prune(r: Path) -> None:
    """Keep the newest KEEP_RUNS runs and anything younger than KEEP_DAYS; never a live one."""
    try:
        dirs = sorted((d for d in r.iterdir() if d.is_dir()), key=lambda d: d.stat().st_mtime, reverse=True)
    except OSError:
        return
    cutoff = time.time() - KEEP_DAYS * 86400
    for i, d in enumerate(dirs):
        try:
            old = d.stat().st_mtime < cutoff
        except OSError:
            continue
        if (i >= KEEP_RUNS or old) and state_of(d)[0] in ("finished", "lost"):
            shutil.rmtree(d, ignore_errors=True)
            _index.pop(str(d / "events.jsonl"), None)


def spawn(d: Path, env: dict[str, str]) -> int:
    if getattr(sys, "frozen", False):
        # PyInstaller onefile: without this the child reuses the node's unpack folder, which is deleted when the node exits,
        # and the run would die with its node. The MCP server (started by the agent) inherits it too.
        env = {**env, "PYINSTALLER_RESET_ENVIRONMENT": "1"}
    log = open(d / "host.log", "ab")
    kw: dict[str, Any] = {}
    if os.name == "nt":
        kw["creationflags"] = 0x00000008 | 0x00000200      # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    else:
        kw["start_new_session"] = True     # its own session and group: launchd's group kill of the node does not reach it
    try:
        p = subprocess.Popen(frozen_argv("coder-host", str(d), home=d.parent.parent), stdin=subprocess.DEVNULL, stdout=log, stderr=log, env=env,
                             cwd=str(d), close_fds=True, **kw)
    finally:
        log.close()
    _children[p.pid] = p
    return p.pid


def state_of(d: Path) -> tuple[str, dict[str, Any], dict[str, Any] | None]:
    st = read_json(d / "state.json", {}) or {}
    res = read_json(d / "result.json")
    if res is not None and st.get("state") == "finished":
        return "finished", st, res
    alive = pid_alive(st.get("pid"))
    if alive and time.time() - float(st.get("updated_at") or 0) > STALE_S:
        alive = False      # caller may re-check (wait_alive): after a sleep the host beats again within HEARTBEAT_S
    if alive:
        return ("waiting" if st.get("state") == "waiting" else "running"), st, None
    if res is not None:
        return "finished", st, res
    return "lost", st, None


async def _state(d: Path) -> tuple[str, dict[str, Any], dict[str, Any] | None]:
    s, st, res = state_of(d)
    if s == "lost" and pid_alive(st.get("pid")):          # stale heartbeat but the pid is there: give it one beat to show it lives
        before = st.get("updated_at")
        for _ in range(35):
            await asyncio.sleep(0.2)
            s, st, res = state_of(d)
            if (read_json(d / "state.json", {}) or {}).get("updated_at") != before:
                st = read_json(d / "state.json", {}) or {}
                return ("waiting" if st.get("state") == "waiting" else "running") if pid_alive(st.get("pid")) else s, st, res
    return s, st, res


def read_events(d: Path, after: int, limit: int) -> list[dict[str, Any]]:
    """Events with seq > after, from an incremental (seq, byte offset) index of events.jsonl."""
    path = d / "events.jsonl"
    try:
        stt = path.stat()
    except OSError:
        return []
    ino, done, seqs, offs = _index.get(str(path), (stt.st_ino, 0, [], []))
    if ino != stt.st_ino or stt.st_size < done:
        ino, done, seqs, offs = stt.st_ino, 0, [], []
    if stt.st_size > done:
        with open(path, "rb") as f:
            f.seek(done)
            data = f.read(stt.st_size - done)
        pos = 0
        while (nl := data.find(b"\n", pos)) >= 0:
            m = _SEQ.match(data, pos)
            if m:
                seqs.append(int(m.group(1)))
                offs.append(done + pos)
            pos = nl + 1
        done += pos
        _index[str(path)] = (ino, done, seqs, offs)
        while len(_index) > 32:
            _index.pop(next(iter(_index)))
    i = bisect.bisect_right(seqs, after)
    if i >= len(seqs):
        return []
    out: list[dict[str, Any]] = []
    with open(path, "rb") as f:
        f.seek(offs[i])
        for line in f:
            if not line.endswith(b"\n") or len(out) >= limit:
                break
            with contextlib.suppress(ValueError):
                ev = json.loads(line)
                if ev.get("seq", 0) > after:
                    out.append(ev)
    return out


def _pending(st: dict[str, Any], state: str) -> dict[str, list[Any]]:
    p = st.get("pending") if state in ("running", "waiting") else None
    p = p if isinstance(p, dict) else {}
    return {"approvals": list(p.get("approvals") or []), "questions": list(p.get("questions") or [])}


def _append(path: Path, obj: dict[str, Any]) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    try:
        os.write(fd, (json.dumps(obj, separators=(",", ":"), ensure_ascii=False) + "\n").encode())
    finally:
        os.close(fd)


class DurableRuns:
    def __init__(self, home: Path | None = None, env: dict[str, str] | None = None):
        self.home, self.env = home, env

    @property
    def root(self) -> Path:
        return root(self.home)

    # ---- start
    def start(self, args: dict[str, Any], *, vixi: dict[str, Any] | None = None) -> dict[str, Any]:
        """`args` has a resolved cwd. `vixi` = {home, browser, computer, approval_mode} for the MCP server (None: no Vixi tools)."""
        from .registry import ADAPTERS, adapter_for, key_for
        try:
            from .base import RunSpec
            RunSpec(prompt="", cwd=".", model=args.get("model"), session_id=args.get("session_id"))
        except ValueError as e:
            from hermes_node.tools import ToolError
            raise ToolError("invalid_args", str(e)) from e
        agent = str(args.get("agent") or "")
        if agent not in ADAPTERS and not agent.startswith("acp:"):
            from hermes_node.tools import ToolError
            raise ToolError("bad_agent", "unknown coding agent")
        if not adapter_for(agent, self.env).path:
            from hermes_node.tools import ToolError
            raise ToolError("not_installed", f"{agent} is not installed on this computer.")
        r = self.root
        r.mkdir(parents=True, exist_ok=True, mode=0o700)
        prune(r)
        run_id = "cr" + uuid.uuid4().hex[:14]
        d = r / run_id
        d.mkdir(mode=0o700)
        keys, label = key_for(agent) if args.get("use_key") else ({}, None)
        policy = args.get("policy") if isinstance(args.get("policy"), dict) else {}
        spec = {"run_id": run_id, "agent": agent, "prompt": str(args.get("prompt") or ""), "cwd": str(args["cwd"]), "model": args.get("model"),
                "mode": str(args.get("mode") or "accept_edits"), "session_id": args.get("session_id"), "started_at": time.time(),
                "policy": {"auto": bool(policy.get("auto")), "allow": [str(x)[:200] for x in policy.get("allow") or [] if isinstance(x, str)][:100]},
                "parent": args.get("parent") if isinstance(args.get("parent"), dict) else None,
                "key_envs": sorted(keys), "key_label": label}       # key NAMES only: the values go into the host's env below
        if args.get("timeout_s"):
            spec["timeout_s"] = float(args["timeout_s"])
        if vixi is not None and args.get("vixi_tools", True) is not False:
            mode = "auto" if spec["mode"] == "auto" or spec["policy"]["auto"] else "smart"
            write_json(d / "vixi.json", {**vixi, "approval_mode": mode})
            spec["vixi"] = {"argv": frozen_argv("mcp-coder", "--run", str(d), home=d.parent.parent)}
        write_json(d / "spec.json", spec)
        self._launch(d, spec, keys)
        return {"run_id": run_id, "state": "running", "agent": agent, "cwd": spec["cwd"], "dir": str(d)}

    def _launch(self, d: Path, spec: dict[str, Any], keys: dict[str, str]) -> None:
        env = dict(self.env if self.env is not None else os.environ)
        env.update(keys)
        pid = spawn(d, env)
        old = read_json(d / "state.json", {}) or {}
        write_json(d / "state.json", {**{k: old[k] for k in ("inbox_offset", "mcp_offset") if k in old}, "pid": pid, "state": "running",
                                      "run_id": spec["run_id"], "agent": spec["agent"], "cwd": spec["cwd"], "parent": spec.get("parent"),
                                      "started_at": spec["started_at"], "session_id": spec.get("session_id"), "updated_at": time.time(),
                                      "cursor": old.get("cursor", 0)})

    # ---- read
    async def events(self, run_id: str, after: int = 0, wait_s: float = 0.0, limit: int = LIMIT_MAX) -> dict[str, Any]:
        d = run_dir(run_id, self.home)
        after, limit = max(0, int(after or 0)), max(1, min(LIMIT_MAX, int(limit or LIMIT_MAX)))
        deadline = time.monotonic() + max(0.0, min(WAIT_MAX_S, float(wait_s or 0)))
        while True:
            evs = read_events(d, after, limit)
            state, st, res = await _state(d)
            if evs or state in ("finished", "lost") or time.monotonic() >= deadline:
                if state == "finished" and not evs:
                    evs = read_events(d, after, limit)      # the last events land just before result.json
                out: dict[str, Any] = {"run_id": run_id, "events": evs, "cursor": evs[-1]["seq"] if evs else after, "state": state,
                                       "pending": _pending(st, state)}
                if state == "finished" and res is not None and (not evs or len(evs) < limit):
                    out["result"] = {k: res.get(k) for k in ("outcome", "session_id", "cost_usd", "summary", "files_changed", "duration_ms", "usage")}
                return out
            await asyncio.sleep(0.2)

    def list(self, active_only: bool = False) -> dict[str, Any]:
        try:
            dirs = sorted((x for x in self.root.iterdir() if (x / "spec.json").is_file()), key=lambda x: x.stat().st_mtime, reverse=True)
        except OSError:
            dirs = []
        runs = []
        for d in dirs:
            state, st, res = state_of(d)
            if active_only and state not in ("running", "waiting"):
                continue
            spec = read_json(d / "spec.json", {}) or {}
            row = {"run_id": d.name, "agent": spec.get("agent"), "state": state, "cwd": spec.get("cwd"), "started_at": spec.get("started_at"),
                   "parent": spec.get("parent"), "cursor": st.get("cursor", 0)}
            if st.get("finished_at"):
                row["finished_at"] = st["finished_at"]
            if (s := (res or {}).get("summary") or st.get("summary")):
                row["summary"] = str(s)[:300]
            runs.append(row)
            if len(runs) >= 50:
                break
        return {"runs": runs}

    # ---- commands
    async def _ack(self, d: Path, iid: str, types: tuple[str, ...], match: Any = None) -> dict[str, Any] | None:
        """Wait for the host to answer inbox command `iid` with one of `types` (or an event `match` accepts); None: ignored or no answer."""
        st = read_json(d / "state.json", {}) or {}
        after = max(0, int(st.get("cursor") or 0) - 50)
        end = time.monotonic() + ACK_WAIT_S
        while time.monotonic() < end:
            for ev in read_events(d, after, LIMIT_MAX):
                after = ev["seq"]
                if (ev.get("inbox_id") == iid and ev.get("type") in types) or (match and match(ev)):
                    return ev
                if ev.get("inbox_id") == iid and ev.get("type") == "command.ignored":
                    return None
            if state_of(d)[0] in ("finished", "lost"):
                return None
            await asyncio.sleep(0.1)
        return None

    async def _command(self, d: Path, cmd: dict[str, Any]) -> str:
        iid = "i" + uuid.uuid4().hex[:10]
        _append(d / "inbox.jsonl", {"id": iid, "ts": time.time(), **cmd})
        return iid

    async def send(self, run_id: str, text: str, question_id: str | None = None) -> dict[str, Any]:
        d = run_dir(run_id, self.home)
        text = (text or "").strip()
        if not text:
            from hermes_node.tools import ToolError
            raise ToolError("invalid_args", "text is required")
        async with _lock(d):
            state, st, _res = await _state(d)
            qs = _pending(st, state)["questions"]
            if state in ("running", "waiting") and (question_id or len(qs) == 1):
                qid = question_id or qs[0]["id"]
                iid = await self._command(d, {"cmd": "answer", "question_id": qid, "text": text[:8000], "by": "parent"})
                ok = await self._ack(d, iid, ("question.answered",))
                return {"delivered": ok is not None, "how": "answer"}
            if state in ("running", "waiting"):
                iid = await self._command(d, {"cmd": "send", "text": text[:8000]})
                ev = await self._ack(d, iid, ("user.message",))
                return {"delivered": True, "how": ev.get("how", "queued") if ev else "queued"}
            # finished or lost: the next turn of the same session, same run id, seq continues
            spec = read_json(d / "spec.json", {}) or {}
            sid = (_res or {}).get("session_id") or st.get("session_id") or spec.get("session_id")
            if not sid:
                return {"delivered": False, "how": "resume", "error": "the run has no session to continue"}
            from .registry import key_for
            keys, _ = key_for(spec.get("agent", "")) if spec.get("key_envs") else ({}, None)
            iid = "i" + uuid.uuid4().hex[:10]
            spec.update(prompt=text[:8000], session_id=sid, resumed={"inbox_id": iid, "at": time.time()})
            write_json(d / "spec.json", spec)
            with contextlib.suppress(OSError):
                (d / "result.json").unlink()
            self._launch(d, spec, keys)
            return {"delivered": True, "how": "resume"}

    async def approve(self, run_id: str, approval_id: str, decision: str, message: str = "") -> dict[str, Any]:
        d = run_dir(run_id, self.home)
        state, st, _ = await _state(d)
        if not any(a.get("id") == approval_id for a in _pending(st, state)["approvals"]):
            return {"resolved": False}
        iid = await self._command(d, {"cmd": "approve", "approval_id": approval_id, "decision": decision, "message": (message or "")[:2000]})
        ev = await self._ack(d, iid, ("approval.resolved",), match=lambda e: e.get("type") == "approval.resolved" and e.get("id") == approval_id)
        return {"resolved": bool(ev and ev.get("type") == "approval.resolved")}

    async def cancel(self, run_id: str) -> dict[str, Any]:
        d = run_dir(run_id, self.home)
        state, st, _ = await _state(d)
        if state not in ("running", "waiting"):
            return {"cancelled": False, "state": state}
        await self._command(d, {"cmd": "cancel"})
        end = time.monotonic() + 8.0
        while time.monotonic() < end and state_of(d)[0] in ("running", "waiting"):
            await asyncio.sleep(0.2)
        if state_of(d)[0] in ("running", "waiting") and pid_alive(st.get("pid")):
            with contextlib.suppress(OSError):
                os.kill(int(st["pid"]), 15)          # the host's SIGTERM handler cancels too
        return {"cancelled": True}


_locks: dict[str, asyncio.Lock] = {}


def _lock(d: Path) -> asyncio.Lock:
    """One `send` at a time per run (the node is the only writer): two quick messages to a finished run must not start two hosts."""
    return _locks.setdefault(str(d), asyncio.Lock())
