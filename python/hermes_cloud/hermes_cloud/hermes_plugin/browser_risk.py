"""Which Auto keys an action in the CLOUD browser needs (docs/AUTO-MODE.md "Cloud browser floor", BUG-RC-24).

The cloud browser is upstream's ``browser_exec`` (Python helpers over CDP, tools/browser_use_cli.py) plus raw ``browser_cdp``;
upstream v0.23.0 deleted the classic ``browser_click`` / ``browser_type`` / ``browser_press`` / ``browser_console`` tools.
Upstream's gate knows neither, so before this module an Auto chat sent and bought through the cloud browser whatever the
switches said.

``auto_keys(tool, args, probe)`` returns ``{auto_key: plain reason}`` for what the call would do, like
:func:`command_risk.auto_keys`; :func:`approvals._auto_gate` merges the two, so the ask goes through the same force-ask seam
(rule key ``vixi_ask:<key>:<tool>``, ``shapeApprovalRequest`` on the card), not a second system. Only Auto chats are judged.

Keys (the label lexicon, one table, mirrors the node's ``guard.VERB_KEYS``):

* ``submit_forms``: submit, sign in / up, register, book, reserve, apply, confirm, save, continue; any form submit.
* ``send_as_you``: send, post, publish, tweet.
* ``payments``: pay, buy, purchase, order, checkout, transfer, donate.
* ``destructive``: delete, remove, erase, close or cancel an account, order or subscription.

What a call does is read three ways, and the union is the answer:

1. **What the call names.** String literals in the code (Python via ``ast``, JavaScript by regex; comments are not code). A
   short human label
   ("Send message to everyone") is matched on its leading verb; a selector or any code literal only on unambiguous verb words
   (``#buy``, ``.btn-send``), so ``.post-title`` or ``order by`` never ask.
2. **What the live page says.** When the code acts and names a selector, a click point (``click_at_xy(412, 233)``) or nothing
   at all, the agent reads the chat's current tab read-only (``client.browser_controls``, isolated world): the control a
   selector or a point lands on, the controls the code names, and the focused field's submit button for Enter.
3. **Fail closed.** An action the code cannot tie to any control (a loop over every button, a click point computed at run time,
   a page the agent cannot read) needs every key the page could use: the risky controls it shows, or when the page is unreadable
   ``submit_forms`` + ``send_as_you`` + ``payments``.

Code that does not act (navigate, read, fill a field, screenshot) needs nothing. Stdlib only; never raises.
"""
from __future__ import annotations

import ast
import re
from typing import Any, Callable

KEYS = ("submit_forms", "send_as_you", "payments", "destructive")
FALLBACK = ("submit_forms", "send_as_you", "payments")   # the page cannot be read and the target is unknown

