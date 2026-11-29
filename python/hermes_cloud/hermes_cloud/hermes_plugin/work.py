"""Toolset ``hermes_cloud_work`` (Vixi AI for Work, CONTRACT §6): registered only when the instance user is in an org.

Every tool goes through the agent socket (``/work/*``) to control's ``/internal/*`` endpoints, which check the
calling instance user's access (the two-key rule is enforced in SQL by control, never here):

| tool | socket → control | body |
|---|---|---|
| company_search | /internal/knowledge/search | {query, spaceIds?, limit?} |
| company_answer | /internal/knowledge/answer | {question, spaceIds?, channel: "agent"} |
| remember | /internal/knowledge/remember | {text, scope, runRef} |
| recall | /internal/knowledge/recall | {query, limit?} |
| request_access | /internal/knowledge/access-requests | {documentId, reason} |
| create_task_for | /internal/agents/tasks | {assignee, title, input: {details, due?}, runRef, tainted} |
| report_to_owner | /internal/agents/report | {summary, details?, status, result?, runRef, tainted, taintReasons} |
| propose | /internal/agents/propose | {action, args, reason, runRef, tainted, exec, argsHash} |
| send_email (teammates) | /internal/agents/mail/send | {to, cc, subject, text, inReplyTo?, runRef, tainted, taintReasons, classification, approvalId? / execution?} |

``send_email`` goes through the policy hook like every tool (risk: a send with external reach unless every recipient
is inside the org; shadow → a proposal; a tainted run → approval). Control re-checks the same policy on mail/send, so
the call carries the proof the hook obtained (the granted approval id, or an accepted proposal's execution token).

Stdlib only; errors come back to the model as ``{"ok": false, "error": {...}}``.
"""
from __future__ import annotations

import json
import threading
from typing import Any

from . import client, org, policy

TOOLSET = "hermes_cloud_work"

_SPACES = {"type": "array", "items": {"type": "string"},
           "description": "Optional Space ids to limit the search to (from the Spaces list in your instructions)."}

