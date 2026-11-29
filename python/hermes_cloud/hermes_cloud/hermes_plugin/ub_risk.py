"""Approvals for the USER'S OWN browser (``user_browser_*``; docs/AUTO-MODE.md "Your own browser", docs/BROWSER.md).

Two decisions, both made before the tool runs:

* **Ask every time (manual):** every state-changing call needs a card (:func:`manual_needs`): click, type, key presses that
  act (Enter, Space, Delete, shortcuts), select, evaluate, drag, upload, closing a tab or window, accepting a dialog and
  a navigation that submits. Reading (tabs, snapshot, text, screenshot, find, dom, hover, scroll, console, errors, network,
  wait, storage, pdf, downloads) never asks.
* **Auto:** a click / Enter / script that buys, pays, sends, posts, deletes or submits needs the matching Auto key
  (:func:`auto_keys`), exactly like the cloud browser's floor (``browser_risk``, BUG-RC-24): the card appears when the user
  did not allow the key. The control is judged from its label, role, id, class, handler and form context, read from the
  page just before the call (a snapshot label is remembered too). A target the page cannot tell us fails closed.

Stdlib + ``browser_risk``'s lexicon; never raises (a failure of the classifier needs every key).
"""
from __future__ import annotations

import json
import re
from collections import OrderedDict
from typing import Any, Callable

from . import browser_risk

USER_BROWSER_TOOLS = frozenset({
    "user_browser_open", "user_browser_close", "user_browser_navigate", "user_browser_click", "user_browser_type",
    "user_browser_press", "user_browser_select", "user_browser_evaluate", "user_browser_dialog", "user_browser_drag",
    "user_browser_upload", "user_browser_window", "user_browser_tab_action", "user_browser_form_input"})

# Keys that move rather than act: pressing them never asks (Tab, arrows, Escape, a modifier on its own ...).
_PASSIVE_KEY = re.compile(r"^(?:tab|escape|esc|arrow\w+|up|down|left|right|home|end|page\w+|shift|control|alt|meta)$", re.I)
_VERB_PATH = re.compile(r"(?:^|/)(?:delete|remove|erase|buy|purchase|pay|send|publish|post|tweet|donate)(?:[/_.-]|$)", re.I)
_VERB_QUERY = re.compile(r"[?&](?:action|op|do|cmd|command|method)=(?:delete|remove|erase|buy|purchase|pay|send|publish|post)\b", re.I)


def _acts_key(key: Any) -> bool:
    k = str(key or "").strip()
    return bool(k) and not _PASSIVE_KEY.match(k)


def _is_enter(key: Any) -> bool:
    return bool(re.search(r"(?:^|\+)(?:enter|return)$", str(key or "").strip(), re.I))


def url_keys(url: Any) -> set[str]:
    """Keys a plain navigation to ``url`` needs: only a URL that does something (a /delete or /send path, ?action=buy)
    counts; a /checkout page or a login page is only a page."""
    m = re.match(r"(?:[a-z][a-z0-9+.-]*:)?(?://[^/?#]*)?([^?#]*)(\?[^#]*)?", str(url or ""), re.I)
    if not m:
        return set()
    path, query = m.group(1) or "", m.group(2) or ""
    if not (_VERB_PATH.search(path) or _VERB_QUERY.search(query)):
        return set()
    return browser_risk.word_keys(path + " " + query) - {"submit_forms"}


def manual_needs(tool_name: str, args: Any) -> bool:
    """Ask every time: does this call change anything in the user's browser?"""
    if tool_name not in USER_BROWSER_TOOLS:
        return False
    a = args if isinstance(args, dict) else {}
    action = str(a.get("action") or "").lower()
    if tool_name in ("user_browser_click", "user_browser_type", "user_browser_select", "user_browser_evaluate",
                     "user_browser_drag", "user_browser_upload", "user_browser_close", "user_browser_form_input"):
        return True
    if tool_name == "user_browser_press":
        return _acts_key(a.get("key"))
    if tool_name == "user_browser_dialog":
        return action == "accept"
    if tool_name in ("user_browser_window", "user_browser_tab_action"):
        return action == "close"
    if tool_name in ("user_browser_navigate", "user_browser_open"):
        return bool(url_keys(a.get("url")))
    return False


# ------------------------------------------------------------------------------------------------ what the snapshot said
_REF_LINE = re.compile(r"(?m)^\s*-\s+(\w+)\s+\"((?:[^\"\\]|\\.)*)\"[^\n]*?\[ref=((?:f\d+:)?e\d+)\]")
_MAX_CHATS = 200
_REFS: "OrderedDict[str, dict[str, dict[str, tuple[str, str]]]]" = OrderedDict()   # chat -> tab -> ref -> (role, name)


def _texts(v: Any) -> list[str]:
    if isinstance(v, str):
        return [v]
    if isinstance(v, dict):
        return [s for x in v.values() for s in _texts(x)]
    if isinstance(v, list):
        return [s for x in v for s in _texts(x)]
    return []