# ------------------------------------------------------------------------------------------------ the lexicon
# A control is risky when its label LEADS with the verb ("Send message", "Buy now", "Place your order"); the same word elsewhere
# ("Order history", "Sort order", "Remove filter" aside) is not. Verbs that are harmless without their object only count with it.
_LEAD: tuple[tuple[str, re.Pattern[str]], ...] = tuple((k, re.compile(p, re.I)) for k, p in (
    ("payments", r"(?:pay|buy|purchase|check ?out|transfer|donate|order now|(?:place|submit|confirm|complete)(?: \w+){0,2} "
                 r"(?:order|purchase|payment)|proceed to (?:payment|check ?out)|order (?:and|&) pay)\b"),
    ("send_as_you", r"(?:send|post|publish|tweet|retweet)\b"),
    ("destructive", r"(?:delete|remove|erase|discard|empty (?:the )?(?:trash|cart|bin)|"
                    r"(?:cancel|close|deactivate|terminate)(?: \w+){0,2} (?:account|order|subscription|membership|booking|reservation))\b"),
    ("submit_forms", r"(?:submit|sign ?in|sign ?up|log ?in|register|create(?: \w+)? account|book|reserve|apply|confirm|save|"
                     r"continue|proceed(?! to (?:payment|check ?out))|subscribe|finish)\b"),
))
# Words that name an action wherever they stand in a selector, an id or a piece of code (never plain "post" / "order" / "save",
# which are everywhere in class names and URLs).
_WORD: dict[str, str] = {
    "buy": "payments", "pay": "payments", "purchase": "payments", "checkout": "payments", "donate": "payments",
    "send": "send_as_you", "publish": "send_as_you", "tweet": "send_as_you",
    "submit": "submit_forms", "signin": "submit_forms", "signup": "submit_forms", "login": "submit_forms", "register": "submit_forms",
    "delete": "destructive", "erase": "destructive", "remove": "destructive",
}
_PAIRS: dict[tuple[str, str], str] = {
    ("place", "order"): "payments", ("order", "now"): "payments", ("check", "out"): "payments", ("buy", "now"): "payments",
    ("sign", "in"): "submit_forms", ("sign", "up"): "submit_forms", ("log", "in"): "submit_forms",
    ("post", "comment"): "send_as_you", ("post", "reply"): "send_as_you", ("post", "message"): "send_as_you",
    ("post", "now"): "send_as_you", ("post", "update"): "send_as_you", ("send", "message"): "send_as_you",
}
_SPLIT = re.compile(r"[^A-Za-z]+|(?<=[a-z])(?=[A-Z])")
_REASON = {
    "submit_forms": "Submit a form or sign in", "send_as_you": "Send or post as you", "payments": "Pay or buy",
    "destructive": "Remove or erase something",
}


def _norm(label: Any) -> str:
    """Lowercase, no icon or punctuation lead, single spaces."""
    return re.sub(r"\s+", " ", re.sub(r"^[^A-Za-z]+", "", str(label or ""))).strip().lower()


def label_keys(label: Any) -> set[str]:
    """The keys a human control label needs ("Send message to everyone" -> send_as_you). Leading verb only."""
    name = _norm(label)
    return {k for k, rx in _LEAD if rx.match(name)} if name else set()


def word_keys(text: Any) -> set[str]:
    """The keys the unambiguous action words of a selector, id, class or code literal need (``#buy`` -> payments)."""
    toks = [t.lower() for t in _SPLIT.split(str(text or "")) if t]
    out = {_WORD[t] for t in toks if t in _WORD}
    out |= {k for pair, k in _PAIRS.items() if any(toks[i:i + 2] == list(pair) for i in range(len(toks) - 1))}
    return out


_HTTP_METHODS = frozenset({"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"})


def _is_text(lit: str) -> bool:
    """A short human label rather than code or a selector: "Send message", "Buy now", "Post"."""
    s = lit.strip()
    return bool(s) and s not in _HTTP_METHODS and len(s) <= 60 and not re.search(r"[=<>()#{}\[\]_\\;]|^[./:@]|://", s) and (" " in s or s[:1].isupper())


_PROSE_OR_REGEX = re.compile(r"\\[A-Za-z$.\[(]|[|*+?^]|\$\d|\s.*\s.*\s")


def _is_selector_like(lit: str) -> bool:
    """A selector or id ("#buy", ".btn-send", "button[name=buy]"), not text the script searches for or a regex
    ("Buy from \\$[0-9,]+" read from a product page): action words in those only read, they do not click."""
    s = lit.strip()
    return len(s) <= 80 and not _PROSE_OR_REGEX.search(s)


def literal_keys(lit: str) -> set[str]:
    return (word_keys(lit) if _is_selector_like(lit) else set()) | (label_keys(lit) if _is_text(lit) else set())


def control_keys(c: dict[str, Any] | None) -> set[str]:
    """The keys the page control ``c`` (``{label, id, name, test, cls, submit}`` from the agent's probe) needs."""
    if not isinstance(c, dict):
        return set()
    keys = label_keys(c.get("label"))
    for field in ("id", "name", "test", "cls"):
        keys |= word_keys(c.get(field))
    if c.get("submit"):
        keys.add("submit_forms")
    return keys


