"""Gateway-only socket proxy for Calendar / Todos / Automations (docs/TIME.md §5.3, §6 "Internal"), personal agents
(docs/AGENTS.md §3 "Internal") and Workspaces (docs/handoffs/workspaces-contract.md A "Internal routes"; PUT carries a JSON
body like POST/PATCH).

The plugin tools (``hermes_plugin/{calendar,todos,automations,agents}.py``) call ``/calendar/*``, ``/todos*``,
``/automations*`` and ``/user-agents*`` on the agent socket; this forwards an allowlisted set to control's ``/internal/instance/...`` with the
instance token (which never enters the gateway). The attribution query parameters ``vixi_session`` / ``vixi_member`` /
``vixi_swarm_run`` (time_common.attribution) are removed from the query and sent as headers ``x-vixi-session`` /
``x-vixi-member`` / ``x-vixi-swarm-run``; control records actor = agent with that session.
"""
from __future__ import annotations

import logging
import re
from typing import Any, Awaitable, Callable
from urllib.parse import parse_qsl, urlencode

import httpx

log = logging.getLogger("hermes_cloud.time")

_ID = r"[A-Za-z0-9_.~:@%+-]{1,200}"
# A personal agent by id or by its URL-encoded name (40 characters, each up to 12 when percent-encoded); "self" = the
# agent the calling session's run belongs to.
_AGENT = r"[A-Za-z0-9_.~:@%+-]{1,500}"
# (method, socket path regex). The control path is "/internal/instance" + the socket path.
ROUTES: tuple[tuple[str, re.Pattern[str]], ...] = tuple((m, re.compile(p)) for m, p in (
    ("GET", r"^/calendar/(calendars|status)$"),
    ("GET", r"^/calendar/events$"),
    ("POST", r"^/calendar/events$"),
    ("GET", rf"^/calendar/events/{_ID}$"),
    ("PATCH", rf"^/calendar/events/{_ID}$"),
    ("DELETE", rf"^/calendar/events/{_ID}$"),
    ("POST", rf"^/calendar/events/{_ID}/rsvp$"),
    ("POST", r"^/calendar/find-time$"),
    ("GET", r"^/todos$"),
    ("POST", r"^/todos$"),
    ("GET", r"^/todos/lists$"),
    ("POST", r"^/todos/plan-day$"),
    ("POST", r"^/todos/reorder$"),
    ("GET", r"^/todos/suggestions$"),
    ("POST", r"^/todos/suggestions$"),
    ("PATCH", rf"^/todos/{_ID}$"),
    ("DELETE", rf"^/todos/{_ID}$"),
    ("GET", r"^/automations$"),
    ("POST", r"^/automations$"),
    ("POST", r"^/automations/(test|import|from-run)$"),
    ("POST", rf"^/automations/runs/{_ID}$"),
    ("GET", rf"^/automations/{_ID}$"),
    ("PATCH", rf"^/automations/{_ID}$"),
    ("DELETE", rf"^/automations/{_ID}$"),
    ("POST", rf"^/automations/{_ID}/(pause|resume|run|test|cancel)$"),
    ("POST", rf"^/automations/{_ID}/runs/{_ID}/cancel$"),
    # Personal agents (docs/AGENTS.md §3, hermes_plugin/agents.py)
    ("GET", r"^/user-agents$"),
    ("POST", r"^/user-agents$"),
    ("GET", rf"^/user-agents/{_AGENT}$"),
    ("PATCH", rf"^/user-agents/{_AGENT}$"),
    ("DELETE", rf"^/user-agents/{_AGENT}$"),
    ("POST", rf"^/user-agents/{_AGENT}/(pause|resume|run|remember)$"),
    ("GET", rf"^/user-agents/{_AGENT}/activity$"),
    # Workspaces (docs/handoffs/workspaces-contract.md A, internal routes)
    ("GET", r"^/workspaces$"),
    ("POST", r"^/workspaces$"),
    ("GET", r"^/workspaces/context$"),
    ("GET", rf"^/workspaces/{_ID}$"),
    ("PATCH", rf"^/workspaces/{_ID}/brief$"),
    ("PUT", rf"^/workspaces/{_ID}/log/{_ID}$"),
    ("POST", rf"^/sessions/{_ID}/workspace$"),
    ("POST", r"^/workspace-suggestions$"),
    # Software factory: the chat's project and its coding-agent allow-list (factory.py)
    ("GET", r"^/projects/context$"),
    ("POST", rf"^/projects/{_ID}/approvals$"),
    # OpenStreetMap fair use: maps/weather OSM calls share one rate limit + cache in control (hermes_plugin/geo.py)
    ("POST", r"^/geo/fetch$"),
))
# socket path -> control path where lane B's route differs from the socket's /<area>/... shape
ALIASES = {"/todos/lists": "/todo-lists"}
ATTR = {"vixi_session": "x-vixi-session", "vixi_member": "x-vixi-member", "vixi_swarm_run": "x-vixi-swarm-run"}
PREFIXES = ("/calendar/", "/todos/", "/automations/", "/user-agents/", "/workspaces/", "/projects/")
EXACT = ("/todos", "/automations", "/user-agents", "/workspaces", "/workspace-suggestions", "/geo/fetch")
_SESSION_WORKSPACE = re.compile(rf"^/sessions/{_ID}/workspace$")
BODY_METHODS = ("POST", "PATCH", "PUT")


