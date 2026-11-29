"""Gateway-only socket proxy for Vixi AI for Work (docs/enterprise/CONTRACT.md §2 "Internal", §6).

The plugin (``hermes_plugin/work.py`` and ``policy.py``) calls ``/work/*`` on the agent socket; this forwards an
allowlisted set to control's ``/internal/*`` endpoints with the instance token (which never enters the gateway).

* ``GET /work/context`` → ``GET /internal/org/context``, cached 60 s and persisted, so a control outage still knows
  the user is in an org (the plugin then fails closed for risky tools instead of skipping org policy).
* ``POST /work/audit/event`` with ``action: "run.tainted"`` is also remembered locally (``tainted_runs``) for status.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Any, Awaitable, Callable
from urllib.parse import parse_qs, quote, unquote

log = logging.getLogger("hermes_cloud.work")

ControlProxy = Callable[..., Awaitable[tuple[int, Any]]]

# socket path -> control path (POST, JSON object bodies only)
POST_ROUTES = {
    "/work/knowledge/search": "/internal/knowledge/search",
    "/work/knowledge/answer": "/internal/knowledge/answer",
    "/work/knowledge/remember": "/internal/knowledge/remember",
    "/work/knowledge/recall": "/internal/knowledge/recall",
    "/work/knowledge/access-requests": "/internal/knowledge/access-requests",
    "/work/agents/tasks": "/internal/agents/tasks",
    "/work/agents/report": "/internal/agents/report",
    "/work/agents/propose": "/internal/agents/propose",
    "/work/agents/task-update": "/internal/agents/task-update",
    "/work/agents/execution": "/internal/agents/execution",
    "/work/agents/mail/send": "/internal/agents/mail/send",
    "/work/policy/evaluate": "/internal/policy/evaluate",
    "/work/audit/event": "/internal/audit/event",
    # swarms (docs/SWARM.md §10, lane D): a teammate as a run member; "save this run as a workflow"
    "/work/swarm/teammate-task": "/internal/swarm/teammate-task",
    "/work/workflows/from-run": "/internal/workflows/from-run",
}
APPROVAL_PREFIX = "/work/policy/approvals/"
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
CONTEXT_TTL = 60.0
NO_ORG_TTL = 5.0  # a 404 (not in an org) is re-checked soon: joining an org must not wait a minute
REFRESH_INTERVAL = 120.0   # safety net only: control pushes a "work" refresh frame on every org change (perf 2026-11-15)


class WorkProxy:
    def __init__(self, control: ControlProxy, state_dir: Path | None = None, ttl: float = CONTEXT_TTL) -> None:
        self.control = control
        self.state_file = state_dir / "org_context.json" if state_dir else None
        self.ttl = ttl
        self._ctx: tuple[float, Any] | None = None
        self._last_good: Any = self._load()
        self.tainted_runs: dict[str, dict[str, Any]] = {}
        # What decides the Work tool set. `rev` moves when it changes; the plugin acknowledges with `applied`.
        self.rev = 0
        self.applied = 0
        self._fp: Any = None
        self._cond: asyncio.Condition | None = None

    def _condition(self) -> asyncio.Condition:
        if self._cond is None:
            self._cond = asyncio.Condition()
        return self._cond

    def _fingerprint(self, payload: Any) -> tuple[Any, Any]:
        o = payload.get("org") if isinstance(payload, dict) else None
        u = payload.get("user") if isinstance(payload, dict) else None
        return ((o or {}).get("id") or None if isinstance(o, dict) else None,
                (u or {}).get("kind") if isinstance(u, dict) else None)

    async def _observe(self, payload: Any) -> None:
        fp = self._fingerprint(payload)
        if fp == self._fp:
            return
        self._fp = fp
        self.rev += 1
        cond = self._condition()
        async with cond:
            cond.notify_all()

    async def wait(self, rev: int, timeout: float) -> dict[str, Any]:
        """Long-poll: return once the revision differs from ``rev`` (or after ``timeout`` s) with the current context."""
        cond = self._condition()
        if self.rev == rev:
            try:
                async with cond:
                    await asyncio.wait_for(cond.wait_for(lambda: self.rev != rev), timeout)
            except asyncio.TimeoutError:
                pass
        status, ctx = await self.context()
        return {"rev": self.rev, "context": ctx if status == 200 else None}

    async def ready(self, wait: float) -> dict[str, Any]:
        """Re-read the context, then wait (up to ``wait`` s) for the plugin to apply it."""
        status, ctx = await self.context(fresh=True)
        deadline = time.monotonic() + max(0.0, min(wait, 10.0))
        while status == 200 and self.applied != self.rev and time.monotonic() < deadline:
            await asyncio.sleep(0.1)
        user = ctx.get("user") if isinstance(ctx, dict) and isinstance(ctx.get("user"), dict) else {}
        o = ctx.get("org") if isinstance(ctx, dict) else None
        return {"ok": status == 200, "inOrg": bool(isinstance(o, dict) and o.get("id")),
                "kind": user.get("kind") or "person", "rev": self.rev, "applied": status == 200 and self.applied == self.rev}

    async def refresh_loop(self, interval: float = REFRESH_INTERVAL) -> None:
        """Safety net for a missed push: re-read control every ``interval`` s (one indexed read)."""
        while True:
            try:
                await self.context(fresh=True)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                log.debug("work: refresh failed: %s", exc)
            await asyncio.sleep(interval)

    def _load(self) -> Any:
        try:
            return json.loads(self.state_file.read_text(encoding="utf-8")) if self.state_file else None
        except (OSError, ValueError):
            return None

    def _save(self, payload: Any) -> None:
        if not self.state_file:
            return
        try:
            self.state_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.state_file.with_suffix(".tmp")
            tmp.write_text(json.dumps(payload), encoding="utf-8")
            os.chmod(tmp, 0o600)
            tmp.replace(self.state_file)
        except OSError as exc:
            log.warning("work: saving org context failed: %s", exc)

    async def context(self, fresh: bool = False) -> tuple[int, Any]:
        now = time.monotonic()
        if not fresh and self._ctx:
            ttl = NO_ORG_TTL if self._ctx[1] == {"org": None} else self.ttl
            if now - self._ctx[0] < ttl:
                return 200, self._ctx[1]
        status, payload = await self.control("GET", "/internal/org/context")
        if status == 200 and isinstance(payload, dict):
            self._ctx = (now, payload)
            if payload != self._last_good:
                self._last_good = payload
                self._save(payload)
            await self._observe(payload)
            return 200, payload
        if status == 404:  # not in an org (or control has no org support yet)
            payload = {"org": None}
            self._ctx = (now, payload)
            if self._last_good != payload:
                self._last_good = payload
                self._save(payload)
            await self._observe(payload)
            return 200, payload
        if isinstance(self._last_good, dict):  # control unreachable: last known, marked stale
            return 200, {**self._last_good, "stale": True}
        return status if status >= 400 else 502, payload

    async def handle(self, method: str, p: str, data: Any, query: str = "") -> tuple[int, Any]:
        if p in ("/work/context", "/work/context/fresh"):
            if method != "GET":
                return 405, {"error": {"code": "invalid", "message": "method not allowed"}}
            # /fresh skips the 60 s cache (the plugin re-reads the stage before proposing in shadow mode).
            return await self.context(fresh=p.endswith("/fresh"))
        if p == "/work/context/wait":
            if method != "GET":
                return 405, {"error": {"code": "invalid", "message": "method not allowed"}}
            q = parse_qs(query)
            try:
                rev = int((q.get("rev") or ["0"])[0])
                timeout = float((q.get("timeout") or ["25"])[0])
            except ValueError:
                return 400, {"error": {"code": "invalid", "message": "bad rev or timeout"}}
            return 200, await self.wait(rev, max(1.0, min(timeout, 30.0)))
        if p == "/work/applied":
            if method != "POST":
                return 405, {"error": {"code": "invalid", "message": "method not allowed"}}
            try:
                self.applied = max(self.applied, int((data or {}).get("rev")))
            except (TypeError, ValueError, AttributeError):
                return 400, {"error": {"code": "invalid", "message": "rev required"}}
            return 200, {"ok": True}
        if p.startswith(APPROVAL_PREFIX):
            aid = unquote(p[len(APPROVAL_PREFIX):])
            if method != "GET":
                return 405, {"error": {"code": "invalid", "message": "method not allowed"}}
            if not _ID_RE.match(aid):
                return 400, {"error": {"code": "invalid", "message": "bad approval id"}}
            return await self.control("GET", f"/internal/policy/approvals/{quote(aid, safe='')}")
        target = POST_ROUTES.get(p)
        if target is None:
            return 404, {"error": {"code": "not_found", "message": p}}
        if method != "POST":
            return 405, {"error": {"code": "invalid", "message": "method not allowed"}}
        if not isinstance(data, dict):
            return 400, {"error": {"code": "invalid", "message": "JSON object body required"}}
        if p == "/work/audit/event" and data.get("action") == "run.tainted":
            ref = data.get("runRef") if isinstance(data.get("runRef"), dict) else {}
            key = str(ref.get("sessionId") or ref.get("taskId") or "?")[:200]
            self.tainted_runs[key] = {"at": time.time(), "detail": data.get("detail")}
            while len(self.tainted_runs) > 200:
                self.tainted_runs.pop(next(iter(self.tainted_runs)))
        return await self.control("POST", target, data)