# ------------------------------------------------------------------------------------------------ reading code
_COMMENT_PY = re.compile(r"(?m)^[ \t]*#.*$|(?<=[ \t])#[^\n'\"]*$")
_JS_COMMENT = re.compile(r"/\*.*?\*/|(?<![:\"'\\\w])//[^\n]*", re.S)
_STR_RE = re.compile(r"\"\"\"(.*?)\"\"\"|'''(.*?)'''|\"((?:\\.|[^\"\\\n])*)\"|'((?:\\.|[^'\\\n])*)'|`((?:\\.|[^`\\])*)`", re.S)


def _py_literals(code: str) -> tuple[list[str], str] | None:
    """(string literals, code without comments) of a Python script, or None when it does not parse."""
    try:
        tree = ast.parse(code)
    except (SyntaxError, ValueError, RecursionError):
        return None
    lits = [n.value for n in ast.walk(tree) if isinstance(n, ast.Constant) and isinstance(n.value, str)]
    try:
        body = ast.unparse(tree)   # comments are gone; every call is spelled out
    except Exception:  # noqa: BLE001
        body = code
    return lits, body


def read_code(code: str, lang: str = "py") -> tuple[list[str], str]:
    """(string literals, code text without comments). Python is parsed; JavaScript (and a Python script that does not parse)
    is scanned with a regex, which also finds the JavaScript inside a Python string."""
    code = str(code or "")
    if lang == "py":
        parsed = _py_literals(code)
        if parsed:
            lits, body = parsed
            # JavaScript inside the strings: its own literals count too ("document.querySelector('#buy')").
            inner = [m for s in lits for m in _js_strings(s)]
            return lits + inner, body
    text = _JS_COMMENT.sub("", code)
    if lang == "py":
        text = _COMMENT_PY.sub("", text)
    return _js_strings(text) + [m for m in _js_strings_flat(text)], text


def _js_strings(text: str) -> list[str]:
    return [next(g for g in m.groups() if g is not None) for m in _STR_RE.finditer(text) if any(g is not None for g in m.groups())]


def _js_strings_flat(text: str) -> list[str]:
    return [s for lit in _js_strings(text) for s in _js_strings(lit)]


# What acts: a click, Enter, a form submit, a request that writes. Reading, navigating, typing into a field and screenshots do not.
_CLICK = re.compile(r"\bclick\w*\s*\(|\bdouble_click\b|\bdblclick\b|\bInput\.dispatchMouseEvent\b|\bmousePressed\b"
                    r"|\bdispatchEvent\s*\(\s*new\s+(?:MouseEvent|PointerEvent)|\bdispatchEvent\s*\([^)]*['\"](?:click|mousedown|mouseup|submit)['\"]")
_SUBMIT = re.compile(r"\.submit\s*\(|\brequestSubmit\b|\bsubmit_form\s*\(")
_ENTER = re.compile(r"(?:press_key|key_press|keyboard\.press|send_keys)\s*\(\s*['\"](?:Enter|Return)['\"]|\bdispatch_key\s*\(\s*[^,)]+\)"
                    r"|\bdispatch_key\s*\([^)]*['\"](?:Enter|Return)['\"]|\bkey['\"]?\s*[:=]\s*['\"](?:Enter|Return)['\"]"
                    r"|\btype_text\s*\(\s*['\"][^'\"]*\\n|\bInput\.insertText\b[^)]*\\n", re.I)
_NET = re.compile(r"\bfetch\s*\(|\bXMLHttpRequest\b|\bsendBeacon\s*\(|\b(?:httpx|requests)\.(?:post|put|patch|delete)\b")
_NET_WRITE = re.compile(r"\b(?:POST|PUT|PATCH|DELETE)\b|\bmethod['\"]?\s*[:=]\s*['\"]?(?:post|put|patch|delete)\b|\.(?:post|put|patch|delete)\s*\(", re.I)
_SEL = re.compile(r"(?:querySelector(?:All)?|\$\$?|wait_for_element|fill_input|click_selector|click_element)\s*\(\s*(['\"`])(.+?)\1")
_BY_ID = re.compile(r"getElementById\s*\(\s*(['\"`])([\w:.-]+)\1")
_POINT = re.compile(r"\bclick_at_xy\s*\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)")
_ANY_POINT = re.compile(r"\bclick_at_xy\s*\(")