def note_result(task_id: str, tool_name: str, args: Any, result: Any) -> None:
    """After user_browser_snapshot: remember ``role "name" [ref=eN]`` so a later click is judged by its label. Never raises."""
    try:
        if not task_id or tool_name != "user_browser_snapshot":
            return
        data: Any = result
        if isinstance(result, str):
            try:
                data = json.loads(result)
            except ValueError:
                data = result
        found = {m.group(3): (m.group(1).lower(), m.group(2)) for t in _texts(data) for m in _REF_LINE.finditer(t)}
        if not found:
            return
        a = args if isinstance(args, dict) else {}
        tab = str(a.get("tab") or (data.get("tab") if isinstance(data, dict) else "") or "")
        chat = _REFS.pop(task_id, {})
        if not a.get("ref") and not a.get("selector"):
            chat[tab] = {}   # a full snapshot renumbers the refs of that tab
        chat.setdefault(tab, {}).update(found)
        _REFS[task_id] = chat
        while len(_REFS) > _MAX_CHATS:
            _REFS.popitem(last=False)
    except Exception:  # noqa: BLE001
        pass


def ref_label(task_id: str, args: Any) -> tuple[str, str] | None:
    a = args if isinstance(args, dict) else {}
    ref = str(a.get("ref") or "")
    chat = _REFS.get(task_id) or {}
    for tab in (str(a.get("tab") or ""), "", *reversed(list(chat))):
        hit = (chat.get(tab) or {}).get(ref)
        if hit:
            return hit
    return None


def target_label(task_id: str, args: Any) -> str:
    """A human name for what a click / type targets, for the approval card ("Buy now $49")."""
    hit = ref_label(task_id, args)
    return hit[1] if hit else ""


# ------------------------------------------------------------------------------------------------ the live page
# Read-only: describes the control a selector or point lands on (or the focused one) and its form's submit button.
_JS = ("(function(sel,x,y){var el=sel==='@active'?document.activeElement:sel?document.querySelector(sel):document.elementFromPoint(x,y);"
       "if(!el||el===document.body)return null;"
       "el=el.closest('button,a,input,select,textarea,[role=button],[role=link],[onclick],summary,label')||el;"
       "var f=el.form||(el.closest&&el.closest('form'));var t=(el.getAttribute('type')||'').toLowerCase();var g=el.tagName.toLowerCase();"
       "var submit=!!f&&((g==='button'&&(t===''||t==='submit'))||(g==='input'&&(t==='submit'||t==='image')));"
       "function cls(n){var c=n.className;return typeof c==='string'?c:''}"
       "function lab(n){return String(n.innerText||n.value||n.getAttribute('aria-label')||n.title||'').replace(/\\s+/g,' ').trim().slice(0,80)}"
       "var sb=null;if(f){var b=f.querySelector('button[type=submit],input[type=submit],button:not([type])');"
       "if(b)sb={label:lab(b),id:b.id,name:b.getAttribute('name')||'',cls:cls(b),test:b.getAttribute('data-testid')||''}}"
       "return {label:lab(el),id:el.id,name:el.getAttribute('name')||'',cls:cls(el),test:el.getAttribute('data-testid')||'',"
       "role:el.getAttribute('role')||g,submit:submit,form:!!f,"
       "extra:[el.getAttribute('onclick')||'',el.getAttribute('formaction')||'',el.getAttribute('href')||'',"
       "f?(f.getAttribute('action')||'')+' '+f.id+' '+cls(f)+' '+(f.getAttribute('onsubmit')||''):''].join(' ').slice(0,400),"
       "submitBtn:sb,url:location.href}})")

Call = Callable[[str, dict[str, Any]], "dict[str, Any] | None"]


def _unwrap(res: Any) -> dict[str, Any]:
    if not isinstance(res, dict) or res.get("ok") is False:
        return {}
    inner = res.get("result")
    return inner if isinstance(inner, dict) else res


def _live_call(tool: str, body: dict[str, Any]) -> dict[str, Any] | None:
    from . import client
    try:
        res = client.browser_action(tool, body, timeout=20.0)
    except Exception:  # noqa: BLE001
        return None
    return res if isinstance(res, dict) and res.get("ok") is not False else None


