"""Vixi AI for Work state inside the gateway: the org context (cached) and per-run taint / sensitivity.

Org context comes from the agent socket (``GET /work/context`` → control ``GET /internal/org/context``)::

    {"org": {"id", "name", "slug", "domains": ["acme.com"], "allowedDomains": ["docs.google.com", "*.acme.dev"]} | null,
     "membership": {"role": "member"}, "user": {"id", "name", "kind": "person" | "agent"},
     "spaces": [{"id", "name", "kind"}],
     "agent": {"job", "ownerId", "ownerName", "stage", "browserDomains": {"allow": [], "deny": []}} | null,
     "stale"?: true}

A run is one Vixi session (what stays in the model's context). It is tainted once a tool result carries content
from outside the org (CONTRACT §3): web/browser pages on non-allowlisted domains, email from senders outside the
org's domains, guest-uploaded files, connector content authored by external users. Stdlib only.
"""
from __future__ import annotations

import json
import re
import threading
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Callable
from urllib.parse import urlsplit

from . import client

log = logging.getLogger("hermes_cloud.work")
CONTEXT_TTL = 60.0
_lock = threading.Lock()
_cache: tuple[float, dict[str, Any]] | None = None
_last_good: dict[str, Any] | None = None

CLASS_RANK = {"public": 0, "internal": 1, "confidential": 2, "restricted": 3}
URL_RE = re.compile(r"https?://[^\s\"'<>)\]]+", re.I)
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})")
WEB_TOOLS = frozenset({"web_search", "web_extract", "browser_exec", "browser_cdp"})   # the cloud browser (upstream v0.23.0)
ALWAYS_EXTERNAL = {"x_search": "x.com", "whatsapp_read": "WhatsApp", "telegram_read": "Telegram",
                   **{t: "your browser" for t in (
                       "user_browser_tabs", "user_browser_snapshot", "user_browser_text", "user_browser_screenshot",
                       "user_browser_evaluate", "user_browser_dom", "user_browser_find", "user_browser_storage",
                       "user_browser_console", "user_browser_errors", "user_browser_network", "user_browser_pdf",
                       "user_browser_hover")},
                   **{t: "your computer" for t in ("node_read_file", "node_list_files", "node_run")}}
GITHUB_EXTERNAL = frozenset({"NONE", "FIRST_TIMER", "FIRST_TIME_CONTRIBUTOR"})


# --------------------------------------------------------------------------- org context
def fetch_context(timeout: float = 4.0, fresh: bool = False) -> dict[str, Any] | None:
    status, payload = client.call("GET", "/work/context/fresh" if fresh else "/work/context", timeout=timeout)
    if status != 200:
        log.debug("org context read failed: HTTP %s", status)
    return payload if status == 200 and isinstance(payload, dict) else None


def context(fetch: Callable[[], dict[str, Any] | None] | None = None, *, fresh: bool = False) -> dict[str, Any] | None:
    """The org context, cached 60 s; on failure the last good one (None if never known)."""
    global _cache, _last_good
    now = time.monotonic()
    with _lock:
        if not fresh and _cache and now - _cache[0] < CONTEXT_TTL:
            return _cache[1]
    try:
        ctx = fetch() if fetch else fetch_context(fresh=fresh)
    except Exception:  # noqa: BLE001 - agent down: fall back to what we knew
        ctx = None
    with _lock:
        if ctx is not None:
            _cache, _last_good = (now, ctx), ctx
            return ctx
        return _last_good


def seed(ctx: dict[str, Any]) -> None:
    """Take a context pushed by the watcher, so tools, hooks and the prompt share one fresh answer."""
    global _cache, _last_good
    with _lock:
        _cache, _last_good = (time.monotonic(), ctx), ctx


def reset() -> None:
    global _cache, _last_good
    with _lock:
        _cache, _last_good = None, None
    RUNS.clear()


def in_org(ctx: dict[str, Any] | None) -> bool:
    return bool(ctx and isinstance(ctx.get("org"), dict) and ctx["org"].get("id"))


def org_domains(ctx: dict[str, Any] | None) -> list[str]:
    org = (ctx or {}).get("org") or {}
    return [str(d).lower() for d in org.get("domains") or [] if d]


def agent_info(ctx: dict[str, Any] | None) -> dict[str, Any] | None:
    a = (ctx or {}).get("agent")
    user = (ctx or {}).get("user") or {}
    if isinstance(a, dict) and (user.get("kind") in (None, "agent")):
        return a
    return None


