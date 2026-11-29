"""Direct calls to deferred tools run through the ``tool_call`` bridge (docs/qa/2026-10-29/fixes/deferred-tools-eager.md, B1).

Installed at agent/vixi_bridge.py by images/hermes-user/patches (p05_deferred_direct_call.py), called from
``agent/turn_tool_validation.py`` before upstream repairs unknown tool names. With tool search on, a deferred tool is not
in the request, so a model that calls it by name (as every capability-tree leaf tells it to) got
``Tool 'X' does not exist``, then spent 2-3 turns on tool_search / tool_describe / tool_call. A registered, in-scope,
deferrable name is rewritten in place to ``tool_call(calls=[{name, arguments}])``: the executor unwraps it again
(``_unwrap_tool_search_call``), so the deferred-schema check, approvals, pre_tool_call hooks, the activity feed and the
transcript see the real tool exactly as for a model-written ``tool_call``. Anything else (hallucinated names, tools out
of this session's scope, arguments that are not a JSON object) keeps upstream's behaviour.
Upstream PR: "dispatch direct calls to deferred tools through tool_call".

``compact_parameters`` (used by p07_bridge_text in ``tools/tool_search_validation.py``): a routed or bridged call whose
arguments fail the deferred-schema check comes back with that tool's schema cut to what a retry needs (types, enums,
required, one level of nested item shapes, short descriptions; about 1.2k chars at most), so the model fixes the call
from the error instead of spending a tool_describe turn (docs/qa/2026-10-29/tree/rounds/round-3.md, R3-C1).
"""
from __future__ import annotations

import json
import logging
from typing import Any

logger = logging.getLogger(__name__)
BRIDGE = "tool_call"


def _scoped_names(agent: Any) -> frozenset[str]:
    """The deferrable names this session may reach through tool_call: the executor's own (cached) scope."""
    try:
        from agent.tool_executor import _tool_search_scoped_names
        return _tool_search_scoped_names(agent)
    except Exception:  # noqa: BLE001 - no scope known: route nothing
        return frozenset()


def _object_args(raw: Any) -> dict[str, Any] | None:
    if isinstance(raw, dict):
        return raw
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return {}  # how some gateways spell "no arguments"; upstream treats it the same
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except ValueError:
            return None
        return parsed if isinstance(parsed, dict) else None
    return None


def unwrap_nested(name: str, args: Any) -> Any:
    """``{"calls": [{"name": name, "arguments": {...}}]}`` (a list, or its JSON text) sent as the *arguments* of the call
    to ``name`` itself: models copy the bridge's own envelope into a direct call. Owner chats 2026-11-23 lost 11 calls to
    ``connectors``, ``computer_use`` and ``execute_code`` 'missing required argument' this way. Returns the inner arguments,
    or ``args`` unchanged when it is not exactly that shape."""
    if not isinstance(args, dict) or set(args) != {"calls"}:
        return args
    inner = args["calls"]
    if isinstance(inner, str):
        try:
            inner = json.loads(inner)
        except ValueError:
            return args
    if isinstance(inner, dict):
        inner = [inner]
    if not (isinstance(inner, list) and len(inner) == 1 and isinstance(inner[0], dict)):
        return args
    if inner[0].get("name") not in (name, None):
        return args
    got = inner[0].get("arguments")
    if isinstance(got, str):
        got = _object_args(got)
    return got if isinstance(got, dict) else args


def _unnest_bridge_call(tc: Any) -> None:
    """A model-written ``tool_call`` whose entries carry the same envelope inside their arguments."""
    args = _object_args(tc.function.arguments)
    calls = args.get("calls") if isinstance(args, dict) else None
    if isinstance(calls, str):
        try:
            calls = json.loads(calls)
        except ValueError:
            return
    if not isinstance(calls, list):
        return
    changed = False
    for c in calls:
        if isinstance(c, dict) and isinstance(c.get("name"), str):
            fixed = unwrap_nested(c["name"], _object_args(c.get("arguments")) if not isinstance(c.get("arguments"), dict) else c["arguments"])
            if fixed is not None and fixed is not c.get("arguments") and isinstance(fixed, dict) and fixed != c.get("arguments"):
                c["arguments"] = fixed; changed = True
    if changed:
        tc.function.arguments = json.dumps({**args, "calls": calls}, ensure_ascii=False)


