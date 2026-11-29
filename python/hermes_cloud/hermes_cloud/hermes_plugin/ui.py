"""Live cards (generative UI, schema ``vixi-ui/1``): the ``ui_show`` / ``ui_update`` tools, the card store, the
one-shot consent of a hold-confirmed card action, and the system prompt section ``hermes-cloud.zy-live-cards``.

The contract is ``packages/protocol/src/genui.ts``. This module mirrors ``validateCard``, ``applyPatch``, ``cardActions``,
``cardText``, ``matchReply``, ``uiActionText`` and ``parseUiAction`` (same codes, paths and messages; containers are walked through ``_children``) and both sides run
``packages/protocol/genui.vectors.json`` (tests/test_ui_cards.py).

Store: ``$HERMES_HOME/.hermes-cloud/ui-cards/<session>/<card_id>.json`` is the latest version
(``{card_id, version, spec, session, updated_at}``); every version is also kept as ``<card_id>.v<n>.json``.

Consent (docs: the module section "Consent" below): a user message that is a ui_action line for a ``hold: true`` action
on the card's latest version records a one-shot consent for that session and turn, scoped to the action's kind
(merge / send / delete). ``approvals.pre_tool_call`` turns its own "ask" into "go" for tool calls inside that scope and
pre-approves upstream's dangerous-pattern key for exactly that one command. Org policy (policy.py), payments (control),
``approvals.deny`` floors and anything outside the scope still ask or block.
Stdlib only; never raises into the gateway.
"""
from __future__ import annotations

import copy
import json
import math
import os
import re
import secrets
import shlex
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

TOOLSET = "hermes_cloud"
SECTION_ID = "hermes-cloud.zy-live-cards"  # after z-connections (upstream sorts by id and drops overflow past 8000)
UI_SCHEMA = "vixi-ui/1"

# ── Limits (genui.ts UI_LIMITS) ────────────────────────────────────────────────
L = {
    "specBytes": 32 * 1024, "nodes": 200, "title": 120, "short": 80, "text": 2000, "summary": 240, "id": 40,
    "listItems": 50, "tableColumns": 6, "tableRows": 50, "options": 12, "compare": 3, "fields": 12, "actions": 4,
    "steps": 20, "hunks": 30, "hunkLines": 200, "commits": 40, "branches": 4, "depth": 4,
    "stats": 4, "tabs": 5, "accordion": 8, "checkItems": 20, "gallery": 12, "people": 12, "slots": 24, "priceItems": 20,
    "guideSteps": 12, "gridItems": 12, "columns": 3, "code": 4000,
}
UI_GLYPHS = ("globe", "terminal", "code", "file", "file-edit", "search", "send", "mail", "calendar", "card", "image",
             "laptop", "list", "sparkle", "clock", "home", "github", "download", "wrench", "chat", "eye")
ID_RE = re.compile(r"[A-Za-z0-9_.:-]{1,40}")
NODE_TYPES = ("section", "row", "divider", "text", "keyvalue", "list", "table", "image", "graph", "progress", "timeline",
              "choice", "compare", "form", "buttons", "diff", "commit_graph",
              "stat", "meter", "price_breakdown", "tabs", "accordion", "columns", "grid", "callout", "quote", "code", "link",
              "gallery", "media", "avatar_list", "steps_guide", "checklist", "calendar_slots")
INPUT_TYPES = {"choice", "compare", "form", "diff", "checklist", "calendar_slots"}
STEP_STATUS = {"pending", "running", "done", "failed", "skipped"}
FIELD_KINDS = ("text", "longtext", "number", "date", "time", "datetime", "toggle", "select", "slider", "rating", "stepper",
               "segmented", "multiselect")
OPTION_KINDS = ("select", "segmented", "multiselect")
CALLOUT_TONES = ("info", "success", "warning", "danger")
VALUE_TONES = ("neutral", "success", "warning", "danger")
PRESENCE = ("online", "away", "busy", "offline")
ITEM_KEYS = ("steps", "fields", "hunks", "actions", "items", "tabs", "slots")
TONES = ("neutral", "working", "success", "warning", "danger")
STYLES = ("primary", "secondary", "destructive")
CHOICES = ("ours", "theirs", "both", "edit")
APPROVAL_RE = re.compile(r"(approve|deny|allow( once| always)?|always allow|don'?t allow|reject|grant( access)?|permit)\b", re.I)
APPROVAL_TITLE_RE = re.compile(r"\b(approval|permission) (needed|required|request)\b|\ballow (vixi|access)\b", re.I)
STUDY_TITLE_RE = re.compile(r"\b(quiz|flash ?cards?|practice test)\b", re.I)
VIXI_FILE_RE = re.compile(r"vixi-file:[A-Za-z0-9_./-]{1,200}")


# ── JS-compatible helpers ──────────────────────────────────────────────────────
def _jlen(s: str) -> int:
    """String length in UTF-16 code units (JS ``.length``)."""
    return len(s.encode("utf-16-le")) // 2


def _js_str(v: Any) -> str:
    """JS ``String(v)``."""
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, float):
        if math.isnan(v):
            return "NaN"
        if v.is_integer() and abs(v) < 1e21:
            return str(int(v))
        return repr(v)
    if isinstance(v, (list, tuple)):
        return ",".join("" if x is None else _js_str(x) for x in v)
    if isinstance(v, dict):
        return "[object Object]"
    return str(v)


def _truthy(v: Any) -> bool:
    """JS truthiness ([] and {} are truthy)."""
    if v is None or v is False:
        return False
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return v != 0 and not (isinstance(v, float) and math.isnan(v))
    if isinstance(v, str):
        return v != ""
    return True


def _is_obj(v: Any) -> bool:
    return isinstance(v, dict)


def _is_num(v: Any) -> bool:
    """A finite JSON number (JS ``typeof v === "number" && Number.isFinite(v)``)."""
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _is_int(v: Any) -> bool:
    """JS ``Number.isInteger``."""
    return _is_num(v) and float(v).is_integer()


def _children(n: Any) -> list[Any]:
    """The child lists of a container node (genui.ts uiChildren): section, tabs, accordion, columns."""
    if not isinstance(n, dict):
        return []
    t = n.get("type")
    if t == "section":
        return [n.get("children")]
    key = {"tabs": "tabs", "accordion": "items", "columns": "columns"}.get(t) if isinstance(t, str) else None
    if not key or not isinstance(n.get(key), list):
        return []
    return [x.get("children") for x in n[key] if isinstance(x, dict)]

# Chart shape detection for graph nodes: mirrors packages/protocol/src/chart-shape.ts looksLikeChart (and
# hermes_files/chartspec.py looks_like_chart, which this package can't import), so a card accepts every chart shape a
# ```chart fence draws. genui.vectors.json holds the shared cases.
_CHART_TYPES = ("bar", "barh", "line", "area", "pie", "scatter", "histogram")
_CHART_TYPE_ALIASES = {"column": "bar", "vertical_bar": "bar", "horizontal_bar": "barh", "hbar": "barh",
                       "horizontalbar": "barh", "doughnut": "pie", "donut": "pie", "points": "scatter",
                       "lines": "line", "spline": "line", "hist": "histogram", "distribution": "histogram"}


def _chart_type_known(d: dict) -> bool:
    raw = next((d[k] for k in ("type", "kind", "chart", "chartType") if isinstance(d.get(k), str) and d[k]), None)
    if raw is None:
        return False
    raw = re.sub(r"[\s-]+", "_", raw.strip().lower())
    return raw in _CHART_TYPES or raw in _CHART_TYPE_ALIASES


def _looks_like_chart(data: Any) -> bool:
    d = data
    if _is_obj(d) and len(d) == 1:
        (k, v), = d.items()
        if k in ("graph", "chart", "spec", "data") and _is_obj(v):
            d = v
    elif _is_obj(d):
        # Chart.js config {type, data: {labels, datasets}} and {type, labels, data: [1, 2]} (mirror of unwrapChart).
        inner = d.get("data")
        if _is_obj(inner) and any(k in inner for k in ("labels", "datasets", "series", "values", "x", "y", "items", "rows", "bars", "points")):
            d = {**{k: v for k, v in d.items() if k != "data"}, **inner}
        elif (isinstance(inner, list) and inner and all(not isinstance(v, (dict, list)) for v in inner)
              and not any(k in d for k in ("values", "series", "datasets"))
              and ("labels" in d or _chart_type_known(d))):
            d = {**{k: v for k, v in d.items() if k != "data"}, "values": inner}
    if not _is_obj(d):
        return False
    rows = next((d[k] for k in ("items", "data", "rows", "bars", "points")
                 if isinstance(d.get(k), list) and d[k] and all(_is_obj(r) for r in d[k])), None)
    if rows is not None and any("kind" in r for r in rows):
        return False
    if isinstance(d.get("items"), list) and any(_is_obj(it) and "kind" in it for it in d["items"]):
        return False
    if rows is not None:
        return True
    if isinstance(d.get("series"), (list, dict)) or isinstance(d.get("datasets"), list) or isinstance(d.get("values"), list):
        return True
    if "items" not in d and isinstance(d.get("x"), list) and isinstance(d.get("y"), list) and d["x"]:
        return True
    raw = next((d[k] for k in ("type", "kind", "chart", "chartType") if isinstance(d.get(k), str) and d[k]), None)
    if raw is None:
        return False
    raw = re.sub(r"[\s-]+", "_", raw.strip().lower())
    return raw in _CHART_TYPES or raw in _CHART_TYPE_ALIASES