def is_agent(ctx: dict[str, Any] | None) -> bool:
    return ((ctx or {}).get("user") or {}).get("kind") == "agent"


def canonical(v: Any) -> str:
    """Canonical JSON (sorted keys, no spaces), the same as control's ``canonicalJson``."""
    return json.dumps(v, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def args_hash(args: Any) -> str:
    import hashlib
    return hashlib.sha256(canonical(args if args is not None else {}).encode("utf-8")).hexdigest()


def _grant_args(tool: str, args: Any) -> dict[str, Any]:
    """The args a grant is bound to. Vixi coerces tool args to the schema after the pre_tool_call hook (a model's
    ``"to": "a@b.c"`` reaches send_email as ``["a@b.c"]``), so address fields are compared as lists."""
    a = dict(args) if isinstance(args, dict) else {}
    if tool == "send_email":
        for k in ("to", "cc"):
            v = a.get(k)
            items = v if isinstance(v, list) else [v] if isinstance(v, str) else []
            items = [str(x).strip() for x in items if isinstance(x, str) and x.strip()]
            if items:
                a[k] = items
            else:
                a.pop(k, None)
    return a


def grant_key(tool: str, args: Any) -> str:
    return f"{tool}:{args_hash(_grant_args(tool, args))}"


def stage(ctx: dict[str, Any] | None) -> str | None:
    a = agent_info(ctx)
    return str(a["stage"]) if a and a.get("stage") else None


def allowlist(ctx: dict[str, Any] | None) -> list[str]:
    org = (ctx or {}).get("org") or {}
    out = org_domains(ctx) + [str(d).lower() for d in org.get("allowedDomains") or [] if d]
    a = agent_info(ctx) or {}
    out += [str(d).lower() for d in ((a.get("browserDomains") or {}).get("allow") or []) if d]
    return out


def domain_allowed(host: str, allowed: list[str]) -> bool:
    h = host.lower().rstrip(".")
    for d in allowed:
        d = d.lstrip("*").lstrip(".")
        if d and (h == d or h.endswith("." + d)):
            return True
    return False


def email_in_org(addr: str, domains: list[str]) -> bool:
    return domain_allowed(addr.rsplit("@", 1)[-1], domains)


# --------------------------------------------------------------------------- runs
@dataclass
class Run:
    tainted: bool = False
    reasons: list[str] = field(default_factory=list)
    classification: str | None = None
    browser_host: str | None = None
    at: float = field(default_factory=time.monotonic)
    # Replay of an accepted shadow proposal (fetched once per run from control): {proposalId, tool, args, argsHash,
    # token}; `execution_used` once the call carrying the token was allowed.
    execution: dict[str, Any] | None = None
    execution_checked: bool = False
    execution_used: bool = False
    # Proof for tools whose server side re-checks policy (send_email): grant key (tool + args hash) →
    # {"approvalId": ...} after an org approval was granted, or {"execution": {proposalId, token}}.
    grants: dict[str, dict[str, Any]] = field(default_factory=dict)
    # Org approvals still undecided when the hook had to return (grant key → approval id): the retry re-checks them.
    pending: dict[str, str] = field(default_factory=dict)


class Runs:
    MAX = 500

    def __init__(self) -> None:
        self._runs: dict[str, Run] = {}
        self._lock = threading.Lock()

    def get(self, key: str) -> Run:
        with self._lock:
            r = self._runs.get(key)
            if r is None:
                r = self._runs[key] = Run()
                while len(self._runs) > self.MAX:
                    self._runs.pop(next(iter(self._runs)))
            return r

    def clear(self) -> None:
        with self._lock:
            self._runs.clear()


RUNS = Runs()


def run_key(session_id: Any = None, task_id: Any = None) -> str:
    return str(session_id or task_id or "default")


def run_ref(session_id: Any = None, task_id: Any = None) -> dict[str, Any]:
    return {"sessionId": str(session_id) if session_id else None, "taskId": str(task_id) if task_id else None}


# --------------------------------------------------------------------------- taint detection
def parse_result(result: Any) -> Any:
    if isinstance(result, (dict, list)):
        return result
    if isinstance(result, str):
        try:
            return json.loads(result)
        except ValueError:
            return result
    return result


def _walk(v: Any, fn: Callable[[dict[str, Any]], None], depth: int = 0) -> None:
    if depth > 12:
        return
    if isinstance(v, dict):
        fn(v)
        for x in v.values():
            _walk(x, fn, depth + 1)
    elif isinstance(v, list):
        for x in v[:500]:
            _walk(x, fn, depth + 1)


def max_classification(result: Any) -> str | None:
    best: list[str | None] = [None]

    def fn(d: dict[str, Any]) -> None:
        c = d.get("classification")
        if isinstance(c, str) and c.lower() in CLASS_RANK:
            if best[0] is None or CLASS_RANK[c.lower()] > CLASS_RANK[best[0]]:
                best[0] = c.lower()

    _walk(result, fn)
    return best[0]


def _hosts(v: Any) -> list[str]:
    out: list[str] = []
    strings: list[str] = []

    def collect(x: Any, depth: int = 0) -> None:
        if depth > 12:
            return
        if isinstance(x, str):
            strings.append(x)
        elif isinstance(x, dict):
            for y in x.values():
                collect(y, depth + 1)
        elif isinstance(x, list):
            for y in x[:500]:
                collect(y, depth + 1)

    collect(v)
    for s in strings:
        for m in URL_RE.finditer(s[:200_000]):
            h = urlsplit(m.group(0)).hostname
            if h and h not in out:
                out.append(h)
    return out


def _senders(result: Any) -> list[str]:
    found: list[str] = []

    def add(text: Any) -> None:
        if isinstance(text, str):
            found.extend(m.group(0).lower() for m in EMAIL_RE.finditer(text))

    def fn(d: dict[str, Any]) -> None:
        name = d.get("name")
        if isinstance(name, str) and name.lower() in ("from", "sender", "reply-to") and "value" in d:
            add(d.get("value"))  # Gmail payload.headers
        for k in ("from", "sender"):
            v = d.get(k)
            if isinstance(v, str):
                add(v)
            elif isinstance(v, dict):  # Graph {"emailAddress": {"address"}}
                ea = v.get("emailAddress") if isinstance(v.get("emailAddress"), dict) else v
                add(ea.get("address"))

    _walk(result, fn)
    return found


def _marker_reasons(result: Any) -> list[str]:
    reasons: list[str] = []

    def fn(d: dict[str, Any]) -> None:
        if d.get("tainted") is True:
            reasons.append("marked external")
        if d.get("guestUpload") is True or d.get("uploadedByGuest") is True or (
                isinstance(d.get("uploadedBy"), dict) and d["uploadedBy"].get("role") == "guest"):
            reasons.append("file uploaded by a guest")
        if d.get("externalAuthor") is True or d.get("authorExternal") is True:
            reasons.append("content written by someone outside the org")
        if d.get("is_ext_shared_channel") is True or d.get("is_external") is True:
            reasons.append("Slack message from a shared external channel")
        if isinstance(d.get("user_team"), str) and isinstance(d.get("team"), str) and d["user_team"] != d["team"]:
            reasons.append("Slack message from another workspace")
        if d.get("author_association") in GITHUB_EXTERNAL:
            reasons.append("GitHub content from outside the org")

    _walk(result, fn)
    return reasons


def taint_reasons(tool: str, args: Any, result: Any, ctx: dict[str, Any] | None, run: Run) -> list[str]:
    """Why this tool result taints the run ([] if it doesn't). Updates the run's current browser host."""
    a = args if isinstance(args, dict) else {}
    parsed = parse_result(result)
    reasons: list[str] = []
    allowed = allowlist(ctx)
    if tool in ALWAYS_EXTERNAL:
        reasons.append(f"read {ALWAYS_EXTERNAL[tool]} content")
    if tool in WEB_TOOLS:
        # browser_exec opens pages from its code, browser_cdp from its params (Page.navigate {url})
        where = a.get("url") or (a.get("code") if tool == "browser_exec" else a.get("params") if tool == "browser_cdp" else None)
        hosts = _hosts(where) if where else []
        if tool.startswith("browser_"):
            if hosts:
                run.browser_host = hosts[0]
            elif run.browser_host:
                hosts = [run.browser_host]
        if tool in ("web_search", "web_extract"):
            hosts += [h for h in _hosts(parsed) if h not in hosts]
        if tool == "web_search" and not hosts:
            reasons.append("web search results")
        outside = [h for h in hosts if not domain_allowed(h, allowed)]
        if outside:
            reasons.append("web page on " + ", ".join(outside[:3]))
    if tool == "connected_api" and str(a.get("method") or "GET").upper() == "GET":
        domains = org_domains(ctx)
        outsiders = sorted({s.rsplit("@", 1)[-1] for s in _senders(parsed) if not email_in_org(s, domains)})
        if outsiders:
            reasons.append("email from " + ", ".join(outsiders[:3]))
    reasons += _marker_reasons(parsed)
    return list(dict.fromkeys(reasons))
