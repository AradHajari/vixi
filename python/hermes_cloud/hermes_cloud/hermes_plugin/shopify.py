"""Shopify Store Ops tools (toolset ``hermes_cloud_shopify``; docs/SHOPIFY.md "Hermes plugin").

Each tool is a thin call to the agent socket ``POST /shopify/tool`` (``shopify_proxy.py``), which forwards to control's
``POST /internal/shopify/tool`` with the instance token. The Shopify access token never leaves control; approvals,
risk classification, audit and version history all happen there, so they apply in every Hermes approval mode and in
unattended runs. The schemas mirror control's tool definitions (``services/control/src/services/shopify/tools.ts``).
Stdlib only (runs inside the Hermes gateway).
"""
from __future__ import annotations

import json
from typing import Any

from . import client

TOOLSET = "hermes_cloud_shopify"
PATH = "/shopify/tool"
TIMEOUT_MUTATION = 330.0  # control waits up to ~290 s for the owner's approval; the agent allows 300 s
TIMEOUT_BULK = 120.0
TIMEOUT_DEFAULT = 90.0
MAX_STATUS_WAIT_S = 120

_SHOP = {"type": "string", "description": "Which store (its .myshopify.com domain or name). Omit when only one store "
                                          "is connected or for the default store."}
_DOC = {"type": "string", "description": "ONE GraphQL operation (Admin API 2026-04), at most 100 KB."}
_VARS = {"type": "object", "description": "Variables for the operation.", "additionalProperties": True}
_OPNAME = {"type": "string", "description": "Operation name when the document holds named operations."}