SCHEMAS: dict[str, dict[str, Any]] = {
    "company_search": {
        "name": "company_search",
        "description": (
            "Search your company's knowledge (documents, wikis, tickets, chats in the Spaces you can access). Returns "
            "numbered sources with title, link, snippet, Space, owner, last update and classification. Cite them as "
            "[n] when you use them. You only ever see what you are allowed to open."),
        "parameters": {"type": "object", "properties": {
            "query": {"type": "string"}, "spaces": _SPACES,
            "limit": {"type": "integer", "minimum": 1, "maximum": 25}}, "required": ["query"]},
    },
    "company_answer": {
        "name": "company_answer",
        "description": (
            "Get a cited answer to a question about your company from its knowledge. Returns answer_md with [n] "
            "citations, the citations, a confidence, and sometimes restrictedHints: people who own a relevant document "
            "you cannot open. For those, say who owns it and offer request_access; never guess its contents."),
        "parameters": {"type": "object", "properties": {"question": {"type": "string"}, "spaces": _SPACES},
                       "required": ["question"]},
    },
    "remember": {
        "name": "remember",
        "description": (
            "Save a durable fact for later (a preference, decision, how something works). scope: 'agent' (only you "
            "and the person you are talking to), 'team' (your team) or 'org' (everyone in the company). Never store "
            "secrets or restricted content in team or org memory."),
        "parameters": {"type": "object", "properties": {
            "text": {"type": "string", "maxLength": 2000},
            "scope": {"type": "string", "enum": ["agent", "team", "org"], "default": "agent"}}, "required": ["text"]},
    },
    "recall": {
        "name": "recall",
        "description": "Look up saved memories relevant to a query (only ones you are allowed to see).",
        "parameters": {"type": "object", "properties": {
            "query": {"type": "string"}, "limit": {"type": "integer", "minimum": 1, "maximum": 20}},
            "required": ["query"]},
    },
    "request_access": {
        "name": "request_access",
        "description": (
            "Ask a document's owner for access on the user's behalf (the owner approves or declines in Vixi AI). Use the "
            "document_id from a restricted hint or search result, and a one-sentence reason."),
        "parameters": {"type": "object", "properties": {
            "document_id": {"type": "string"}, "reason": {"type": "string", "maxLength": 500}},
            "required": ["document_id", "reason"]},
    },
    "create_task_for": {
        "name": "create_task_for",
        "description": (
            "Hand a task to a teammate: an AI teammate or a person in your company (name, email or id). They see it "
            "in Vixi AI (and Slack or email if set up)."),
        "parameters": {"type": "object", "properties": {
            "assignee": {"type": "string", "description": "AI teammate or person: name, email or id."},
            "title": {"type": "string", "maxLength": 200},
            "details": {"type": "string", "maxLength": 8000},
            "due": {"type": "string", "description": "Optional due date, YYYY-MM-DD."}},
            "required": ["assignee", "title"]},
    },
    "report_to_owner": {
        "name": "report_to_owner",
        "description": (
            "Send your owner a short report: what you did, what is waiting on them, anything unusual. Use it when you "
            "finish a task, get blocked, or have proposals to review. For a workflow step, put the fields the task asks "
            "for in result."),
        "parameters": {"type": "object", "properties": {
            "summary": {"type": "string", "maxLength": 2000},
            "details": {"type": "string", "maxLength": 8000},
            "status": {"type": "string", "enum": ["done", "blocked", "needs_review", "info"], "default": "info"},
            "result": {"type": "object", "additionalProperties": True,
                       "description": "Structured result for a workflow step: the fields its task asks for."}},
            "required": ["summary"]},
    },
    "send_email": {
        "name": "send_email",
        "description": (
            "Send an email from your own mailbox (as yourself, with your owner's organization in the From name). to and "
            "cc are lists of addresses. Use reply_to_message_id (the Message-ID of an email you received) to reply in "
            "its thread. Emails to people outside the organization, or after you read outside content, may need "
            "approval first; never paste confidential material into an email to outsiders."),
        "parameters": {"type": "object", "properties": {
            "to": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 20},
            "subject": {"type": "string", "maxLength": 300},
            "body": {"type": "string", "maxLength": 100000},
            "cc": {"type": "array", "items": {"type": "string"}, "maxItems": 20},
            "reply_to_message_id": {"type": "string", "maxLength": 500}},
            "required": ["to", "subject", "body"]},
    },
    "propose": {
        "name": "propose",
        "description": (
            "Propose an action for your owner to accept or reject instead of doing it (used automatically in shadow "
            "mode). action is the tool you would call, args its arguments, reason one sentence why."),
        "parameters": {"type": "object", "properties": {
            "action": {"type": "string"}, "args": {"type": "object", "additionalProperties": True},
            "reason": {"type": "string", "maxLength": 1000}}, "required": ["action"]},
    },
}


def _post(path: str, body: dict[str, Any], timeout: float = 60.0) -> dict[str, Any]:
    try:
        status, payload = client.call("POST", path, body, timeout=timeout)
    except client.AgentUnavailable as exc:
        return {"ok": False, "error": {"code": "agent_unavailable", "message": str(exc)}}
    if status not in (200, 201) or not isinstance(payload, dict):
        code = payload["error"].get("code") if isinstance(payload, dict) and isinstance(payload.get("error"), dict) else "error"
        return {"ok": False, "error": {"code": code or "error", "message": client._err(payload, status)}}
    return {"ok": True, **payload}


def _spaces(p: dict[str, Any]) -> list[str] | None:
    s = p.get("spaces")
    return [str(x) for x in s if x][:20] if isinstance(s, list) and s else None


def _run(kwargs: dict[str, Any]) -> tuple[dict[str, Any], org.Run]:
    sid, tid = kwargs.get("session_id") or None, kwargs.get("task_id") or None
    return org.run_ref(sid, tid), org.RUNS.get(org.run_key(sid, tid))