def acts(body: str) -> dict[str, bool]:
    """What kinds of action the code text contains: click, enter (Enter submits the focused form), submit (form.submit()),
    net (a request that writes)."""
    return {"click": bool(_CLICK.search(body)), "enter": bool(_ENTER.search(body)), "submit": bool(_SUBMIT.search(body)),
            "net": bool(_NET.search(body) and _NET_WRITE.search(body))}


def selectors(body: str, lits: list[str]) -> list[str]:
    """CSS selectors the code addresses (querySelector('#buy'), getElementById('buy'), fill_input('input', ...))."""
    found = [m.group(2) for m in _SEL.finditer(body)] + [f"#{m.group(2)}" for m in _BY_ID.finditer(body)]
    for s in lits:   # JavaScript inside a Python string
        found += [m.group(2) for m in _SEL.finditer(s)] + [f"#{m.group(2)}" for m in _BY_ID.finditer(s)]
    return list(dict.fromkeys(x for x in found if 0 < len(x) <= 200))[:12]


def points(body: str) -> tuple[list[list[float]], bool]:
    """(literal click points, whether some click_at_xy has a computed point)."""
    pts = [[float(m.group(1)), float(m.group(2))] for m in _POINT.finditer(body)]
    return pts[:12], len(_ANY_POINT.findall(body)) > len(pts)


# ------------------------------------------------------------------------------------------------ the decision
Probe = Callable[[list[str], list[list[float]]], "dict[str, Any] | None"]


def _short(s: Any, n: int = 60) -> str:
    t = re.sub(r"\s+", " ", re.sub(r"[\x00-\x1f\x7f\[\]“”\"]", " ", str(s or ""))).strip()
    return t if len(t) <= n else t[: n - 1] + "…"


def _host(url: Any) -> str:
    m = re.match(r"https?://([^/:?#]+)", str(url or ""))
    return m.group(1) if m else ""


def _reasons(keys: set[str], where: str, label: str = "") -> dict[str, str]:
    """``{key: reason}`` in contract order: "Send or post as you in the cloud browser: “Send message” on example.com"."""
    tail = (f": “{_short(label)}”" if label else "") + (f" on {where}" if where else "")
    if set(FALLBACK) <= keys and not label:
        # Nothing ties the click to a control: say that, never the first key's word ("Pay or buy" on a plain page click).
        generic = f"Click or press something on a page Vixi cannot read yet, in the cloud browser{f' ({where})' if where else ''}"
        return {k: generic for k in KEYS if k in keys}
    return {k: f"{_REASON[k]} in the cloud browser{tail}" for k in KEYS if k in keys}


def _referenced(controls: list[dict[str, Any]], lits: list[str]) -> list[dict[str, Any]]:
    """Page controls the code names by their label, id or first word, risky or not (they tie the action to a target)."""
    lits = [s for s in lits if s and not _PROSE_OR_REGEX.search(s.strip())]   # a regex or script text read from the page names nothing
    low = [s.lower() for s in lits]
    words = {w.lower() for s in lits for w in _SPLIT.split(s) if len(w) >= 3}
    out = []
    for c in controls:
        label = _norm(c.get("label"))
        ident = [str(c.get(f) or "").lower() for f in ("id", "test")]
        first = label.split(" ")[0] if label else ""
        if (len(label) >= 3 and any(label in s for s in low)) or any(len(i) >= 3 and any(i in s for s in low) for i in ident) \
                or (len(first) >= 4 and first in words):
            out.append(c)
    return out