SCHEMAS: dict[str, dict[str, Any]] = {
    "shop_context": {
        "name": "shop_context",
        "description": (
            "Start here for anything about the user's Shopify store. Returns the connected store(s): shop domain "
            "(the exact value `confirm_shop` needs for writes), name, currency, plan, health, granted scopes, the "
            "approval mode, and the Admin API version. If no store is connected, call connectors(action='connect', "
            "id='shopify') to show a Connect button; never ask for a token in chat. Open the shopify/store-ops leaf before working."),
        "parameters": {"type": "object", "properties": {}},
    },
    "shopify_store_overview": {
        "name": "shopify_store_overview",
        "description": (
            "One-call snapshot of the store: shop and plan, counts of products, collections, customers and orders, "
            "orders and gross sales of the last 7 days, unfulfilled orders, low-stock variants, the live theme and "
            "locations. Each section reports ok or the missing scope; a failed section does not fail the call. Use it "
            "for 'how is my store doing' before running custom queries."),
        "parameters": {"type": "object", "properties": {"shop": _SHOP}},
    },
    "shopify_graphql_query": {
        "name": "shopify_graphql_query",
        "description": (
            "Run ONE read-only Shopify Admin GraphQL query (API 2026-04) against the user's store. Mutations and "
            "subscriptions are rejected; use shopify_graphql_mutation for writes and shopify_bulk_query for large "
            "exports. Ask only for the fields you need and paginate with `first` + `pageInfo { hasNextPage endCursor }`. "
            "Never invent data: if a query fails or returns nothing, say so. Introspection (__schema/__type) is not "
            "available here: use the Shopify Dev MCP tools (mcp__shopify_dev_mcp__introspect_graphql_schema for types and fields, "
            "...search_docs_chunks for docs, ...validate_graphql_codeblocks to validate; call ...learn_shopify_api first "
            "for the conversationId they all need) before you run a document you are not sure about. "
            "Returns {ok, data, errors, user_errors, cost}."),
        "parameters": {
            "type": "object",
            "properties": {"query": {"type": "string", "description": "ONE read-only GraphQL query (Admin API 2026-04), at most 100 KB."},
                           "variables": _VARS, "operation_name": _OPNAME, "shop": _SHOP},
            "required": ["query"],
        },
    },
    "shopify_graphql_mutation": {
        "name": "shopify_graphql_mutation",
        "description": (
            "Change the user's store with ONE Shopify Admin GraphQL mutation (API 2026-04) per call (never batch "
            "unrelated changes into one document). Required: `confirm_shop` = the exact shop domain from shop_context "
            "(a different value is refused) and `reason` = one plain sentence on why, shown to the owner and kept in "
            "the audit log. Depending on the store's approval mode and the change's risk, the owner approves on their "
            "phone first; this call blocks until they decide (up to ~5 minutes). Result `APPROVAL_DENIED`, "
            "`APPROVAL_TIMEOUT` or `APPROVAL_UNAVAILABLE` means nothing was changed: tell the user and stop, do not "
            "retry or work around it. Every change is recorded with before/after state so version_restore can undo it. "
            "Always read the result's userErrors, then READ BACK the changed object with shopify_graphql_query and "
            "report what you verified, not what you assumed. Never invent ids, prices, handles or customer data: "
            "query them first. Check the mutation's input shape with the Shopify Dev MCP "
            "(mcp__shopify_dev_mcp__introspect_graphql_schema, then ...validate_graphql_codeblocks) before sending. Bulk mutations (bulkOperationRunMutation) are not supported: use "
            "batched mutations (e.g. up to 250 variants per productVariantsBulkUpdate)."),
        "parameters": {
            "type": "object",
            "properties": {
                "document": _DOC, "variables": _VARS, "operation_name": _OPNAME, "shop": _SHOP,
                "confirm_shop": {"type": "string", "description": "Exact shop domain from shop_context, e.g. acme.myshopify.com."},
                "reason": {"type": "string", "description": "One sentence: why this change is being made."},
            },
            "required": ["document", "confirm_shop", "reason"],
        },
    },
    "shopify_bulk_query": {
        "name": "shopify_bulk_query",
        "description": (
            "Export a lot of data with a Shopify bulk operation (read-only): pass the inner GraphQL query (connections "
            "without `first`, e.g. `{ products { edges { node { id title variants { edges { node { id sku } } } } } } }`). "
            "Returns capped rows (child rows carry `__parentId`) with {status, objectCount, truncated, operation_id}. If "
            "it is still running you get {status:\"RUNNING\", operation_id}: call again with `resume` = that id. Use it "
            "when a normal paginated query would need more than a handful of pages."),
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Bulk query document (the connection query, not the bulkOperationRunQuery wrapper)."},
                "resume": {"type": "string", "description": "operation_id of a running or finished bulk operation to collect."},
                "max_rows": {"type": "integer", "minimum": 1, "maximum": 10000, "description": "Row cap (default 2000)."},
                "wait_s": {"type": "integer", "minimum": 0, "maximum": 55, "description": "How long to wait for the export (default 25)."},
                "shop": _SHOP,
            },
            "required": ["query"],
        },
    },
    "version_history": {
        "name": "version_history",
        "description": (
            "The store's recorded changes, newest first (seq, time, who made it: Vixi, Claude Code, Codex or the "
            "user, title, risk, status, whether it can be restored). Use it to answer 'what changed?' and to find the "
            "change or checkpoint to restore."),
        "parameters": {
            "type": "object",
            "properties": {
                "limit": {"type": "integer", "minimum": 1, "maximum": 100, "description": "How many (default 20)."},
                "before_seq": {"type": "integer", "description": "Only changes with a seq below this (paging)."},
                "shop": _SHOP,
            },
        },
    },
    "version_show": {
        "name": "version_show",
        "description": (
            "One recorded change in full: the mutation document hash, the fields it touched, the before and after "
            "state, user errors and whether it is restorable. Pass `change` as the change id or its seq number."),
        "parameters": {
            "type": "object",
            "properties": {"change": {"type": ["string", "integer"], "description": "Change id or seq number."}, "shop": _SHOP},
            "required": ["change"],
        },
    },
    "version_restore": {
        "name": "version_restore",
        "description": (
            "Undo recorded changes. `change` (id or seq) restores that one change; `checkpoint` = a seq number restores "
            "every completed change after it, newest first. Always run with dry_run=true first and show the user what "
            "would be undone. The real restore is itself a store write: it needs `confirm_shop` and `reason`, goes "
            "through the same approval as any change and blocks until the owner decides. If the current state no "
            "longer matches what the change left (someone edited it since), it stops with a conflict: show it to the "
            "user and only pass force=true after they say so. Some changes (deleted commerce records) cannot be "
            "restored; the result says which. Read back afterwards."),
        "parameters": {
            "type": "object",
            "properties": {
                "change": {"type": ["string", "integer"], "description": "Change id or seq to undo."},
                "checkpoint": {"type": "integer", "description": "Undo every completed change with seq greater than this."},
                "dry_run": {"type": "boolean", "description": "Plan only; nothing changes (default false, but do this first)."},
                "force": {"type": "boolean", "description": "Restore even when the current state differs from the recorded one."},
                "confirm_shop": {"type": "string", "description": "Exact shop domain from shop_context (required unless dry_run)."},
                "reason": {"type": "string", "description": "One sentence: why (required unless dry_run)."},
                "shop": _SHOP,
            },
        },
    },
    "coding_agents_status": {
        "name": "coding_agents_status",
        "description": (
            "Which coding agents (the user's own Claude Code or Codex, connected to this store from the Vixi app) are "
            "online now. Returns {agents:[{id, kind, label, connected, lastSeenAt}], anyConnected}. Check this before "
            "even thinking about coding_task_delegate."),
        "parameters": {"type": "object", "properties": {"shop": _SHOP}},
    },
    "coding_task_delegate": {
        "name": "coding_task_delegate",
        "description": (
            "Hand a LONG coding job (theme code changes, a custom app, a migration script) to the user's connected "
            "Claude Code or Codex. Use it ONLY for long coding work AND ONLY when coding_agents_status says an agent is "
            "connected (anyConnected=true); it never queues for an offline agent and answers {delegated:false, "
            "reason:\"no_agent_connected\"}. Everything else (reading data, product edits, discounts, orders, small "
            "Liquid tweaks) you do yourself with the shopify_* tools. Never ask the user to paste code; if no agent is "
            "connected, do the work yourself. The brief must be complete and self-contained (goal, files, constraints, "
            "how to verify). Follow up with coding_task_status, then check the result yourself (read the diff/files) "
            "before telling the user it is done."),
        "parameters": {
            "type": "object",
            "properties": {
                "title": {"type": "string", "minLength": 3, "maxLength": 200, "description": "Short title."},
                "brief": {"type": "string", "minLength": 10, "maxLength": 12000, "description": "Full self-contained instructions."},
                "preferred_kind": {"type": "string", "enum": ["claude_code", "codex"]},
                "shop": _SHOP,
            },
            "required": ["title", "brief"],
        },
    },
    "coding_task_status": {
        "name": "coding_task_status",
        "description": (
            "Status, progress notes and result of a delegated coding task. With wait_s (max 120) it waits until the "
            "task's status or progress changes, so poll with wait_s=60 instead of calling in a tight loop."),
        "parameters": {
            "type": "object",
            "properties": {
                "task_id": {"type": "string", "description": "Task id from coding_task_delegate."},
                "wait_s": {"type": "integer", "minimum": 0, "maximum": MAX_STATUS_WAIT_S},
            },
            "required": ["task_id"],
        },
    },
    "coding_task_cancel": {
        "name": "coding_task_cancel",
        "description": ("Cancel a delegated coding task. A queued task is cancelled at once; a task the agent already "
                        "started is told to stop."),
        "parameters": {"type": "object", "properties": {"task_id": {"type": "string"}}, "required": ["task_id"]},
    },
}