def handles(path: str) -> bool:
    return path in EXACT or path.startswith(PREFIXES) or bool(_SESSION_WORKSPACE.match(path))


def allowed(method: str, path: str) -> bool:
    # "." / ".." as an id would be resolved by the HTTP client into another control path (/x/../y -> /y): never an id.
    if any(seg in (".", "..") for seg in path.split("/")):
        return False
    return any(m == method and rx.match(path) for m, rx in ROUTES)


def split_query(query: str) -> tuple[str, dict[str, str]]:
    """``(query without the attribution params, headers)``."""
    keep, headers = [], {}
    for k, v in parse_qsl(query, keep_blank_values=False):
        if k in ATTR:
            headers[ATTR[k]] = v[:200]
        else:
            keep.append((k, v))
    return urlencode(keep), headers


Requester = Callable[..., Awaitable[tuple[int, Any]]]


class TimeProxy:
    def __init__(self, http: httpx.AsyncClient | None, api_url: str, headers: Callable[[], dict[str, str]],
                 *, request: Requester | None = None, timeout: float = 30.0) -> None:
        self.http = http
        self.api_url = api_url
        self.headers = headers
        self._request = request
        self.timeout = timeout

    async def _send(self, method: str, path: str, body: Any, extra: dict[str, str]) -> tuple[int, Any]:
        if self._request is not None:
            return await self._request(method, path, body, extra)
        if not self.api_url or self.http is None:
            return 503, {"error": {"code": "instance_unavailable", "message": "control plane not configured"}}
        try:
            r = await self.http.request(method, self.api_url + path, json=body if method != "GET" else None,
                                        headers={**self.headers(), **extra}, timeout=self.timeout)
        except httpx.HTTPError as exc:
            return 502, {"error": {"code": "instance_unavailable", "message": type(exc).__name__}}
        try:
            payload = r.json() if r.content else None
        except ValueError:
            payload = {"error": {"code": "invalid", "message": "non-JSON response from control"}}
        return r.status_code, payload

    async def handle(self, method: str, target: str, data: Any) -> tuple[int, Any]:
        path, _, query = target.partition("?")
        path = path.rstrip("/") or "/"
        if not allowed(method, path):
            return 404, {"error": {"code": "not_found", "message": f"{method} {path}"}}
        if method in BODY_METHODS and data is not None and not isinstance(data, dict):
            return 400, {"error": {"code": "invalid", "message": "JSON object body required"}}
        q, extra = split_query(query)
        control_path = "/internal/instance" + ALIASES.get(path, path) + (f"?{q}" if q else "")
        body = (data if data is not None else {}) if method in BODY_METHODS else None
        return await self._send(method, control_path, body, extra)