def judge_code(code: str, probe: Probe | None, *, lang: str = "py") -> dict[str, str]:
    """``{key: reason}`` for a script that drives the cloud browser (``browser_exec`` code, a ``browser_cdp`` evaluate)."""
    lits, body = read_code(code, lang)
    a = acts(body)
    if not any(a.values()):
        return {}
    named: set[str] = set().union(*(literal_keys(s) for s in lits)) if lits else set()
    keys = set(named)
    if a["enter"] or a["submit"] or a["net"]:
        keys.add("submit_forms")   # Enter, form.submit() and a writing request send a form
    if a["net"] and re.search(r"\bDELETE\b|\.delete\s*\(|method['\"]?\s*[:=]\s*['\"]?delete", body, re.I):
        keys.add("destructive")
    sels, (pts, computed_pt) = selectors(body, lits), points(body)
    # Look at the page when something there decides the answer: a selector or point the code uses, a focused field's Enter, or a
    # click that names nothing (then the page's own controls are all there is to go on).
    look = a["click"] and (bool(sels or pts or computed_pt) or not named) or a["enter"] or a["submit"]
    state = (probe(sels, pts) or None) if (probe and look) else None
    where, label = "", ""
    if state:
        where = _host(state.get("url"))
        controls = [c for c in (state.get("controls") or []) if isinstance(c, dict)]
        hits = [c for c in list((state.get("sel") or {}).values()) + list(state.get("pts") or []) if isinstance(c, dict)]
        named_controls = _referenced(controls, lits)
        for c in hits + named_controls:
            ck = control_keys(c)
            keys |= ck
            label = label or (str(c.get("label") or "") if ck else "")
        if a["enter"] or a["submit"]:   # the focused field's own submit button
            keys |= control_keys((state.get("active") or {}).get("submitBtn"))
        if a["click"] and not (named or hits or named_controls):
            for c in controls:   # nothing ties the click to a control: any of the page's could be it
                keys |= control_keys(c)
    elif a["click"] and not named:
        keys |= set(FALLBACK)   # the target is unknown and the page cannot be read: fail closed
    return _reasons(keys, where, label if len(keys) == 1 else "")


def _tool_code(tool_name: str, args: Any) -> tuple[str, str] | None:
    """(code, language) of the cloud-browser tools that run a script."""
    a = args if isinstance(args, dict) else {}
    if tool_name == "browser_exec":
        return str(a.get("code") or ""), "py"
    if tool_name == "browser_cdp":
        params = a.get("params") if isinstance(a.get("params"), dict) else {}
        method = str(a.get("method") or "")
        if method in ("Runtime.evaluate", "Runtime.callFunctionOn"):
            return str(params.get("expression") or params.get("functionDeclaration") or ""), "js"
        if method == "Input.dispatchMouseEvent" and str(params.get("type")) == "mousePressed":
            return f"click_at_xy({float(params.get('x') or 0)}, {float(params.get('y') or 0)})", "py"
        if method == "Input.dispatchKeyEvent" and str(params.get("key") or params.get("text")) in ("Enter", "\r", "\n"):
            return "press_key('Enter')", "py"
        if method == "Input.insertText" and "\n" in str(params.get("text") or ""):
            return "press_key('Enter')", "py"
    return None


CLOUD_BROWSER_TOOLS = frozenset({"browser_exec", "browser_cdp"})


def auto_keys(tool_name: str, args: Any, probe: Probe | None = None) -> dict[str, str]:
    """``{auto_key: reason}`` the cloud-browser call needs in an Auto chat; ``{}`` = nothing risky (or not a browser tool).
    ``probe(selectors, points)`` reads the chat's current tab (``client.browser_controls``); None = no page access.
    Never raises: a failure of the classifier itself needs every key (fail closed)."""
    if tool_name not in CLOUD_BROWSER_TOOLS:
        return {}
    try:
        code = _tool_code(tool_name, args)
        return judge_code(code[0], probe, lang=code[1]) if code else {}
    except Exception:  # noqa: BLE001 - the classifier must never let an action through by crashing
        return _reasons(set(FALLBACK), "")