def company_search(p: dict[str, Any], **kw: Any) -> dict[str, Any]:
    body: dict[str, Any] = {"query": str(p.get("query") or "")[:1000]}
    if _spaces(p):
        body["spaceIds"] = _spaces(p)
    if isinstance(p.get("limit"), int):
        body["limit"] = max(1, min(int(p["limit"]), 25))
    res = _post("/work/knowledge/search", body)
    if res.get("ok") and isinstance(res.get("results"), list):
        res["results"] = [{"n": i + 1, **r} for i, r in enumerate(res["results"]) if isinstance(r, dict)]
        res["cite_as"] = "[n]"
    return res


def company_answer(p: dict[str, Any], **kw: Any) -> dict[str, Any]:
    body: dict[str, Any] = {"question": str(p.get("question") or "")[:2000], "channel": "agent"}
    if _spaces(p):
        body["spaceIds"] = _spaces(p)
    return _post("/work/knowledge/answer", body, timeout=120.0)


def remember(p: dict[str, Any], **kw: Any) -> dict[str, Any]:
    scope = p.get("scope") if p.get("scope") in ("agent", "team", "org") else "agent"
    ref, _ = _run(kw)
    return _post("/work/knowledge/remember", {"text": str(p.get("text") or "")[:2000], "scope": scope, "runRef": ref})


def recall(p: dict[str, Any], **kw: Any) -> dict[str, Any]:
    body: dict[str, Any] = {"query": str(p.get("query") or "")[:1000]}
    if isinstance(p.get("limit"), int):
        body["limit"] = max(1, min(int(p["limit"]), 20))
    return _post("/work/knowledge/recall", body)


def request_access(p: dict[str, Any], **kw: Any) -> dict[str, Any]:
    return _post("/work/knowledge/access-requests",
                 {"documentId": str(p.get("document_id") or ""), "reason": str(p.get("reason") or "")[:500]})


def create_task_for(p: dict[str, Any], **kw: Any) -> dict[str, Any]:
    ref, run = _run(kw)
    inp: dict[str, Any] = {"details": str(p.get("details") or "")[:8000]}
    if p.get("due"):
        inp["due"] = str(p["due"])[:10]
    return _post("/work/agents/tasks", {"assignee": str(p.get("assignee") or "")[:200],
                                        "title": str(p.get("title") or "")[:200], "input": inp, "runRef": ref,
                                        "tainted": run.tainted})


MAX_RESULT_BYTES = 64_000


def report_to_owner(p: dict[str, Any], **kw: Any) -> dict[str, Any]:
    ref, run = _run(kw)
    status = p.get("status") if p.get("status") in ("done", "blocked", "needs_review", "info") else "info"
    body: dict[str, Any] = {"summary": str(p.get("summary") or "")[:2000], "details": str(p.get("details") or "")[:8000],
                            "status": status, "runRef": ref, "tainted": run.tainted, "taintReasons": run.reasons[:10]}
    result = p.get("result")
    if result is not None:
        try:
            size = len(json.dumps(result, default=str).encode()) if isinstance(result, dict) else -1
        except (TypeError, ValueError):
            size = -1
        if size < 0 or size > MAX_RESULT_BYTES:
            return {"ok": False, "error": {"code": "invalid", "message": "result must be an object under 64 KB"}}
        body["result"] = result
    return _post("/work/agents/report", body)


def propose(p: dict[str, Any], **kw: Any) -> dict[str, Any]:
    res = policy.propose(str(p.get("action") or "")[:120], p.get("args") if isinstance(p.get("args"), dict) else {},
                         reason=str(p.get("reason") or "")[:1000], session_id=kw.get("session_id") or None,
                         task_id=kw.get("task_id") or None)
    if res.get("ok"):
        return {"ok": True, "status": "proposed", "proposal_id": res.get("id"),
                "message": f"{policy.PROPOSED}. Your owner will accept or reject it."}
    return {"ok": False, "error": {"code": "propose_failed", "message": str(res.get("error"))}}