def route_deferred(agent: Any, tool_calls: Any, valid_names: Any, scoped: Any = None) -> list[str]:
    """Rewrites each direct call to a deferred, in-scope tool into a ``tool_call`` bridge call (in place; the call id is
    kept). Returns the routed names. ``scoped`` is for tests; by default the executor's scope for ``agent``."""
    routed: list[str] = []
    try:
        if not tool_calls or BRIDGE not in (valid_names or ()):
            return routed  # tool search is off for this agent: nothing is deferred
        for tc in tool_calls:
            if getattr(tc.function, "name", None) == BRIDGE:
                _unnest_bridge_call(tc)
        candidates = [tc for tc in tool_calls if getattr(tc.function, "name", None) not in valid_names]
        if not candidates:
            return routed
        names = _scoped_names(agent) if scoped is None else frozenset(scoped)
        for tc in candidates:
            name = tc.function.name
            if not name or name not in names:
                continue
            args = _object_args(tc.function.arguments)
            if args is None:
                continue  # upstream's JSON repair and error path apply
            args = unwrap_nested(name, args)
            tc.function.name = BRIDGE
            tc.function.arguments = json.dumps({"calls": [{"name": name, "arguments": args}]}, ensure_ascii=False)
            routed.append(name)
            logger.info("routed direct call %s through tool_call", name)
    except Exception:  # noqa: BLE001 - never break a turn: upstream's own handling still runs
        logger.debug("route_deferred failed", exc_info=True)
    return routed


COMPACT_MAX_CHARS = 1200


def _first_sentence(text: Any, limit: int) -> str:
    s = " ".join(str(text or "").split())
    if limit <= 0 or not s:
        return ""
    for i, ch in enumerate(s):
        if ch in ".;!?" and (i + 1 == len(s) or s[i + 1] == " ") and not s[max(0, i - 3):i + 1].endswith(("e.g.", "i.e.")):
            s = s[: i + 1]
            break
    return s if len(s) <= limit else s[: limit - 1].rstrip() + "…"


def _compact_node(spec: Any, depth: int, desc: int) -> dict[str, Any]:
    if not isinstance(spec, dict):
        return {}
    out: dict[str, Any] = {}
    typ = spec.get("type")
    if typ:
        out["type"] = typ
    if isinstance(spec.get("enum"), list):
        out["enum"] = spec["enum"][:12]
    d = _first_sentence(spec.get("description"), desc)
    if d:
        out["description"] = d
    items = spec.get("items")
    if isinstance(items, dict):
        if depth == 0 and isinstance(items.get("properties"), dict):
            out["items"] = _compact_object(items, depth + 1, desc // 2)
        elif items.get("type") or items.get("enum"):
            out["items"] = {k: items[k] for k in ("type", "enum") if k in items}
    if depth == 0 and isinstance(spec.get("properties"), dict):
        out.update(_compact_object(spec, depth + 1, desc // 2))
    return out


def _compact_object(spec: dict[str, Any], depth: int, desc: int) -> dict[str, Any]:
    props = spec.get("properties") or {}
    out: dict[str, Any] = {"type": "object", "properties": {k: _compact_node(v, depth, desc) for k, v in props.items()}}
    req = [r for r in spec.get("required") or [] if r in props]
    if req:
        out["required"] = req
    return out


def compact_parameters(params: Any, max_chars: int = COMPACT_MAX_CHARS) -> Any:
    """A tool's JSON-schema ``parameters`` cut to at most ``max_chars`` of JSON: descriptions shrink first, then optional
    arguments lose theirs, then optional arguments are dropped (named in ``optional``). Anything that is not an object
    schema is returned unchanged."""
    try:
        if not isinstance(params, dict) or not isinstance(params.get("properties"), dict):
            return params
        size = lambda x: len(json.dumps(x, ensure_ascii=False, separators=(",", ":")))  # noqa: E731
        for desc in (160, 80, 40, 0):
            out = {**_compact_object(params, 0, desc)}
            out["properties"] = {k: _compact_node(v, 0, desc) for k, v in params["properties"].items()}
            if size(out) <= max_chars:
                return out
        req = set(out.get("required") or [])
        slim = {**out, "properties": {k: v for k, v in out["properties"].items() if k in req},
                "optional": [k for k in out["properties"] if k not in req]}
        return slim if size(slim) <= max_chars * 2 else {"required": sorted(req), "optional": slim["optional"]}
    except Exception:  # noqa: BLE001 - never lose the error over its schema
        return params
