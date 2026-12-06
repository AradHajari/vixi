"""Durable coder run host: `vixi-node coder-host <run dir>`, one detached process per run (coders/durable.py starts it).

It outlives the node (own session, stdin closed, output to host.log), so an app update, a crash or `launchctl kickstart` of the
node does not end a coding run. Everything goes through files in the run dir, so a restarted node serves the run with no memory:
  spec.json     what to run (no secrets: a BYOK key arrives only in this process's environment, names in spec["key_envs"])
  events.jsonl  every event, one per line, seq monotonic across turns and resumes (seq first on the line: cheap to index)
  state.json    pid, state, heartbeat, pending approvals/questions, inbox offset, cursor
  inbox.jsonl   commands from the node: approve, send, answer, cancel
  mcp-out.jsonl questions and progress from the Vixi MCP server (coders/mcp_server.py); answers/<id>.json go back to it
  result.json   the outcome, written last
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import re
import signal
import sys
import time
from pathlib import Path
from typing import Any

from .base import HELPER, KeepAwake, RunSpec
from .events import SCHEMA_VERSION, DeltaCoalescer, clip, now

HEARTBEAT_S = 5.0
TURN_TIMEOUT_S = 6 * 3600.0     # one agent process; a durable run is meant to keep going until it is done or stopped


def read_json(p: Path, default: Any = None) -> Any:
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return default


def write_json(p: Path, obj: Any) -> None:
    tmp = p.with_name(f".{p.name}.{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(obj, f, separators=(",", ":"))
    os.replace(tmp, p)


def last_seq(p: Path) -> int:
    """The last seq in events.jsonl (read from the tail only)."""
    try:
        with open(p, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - 65536))
            lines = f.read().splitlines()
    except OSError:
        return 0
    for line in reversed(lines):
        try:
            return int(json.loads(line)["seq"])
        except (ValueError, KeyError, TypeError):
            continue
    return 0


class Tail:
    """New whole lines of an append-only JSONL file, from a byte offset."""

    def __init__(self, path: Path, offset: int = 0):
        self.path, self.offset = path, offset

    def read(self) -> list[dict[str, Any]]:
        try:
            with open(self.path, "rb") as f:
                f.seek(self.offset)
                data = f.read()
        except OSError:
            return []
        end = data.rfind(b"\n") + 1
        self.offset += end
        out = []
        for line in data[:end].splitlines():
            with contextlib.suppress(ValueError):
                o = json.loads(line)
                if isinstance(o, dict):
                    out.append(o)
        return out


class Host:
    def __init__(self, run_dir: str | Path):
        self.dir = Path(run_dir)
        self.spec: dict[str, Any] = read_json(self.dir / "spec.json", {}) or {}
        self.run_id = str(self.spec.get("run_id") or self.dir.name)
        self.agent = str(self.spec.get("agent") or "")
        self.seq = last_seq(self.dir / "events.jsonl")
        st = read_json(self.dir / "state.json", {}) or {}
        self.inbox = Tail(self.dir / "inbox.jsonl", int(st.get("inbox_offset") or 0))
        self.mcp_out = Tail(self.dir / "mcp-out.jsonl", int(st.get("mcp_offset") or 0))
        self.state = "running"
        self.approvals: dict[str, dict[str, Any]] = {}
        self.questions: dict[str, dict[str, Any]] = {}
        self.queue: list[tuple[str, str | None]] = []      # messages that wait for a resume turn: (text, inbox id)
        self.ad: Any = None
        self.cancelled = False
        self.turns = 0          # user turns: the prompt plus each message delivered
        self.procs = 0          # agent processes this host ran (a message to a non-live agent starts the next one)
        self.usage = {"input_tokens": 0, "output_tokens": 0, "cache_read_tokens": 0, "cache_write_tokens": 0, "cost_usd": None}
        self.summary = ""
        self.files: set[str] = set()
        self.outcome = "completed"
        self.session_id: str | None = self.spec.get("session_id")
        # the BYOK key: this process's environment only, never a file; the agent child gets it, the MCP server does not
        self.keys = {k: os.environ.pop(k) for k in self.spec.get("key_envs") or [] if k in os.environ}
        self._fd = os.open(self.dir / "events.jsonl", os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        self.co = DeltaCoalescer(self._write)
        self._state_dirty = 0.0

    # ---- events
    async def _write(self, ev: dict[str, Any]) -> None:
        self.seq += 1
        ev = {"v": SCHEMA_VERSION, "seq": self.seq, **{k: v for k, v in ev.items() if k not in ("v", "seq")}}
        os.write(self._fd, (json.dumps(ev, separators=(",", ":"), ensure_ascii=False, default=str) + "\n").encode("utf-8", "replace"))
        self._track(ev)

    def mk(self, type_: str, **kw: Any) -> dict[str, Any]:
        return {"v": SCHEMA_VERSION, "seq": 0, "ts": now(), "run_id": self.run_id, "agent": self.agent, "type": type_, **kw}

    async def emit(self, type_: str, **kw: Any) -> None:
        await self.co.push(self.mk(type_, **kw))

    def _track(self, ev: dict[str, Any]) -> None:
        t = ev.get("type")
        changed = False
        if t == "approval.request":
            self.approvals[str(ev.get("id"))] = ev
            changed = True
        elif t == "approval.resolved":
            changed = self.approvals.pop(str(ev.get("id")), None) is not None
        elif t == "question":
            self.questions[str(ev.get("id"))] = ev
            changed = True
        elif t == "question.answered":
            changed = self.questions.pop(str(ev.get("id")), None) is not None
        elif t == "usage":
            for k in ("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens"):
                if isinstance(ev.get(k), int):
                    self.usage[k] += ev[k]
            if isinstance(ev.get("cost_usd"), (int, float)):
                self.usage["cost_usd"] = (self.usage["cost_usd"] or 0.0) + float(ev["cost_usd"])
            self._meter(ev)
        elif t == "message" and isinstance(ev.get("text"), str) and ev["text"].strip():
            self.summary = ev["text"].strip()[:4000]
        elif t == "diff" and ev.get("path"):
            self.files.add(str(ev["path"]))
        elif t == "run.started" and ev.get("session_id"):
            self.session_id = ev["session_id"]
        if changed:
            new = "waiting" if (self.approvals or self.questions) else "running"
            self.state = new if self.state in ("running", "waiting") else self.state
            self.save_state()

    def _meter(self, ev: dict[str, Any]) -> None:
        """BYOK runs are counted by Vixi (the tool's own meter does not see them); so is Gemini CLI, which reports no usage history."""
        label = self.spec.get("key_label")
        if not label and self.agent != "gemini":
            return
        with contextlib.suppress(Exception):
            from hermes_node import usage_meter
            usage_meter.record(self.agent, ev, project=os.path.basename(str(self.spec.get("cwd") or "")) or None, key_label=label)

    def save_state(self, **extra: Any) -> None:
        st = {"pid": os.getpid(), "state": self.state, "run_id": self.run_id, "agent": self.agent, "cwd": self.spec.get("cwd"),
              "parent": self.spec.get("parent"), "started_at": self.spec.get("started_at"), "session_id": self.session_id,
              "cursor": self.seq, "updated_at": time.time(), "inbox_offset": self.inbox.offset, "mcp_offset": self.mcp_out.offset,
              "pending": {"approvals": list(self.approvals.values()), "questions": list(self.questions.values())},
              "summary": self.summary[:300], **extra}
        with contextlib.suppress(OSError):
            write_json(self.dir / "state.json", st)

    # ---- commands
    async def on_event(self, ev: dict[str, Any]) -> None:
        """The adapter's emit: seq is assigned at write time (after coalescing), so one counter covers every turn and the host's own events."""
        t = ev.get("type")
        if t == "run.finished" and self.queue and not self.cancelled:
            return        # this process ended on purpose (a message waits for the next turn): not the end of the run
        if t == "run.started" and self.procs > 1:
            return        # a resume turn inside one run: the run started once
        await self.co.push({**ev, "run_id": self.run_id})

    async def command(self, c: dict[str, Any]) -> None:
        cmd, iid = c.get("cmd"), c.get("id")
        if cmd == "approve":
            ok = bool(self.ad and self.ad.resolve(str(c.get("approval_id")), str(c.get("decision")), str(c.get("message") or "")[:2000]))
            if not ok:
                await self.emit("command.ignored", inbox_id=iid, reason="no such approval")
        elif cmd == "answer":
            qid = str(c.get("question_id") or "")
            if qid in self.questions:
                (self.dir / "answers").mkdir(exist_ok=True)
                write_json(self.dir / "answers" / f"{qid}.json", {"text": str(c.get("text") or "")})
                await self.emit("question.answered", id=qid, text=str(c.get("text") or "")[:4000], by=str(c.get("by") or "parent"), inbox_id=iid)
            else:
                await self.emit("command.ignored", inbox_id=iid, reason="no such question")
        elif cmd == "send":
            text = str(c.get("text") or "").strip()[:8000]
            if not text:
                return
            ad = self.ad
            if ad is not None and ad.live and not self.queue and await ad.send_live(text):
                self.turns += 1
                await self.emit("user.message", text=text, how="live", inbox_id=iid)
                return
            self.queue.append((text, iid))
            if ad is not None and not ad._finished:
                await self.emit("status", state="steering")
                await ad.cancel()          # cancel + resume: the text becomes the next turn of the same session
        elif cmd == "cancel":
            await self.cancel()

    async def cancel(self) -> None:
        self.cancelled = True
        self.queue.clear()
        if self.ad is not None:
            await self.ad.cancel()

    async def _pump(self) -> None:
        """Inbox, MCP questions/progress and the heartbeat, every 0.2 s (stdlib only: no file watcher)."""
        beat = 0.0
        while True:
            for c in self.inbox.read():
                with contextlib.suppress(Exception):
                    await self.command(c)
                self.save_state()
            for m in self.mcp_out.read():
                t, qid = m.get("type"), str(m.get("id") or "")
                if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", qid):     # becomes answers/<id>.json: no path parts
                    qid = ""
                if t == "question" and qid and qid not in self.questions:
                    await self.emit("question", id=qid, text=clip(m.get("text") or "", 4000)[0],
                                    **({"options": m["options"]} if isinstance(m.get("options"), list) else {}))
                elif t == "question.expired" and qid in self.questions:
                    await self.emit("question.answered", id=qid, text="", by="timeout")
                elif t == "progress" and m.get("text"):
                    await self.emit("progress", text=clip(m["text"], 2000)[0])
                self.save_state()
            if time.monotonic() - beat > HEARTBEAT_S:
                beat = time.monotonic()
                self.save_state()
            await asyncio.sleep(0.2)

    # ---- run
    def run_spec(self, prompt: str, session_id: str | None) -> RunSpec:
        s = self.spec
        vixi = s.get("vixi") if isinstance(s.get("vixi"), dict) else None
        mcp = None
        if vixi is not None and getattr(self.ad, "mcp_ok", True):
            mcp = {"command": vixi["argv"][0], "args": list(vixi["argv"][1:])}
        return RunSpec(prompt=prompt, cwd=str(s.get("cwd")), model=s.get("model"), mode=str(s.get("mode") or "accept_edits"),
                       session_id=session_id, env_extra=dict(self.keys), timeout_s=float(s.get("timeout_s") or TURN_TIMEOUT_S),
                       policy=dict(s.get("policy") or {}), mcp=mcp, instructions=HELPER if mcp else None)

    async def run(self) -> int:
        from .registry import adapter_for
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGTERM, signal.SIGINT):
            with contextlib.suppress(NotImplementedError):
                loop.add_signal_handler(sig, lambda: asyncio.ensure_future(self.cancel()))
        with contextlib.suppress(AttributeError, OSError):
            signal.signal(signal.SIGHUP, signal.SIG_IGN)      # the terminal or app that started the node going away is not a stop
        self.save_state()
        KeepAwake.acquire()        # caffeinate -w <this pid>: the Mac stays awake while the run lives, and lets go if we die
        pump = asyncio.ensure_future(self._pump())
        t0 = now()
        prompt = str(self.spec.get("prompt") or "")
        res: dict[str, Any] = {}
        try:
            if (r := self.spec.get("resumed")) and isinstance(r, dict):
                await self.emit("user.message", text=prompt[:8000], how="resume", inbox_id=r.get("inbox_id"))
            while True:
                self.turns += 1
                self.procs += 1
                self.ad = adapter_for(self.agent, dict(os.environ))
                self.ad.run_id = self.run_id
                res = await self.ad.run(self.run_spec(prompt, self.session_id), self.on_event)
                self.session_id = res.get("session_id") or self.session_id
                self.outcome = str(res.get("outcome") or "failed")
                self.files |= set(getattr(self.ad, "files_changed", set()))
                if self.cancelled:
                    break
                if not self.queue:
                    for c in self.inbox.read():          # a message that landed while the agent was exiting still gets its turn
                        await self.command(c)
                    if not self.queue:
                        break
                if not self.session_id:
                    await self.emit("error", code="no_session", message="The agent ended before it had a session to continue.", retryable=False)
                    break
                text, iid = self.queue.pop(0)
                while self.queue:                      # several messages while one turn was ending: one turn
                    more, iid = self.queue.pop(0)
                    text += "\n\n" + more
                await self.emit("user.message", text=text, how="resume", inbox_id=iid)
                prompt = text
        except Exception as e:  # noqa: BLE001 - whatever happens, the run ends with a result
            self.outcome = "failed"
            await self.emit("error", code="host", message=f"{type(e).__name__}: {str(e)[:200]}", retryable=False)
        finally:
            KeepAwake.release()
        if self.cancelled:
            self.outcome = "cancelled"
        await self.co.close()
        for qid in list(self.questions):           # nobody can answer them now
            await self._write(self.mk("question.answered", id=qid, text="", by="run_end"))
        result = {"run_id": self.run_id, "outcome": self.outcome, "session_id": self.session_id, "cost_usd": self.usage["cost_usd"],
                  "summary": self.summary, "files_changed": len(self.files), "duration_ms": int((now() - float(self.spec.get("started_at") or t0)) * 1000),
                  "usage": {**self.usage, "turns": self.turns}}
        pump.cancel()
        write_json(self.dir / "result.json", result)
        self.state = "finished"
        self.save_state(finished_at=time.time())
        os.close(self._fd)
        return 0


def main(argv: list[str]) -> int:
    if not argv:
        print("usage: vixi-node coder-host <run dir>", file=sys.stderr)
        return 2
    os.umask(0o077)
    try:
        host = Host(argv[0])
    except Exception as e:  # noqa: BLE001 - a run that cannot even start still ends with a result, never "lost"
        d = Path(argv[0])
        write_json(d / "result.json", {"run_id": d.name, "outcome": "failed", "session_id": None, "cost_usd": None,
                                        "summary": f"The run could not start: {type(e).__name__}: {str(e)[:200]}", "files_changed": 0,
                                        "duration_ms": 0, "usage": {"turns": 0}})
        st = read_json(d / "state.json", {}) or {}
        write_json(d / "state.json", {**st, "pid": os.getpid(), "state": "finished", "updated_at": time.time(), "finished_at": time.time()})
        raise
    return asyncio.run(host.run())