def _addrs(v: Any) -> list[str]:
    items = v if isinstance(v, list) else [v] if isinstance(v, str) else []
    return [str(x).strip() for x in items if isinstance(x, str) and x.strip()][:20]


def send_email(p: dict[str, Any], **kw: Any) -> dict[str, Any]:
    ref, run = _run(kw)
    to, cc = _addrs(p.get("to")), _addrs(p.get("cc"))
    if not to:
        return {"ok": False, "error": {"code": "invalid", "message": "to needs at least one address"}}
    body: dict[str, Any] = {"to": to, "cc": cc, "subject": str(p.get("subject") or "")[:300],
                            "text": str(p.get("body") or "")[:100000], "runRef": ref, "tainted": run.tainted,
                            "taintReasons": run.reasons[:10], "classification": run.classification}
    if p.get("reply_to_message_id"):
        body["inReplyTo"] = str(p["reply_to_message_id"])[:500]
    grant = run.grants.pop(org.grant_key("send_email", p), None) or {}
    if grant.get("approvalId"):
        body["approvalId"] = grant["approvalId"]
    if grant.get("execution"):
        body["execution"] = grant["execution"]
    res = _post("/work/agents/mail/send", body)
    if res.get("ok"):
        return {"ok": True, "sent": True, "message_id": res.get("messageId"), "from": res.get("from")}
    return res


HANDLERS = {"company_search": company_search, "company_answer": company_answer, "remember": remember,
            "recall": recall, "request_access": request_access, "create_task_for": create_task_for,
            "report_to_owner": report_to_owner, "propose": propose, "send_email": send_email}
#: Tools only AI teammates get (they have a mailbox; people send from their own connected accounts).
AGENT_ONLY = frozenset({"send_email"})


def _handler(name: str):
    fn = HANDLERS[name]

    def handler(params, **kwargs):
        try:
            res = fn(params if isinstance(params, dict) else {}, **kwargs)
        except Exception as exc:  # noqa: BLE001
            res = {"ok": False, "error": {"code": "internal", "message": type(exc).__name__}}
        return json.dumps(res)
    return handler


_lock = threading.Lock()
_ctx: Any = None
_handles: dict[str, Any] = {}


def wanted(c: dict[str, Any] | None) -> set[str]:
    """The tool names this org context calls for: none outside an org, no agent-only tools for people."""
    if not org.in_org(c):
        return set()
    agent = org.is_agent(c)
    return {n for n in SCHEMAS if agent or n not in AGENT_ONLY}


def sync(context: dict[str, Any] | None = None) -> bool:
    """Make the registered Work tools match the org context. Idempotent and safe from any thread; registering or
    disposing bumps the registry generation, so the next turn sees the change with no restart. Returns in_org."""
    c = context if context is not None else org.context()
    want = wanted(c)
    with _lock:
        if _ctx is None:
            return org.in_org(c)
        for name in set(_handles) - want:  # left the org, or became a person
            h = _handles.pop(name)
            try:
                h.dispose()
            except Exception:  # noqa: BLE001
                pass
        for name in sorted(want - set(_handles)):  # joined / created / became a teammate
            h = _ctx.register_tool(name=name, toolset=TOOLSET, schema=SCHEMAS[name], handler=_handler(name))
            _handles[name] = h if h is not None else _NoHandle()
    return org.in_org(c)


class _NoHandle:
    """Stand-in when the host's register_tool returns no handle: nothing to dispose, but the tool is known."""

    def dispose(self) -> None:
        pass


def registered() -> set[str]:
    with _lock:
        return set(_handles)


def register(ctx, context: dict[str, Any] | None = None) -> bool:
    """Keep the plugin context and register the tools the org context calls for. The first of many ``sync`` calls."""
    global _ctx
    with _lock:
        _ctx = ctx
        _handles.clear()
    return sync(context)