def timeout_for(tool: str, args: dict[str, Any]) -> float:
    if tool in ("shopify_graphql_mutation", "version_restore"):
        return TIMEOUT_MUTATION
    if tool == "shopify_bulk_query":
        return TIMEOUT_BULK
    if tool == "coding_task_status":
        try:
            wait = max(0, min(int(args.get("wait_s") or 0), MAX_STATUS_WAIT_S))
        except (TypeError, ValueError):
            wait = 0
        return wait + 60.0
    return TIMEOUT_DEFAULT


def result_text(status: int, payload: Any) -> str:
    """The JSON text of control's MCP-style result (``{content, structuredContent, isError}``)."""
    if status == 200 and isinstance(payload, dict):
        content = payload.get("content")
        if isinstance(content, list) and content and isinstance(content[0], dict) and isinstance(content[0].get("text"), str):
            return content[0]["text"]
        if isinstance(payload.get("structuredContent"), (dict, list)):
            return json.dumps(payload["structuredContent"])
        return json.dumps(payload)
    err = payload.get("error") if isinstance(payload, dict) and isinstance(payload.get("error"), dict) else {}
    return json.dumps({"ok": False, "error": {"code": err.get("code") or "shopify_unavailable",
                                              "message": err.get("message") or f"Shopify service answered HTTP {status}"}})


def call(tool: str, args: dict[str, Any] | None) -> str:
    a = {k: v for k, v in (args or {}).items() if v is not None}
    try:
        status, payload = client.call("POST", PATH, {"tool": tool, "args": a}, timeout=timeout_for(tool, a))
    except client.AgentUnavailable as exc:
        return json.dumps({"ok": False, "error": {"code": "agent_unavailable", "message": str(exc)}})
    return result_text(status, payload)


def _handler(tool: str):
    def handler(params, **kwargs):
        del kwargs
        return call(tool, params if isinstance(params, dict) else {})
    return handler


def register(ctx) -> None:
    for name, schema in SCHEMAS.items():
        ctx.register_tool(name=name, toolset=TOOLSET, schema=schema, handler=_handler(name))
