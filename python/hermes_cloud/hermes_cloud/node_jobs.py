"""Commands on the person's laptop that outlive the step (``node_run`` jobs; docs/BACKGROUND.md "On your computer").

The node protocol is synchronous: ``tool.invoke terminal`` answers when the command exits, and the node kills it at its
own limit (``terminal_max_timeout_s``, 3600 s) or on ``tool.cancel``. So the command can only keep running while this
sidecar keeps the call open. A job is that call held by the sidecar instead of by the plugin's HTTP request:

- ``start``: the call runs as a task here (the node's limit: the model's ``timeout_s`` for a chat that cannot receive a
  notice, else :data:`JOB_MAX_S`); the plugin then polls ``wait`` in short slices, so it can react between them.
- ``background``: the step is over (Send now's yield, the turn's Stop, ``timeout_s`` passed, or ``background=true``):
  the job is listed (``GET /hermes-cloud/background``, ``where: computer``) and, when it ends, a completion event file
  goes to ``.hermes-cloud/bg-events/`` for the gateway plugin (hermes_plugin/background.py), which tells the chat.
- ``stop``: ``tool.cancel`` to the node (it kills the process tree), by the person (the chip) or Vixi (``node_process``).
- ``stop_chat``: the app's Stop on a turn (``Agent._close_chat_background``) stops that chat's jobs that were still the
  turn's own step: those still in the foreground, and those the plugin moved to the background only because the turn
  was being stopped (it may notice the interrupt before the sidecar sees the Stop). A job the model started with
  ``background=true``, or that moved at its ``timeout_s`` or on Send now, keeps running (the person stops it from the
  chip).

A job survives a short disconnect of the computer (hands.py holds the call for a node that can resume) and ends with
the error when the computer stays away, like any other failure.

A sidecar restart loses the open call, so nobody would hear how the command ended. Each job's id, chat, device and
state are therefore kept in ``.hermes-cloud/node-jobs.json`` while it runs; on boot every job that was running in the
background gets a ``lost_on_restart`` completion event, so its chat is told (the command itself may still be running on
the computer: the notice says so). A job that was still inside its step needs no event: the step's poll gets 404.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import secrets
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable

log = logging.getLogger("hermes_cloud.node_jobs")

JOB_MAX_S = 3600.0          # the node's own terminal_max_timeout_s
KEEP_DONE_S = 600.0         # a finished foreground job's result waits this long for its poller
COMMAND_MAX = 120
TAIL = 4000
LOST = "lost_on_restart"    # hermes_plugin/background.py LOST


@dataclass
class Job:
    id: str
    session: str | None
    command: str
    node: str | None
    started: float = field(default_factory=time.time)
    task: asyncio.Task | None = None
    result: dict[str, Any] | None = None
    ended: float | None = None
    background: bool = False
    moved_by: str | None = None   # why it went to the background: background | timeout | yield | stop
    chat: str | None = None
    stopped_by: str | None = None
    node_label: str = ""
    tail: dict[str, str] = field(default_factory=dict)
    total: dict[str, int] = field(default_factory=dict)   # characters heard per stream, the offsets ``wait`` takes

    def listen(self, stream: str, chunk: str) -> None:
        self.tail[stream] = (self.tail.get(stream, "") + chunk)[-TAIL:]
        self.total[stream] = self.total.get(stream, 0) + len(chunk)

    def since(self, offsets: dict[str, Any] | None) -> dict[str, str]:
        """The output heard after ``offsets`` (per stream, from an earlier ``offset``), at most the kept tail."""
        out = {}
        for stream, text in self.tail.items():
            try:
                seen = int((offsets or {}).get(stream) or 0)
            except (TypeError, ValueError):
                seen = 0
            new = self.total.get(stream, 0) - max(0, seen)
            if new > 0:
                out[stream] = text[-new:]
        return out


Invoke = Callable[..., Awaitable[dict[str, Any]]]


class NodeJobs:
    def __init__(self, home: Path, invoke: Invoke):
        """``invoke(**kwargs)`` runs the call on the computer (the sidecar's one device path, ``Agent.device_call``; it
        gets ``listener``)."""
        self.home, self.invoke = home, invoke
        self.jobs: dict[str, Job] = {}
        self.state_file = home / ".hermes-cloud" / "node-jobs.json"
        self.lost = self._recover()

    # ---------------------------------------------------------------- persistence
    def _save(self) -> None:
        """The running jobs (id, chat, device, state), so a restart can tell their chats."""
        rows = [{"id": j.id, "session": j.session, "chat": j.chat, "device": j.node, "node": j.node_label,
                 "command": j.command[:2000], "started": j.started, "state": "background" if j.background else "running"}
                for j in self.jobs.values() if j.result is None]
        try:
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.state_file.with_suffix(".tmp")
            tmp.write_text(json.dumps({"jobs": rows}), encoding="utf-8")
            os.replace(tmp, self.state_file)
        except OSError:
            log.warning("node jobs: state not saved", exc_info=True)

    def _recover(self) -> list[str]:
        """Boot: the jobs the last sidecar left running are lost (their call is gone). Background ones get a completion
        event so the chat hears it; the file is cleared. Returns the ids reported."""
        try:
            rows = json.loads(self.state_file.read_text(encoding="utf-8")).get("jobs")
        except (OSError, ValueError, AttributeError):
            return []
        lost = []
        for r in rows if isinstance(rows, list) else []:
            if not isinstance(r, dict) or not isinstance(r.get("id"), str) or r.get("state") != "background":
                continue
            started = r.get("started")
            self._write_event(r["id"], {
                "type": "completion", "session_id": r["id"], "command": str(r.get("command") or ""), "exit_code": None,
                "output": "", "started_at": started if isinstance(started, (int, float)) else None, "stopped_by": None,
                "where": "computer", "completion_reason": LOST})
            lost.append(r["id"])
        try:
            self.state_file.unlink()
        except OSError:
            pass
        if lost:
            log.warning("node jobs: %d background command(s) lost in the restart: %s", len(lost), ", ".join(lost))
        return lost

    # ---------------------------------------------------------------- lifecycle
    def start(self, node: str | None, command: str, kwargs: dict[str, Any], session: str | None, *,
              node_label: str = "") -> Job:
        """``node``: the device id the command runs on (or the name the caller was given)."""
        job = Job(id=f"nproc_{secrets.token_hex(6)}", session=session, command=command, node=node, node_label=node_label)
        self.jobs[job.id] = job
        job.task = asyncio.ensure_future(self._run(job, kwargs))
        self._gc()
        self._save()
        return job

    async def _run(self, job: Job, kwargs: dict[str, Any]) -> None:
        try:
            res = await self.invoke(listener=job.listen, **kwargs)
        except asyncio.CancelledError:
            res = {"ok": False, "result": {"cancelled": True, "exit_code": None},
                   "error": {"code": "cancelled", "message": "stopped"}}
        except Exception as exc:  # noqa: BLE001 - HandsError and friends: the job ends with the error
            to_dict = getattr(exc, "to_dict", None)
            res = to_dict() if callable(to_dict) else {"ok": False, "error": {"code": "error", "message": str(exc)[:300]}}
        job.result, job.ended = res if isinstance(res, dict) else {"ok": False}, time.time()
        if isinstance(job.result, dict) and job.result.get("node"):
            job.node_label = str(job.result["node"])
        if job.background:
            self._report(job)
        self._save()

    async def wait(self, job_id: str, wait_s: float, since: dict[str, Any] | None = None) -> dict[str, Any] | None:
        """The job's result when it ended within ``wait_s`` (the job is then forgotten), ``{"running": true, ...}`` else
        (with ``output``: what each stream printed after the ``since`` offsets, and ``offset`` for the next call), None
        for an unknown id."""
        job = self.jobs.get(job_id)
        if job is None:
            return None
        if job.task is not None and not job.task.done():
            try:
                await asyncio.wait_for(asyncio.shield(job.task), timeout=max(0.0, min(wait_s, 30.0)))
            except asyncio.TimeoutError:
                pass
        if job.result is None:
            return {"running": True, "job": job.id, "seconds": round(time.time() - job.started, 1),
                    "output": job.since(since), "offset": dict(job.total)}
        if not job.background:
            self.jobs.pop(job.id, None)
        return job.result

    def background(self, job_id: str, chat: str | None, why: str | None = None) -> dict[str, Any] | None:
        """The step is over; the job keeps running and reports its end to ``chat``. Already ended: its result. ``why``
        (the plugin's reason) decides whether the turn's Stop still ends it (:meth:`stop_chat`)."""
        job = self.jobs.get(job_id)
        if job is None:
            return None
        if job.result is not None:
            self.jobs.pop(job.id, None)
            return {"ended": True, "result": job.result}
        job.background, job.chat = True, chat or job.session
        job.moved_by = why if why in ("background", "timeout", "yield", "stop") else None
        self._save()
        log.info("node job %s moved to the background (chat %s)", job.id, job.chat)
        return {"ended": False, "job": job.id}

    def stop(self, job_id: str, by: str) -> bool:
        job = self.jobs.get(job_id)
        if job is None or job.result is not None or job.task is None:
            return False
        job.stopped_by = by if by in ("user", "vixi") else "user"
        job.task.cancel()   # hands._invoke sends tool.cancel to the node, which kills the process tree
        log.info("node job %s stopped by %s", job.id, job.stopped_by)
        return True

    def stop_chat(self, chat: str) -> list[str]:
        """The app's Stop on a turn of ``chat``: stop the jobs that were that turn's running step (still in the foreground,
        or moved to the background by that same Stop). Jobs backgrounded on purpose keep running. Returns the ids."""
        stopped = []
        for job in list(self.jobs.values()):
            if chat not in (job.chat, job.session) or job.result is not None:
                continue
            if job.background and job.moved_by != "stop":
                continue
            if self.stop(job.id, "user"):
                stopped.append(job.id)
        return stopped

    # ---------------------------------------------------------------- views
    def status(self, job_id: str) -> dict[str, Any] | None:
        job = self.jobs.get(job_id)
        if job is None:
            return None
        out: dict[str, Any] = {"job": job.id, "command": job.command, "running": job.result is None,
                               "seconds": round((job.ended or time.time()) - job.started, 1)}
        if job.result is not None:
            out["result"] = job.result
        else:
            out["tail"] = dict(job.tail)
        return out

    def running(self) -> list[dict[str, Any]]:
        """Background jobs still running, in the ``GET /hermes-cloud/background`` row shape."""
        out = []
        for j in self.jobs.values():
            if j.background and j.result is None:
                cmd = " ".join(j.command.split())
                out.append({"id": j.id, "sessionId": j.chat, "command": cmd[:COMMAND_MAX - 1] + "…" if len(cmd) > COMMAND_MAX else cmd,
                            "startedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(j.started)),
                            "where": "computer", "node": j.node_label or j.node or None})
        return out

    def owns(self, job_id: str) -> bool:
        return job_id in self.jobs

    # ---------------------------------------------------------------- reporting
    def _report(self, job: Job) -> None:
        """The end of a background job, for the gateway plugin (it records the finished row and tells the chat)."""
        res = job.result or {}
        inner = res.get("result") if isinstance(res.get("result"), dict) else {}
        err = res.get("error") if isinstance(res.get("error"), dict) else (inner.get("error") if isinstance(inner.get("error"), dict) else None)
        out = "\n".join(x for x in (str(inner.get("stdout") or "").rstrip(), str(inner.get("stderr") or "").rstrip()) if x)
        if err and not out:
            out = f"[{err.get('code')}] {err.get('message') or ''}".strip()
        code = inner.get("exit_code")
        evt = {"type": "completion", "session_id": job.id, "command": job.command,
               "exit_code": code if isinstance(code, int) else None, "output": out[-TAIL:],
               "started_at": job.started, "stopped_by": job.stopped_by, "where": "computer",
               "completion_reason": "killed" if job.stopped_by else ("exited" if isinstance(code, int) else "failed")}
        if inner.get("timed_out"):
            evt["completion_reason"] = "timed_out"
        self._write_event(job.id, evt)
        self.jobs.pop(job.id, None)

    def _write_event(self, job_id: str, evt: dict[str, Any]) -> None:
        d = self.home / ".hermes-cloud" / "bg-events"
        try:
            d.mkdir(parents=True, exist_ok=True)
            tmp = d / f"{job_id}.json.tmp"
            tmp.write_text(json.dumps(evt), encoding="utf-8")
            os.replace(tmp, d / f"{job_id}.json")
        except OSError:
            log.warning("node job %s: could not write its end event", job_id, exc_info=True)

    def _gc(self) -> None:
        now = time.time()
        for jid in [j.id for j in self.jobs.values() if j.ended and now - j.ended > KEEP_DONE_S]:
            self.jobs.pop(jid, None)