def _get(o: Any, k: str) -> Any:
    """``o?.k`` (None for missing or non-objects)."""
    return o.get(k) if isinstance(o, dict) else None


def _has(o: Any, k: str) -> bool:
    """``o?.k !== undefined`` (JSON null counts as present)."""
    return isinstance(o, dict) and k in o


def _dumps(v: Any) -> str:
    """``JSON.stringify`` (compact, non-ASCII kept)."""
    return json.dumps(v, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def safe_ui_url(u: Any) -> bool:
    """``https:`` links and Vixi file refs (``vixi-file:<id>``) only."""
    if not isinstance(u, str) or _jlen(u) > 2048:
        return False
    if VIXI_FILE_RE.fullmatch(u):
        return ".." not in u
    try:
        p = urlsplit(u.strip())
        return p.scheme.lower() == "https" and bool(p.hostname) and not p.username and not p.password
    except ValueError:
        return False


# ── Validation (validateCard) ──────────────────────────────────────────────────
def validate_card(spec: Any) -> list[dict[str, str]]:
    """Every problem with a card spec as ``{code, path, message}`` (at most 20); [] when valid."""
    errs: list[dict[str, str]] = []

    def err(code: str, path: str, message: str) -> None:
        if len(errs) < 20:
            errs.append({"code": code, "path": path, "message": message})

    def sv(v: Any, path: str, mx: int, required: bool, allow_empty: bool = False) -> None:
        if v is None:
            if required:
                err("bad_schema", path, f"{path.split('.')[-1]} is required")
            return
        if not isinstance(v, str):
            err("bad_schema", path, "must be a string")
            return
        if required and not allow_empty and not v.strip():
            err("bad_schema", path, "must not be empty")
        if _jlen(v) > mx:
            err("text_too_long", path, f"at most {mx} characters (got {_jlen(v)})")

    try:
        raw = _dumps(spec)
    except (TypeError, ValueError):
        err("bad_schema", "", "spec must be plain JSON")
        return errs
    size = len(raw.encode("utf-8"))
    if size > L["specBytes"]:
        err("too_big", "", f"spec is {size} bytes; the limit is {L['specBytes']}. Put long content in a file and link it.")
        return errs
    if not _is_obj(spec):
        err("bad_schema", "", "spec must be an object")
        return errs
    c = spec
    if c.get("schema") != UI_SCHEMA:
        err("bad_schema", "schema", f'schema must be "{UI_SCHEMA}"')
    sv(c.get("title"), "title", L["title"], True)
    sv(c.get("subtitle"), "subtitle", L["title"], False)
    if "glyph" in c and c["glyph"] not in UI_GLYPHS:
        err("bad_value", "glyph", f"glyph must be one of {', '.join(UI_GLYPHS)}")
    sv(c.get("state"), "state", 24, False)
    if "tone" in c and c["tone"] not in TONES:
        err("bad_value", "tone", "tone must be neutral, working, success, warning or danger")
    if not isinstance(c.get("summary"), str) or not c["summary"].strip():
        err("missing_summary", "summary", "summary (one plain line that stands in for the card) is required")
    else:
        sv(c["summary"], "summary", L["summary"], True)
    if "done" in c and not isinstance(c["done"], bool):
        err("bad_value", "done", "done must be a boolean")
    if not isinstance(c.get("body"), list) or len(c["body"]) == 0:
        err("bad_schema", "body", "body must be a non-empty array of nodes")
        return errs

    ids: set[str] = set()
    action_ids: set[str] = set()
    action_refs: list[tuple[str, str]] = []
    count = {"nodes": 0, "primaries": 0}

    def add_id(x: Any, key: str, path: str) -> None:
        if not _has(x, key):
            return
        i = x[key]
        if not isinstance(i, str) or not ID_RE.fullmatch(i):
            err("bad_value", path, "ids are 1-40 chars of letters, digits, _ . : -")
            return
        if i in ids or i == "$card":
            err("duplicate_id", path, f'id "{i}" is used twice')
        ids.add(i)

    def action(a: Any, path: str) -> None:
        if not _is_obj(a):
            err("bad_schema", path, "action must be an object")
            return
        aid = a.get("id")
        if not isinstance(aid, str) or not ID_RE.fullmatch(aid):
            err("bad_value", f"{path}.id", "action id is required (1-40 chars of letters, digits, _ . : -)")
        elif aid in action_ids:
            err("duplicate_id", f"{path}.id", f'action id "{aid}" is used twice')
        else:
            action_ids.add(aid)
        sv(a.get("label"), f"{path}.label", 40, True)
        if "style" in a and a["style"] not in STYLES:
            err("bad_value", f"{path}.style", "style must be primary, secondary or destructive")
        if a.get("style") == "primary" and not _truthy(a.get("disabled")):
            count["primaries"] += 1
        if a.get("style") == "destructive" and a.get("hold") is not True:
            err("destructive_needs_hold", f"{path}.hold", "a destructive action needs hold: true and a consent line")
        if a.get("hold") is True:
            sv(a.get("consent"), f"{path}.consent", 160, True)
        if isinstance(a.get("label"), str) and APPROVAL_RE.match(a["label"].strip()):
            err("use_prebuilt", f"{path}.label", "approvals and permissions use the built-in approval card; do not draw "
                "your own Approve/Deny. Just call the tool: the user is asked automatically.")

    def actions(lst: Any, path: str) -> None:
        if not isinstance(lst, list) or len(lst) == 0:
            err("bad_schema", path, "actions must be a non-empty array")
            return
        if len(lst) > L["actions"]:
            err("too_many", path, f"at most {L['actions']} actions")
        for i, a in enumerate(lst[: L["actions"]]):
            action(a, f"{path}[{i}]")

    def lst(v: Any, p: str, mx: int, mn: int = 1) -> list[Any]:
        if not isinstance(v, list) or len(v) < mn:
            err("bad_schema", p, f"{p.split('.')[-1]} must be an array with at least {mn} item(s)")
            return []
        if len(v) > mx:
            err("too_many", p, f"at most {mx} items")
        return v[:mx]

    def node(n: Any, path: str, depth: int) -> None:
        count["nodes"] += 1
        if count["nodes"] > L["nodes"]:
            if count["nodes"] == L["nodes"] + 1:
                err("too_many_nodes", path, f"at most {L['nodes']} nodes")
            return
        if not _is_obj(n):
            err("bad_schema", path, "node must be an object")
            return
        x = n
        t = x.get("type")
        if not isinstance(t, str) or t not in NODE_TYPES:
            err("unknown_type", f"{path}.type", f'unknown node type "{_js_str(t) if "type" in x else "undefined"}"; '
                f"use one of {', '.join(NODE_TYPES)}")
            return
        if t in INPUT_TYPES and "id" not in x:
            err("bad_value", f"{path}.id", f"a {t} node needs an id (its value is sent back under it)")
        add_id(x, "id", f"{path}.id")

        def kids(v: Any, p: str) -> None:
            for i, ch in enumerate(lst(v, p, L["nodes"])):
                node(ch, f"{p}[{i}]", depth + 1)

        def too_deep() -> bool:
            if depth < L["depth"]:
                return False
            err("too_deep", path, f"sections nest at most {L['depth']} deep")
            return True

        def tone(o: Any, p: str) -> None:
            if _has(o, "tone") and o["tone"] not in VALUE_TONES:
                err("bad_value", p, "tone must be neutral, success, warning or danger")

        def img(o: Any, key: str, p: str, required: bool = False) -> None:
            if (required or _has(o, key)) and not safe_ui_url(_get(o, key)):
                err("bad_url", p, f"{p.split('.')[-1]} must be an https: URL or a vixi-file:<id> ref")

        def local_ids(items: list[Any], p: str, required: bool) -> None:
            seen: set[str] = set()
            for i, it in enumerate(items):
                if not _has(it, "id") and not required:
                    continue
                iid = _get(it, "id")
                if not isinstance(iid, str) or not ID_RE.fullmatch(iid) or iid in seen:
                    err("bad_value", f"{p}[{i}].id", "ids must be unique (1-40 chars)")
                else:
                    seen.add(iid)

        if t == "section":
            sv(x.get("title"), f"{path}.title", L["short"], False)
            if too_deep():
                return
            kids(x.get("children"), f"{path}.children")
        elif t == "row":
            sv(x.get("title"), f"{path}.title", L["short"], True)
            sv(x.get("detail"), f"{path}.detail", 400, False)
            sv(x.get("value"), f"{path}.value", 40, False)
            if "icon" in x and x["icon"] not in UI_GLYPHS:
                err("bad_value", f"{path}.icon", f"icon must be one of {', '.join(UI_GLYPHS)}")
            if "action" in x:
                action_refs.append((_js_str(x["action"]), f"{path}.action"))
        elif t == "divider":
            pass
        elif t == "text":
            sv(x.get("md"), f"{path}.md", L["text"], True)
        elif t == "keyvalue":
            for i, it in enumerate(lst(x.get("items"), f"{path}.items", L["listItems"])):
                sv(_get(it, "k"), f"{path}.items[{i}].k", L["short"], True)
                sv(_get(it, "v"), f"{path}.items[{i}].v", 400, True)
        elif t == "list":
            for i, it in enumerate(lst(x.get("items"), f"{path}.items", L["listItems"])):
                sv(it, f"{path}.items[{i}]", 400, True)
        elif t == "table":
            cols = lst(x.get("columns"), f"{path}.columns", L["tableColumns"])
            for i, col in enumerate(cols):
                sv(col, f"{path}.columns[{i}]", L["short"], True)
            for i, r in enumerate(lst(x.get("rows"), f"{path}.rows", L["tableRows"])):
                if not isinstance(r, list) or len(r) != len(cols):
                    err("bad_schema", f"{path}.rows[{i}]", f"each row needs exactly {len(cols)} cells")
                    continue
                for j, cell in enumerate(r):
                    sv(cell, f"{path}.rows[{i}][{j}]", 200, False)
        elif t == "image":
            if not safe_ui_url(x.get("src")):
                err("bad_url", f"{path}.src", "src must be an https: URL or a vixi-file:<id> ref")
            sv(x.get("alt"), f"{path}.alt", L["short"] * 2, True)
        elif t == "graph":
            if not _is_obj(x.get("graph")) or not (isinstance(x["graph"].get("items"), list)
                                                    or _looks_like_chart(x["graph"])):
                err("bad_schema", f"{path}.graph",
                    "graph is a ```graph spec ({items:[...]}) or a ```chart spec ({type, labels, series})")
        elif t == "progress":
            for i, s in enumerate(lst(x.get("steps"), f"{path}.steps", L["steps"])):
                sv(_get(s, "label"), f"{path}.steps[{i}].label", L["title"], True)
                sv(_get(s, "detail"), f"{path}.steps[{i}].detail", 200, False)
                if not isinstance(_get(s, "status"), str) or _get(s, "status") not in STEP_STATUS:
                    err("bad_value", f"{path}.steps[{i}].status", "status must be pending, running, done, failed or skipped")
        elif t == "timeline":
            for i, s in enumerate(lst(x.get("items"), f"{path}.items", L["listItems"])):
                sv(_get(s, "time"), f"{path}.items[{i}].time", 40, True)
                sv(_get(s, "title"), f"{path}.items[{i}].title", L["short"], True)
                sv(_get(s, "detail"), f"{path}.items[{i}].detail", 200, False)
        elif t == "choice":
            sv(x.get("label"), f"{path}.label", L["short"], False)
            oids: set[str] = set()
            for i, o in enumerate(lst(x.get("options"), f"{path}.options", L["options"], 2)):
                sv(_get(o, "label"), f"{path}.options[{i}].label", L["short"], True)
                sv(_get(o, "detail"), f"{path}.options[{i}].detail", 200, False)
                oid = _get(o, "id")
                if not isinstance(oid, str) or not ID_RE.fullmatch(oid) or oid in oids:
                    err("bad_value", f"{path}.options[{i}].id", "option ids must be unique (1-40 chars)")
                else:
                    oids.add(oid)
            if "action" in x:
                action_refs.append((_js_str(x["action"]), f"{path}.action"))
        elif t == "compare":
            rec = 0
            oids = set()
            for i, o in enumerate(lst(x.get("options"), f"{path}.options", L["compare"], 2)):
                p = f"{path}.options[{i}]"
                oid = _get(o, "id")
                if not isinstance(oid, str) or not ID_RE.fullmatch(oid) or oid in oids:
                    err("bad_value", f"{p}.id", "option ids must be unique (1-40 chars)")
                else:
                    oids.add(oid)
                sv(_get(o, "title"), f"{p}.title", L["short"], True)
                sv(_get(o, "subtitle"), f"{p}.subtitle", L["short"], False)
                sv(_get(o, "price"), f"{p}.price", 24, False)
                if _has(o, "points"):
                    for j, pt in enumerate(lst(o["points"], f"{p}.points", 6)):
                        sv(pt, f"{p}.points[{j}]", 120, True)
                if _has(o, "image") and not safe_ui_url(o["image"]):
                    err("bad_url", f"{p}.image", "image must be an https: URL or a vixi-file:<id> ref")
                if _has(o, "url") and not safe_ui_url(o["url"]):
                    err("bad_url", f"{p}.url", "url must be an https: URL")
                if _truthy(_get(o, "recommended")):
                    rec += 1
            if rec > 1:
                err("bad_value", f"{path}.options", "at most one option is recommended")
            if not isinstance(x.get("action"), str):
                err("bad_ref", f"{path}.action", "compare needs action: the action id sent when an option is picked")
            else:
                action_refs.append((x["action"], f"{path}.action"))
        elif t == "form":
            for i, f in enumerate(lst(x.get("fields"), f"{path}.fields", L["fields"])):
                p = f"{path}.fields[{i}]"
                add_id(f, "id", f"{p}.id")
                if not _has(f, "id"):
                    err("bad_value", f"{p}.id", "every field needs an id")
                sv(_get(f, "label"), f"{p}.label", L["short"], True)
                sv(_get(f, "placeholder"), f"{p}.placeholder", L["short"], False)
                sv(_get(f, "help"), f"{p}.help", 200, False)
                if not isinstance(_get(f, "kind"), str) or _get(f, "kind") not in FIELD_KINDS:
                    err("bad_value", f"{p}.kind", f"kind must be one of {', '.join(FIELD_KINDS)}")
                kind = _get(f, "kind")
                if isinstance(kind, str) and kind in OPTION_KINDS:
                    seg = kind == "segmented"
                    for j, o in enumerate(lst(_get(f, "options"), f"{p}.options", 4 if seg else L["options"], 2 if seg else 1)):
                        sv(_get(o, "label"), f"{p}.options[{j}].label", L["short"], True)
                        oid = _get(o, "id")
                        if not isinstance(oid, str) or not ID_RE.fullmatch(oid):
                            err("bad_value", f"{p}.options[{j}].id", "option ids are 1-40 chars")
                if kind == "slider" and not (_is_num(_get(f, "min")) and _is_num(_get(f, "max")) and f["min"] < f["max"]):
                    err("bad_value", f"{p}.min", "a slider needs numeric min and max (min < max)")
                if kind in ("slider", "stepper") and _has(f, "step") and not (_is_num(f["step"]) and f["step"] > 0):
                    err("bad_value", f"{p}.step", "step must be a number above 0")
                if kind == "rating" and _has(f, "max") and not (_is_int(f["max"]) and 3 <= f["max"] <= 10):
                    err("bad_value", f"{p}.max", "a rating has 3 to 10 stars (max; 5 by default)")
                if kind in ("slider", "stepper", "rating") and _has(f, "value") and not _is_num(f["value"]):
                    err("bad_value", f"{p}.value", f"a {kind} value is a number")
                if kind == "multiselect" and _has(f, "value") and not (
                        isinstance(f["value"], list) and all(isinstance(v, str) for v in f["value"])):
                    err("bad_value", f"{p}.value", "a multiselect value is a list of option ids")
                if isinstance(_get(f, "value"), str):
                    sv(f["value"], f"{p}.value", L["text"], False)
        elif t == "buttons":
            actions(x.get("actions"), f"{path}.actions")
        elif t == "diff":
            sv(x.get("file"), f"{path}.file", 200, True)
            sv(x.get("language"), f"{path}.language", 24, False)
            sv(x.get("ours_label"), f"{path}.ours_label", 40, False)
            sv(x.get("theirs_label"), f"{path}.theirs_label", 40, False)
            hids: set[str] = set()
            for i, h in enumerate(lst(x.get("hunks"), f"{path}.hunks", L["hunks"])):
                p = f"{path}.hunks[{i}]"
                hid = _get(h, "id")
                if not isinstance(hid, str) or not ID_RE.fullmatch(hid) or hid in hids:
                    err("bad_value", f"{p}.id", "hunk ids must be unique (1-40 chars)")
                else:
                    hids.add(hid)
                for k in ("ours", "theirs", "before", "after", "lines"):
                    if not _has(h, k) and k not in ("ours", "theirs"):
                        continue
                    v = _get(h, k)
                    if not isinstance(v, list):
                        err("bad_schema", f"{p}.{k}", f"{k} must be an array of lines")
                        continue
                    if len(v) > L["hunkLines"]:
                        err("too_many", f"{p}.{k}", f"at most {L['hunkLines']} lines")
                    for j, ln in enumerate(v[: L["hunkLines"]]):
                        sv(ln, f"{p}.{k}[{j}]", 400, False, True)
                if _has(h, "choice") and h["choice"] not in CHOICES:
                    err("bad_value", f"{p}.choice", "choice must be ours, theirs, both or edit")
        elif t == "commit_graph":
            br = lst(x.get("branches"), f"{path}.branches", L["branches"])
            for i, b in enumerate(br):
                sv(_get(b, "name"), f"{path}.branches[{i}].name", L["short"], True)
            seen: set[str] = set()
            for i, cm in enumerate(lst(x.get("commits"), f"{path}.commits", L["commits"])):
                p = f"{path}.commits[{i}]"
                cid = _get(cm, "id")
                if not isinstance(cid, str) or not ID_RE.fullmatch(cid):
                    err("bad_value", f"{p}.id", "commit ids are 1-40 chars (short shas)")
                b = _get(cm, "branch")
                is_int = (isinstance(b, int) and not isinstance(b, bool)) or (isinstance(b, float) and b.is_integer())
                if not is_int or b < 0 or b >= len(br):
                    err("bad_ref", f"{p}.branch", "branch is an index into branches")
                sv(_get(cm, "message"), f"{p}.message", L["short"], True)
                if _has(cm, "parents"):
                    pars = cm["parents"]
                    if not isinstance(pars, list) or len(pars) > 2:
                        err("bad_schema", f"{p}.parents", "parents is a list of at most 2 earlier commit ids")
                    else:
                        for par in pars:
                            if not isinstance(par, str) or par not in seen:
                                err("bad_ref", f"{p}.parents", f'parent "{_js_str(par)}" must be an earlier commit in the '
                                    "list (oldest first)")
                if isinstance(cid, str):
                    seen.add(cid)
        elif t == "stat":
            items = lst(x.get("items"), f"{path}.items", L["stats"])
            local_ids(items, f"{path}.items", False)
            for i, it in enumerate(items):
                p = f"{path}.items[{i}]"
                sv(_get(it, "label"), f"{p}.label", 40, True)
                sv(_get(it, "value"), f"{p}.value", 24, True)
                sv(_get(it, "delta"), f"{p}.delta", 24, False)
                sv(_get(it, "detail"), f"{p}.detail", L["short"], False)
                tone(it, f"{p}.tone")
        elif t == "meter":
            sv(x.get("label"), f"{path}.label", L["short"], True)
            sv(x.get("display"), f"{path}.display", 40, False)
            if "max" in x and not (_is_num(x["max"]) and x["max"] > 0):
                err("bad_value", f"{path}.max", "max must be a number above 0 (100 by default)")
            top = x["max"] if _is_num(x.get("max")) and x["max"] > 0 else 100
            if not _is_num(x.get("value")) or x["value"] < 0 or x["value"] > top:
                err("bad_value", f"{path}.value", "value must be a number from 0 to max")
            tone(x, f"{path}.tone")
            if "shape" in x and x["shape"] not in ("bar", "ring"):
                err("bad_value", f"{path}.shape", "shape must be bar or ring")
        elif t == "price_breakdown":
            for i, it in enumerate(lst(x.get("items"), f"{path}.items", L["priceItems"])):
                p = f"{path}.items[{i}]"
                sv(_get(it, "label"), f"{p}.label", L["short"], True)
                sv(_get(it, "amount"), f"{p}.amount", 24, True)
                sv(_get(it, "detail"), f"{p}.detail", 120, False)
            if not _is_obj(x.get("total")):
                err("bad_schema", f"{path}.total", "total is {label?, amount}")
            else:
                sv(x["total"].get("label"), f"{path}.total.label", 40, False)
                sv(x["total"].get("amount"), f"{path}.total.amount", 24, True)
            sv(x.get("note"), f"{path}.note", 200, False)
        elif t == "tabs":
            if too_deep():
                return
            tabs = lst(x.get("tabs"), f"{path}.tabs", L["tabs"], 2)
            local_ids(tabs, f"{path}.tabs", True)
            for i, tb in enumerate(tabs):
                sv(_get(tb, "label"), f"{path}.tabs[{i}].label", 24, True)
                kids(_get(tb, "children"), f"{path}.tabs[{i}].children")
            if "value" in x and not any(_has(tb, "id") and tb["id"] == x["value"] for tb in tabs):
                err("bad_ref", f"{path}.value", "value must be the id of one of the tabs")
        elif t == "accordion":
            if too_deep():
                return
            items = lst(x.get("items"), f"{path}.items", L["accordion"])
            local_ids(items, f"{path}.items", False)
            for i, it in enumerate(items):
                sv(_get(it, "title"), f"{path}.items[{i}].title", L["short"], True)
                sv(_get(it, "detail"), f"{path}.items[{i}].detail", L["short"], False)
                kids(_get(it, "children"), f"{path}.items[{i}].children")
        elif t == "columns":
            if too_deep():
                return
            for i, col in enumerate(lst(x.get("columns"), f"{path}.columns", L["columns"], 2)):
                kids(_get(col, "children"), f"{path}.columns[{i}].children")
        elif t == "grid":
            items = lst(x.get("items"), f"{path}.items", L["gridItems"])
            local_ids(items, f"{path}.items", False)
            for i, it in enumerate(items):
                p = f"{path}.items[{i}]"
                sv(_get(it, "title"), f"{p}.title", 40, True)
                sv(_get(it, "value"), f"{p}.value", 24, False)
                sv(_get(it, "detail"), f"{p}.detail", L["short"], False)
                if _has(it, "icon") and it["icon"] not in UI_GLYPHS:
                    err("bad_value", f"{p}.icon", f"icon must be one of {', '.join(UI_GLYPHS)}")
        elif t == "callout":
            if not isinstance(x.get("tone"), str) or x["tone"] not in CALLOUT_TONES:
                err("bad_value", f"{path}.tone", "tone must be info, success, warning or danger")
            sv(x.get("title"), f"{path}.title", L["short"], False)
            sv(x.get("md"), f"{path}.md", 600, True)
        elif t == "quote":
            sv(x.get("text"), f"{path}.text", 600, True)
            sv(x.get("by"), f"{path}.by", L["short"], False)
            sv(x.get("source"), f"{path}.source", L["short"], False)
        elif t == "code":
            sv(x.get("code"), f"{path}.code", L["code"], True)
            sv(x.get("language"), f"{path}.language", 24, False)
            sv(x.get("title"), f"{path}.title", L["short"], False)
        elif t == "link":
            if not safe_ui_url(x.get("url")) or not x["url"].startswith("https:"):
                err("bad_url", f"{path}.url", "url must be an https: URL")
            sv(x.get("title"), f"{path}.title", L["title"], True)
            sv(x.get("description"), f"{path}.description", 200, False)
            img(x, "image", f"{path}.image")
        elif t == "gallery":
            if "layout" in x and x["layout"] not in ("grid", "carousel"):
                err("bad_value", f"{path}.layout", "layout must be grid or carousel")
            for i, it in enumerate(lst(x.get("items"), f"{path}.items", L["gallery"])):
                p = f"{path}.items[{i}]"
                img(it, "src", f"{p}.src", True)
                sv(_get(it, "alt"), f"{p}.alt", L["short"] * 2, True)
                sv(_get(it, "caption"), f"{p}.caption", L["short"], False)
        elif t == "media":
            if x.get("kind") not in ("video", "audio"):
                err("bad_value", f"{path}.kind", "kind must be video or audio")
            img(x, "src", f"{path}.src", True)
            img(x, "poster", f"{path}.poster")
            sv(x.get("title"), f"{path}.title", L["short"], False)
        elif t == "avatar_list":
            for i, it in enumerate(lst(x.get("items"), f"{path}.items", L["people"])):
                p = f"{path}.items[{i}]"
                sv(_get(it, "name"), f"{p}.name", L["short"], True)
                sv(_get(it, "detail"), f"{p}.detail", 120, False)
                if _has(it, "status") and it["status"] not in PRESENCE:
                    err("bad_value", f"{p}.status", "status must be online, away, busy or offline")
                img(it, "image", f"{p}.image")
        elif t == "steps_guide":
            for i, it in enumerate(lst(x.get("steps"), f"{path}.steps", L["guideSteps"])):
                p = f"{path}.steps[{i}]"
                sv(_get(it, "title"), f"{p}.title", L["title"], True)
                sv(_get(it, "detail"), f"{p}.detail", 400, False)
                img(it, "image", f"{p}.image")
        elif t == "checklist":
            sv(x.get("label"), f"{path}.label", L["short"], False)
            items = lst(x.get("items"), f"{path}.items", L["checkItems"])
            local_ids(items, f"{path}.items", True)
            for i, it in enumerate(items):
                sv(_get(it, "label"), f"{path}.items[{i}].label", 120, True)
                sv(_get(it, "detail"), f"{path}.items[{i}].detail", 200, False)
            if "value" in x and not (isinstance(x["value"], list) and all(
                    any(_has(it, "id") and it["id"] == v for it in items) for v in x["value"])):
                err("bad_ref", f"{path}.value", "value is the list of checked item ids")
        elif t == "calendar_slots":
            sv(x.get("label"), f"{path}.label", L["short"], False)
            slots = lst(x.get("slots"), f"{path}.slots", L["slots"])
            local_ids(slots, f"{path}.slots", True)
            for i, sl in enumerate(slots):
                p = f"{path}.slots[{i}]"
                sv(_get(sl, "day"), f"{p}.day", 40, True)
                sv(_get(sl, "time"), f"{p}.time", 24, True)
                sv(_get(sl, "detail"), f"{p}.detail", L["short"], False)
            if "value" in x and not any(_has(sl, "id") and sl["id"] == x["value"] for sl in slots):
                err("bad_ref", f"{path}.value", "value must be the id of one of the slots")
            if "action" in x:
                action_refs.append((_js_str(x["action"]), f"{path}.action"))

    for i, n in enumerate(c["body"]):
        node(n, f"body[{i}]", 0)
    if "actions" in c:
        actions(c["actions"], "actions")
    for ref, path in action_refs:
        if ref not in action_ids:
            err("bad_ref", path, f'action "{ref}" is not defined; add it to actions (card or a buttons node)')
    if count["primaries"] > 1:
        err("multiple_primary", "actions", "one primary action at a time; make the others secondary")
    title = c.get("title")
    if isinstance(title, str) and (APPROVAL_TITLE_RE.search(title) or STUDY_TITLE_RE.search(title)):
        err("use_prebuilt", "title", "approvals, permissions, quizzes and flashcards have built-in cards: call their tool "
            "(make_quiz, make_flashcards) or just run the action and let the approval card ask")
    return errs


# ── Patches (applyPatch) ───────────────────────────────────────────────────────
def _strip(v: Any, keys: tuple[str, ...]) -> dict[str, Any]:
    if not _is_obj(v):
        return {}
    return {k: x for k, x in v.items() if k not in keys}


def _find_node(nodes: Any, nid: str) -> tuple[list[Any], int] | None:
    if not isinstance(nodes, list):
        return None
    for i, n in enumerate(nodes):
        if not _is_obj(n):
            continue
        if n.get("id") == nid:
            return nodes, i
        for kids in _children(n):
            hit = _find_node(kids, nid)
            if hit:
                return hit
    return None


def _find_item(card: dict[str, Any], nid: str) -> tuple[list[Any], int] | None:
    def in_list(lst: Any) -> tuple[list[Any], int] | None:
        if not isinstance(lst, list):
            return None
        for i, x in enumerate(lst):
            if _is_obj(x) and x.get("id") == nid:
                return lst, i
        return None

    hit = in_list(card.get("actions"))
    if hit:
        return hit

    def walk(ns: Any) -> tuple[list[Any], int] | None:
        for n in ns if isinstance(ns, list) else []:
            if not _is_obj(n):
                continue
            for k in ITEM_KEYS:
                h = in_list(n.get(k))
                if h:
                    return h
            for kids in _children(n):
                h = walk(kids)
                if h:
                    return h
        return None

    return walk(card.get("body"))


def apply_patch(spec: dict[str, Any], ops: list[Any]) -> tuple[dict[str, Any], list[dict[str, str]]]:
    """ui_update patch ops on a spec (pure; returns a new spec). Unknown ids are errors (bad_ref)."""
    out = copy.deepcopy(spec)
    errors: list[dict[str, str]] = []
    for i, op in enumerate(ops if isinstance(ops, list) else []):
        if not _is_obj(op) or not isinstance(op.get("id"), str):
            errors.append({"code": "bad_schema", "path": f"patch[{i}]", "message": "each op is {id, set} or {id, remove: true}"})
            continue
        if op["id"] == "$card":
            if _truthy(op.get("remove")):
                errors.append({"code": "bad_value", "path": f"patch[{i}]", "message": "the card itself cannot be removed"})
                continue
            out.update(_strip(op.get("set"), ("schema", "body")))
            continue
        hit = _find_node(out.get("body"), op["id"]) or _find_item(out, op["id"])
        if not hit:
            errors.append({"code": "bad_ref", "path": f"patch[{i}].id",
                           "message": f'no node, field, step, hunk or action with id "{op["id"]}"'})
            continue
        lst, idx = hit
        if _truthy(op.get("remove")):
            lst.pop(idx)
        elif _is_obj(op.get("set")) and _is_obj(lst[idx]):
            lst[idx].update(_strip(op["set"], ("type", "id")))
    return out, errors


# ── Actions and the text fallback ──────────────────────────────────────────────
def card_actions(spec: dict[str, Any]) -> list[dict[str, Any]]:
    """Every action a card offers (buttons nodes, then the card footer), in order."""
    out: list[dict[str, Any]] = []

    def walk(ns: Any) -> None:
        for n in ns if isinstance(ns, list) else []:
            if not _is_obj(n):
                continue
            if n.get("type") == "buttons":
                out.extend(a for a in n.get("actions") or [] if _is_obj(a))
            for kids in _children(n):
                walk(kids)
    walk(spec.get("body"))
    out.extend(a for a in spec.get("actions") or [] if _is_obj(a))
    return out


VALUES_MAX = 6000


def ui_action_text(a: dict[str, Any]) -> str:
    """The one line a click sends (``uiActionText``)."""
    label = re.sub(r'["\n\r]', "'", str(a.get("label", "")))[:60]
    values = a.get("values") or {}
    vals = _dumps(values) if values else ""
    if _jlen(vals) > VALUES_MAX:
        vals = _dumps({"truncated": True})
    return f'[card {a["card_id"]} v{a["version"]}] user pressed "{label}" ({a["action_id"]})' + (f" with {vals}" if vals else "")


ACTION_RE = re.compile(r'\[card ([A-Za-z0-9_.:-]{1,64}) v(\d{1,6})\] user pressed "([^"\n]*)" \(([A-Za-z0-9_.:-]{1,40})\)'
                       r"(?: with (\{[\s\S]*\}))?\s*", re.A)


def parse_ui_action(text: Any) -> dict[str, Any] | None:
    if not isinstance(text, str):
        return None
    m = ACTION_RE.fullmatch(text.strip())
    if not m:
        return None
    values: dict[str, Any] = {}
    if m.group(5):
        try:
            p = json.loads(m.group(5))
        except ValueError:
            return None
        if not _is_obj(p):
            return None
        values = p
    return {"type": "ui_action", "card_id": m.group(1), "version": int(m.group(2)), "action_id": m.group(4),
            "label": m.group(3), "values": values}


def find_ui_action(text: Any) -> dict[str, Any] | None:
    """The ui_action in a user message: the whole message, or failing that its last line that parses (the gateway may
    prepend context lines)."""
    a = parse_ui_action(text)
    if a or not isinstance(text, str):
        return a
    for line in reversed(text.splitlines()):
        a = parse_ui_action(line)
        if a:
            return a
    return None


STEP_MARK = {"pending": "○", "running": "◐", "done": "✓", "failed": "✗", "skipped": "–"}


def card_text(spec: dict[str, Any]) -> dict[str, Any]:
    """The card as plain text plus numbered options (``cardText``): ``{text, options:[{n, action_id, label, hold, values?}]}``."""
    lines: list[str] = []
    options: list[dict[str, Any]] = []
    lines.append(f"{spec.get('title', '')}" + (f" ({spec['state']})" if _truthy(spec.get("state")) else ""))
    if _truthy(spec.get("summary")):
        lines.append(str(spec["summary"]))
    acts = {a.get("id"): a for a in card_actions(spec)}
    used: set[str] = set()
    done = _truthy(spec.get("done"))

    def walk(ns: Any) -> None:
        for n in ns if isinstance(ns, list) else []:
            if not _is_obj(n):
                continue
            t = n.get("type")
            if t == "section":
                if _truthy(n.get("title")):
                    lines.append(f"{n['title']}:")
                walk(n.get("children"))
            elif t == "row":
                lines.append(f"- {n.get('title')}" + (f": {n['value']}" if _truthy(n.get("value")) else "")
                             + (f" ({n['detail']})" if _truthy(n.get("detail")) else ""))
            elif t == "text":
                lines.append(str(n.get("md", "")))
            elif t == "keyvalue":
                for it in n.get("items") or []:
                    lines.append(f"{_get(it, 'k')}: {_get(it, 'v')}")
            elif t == "list":
                for i, it in enumerate(n.get("items") or []):
                    lines.append(f"{i + 1}. {it}" if _truthy(n.get("ordered")) else f"- {it}")
            elif t == "table":
                lines.append(" | ".join(_js_str(x) for x in n.get("columns") or []))
                for r in (n.get("rows") or [])[:10]:
                    lines.append(" | ".join("" if x is None else _js_str(x) for x in r))
            elif t == "progress":
                for s in n.get("steps") or []:
                    lines.append(f"{STEP_MARK.get(_get(s, 'status'), 'undefined')} {_get(s, 'label')}")
            elif t == "timeline":
                for s in n.get("items") or []:
                    lines.append(f"{_get(s, 'time')} {_get(s, 'title')}")
            elif t == "diff":
                k = len(n.get("hunks") or [])
                lines.append(f"- {n.get('file')}: {k} conflict{'' if k == 1 else 's'}"
                             + (" (resolved)" if _truthy(n.get("resolved")) else ""))
            elif t == "image":
                lines.append(f"[{n.get('alt')}]")
            elif t == "form":
                for f in n.get("fields") or []:
                    lines.append(f"- {_get(f, 'label')}" + (f": {_js_str(f['value'])}" if _has(f, "value") else ""))
            elif t == "stat":
                for it in n.get("items") or []:
                    lines.append(f"{_get(it, 'label')}: {_get(it, 'value')}"
                                 + (f" ({it['delta']})" if _truthy(_get(it, "delta")) else ""))
            elif t == "meter":
                lines.append(f"{n.get('label')}: " + (str(n["display"]) if _truthy(n.get("display"))
                                                      else f"{_js_str(n.get('value'))}/{_js_str(n.get('max', 100))}"))
            elif t == "price_breakdown":
                for it in n.get("items") or []:
                    lines.append(f"{_get(it, 'label')}: {_get(it, 'amount')}")
                total = n.get("total") or {}
                lines.append(f"{total['label'] if _truthy(total.get('label')) else 'Total'}: {total.get('amount')}")
            elif t == "tabs":
                for tb in n.get("tabs") or []:
                    lines.append(f"{_get(tb, 'label')}:")
                    walk(_get(tb, "children"))
            elif t == "accordion":
                for it in n.get("items") or []:
                    lines.append(f"{_get(it, 'title')}:")
                    walk(_get(it, "children"))
            elif t == "columns":
                for col in n.get("columns") or []:
                    walk(_get(col, "children"))
            elif t == "grid":
                for it in n.get("items") or []:
                    lines.append(f"- {_get(it, 'title')}" + (f": {it['value']}" if _truthy(_get(it, "value")) else ""))
            elif t == "callout":
                lines.append((f"{n['title']}: " if _truthy(n.get("title")) else "") + str(n.get("md", "")))
            elif t == "quote":
                lines.append(f'"{n.get("text")}"' + (f" ({n['by']})" if _truthy(n.get("by")) else ""))
            elif t == "code":
                lines.append(str(n.get("code", "")))
            elif t == "link":
                lines.append(f"{n.get('title')}: {n.get('url')}")
            elif t == "gallery":
                for it in n.get("items") or []:
                    lines.append(f"[{it['caption'] if _truthy(_get(it, 'caption')) else _get(it, 'alt')}]")
            elif t == "media":
                lines.append(f"[{n['title'] if _truthy(n.get('title')) else n.get('kind')}]")
            elif t == "avatar_list":
                for it in n.get("items") or []:
                    lines.append(f"- {_get(it, 'name')}" + (f" ({it['detail']})" if _truthy(_get(it, "detail")) else ""))
            elif t == "steps_guide":
                for i, it in enumerate(n.get("steps") or []):
                    lines.append(f"Step {i + 1}: {_get(it, 'title')}"
                                 + (f" ({it['detail']})" if _truthy(_get(it, "detail")) else ""))
            elif t == "checklist":
                on = set(n.get("value") or [])
                for it in n.get("items") or []:
                    lines.append(f"[{'x' if _get(it, 'id') in on else ' '}] {_get(it, 'label')}")
            elif t in ("choice", "compare", "calendar_slots"):
                act = acts.get(n["action"]) if not done and _truthy(n.get("action")) else None
                if not act:
                    if t == "calendar_slots":
                        for o in n.get("slots") or []:
                            lines.append(f"- {_get(o, 'day')} {_get(o, 'time')}")
                    continue
                used.add(act.get("id"))
                if t == "choice":
                    opts = [(_get(o, "id"), _get(o, "label")) for o in n.get("options") or []]
                elif t == "calendar_slots":
                    opts = [(_get(o, "id"), f"{_get(o, 'day')} {_get(o, 'time')}") for o in n.get("slots") or []]
                else:
                    opts = [(_get(o, "id"), f"{_get(o, 'title')}" + (f" {o['price']}" if _truthy(_get(o, "price")) else "")
                             + (" (recommended)" if _truthy(_get(o, "recommended")) else "")) for o in n.get("options") or []]
                for oid, label in opts:
                    options.append({"n": len(options) + 1, "action_id": act.get("id"), "label": label,
                                    "hold": _truthy(act.get("hold")),
                                    "values": {n["id"]: [oid] if t == "choice" and _truthy(n.get("multi")) else oid}})

    walk(spec.get("body"))
    if not done:
        for a in card_actions(spec):
            if a.get("id") in used or _truthy(a.get("disabled")):
                continue
            options.append({"n": len(options) + 1, "action_id": a.get("id"), "label": a.get("label"), "hold": _truthy(a.get("hold"))})
    for o in options:
        lines.append(f"{o['n']}. {o['label']}" + (f' (reply "{o["n"]} yes" to confirm)' if o["hold"] else ""))
    return {"text": "\n".join(lines), "options": options}


REPLY_RE = re.compile(r"\s*(\d{1,2})\s*(yes|y|confirm)?\s*[.!]?\s*", re.I | re.A)


def match_reply(reply: Any, options: list[dict[str, Any]]) -> dict[str, Any] | str | None:
    """A numbered reply ("2", "2 yes") onto an option; hold options need "yes" (else "confirm"); None when no match."""
    if not isinstance(reply, str):
        return None
    m = REPLY_RE.fullmatch(reply)
    if not m:
        return None
    o = next((x for x in options if x.get("n") == int(m.group(1))), None)
    if not o:
        return None
    return "confirm" if o.get("hold") and not m.group(2) else o


# ── Store ──────────────────────────────────────────────────────────────────────
_lock = threading.Lock()


def _root() -> Path:
    return Path(os.environ.get("HERMES_HOME", "/opt/data")) / ".hermes-cloud" / "ui-cards"


def _session_key(session_id: Any) -> str:
    s = re.sub(r"[^A-Za-z0-9_.-]", "_", str(session_id or ""))[:120].strip(".")
    return s or "default"


CARD_ID_RE = re.compile(r"c_[0-9a-f]{8}")


def _write(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".tmp{os.getpid()}")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def card_path(session_id: Any, card_id: str) -> Path | None:
    """The latest-version file of a card: this session's folder first, then any session (card ids are random)."""
    if not isinstance(card_id, str) or not CARD_ID_RE.fullmatch(card_id):
        return None
    p = _root() / _session_key(session_id) / f"{card_id}.json"
    if p.is_file():
        return p
    try:
        for q in _root().glob(f"*/{card_id}.json"):
            return q
    except OSError:
        pass
    return None


def load_card(session_id: Any, card_id: str) -> dict[str, Any] | None:
    p = card_path(session_id, card_id)
    if not p:
        return None
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return d if _is_obj(d) and _is_obj(d.get("spec")) else None


def _save(session_dir: Path, card_id: str, version: int, spec: dict[str, Any], session_id: Any) -> dict[str, Any]:
    rec = {"card_id": card_id, "version": version, "spec": spec, "session": str(session_id or ""), "updated_at": time.time()}
    _write(session_dir / f"{card_id}.v{version}.json", rec)
    _write(session_dir / f"{card_id}.json", rec)
    return rec


# ── Tools ──────────────────────────────────────────────────────────────────────
def _ok(**kw: Any) -> str:
    return json.dumps({"ok": True, **kw}, ensure_ascii=False)


def _err(code: str, message: str, **extra: Any) -> str:
    return json.dumps({"ok": False, "error": {"code": code, "message": message, **extra}}, ensure_ascii=False)


def _invalid(errors: list[dict[str, str]]) -> str:
    return _err("invalid_spec", "The card spec is invalid: fix exactly these paths and call again.", errors=errors)


_turn_cards: dict[str, list[str]] = {}   # session -> card ids shown/updated this turn (messaging text fallback)


def _touched(session_id: Any, card_id: str) -> None:
    lst = _turn_cards.setdefault(str(session_id or ""), [])
    if card_id in lst:
        lst.remove(card_id)
    lst.append(card_id)


def handle_show(params: Any, **kwargs: Any) -> str:
    try:
        spec = (params or {}).get("spec") if isinstance(params, dict) else None
        if isinstance(spec, str):  # some models send the object as a JSON string
            try:
                spec = json.loads(spec)
            except ValueError:
                return _invalid([{"code": "bad_schema", "path": "", "message": "spec must be a JSON object, not a string"}])
        errors = validate_card(spec)
        if errors:
            return _invalid(errors)
        session_id = kwargs.get("session_id") or kwargs.get("task_id")
        card_id = f"c_{secrets.token_hex(4)}"
        with _lock:
            _save(_root() / _session_key(session_id), card_id, 1, spec, session_id)
        _touched(session_id, card_id)
        return _ok(card_id=card_id, version=1, spec=spec)
    except Exception as exc:  # noqa: BLE001 - never break the gateway
        return _err("failed", f"Could not show the card: {type(exc).__name__}: {exc}")


def handle_update(params: Any, **kwargs: Any) -> str:
    try:
        p = params if isinstance(params, dict) else {}
        card_id = p.get("card_id")
        session_id = kwargs.get("session_id") or kwargs.get("task_id")
        with _lock:
            path = card_path(session_id, card_id) if isinstance(card_id, str) else None
            cur = load_card(session_id, card_id) if path else None
            if not cur:
                return _err("unknown_card", f'No card "{card_id}" in this chat. Use the card_id ui_show returned, or ui_show a new card.')
            spec = p.get("spec")
            if isinstance(spec, str):
                try:
                    spec = json.loads(spec)
                except ValueError:
                    return _invalid([{"code": "bad_schema", "path": "spec", "message": "spec must be a JSON object, not a string"}])
            if spec is None:
                spec = cur["spec"]
            patch = p.get("patch")
            if patch is not None:
                if not isinstance(patch, list):
                    return _err("invalid_patch", "patch must be a list of {id, set} / {id, remove: true} ops.")
                spec, perrs = apply_patch(spec if _is_obj(spec) else {}, patch)
                if perrs:
                    return _err("invalid_patch", "Some patch ops did not apply; nothing was changed.", errors=perrs)
            if not _is_obj(spec):
                return _invalid([{"code": "bad_schema", "path": "", "message": "spec must be an object"}])
            spec = dict(spec)
            if isinstance(p.get("state"), str):
                spec["state"] = p["state"]
            if isinstance(p.get("tone"), str):
                spec["tone"] = p["tone"]
            if patch is None and p.get("spec") is None and not isinstance(p.get("state"), str) and not isinstance(p.get("tone"), str):
                return _err("no_change", "Give a patch, a spec, a state or a tone.")
            errors = validate_card(spec)
            if errors:
                return _invalid(errors)
            version = int(cur.get("version") or 1) + 1
            _save(path.parent, card_id, version, spec, cur.get("session") or session_id)
        _touched(session_id, card_id)
        return _ok(card_id=card_id, version=version, spec=spec)
    except Exception as exc:  # noqa: BLE001
        return _err("failed", f"Could not update the card: {type(exc).__name__}: {exc}")


SHOW_SCHEMA = {
    "name": "ui_show",
    "description": (
        "Show an interactive live card (vixi-ui/1 JSON, never code/HTML) ONLY when UI beats text (choose, form, "
        "review, progress, rich layout). Never draw approvals or redraw prebuilt cards (todo, share_file, memory, "
        "payments, browser, quiz/flashcards, graph/chart). Pair with a 1-line summary; mutate via ui_update, never "
        "a second card. Max ~8 nodes, ≤1 primary action; outward/destructive actions need hold:true + consent:\"<exact "
        "effect>\" (style:\"destructive\" if irreversible).\n"
        "Card: {schema:\"vixi-ui/1\", title, summary, subtitle?, glyph?, state?(≤24c), tone?(neutral|working|success|"
        "warning|danger), body:[node], actions?:[{id,label,style?,hold?,consent?,disabled?}](≤4), done?}.\n"
        "Nodes: text, keyvalue, list, table, row, callout, quote, code, link, image, gallery, media, avatar_list, "
        "timeline, steps_guide, graph, stat, meter, price_breakdown, progress, section, divider, tabs, accordion, "
        "columns, grid, buttons, choice, compare, calendar_slots, checklist, form, diff, commit_graph. Give an id to "
        "inputs and anything you will ui_update. Full node fields/patterns: craft/live-cards leaf.\n"
        "Example: {\"schema\":\"vixi-ui/1\",\"title\":\"Pick plan\",\"summary\":\"2 plans.\",\"body\":[{\"type\":\"compare\",\"id\":\"p\",\"action\":\"pick\",\"options\":[{\"id\":\"a\",\"title\":\"Pro\",\"price\":\"$20\",\"recommended\":true}]}],\"actions\":[{\"id\":\"pick\",\"label\":\"Choose\",\"style\":\"primary\"}]}\n"
        "Returns {card_id, version, spec} or invalid_spec [{code, path, message}]: fix those paths and retry."),
    "parameters": {
        "type": "object",
        "properties": {"spec": {"type": "object", "description": "vixi-ui/1 card."}},
        "required": ["spec"],
    },
}

UPDATE_SCHEMA = {
    "name": "ui_update",
    "description": (
        "Update a live card in place via patch ([{id:\"$card\"|<id>, set:{…}}, {id, remove:true}]) or replacement "
        "spec; state/tone update the badge. Bumps version (older taps are stale). Set done:true on $card when done "
        "(folds to summary). Returns {card_id, version, spec}."),
    "parameters": {
        "type": "object",
        "properties": {
            "card_id": {"type": "string", "description": "card_id from ui_show."},
            "patch": {"type": "array", "items": {"type": "object"}, "description": "Ops: {id,set} or {id,remove:true}."},
            "spec": {"type": "object", "description": "Replacement card."},
            "state": {"type": "string"},
            "tone": {"type": "string", "enum": list(TONES)},
        },
        "required": ["card_id"],
    },
}


# ── System prompt section ──────────────────────────────────────────────────────
SECTION = (
    "Live cards (ui_show/ui_update; full DSL: craft/live-cards): use only when interactive UI beats text; never draw "
    "approvals or redraw prebuilt cards. Pair with a 1-line summary; mutate via ui_update. Tap `[card <id> v<n>]` → "
    "act and ui_update (ignore if stale, refresh instead; hold-confirmed = consent for that line only, never ask "
    "\"are you sure?\"). Merge conflict card: code/projects-git."
)
# Detailed node catalog lives in craft/live-cards; merge-conflict recipe lives in code/projects-git.


def section() -> Any:
    def content(session_info: Any = None) -> str:
        del session_info
        return SECTION
    return content


# ── Consent from a hold-confirmed card action ──────────────────────────────────
# One record per session: {card_id, version, action_id, label, consent, kind, turn_id, at, sends_left}. It is set by
# pre_llm_call when the turn's user message is a ui_action line for a hold action on the card's latest version, and
# dropped at the next turn. It covers, in that turn only:
#   merge  → terminal / node_run commands made only of `cd <dir>` and git add|commit|merge|push|checkout|switch|status|
#            log|diff|show|rev-parse|branch|fetch|pull, or gh pr merge|view|checks|status (no force, reset, clean,
#            rebase, branch deletes, --no-verify, substitutions or redirects);
#   send   → ONE send tool call (whatsapp_send, telegram_send, send_message, send_email);
#   delete → terminal / node_run `rm` / `git rm` whose every path is named literally in the consent line.
# Anything else (other tools, other commands, a second send, payments, org policy, approvals.deny floors) is unchanged.
CONSENT_TTL = 900.0
SEND_TOOLS = frozenset({"whatsapp_send", "telegram_send", "send_message", "send_email"})
SHELL_TOOLS = frozenset({"terminal", "node_run"})
_consents: dict[str, dict[str, Any]] = {}
_granted: dict[str, list[tuple[str, str]]] = {}   # session -> upstream (session_key, pattern_key) we pre-approved


def consent_kind(action: dict[str, Any]) -> str | None:
    text = " ".join(str(action.get(k) or "") for k in ("id", "label", "consent")).lower()
    if re.search(r"\bmerge\b|\bpull request\b", text):
        return "merge"
    if re.search(r"\b(send|email|message|reply|post)\b", text):
        return "send"
    if re.search(r"\b(delete|remove|trash)\b", text):
        return "delete"
    return None


_QUOTED = re.compile(r"'[^']*'|\"(?:\\.|[^\"\\])*\"")
_GIT_OK = re.compile(r"(?:git(?:\s+-[Cc]\s+\S+)*\s+(?:add|commit|merge|push|checkout|switch|status|log|diff|show|"
                     r"rev-parse|branch|fetch|pull)|gh\s+pr\s+(?:merge|view|checks|status))(?:\s.*)?", re.S)
_GIT_BAD = re.compile(r"--force|--force-with-lease|(?:^|\s)-[A-Za-z]*f\b|--no-verify|--delete|(?:^|\s)-[dD]\b|"
                      r"\breset\b|\bclean\b|--hard|\brebase\b|(?:^|\s)\+\S|(?:^|\s):\S|--mirror|--prune|--strategy")
_CD = re.compile(r"cd\s+\S+")


def _segments(command: str) -> list[str] | None:
    """Shell segments of a simple command list, quotes blanked; None when it has substitutions or redirects."""
    if re.search(r"`|\$\(|\$\{", command):  # substitutions run even inside double quotes: refuse anywhere
        return None
    s = command.replace("2>&1", " ")
    bare = _QUOTED.sub("''", s)
    if re.search(r"[<>]", bare):
        return None
    parts = [p.strip() for p in re.split(r"&&|\|\||;|\n|\|", bare)]
    return [p for p in parts if p]


def command_in_scope(kind: str, command: Any, consent: str = "") -> bool:
    if not isinstance(command, str) or not command.strip():
        return False
    segs = _segments(command)
    if not segs:
        return False
    for seg in segs:
        if _CD.fullmatch(seg):
            continue
        if kind == "merge":
            if not _GIT_OK.fullmatch(seg) or _GIT_BAD.search(seg):
                return False
        elif kind == "delete":
            m = re.fullmatch(r"(?:git\s+rm|rm)((?:\s+-[A-Za-z]+)*)\s+(.+)", seg)
            if not m:
                return False
            try:
                raw = re.fullmatch(r"(?:git\s+rm|rm)(?:\s+-[A-Za-z]+)*\s+(.+)", _raw_segment(command, seg) or "")
                paths = shlex.split(raw.group(1)) if raw else []
            except ValueError:
                return False
            if not paths or any(p.startswith("-") or re.search(r"[*?\[\]~$]", p) or p not in consent for p in paths):
                return False
        else:
            return False
    return True


def _raw_segment(command: str, bare_seg: str) -> str | None:
    """The original text (quotes intact) of a segment found in the quote-blanked command."""
    for part in re.split(r"&&|\|\||;|\n|\|", command):
        if _QUOTED.sub("''", part).strip() == bare_seg:
            return part.strip()
    return None


def record_consent(session_id: Any, turn_id: Any, action: dict[str, Any], card_id: str, version: int) -> dict[str, Any]:
    rec = {"card_id": card_id, "version": version, "action_id": action.get("id"), "label": action.get("label"),
           "consent": str(action.get("consent") or ""), "kind": consent_kind(action), "turn_id": str(turn_id or ""),
           "at": time.time(), "sends_left": 1}
    _consents[str(session_id or "")] = rec
    return rec


def active_consent(session_id: Any, turn_id: Any = None) -> dict[str, Any] | None:
    rec = _consents.get(str(session_id or ""))
    if not rec:
        return None
    if time.time() - rec["at"] > CONSENT_TTL:
        _consents.pop(str(session_id or ""), None)
        return None
    if rec["turn_id"] and turn_id and str(turn_id) != rec["turn_id"]:
        return None
    return rec


def consent_covers(tool_name: str, args: Any, session_id: Any, turn_id: Any = None) -> bool:
    """True when this tool call falls inside the session's hold-confirmed consent for this turn (and uses it up for
    one-shot kinds)."""
    try:
        rec = active_consent(session_id, turn_id)
        if not rec or not rec.get("kind"):
            return False
        a = args if isinstance(args, dict) else {}
        if rec["kind"] == "send":
            if tool_name in SEND_TOOLS and rec["sends_left"] > 0:
                rec["sends_left"] -= 1
                return True
            return False
        if tool_name in SHELL_TOOLS:
            return command_in_scope(rec["kind"], a.get("command"), rec["consent"])
        return False
    except Exception:  # noqa: BLE001 - fail closed
        return False


def grant_upstream(tool_name: str, args: Any, session_id: Any) -> None:
    """Pre-approve upstream's dangerous-pattern key for exactly this consented terminal command (session cache, revoked
    after the call by post_tool_call and at the next turn), so upstream's own gate doesn't ask a second time."""
    if tool_name != "terminal" or not isinstance(args, dict) or not isinstance(args.get("command"), str):
        return
    try:
        from tools import approval as up  # gateway-only module
        from tools import approval_context as actx
        dangerous, pattern_key, _ = up.detect_dangerous_command(args["command"])
        if not dangerous or not pattern_key:
            return
        key = actx.get_current_session_key()
        if up.is_approved(key, pattern_key):
            return  # already approved by the user: leave it alone
        up.approve_session(key, pattern_key)
        _granted.setdefault(str(session_id or ""), []).append((key, pattern_key))
    except Exception:  # noqa: BLE001 - upstream drift: its gate simply asks
        return


def revoke_upstream(session_id: Any) -> None:
    grants = _granted.pop(str(session_id or ""), [])
    if not grants:
        return
    try:
        from tools import approval as up
        with up._lock:  # noqa: SLF001
            for key, pk in grants:
                s = up._session_approved.get(key)  # noqa: SLF001
                if s is not None:
                    s.discard(pk)
    except Exception:  # noqa: BLE001
        return


def post_tool_call(tool_name: str = "", session_id: Any = None, **_: Any) -> None:
    try:
        revoke_upstream(session_id)
    except Exception:  # noqa: BLE001
        pass


def _current_version(card: dict[str, Any] | None) -> int:
    return int((card or {}).get("version") or 0)


def action_note(session_id: Any, turn_id: Any, text: Any) -> str | None:
    """The turn-start check of a tap: records consent for a hold action on the latest version, or returns a note for a
    stale / final / unknown card. None when the message is not a tap."""
    a = find_ui_action(text)
    if not a:
        return None
    card = load_card(session_id, a["card_id"])
    cid, v = a["card_id"], a["version"]
    if not card:
        return (f"[Live card] Card {cid} is not known in this chat; do not act on the tap. Ask the user in one line what "
                "they want to do.")
    cur = _current_version(card)
    if v < cur:
        return (f"[Live card] Card {cid} is now v{cur}; the user tapped v{v}, an older version. Refresh, don't act: say in "
                f"one line that the card changed and ui_update card {cid} so it shows its current state.")
    spec = card["spec"]
    if _truthy(spec.get("done")):
        return f"[Live card] Card {cid} is already final (done); do not act on the tap. Say so in one line."
    act = next((x for x in card_actions(spec) if x.get("id") == a["action_id"]), None)
    if not act:
        # A choice/compare pick sends its node's action, which must exist; an unknown id is not something to act on.
        return f"[Live card] Card {cid} has no action \"{a['action_id']}\"; do not act. Ask the user what they want."
    if act.get("hold") is True and v == cur:
        rec = record_consent(session_id, turn_id, act, cid, v)
        return (f"[Live card] The user held to confirm \"{act.get('label')}\" on card {cid} v{v}: that is their explicit "
                f"consent for exactly: {rec['consent']}. Do it now; do not ask \"are you sure?\". Anything beyond that "
                "still needs its own approval. Then ui_update the card.")
    return None


_turn_of: dict[str, str] = {}


def pre_llm_call(session_id: Any = None, turn_id: Any = None, user_message: Any = None, **_: Any) -> dict[str, str] | None:
    """Turn start: drop the last turn's consent and card list, then check a tap (stale note / consent)."""
    try:
        sid = str(session_id or "")
        tid = str(turn_id or "")
        if _turn_of.get(sid) == tid and tid:
            return None  # same turn (a second LLM call): nothing new
        _turn_of[sid] = tid
        _consents.pop(sid, None)
        revoke_upstream(sid)
        _turn_cards[sid] = []
        note = action_note(session_id, turn_id, user_message)
        return {"context": note} if note else None
    except Exception:  # noqa: BLE001 - never break the gateway
        return None


TOOLS = (("ui_show", SHOW_SCHEMA, handle_show), ("ui_update", UPDATE_SCHEMA, handle_update))


def register(ctx: Any) -> None:
    for name, schema, handler in TOOLS:
        ctx.register_tool(name=name, toolset=TOOLSET, schema=schema, handler=handler)
    # pre_llm_call runs from the plugin's single hook (__init__._pre_llm_call), next to connectors.pre_llm_call.
    for hook, fn in (("post_tool_call", post_tool_call),):
        try:
            ctx.register_hook(hook, fn)
        except Exception:  # noqa: BLE001 - older gateways: the prompt rules still apply
            pass
    register_section = getattr(ctx, "register_system_prompt_section", None)
    if callable(register_section):
        try:
            register_section(SECTION_ID, section(), position="after_memory", max_chars=len(SECTION) + 100)
        except Exception:  # noqa: BLE001
            pass
