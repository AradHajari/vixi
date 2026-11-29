"""Gateway-only socket proxy for Shopify Store Ops (docs/SHOPIFY.md "Hermes plugin").

The plugin (``hermes_plugin/shopify.py``, ``prompt.py``) calls ``/shopify/*`` on the agent socket; this forwards an
allowlisted set to control with the instance token (which never enters the gateway):

* ``POST /shopify/tool`` body ``{tool, args}`` -> ``POST /internal/shopify/tool`` with a per-tool timeout. Mutations may
  block on a human approval (control waits up to ~290 s), so those calls get 300 s instead of the agent's usual 15 s;
  ``coding_task_status`` long-polls (``wait_s`` + 30 s). The answer is control's MCP-style result, passed through.
* ``GET /shopify/status`` -> ``GET /internal/shopify/status``, cached 30 s and persisted (last good, marked
  ``stale`` when control is unreachable) so the prompt section can still name the stores.
"""
from __future__ import annotations

import json
import logging
import os
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

log = logging.getLogger("hermes_cloud.shopify")

ControlProxy = Callable[..., Awaitable[tuple[int, Any]]]

STATUS_TTL = 30.0
DEFAULT_TIMEOUT = 60.0
MUTATION_TIMEOUT = 300.0  # control waits up to ~290 s for the owner's approval
BULK_TIMEOUT = 90.0       # shopify_bulk_query waits up to ~60 s inside control
MAX_WAIT_S = 120.0

TOOLS = frozenset({
    "shop_context", "shopify_store_overview", "shopify_graphql_query", "shopify_graphql_mutation", "shopify_bulk_query",
    "version_history", "version_show", "version_restore", "coding_agents_status", "coding_task_delegate",
    "coding_task_status", "coding_task_cancel",
})
SLOW_TOOLS = frozenset({"shopify_graphql_mutation", "version_restore"})


def _bad(status: int, code: str, message: str) -> tuple[int, Any]:
    return status, {"error": {"code": code, "message": message}}


def _num(v: Any) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


def tool_timeout(tool: str, args: dict[str, Any]) -> float:
    """Seconds the agent waits for control. Longer than control's own wait, so the agent never cuts an approval short."""
    if tool in SLOW_TOOLS:
        return MUTATION_TIMEOUT
    if tool == "coding_task_delegate":
        return MUTATION_TIMEOUT if _num(args.get("wait_s")) > 0 else DEFAULT_TIMEOUT
    if tool == "shopify_bulk_query":
        return BULK_TIMEOUT
    if tool == "coding_task_status":
        return max(0.0, min(_num(args.get("wait_s")), MAX_WAIT_S)) + 30.0
    return DEFAULT_TIMEOUT


class ShopifyProxy:
    def __init__(self, control: ControlProxy, state_dir: Path | None = None, ttl: float = STATUS_TTL,
                 on_activity: Callable[[], None] | None = None) -> None:
        self.control = control
        self.state_file = state_dir / "shopify_status.json" if state_dir else None
        self.ttl = ttl
        self.on_activity = on_activity
        self._cache: tuple[float, Any] | None = None
        self._last_good: Any = self._load()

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
            log.warning("shopify: saving status failed: %s", exc)

    async def status(self) -> tuple[int, Any]:
        now = time.monotonic()
        if self._cache and now - self._cache[0] < self.ttl:
            return 200, self._cache[1]
        status, payload = await self.control("GET", "/internal/shopify/status")
        if status == 200 and isinstance(payload, dict):
            self._cache = (now, payload)
            if payload != self._last_good:
                self._last_good = payload
                self._save(payload)
            return 200, payload
        if isinstance(self._last_good, dict):  # control unreachable: last known, marked stale
            return 200, {**self._last_good, "stale": True}
        return status if status >= 400 else 502, payload

    async def tool(self, data: Any) -> tuple[int, Any]:
        if not isinstance(data, dict):
            return _bad(400, "invalid", "JSON object body required")
        name = data.get("tool")
        args = data.get("args") if data.get("args") is not None else {}
        if not isinstance(name, str) or name not in TOOLS:
            return _bad(400, "invalid", "unknown shopify tool")
        if not isinstance(args, dict):
            return _bad(400, "invalid", "args must be an object")
        body: dict[str, Any] = {"tool": name, "args": args}
        if isinstance(data.get("sessionId"), str):
            body["sessionId"] = data["sessionId"][:200]
        if self.on_activity and (name in SLOW_TOOLS or name == "coding_task_delegate"):
            self.on_activity()  # a pending approval needs the user; keep the instance up
        return await self.control("POST", "/internal/shopify/tool", body, timeout=tool_timeout(name, args))

    async def handle(self, method: str, p: str, data: Any) -> tuple[int, Any]:
        if p == "/shopify/status":
            if method != "GET":
                return _bad(405, "invalid", "method not allowed")
            return await self.status()
        if p == "/shopify/tool":
            if method != "POST":
                return _bad(405, "invalid", "method not allowed")
            return await self.tool(data)
        return _bad(404, "not_found", p)