def read_control(args: Any, call: Call | None = None, *, active: bool = False) -> dict[str, Any] | None:
    """The control the call targets (``{label, id, name, cls, test, submit, extra, submitBtn, url}``), or None when the page
    could not be read. ``active``: the focused element (Enter / typing into the focused field)."""
    call = call or _live_call
    a = args if isinstance(args, dict) else {}
    base = {"tab": a.get("tab"), "browser": a.get("browser"), "frame": a.get("frame")}
    sel: str | None = None
    hint: dict[str, Any] = {}
    if active or not (a.get("ref") or a.get("selector") or "x" in a):
        sel = "@active"
    elif a.get("selector"):
        sel = str(a["selector"])
    elif a.get("ref"):
        dom = _unwrap(call("dom", {**base, "ref": a["ref"], "mode": "attributes"}))
        if not dom:
            return None
        attrs = dom.get("attributes") if isinstance(dom.get("attributes"), dict) else {}
        props = dom.get("properties") if isinstance(dom.get("properties"), dict) else {}
        hint = {"label": props.get("name") or "", "id": props.get("id") or "", "name": attrs.get("name") or "",
                "cls": " ".join(props.get("classes") or []), "test": attrs.get("data-testid") or "",
                "extra": " ".join(str(attrs.get(k) or "") for k in ("onclick", "formaction", "href")) + " "
                         + " ".join(str(v) for v in (props.get("dataset") or {}).values()),
                "submit": str(attrs.get("type") or "").lower() == "submit"}
        sel = str(dom.get("selector_hint") or "") or None
    if sel is None and "x" not in a:
        return hint or None
    expr = f"{_JS}({json.dumps(sel)},{float(a.get('x') or 0)},{float(a.get('y') or 0)})"
    out = _unwrap(call("evaluate", {**base, "expression": expr}))
    got = out.get("value", out)
    if isinstance(got, dict) and (got.get("label") is not None or got.get("id") is not None):
        return {**hint, **{k: v for k, v in got.items() if v not in (None, "", False) or k not in hint}}
    return hint or None


def control_keys(c: dict[str, Any] | None) -> set[str]:
    """Keys a page control needs: its label (leading verb), id / name / test id / classes (action words), its handler and
    href (``fetch('/api/buy')``), and a submit button in a form."""
    return browser_risk.control_keys(c) | (browser_risk.word_keys(c.get("extra")) if isinstance(c, dict) else set())


def _reasons(keys: set[str], where: str = "", label: str = "") -> dict[str, str]:
    return {k: v.replace(" in the cloud browser", " in your browser") for k, v in browser_risk._reasons(keys, where, label).items()}


def _enter_keys(c: dict[str, Any] | None) -> set[str]:
    """Enter in a field submits its form: submit_forms plus whatever the form's own button says."""
    keys = {"submit_forms"}
    if isinstance(c, dict):
        if isinstance(c.get("submitBtn"), dict):
            keys |= control_keys(c["submitBtn"])
        keys |= browser_risk.word_keys(c.get("extra"))
    return keys


def _host(c: dict[str, Any] | None) -> str:
    return browser_risk._host(c.get("url")) if isinstance(c, dict) else ""


def auto_keys(tool_name: str, args: Any, task_id: str = "", call: Call | None = None) -> dict[str, str]:
    """``{auto_key: reason}`` the user_browser call needs in an Auto chat; ``{}`` = nothing risky (or not such a tool).
    ``call(tool, body)`` reads the user's page through the agent (None = the live one)."""
    if tool_name not in USER_BROWSER_TOOLS:
        return {}
    try:
        a = args if isinstance(args, dict) else {}
        if tool_name == "user_browser_upload":
            return {"uploads": "Upload files from your workspace in your browser"}
        if tool_name in ("user_browser_navigate", "user_browser_open"):
            return _reasons(url_keys(a.get("url")), "", str(a.get("url") or ""))
        if tool_name == "user_browser_dialog":
            if str(a.get("action")) != "accept":
                return {}
            st = _unwrap((call or _live_call)("dialog", {"tab": a.get("tab"), "browser": a.get("browser"), "action": "status"}))
            msg = " ".join(str(st.get(k) or "") for k in ("message", "text"))
            return _reasons(browser_risk.word_keys(msg), "", msg)
        if tool_name == "user_browser_evaluate":
            return {k: v.replace("the cloud browser", "your browser")
                    for k, v in browser_risk.judge_code(str(a.get("expression") or ""), None, lang="js").items()}
        if tool_name == "user_browser_press":
            if not _is_enter(a.get("key")):
                return {}
            c = read_control(a, call, active=True)
            return _reasons(_enter_keys(c), _host(c))
        if tool_name == "user_browser_type":
            if not a.get("submit") and not re.search(r"[\r\n]$", str(a.get("text") or "")):
                return {}
            c = read_control(a, call)
            return _reasons(_enter_keys(c), _host(c))
        if tool_name == "user_browser_click":
            hit = ref_label(task_id, a)
            keys = browser_risk.label_keys(hit[1]) if hit else set()
            label = hit[1] if hit else ""
            c = read_control(a, call)
            if c:
                keys |= control_keys(c)
                label = str(c.get("label") or label)
            elif not hit:
                keys = set(browser_risk.FALLBACK)   # no snapshot label and the page cannot be read: fail closed
            return _reasons(keys, _host(c), label if len(keys) == 1 else "")
        return {}   # select, form_input, drag, close, window, tab_action: no Auto key (Ask every time covers them)
    except Exception:  # noqa: BLE001 - never let an action through by crashing
        return _reasons(set(browser_risk.FALLBACK))
