"""Purchase guard for the USER'S OWN browser (``user_browser_*``): the agent can spend through the saved card of a site by
clicking its final control, without ever touching the payments tool. This module refuses that click.

Owner rule (2026-11-22, after a rental that became a purchase): every purchase is approved by the user on their own device
(Face ID / fingerprint / passkey) in every mode, Auto included. A final-purchase click, an Enter / submit on a
checkout page or a script that clicks one is refused with the tool error ``payment_approval_required`` unless this chat has an
APPROVED payment (``payments.approval_for_purchase``) for a merchant that matches the page, whose amount covers the page's
total, whose variant (rent / buy) matches the control, and the final page was read again after the approval.
A page that asks to sign in again, enter a code or confirm with the bank (3-D Secure) while the chat has a payment open is
refused with ``user_action_required``: the user finishes that step themselves.

Final controls are judged from their accessible name (the ref's label remembered from the latest snapshot, else read live
from the page: ``ub_risk.read_control``), plus the page's URL / title for the words that only buy on a checkout page
("Continue", "Confirm"). Never raises: a failure of the check lets the call through only when nothing suggests a purchase.
Stdlib only.
"""
from __future__ import annotations

import json
import re
import time
from collections import OrderedDict
from decimal import Decimal
from typing import Any, Callable
from urllib.parse import urlparse

from . import payments, ub_risk

GUARDED = frozenset({"user_browser_click", "user_browser_press", "user_browser_type", "user_browser_evaluate"})

# Controls whose name is the purchase itself (any page).
FINAL_LABEL = re.compile(
    r"""(?ix)
    \b(?:place|submit|confirm|complete|finali[sz]e)\s+(?:(?:your|the|my|this)\s+)?(?:\w+\s+){0,2}?(?:order|purchase|rental|rent|payment|subscription|booking|checkout)\b
  | \b(?:buy|purchase|order|rent|subscribe|pay)\s+now\b
  | \bbuy\s+(?:with|using)\b
  | \b(?:pay|rent|buy|purchase)\s+(?:and|&)\s+\w+
  | ^\s*(?:buy|rent|purchase|subscribe|pay|order)\b
  | \bstart\s+(?:your\s+|a\s+|my\s+)?(?:free\s+)?(?:\d+[- ]?(?:day|month|week)s?\s+)?(?:free\s+)?(?:trial|subscription|membership)\b
  | \bget\s+(?:prime|premium|plus|pro)\b
    """)
# Words that only buy on a checkout / acquisition / confirmation page.
CONTINUE_LABEL = re.compile(r"(?i)^\s*(?:continue|confirm|proceed|next|agree|submit|done|complete|place|finish|accept)\b")
# URL path / query / subdomain words that only a checkout, payment or confirmation page has. Browsing words in a slug
# (apple.com/shop/buy-iphone/..., /store/, /rent-a-car/, "Buy iPhone 17" in a title) are NOT here: reading a product page never
# asks. A spending control is still judged from its own label (FINAL_LABEL), so "Buy now" is refused on any page.
CHECKOUT_CTX = re.compile(
    r"(?i)(check[- ]?out|payment|\bpay(?:ment|ing)?\b|billing|place[-_ ]?order|order[-_ /]?(?:confirm|review|summary|complete|status)|"
    r"confirm[-_ ]?(?:(?:your|the)[-_ ])?(?:order|purchase|payment|booking)|purchase[-_ /]?(?:confirm|complete|review)|signup/plan|subscri(?:be|ption)[-_ /]?(?:confirm|checkout|plan)|"
    r"upgrade[-_ /]?(?:plan|now)|start[-_ ]?trial|gp/video/(?:buy|rent)|/(?:buy|rent|purchase|acquire)(?:/|$)|transaction|/cart/(?:checkout|review)|"
    r"/(?:cart|basket|bag)\b)")
SCRIPT_CLICK = re.compile(r"(?i)\.click\s*\(|\.submit\s*\(|requestSubmit|dispatchEvent\s*\(|\.dispatch\s*\(|new\s+MouseEvent|form\.\w*submit")
# The page wants the person: sign in again, a code, the bank's 3-D Secure step.
REAUTH = re.compile(
    r"(?i)(3[- ]?d\s*secure|\b3ds\b|verified by visa|mastercard (?:id check|securecode)|securecode|one[- ]time (?:code|pass)|"
    r"verification code|enter (?:the |your )?(?:\d+[- ]digit |security |sms |text )?code|re-?enter your password|"
    r"confirm it'?s you|verify (?:it'?s|that it'?s) you|authenticate (?:this|your) (?:payment|purchase)|"
    r"(?:sign|log)[- ]?in again|your bank (?:needs|is asking)|authori[sz]e (?:this )?payment)")

_PAGES: "OrderedDict[str, dict[str, dict[str, Any]]]" = OrderedDict()   # chat -> tab -> {url, title, text, read_at, reauth}
_PASSED: "OrderedDict[tuple[str, str], float]" = OrderedDict()          # (chat, call fingerprint) -> when the hook passed it
_MAX_CHATS = 200
PASS_TTL = 30.0
MAX_TEXT = 60_000

Call = Callable[[str, dict[str, Any]], "dict[str, Any] | None"]


# ------------------------------------------------------------------------------------------------ what the pages said
def _data(result: Any) -> dict[str, Any]:
    if isinstance(result, str):
        try:
            result = json.loads(result)
        except ValueError:
            return {}
    if not isinstance(result, dict):
        return {}
    inner = result.get("result")
    return inner if isinstance(inner, dict) else result


def note_result(chat: str, tool_name: str, args: Any, result: Any) -> None:
    """Remember the page the tab shows (url / title from any result, the text of a snapshot or text read with the time it was
    read). Never raises."""
    try:
        if not chat or not tool_name.startswith("user_browser_"):
            return
        data = _data(result)
        a = args if isinstance(args, dict) else {}
        url, title = data.get("url"), data.get("title")
        text = data.get("snapshot") if isinstance(data.get("snapshot"), str) else data.get("text") if isinstance(data.get("text"), str) else None
        if not (isinstance(url, str) or text):
            return
        tab = str(a.get("tab") or data.get("tab") or "")
        pages = _PAGES.pop(chat, {})
        page = pages.get(tab) or {}
        if isinstance(url, str) and url != page.get("url"):
            page = {}   # another page: what was read before is stale
        if isinstance(url, str):
            page["url"] = url[:2000]
        if isinstance(title, str):
            page["title"] = title[:300]
        if text and tool_name in ("user_browser_snapshot", "user_browser_text") and not a.get("ref") and not a.get("selector"):
            page["text"] = text[:MAX_TEXT]
            page["read_at"] = time.monotonic()
            page["reauth"] = bool(REAUTH.search(text[:MAX_TEXT]) or REAUTH.search(str(page.get("title") or "")))
        pages[tab] = page
        if tab and "" in pages and pages[""].get("url") == page.get("url"):
            pages[""] = page
        _PAGES[chat] = pages
        while len(_PAGES) > _MAX_CHATS:
            _PAGES.popitem(last=False)
    except Exception:  # noqa: BLE001
        pass


def _page(chat: str, args: Any) -> dict[str, Any]:
    pages = _PAGES.get(chat) or {}
    a = args if isinstance(args, dict) else {}
    for tab in (str(a.get("tab") or ""), "", *reversed(list(pages))):
        if tab in pages and pages[tab]:
            return pages[tab]
    return {}


# ------------------------------------------------------------------------------------------------ money on a page
_CURRENCY = {"CA$": "CAD", "C$": "CAD", "CAD": "CAD", "US$": "USD", "USD": "USD", "AU$": "AUD", "A$": "AUD", "AUD": "AUD",
             "NZ$": "NZD", "NZD": "NZD", "EUR": "EUR", "€": "EUR", "GBP": "GBP", "£": "GBP", "$": None}
_PRE = re.compile(r"(CA\$|C\$|US\$|AU\$|A\$|NZ\$|CAD|USD|AUD|NZD|EUR|GBP|\$|€|£)\s?(\d[\d,]*(?:\.\d{1,2})?)")
_POST = re.compile(r"(\d[\d.,]*[.,]\d{2})\s?(CAD|USD|AUD|NZD|EUR|GBP|€|£)")
_TOTAL_LINE = re.compile(r"(?i)\b(?:order total|grand total|estimated total|est\.? total|total(?: price| due| to pay)?|amount due|you pay|to pay|due today|pay today)\b")
_SUBTOTAL = re.compile(r"(?i)sub[- ]?total|savings|you save|total (?:saved|discount)")


def amounts(text: str) -> list[tuple[int, str | None]]:
    """(minor units, currency or None for a bare "$") for every price in ``text``."""
    out: list[tuple[int, str | None]] = []
    for m in _PRE.finditer(text or ""):
        try:
            out.append((int((Decimal(m.group(2).replace(",", "")) * 100).to_integral_value()), _CURRENCY.get(m.group(1))))
        except Exception:  # noqa: BLE001
            continue
    for m in _POST.finditer(text or ""):
        raw = m.group(1)
        raw = raw.replace(".", "").replace(",", ".") if re.search(r",\d{2}$", raw) else raw.replace(",", "")
        try:
            out.append((int((Decimal(raw) * 100).to_integral_value()), _CURRENCY.get(m.group(2))))
        except Exception:  # noqa: BLE001
            continue
    return out


def page_total(text: str, label: str) -> tuple[int | None, str | None]:
    """The total the page asks: the largest price on a "total" line (not a subtotal or a saving), else the price in the
    control's own name ("Rent HD CA$4.99"), else unknown."""
    lines = [ln for ln in (text or "").splitlines() if _TOTAL_LINE.search(ln) and not _SUBTOTAL.search(ln)]
    found = [a for ln in lines for a in amounts(ln)]
    if not found:
        found = amounts(label or "")
    if not found:
        return None, None
    best = max(found, key=lambda x: x[0])
    return best[0], best[1]


def variant_of(label: str) -> str | None:
    t = (label or "").lower()
    if re.search(r"\brent(?:al)?\b", t):
        return "rent"
    if re.search(r"\b(?:buy|purchase)\b", t):
        return "buy"
    return None


# ------------------------------------------------------------------------------------------------ the decision
def checkout_context(url: Any, title: Any = "") -> bool:
    try:
        p = urlparse(str(url or ""))
        hay = f"{p.path} {p.query} {p.netloc.split('.')[0]}"
    except ValueError:
        hay = str(url or "")
    return bool(CHECKOUT_CTX.search(hay) or CHECKOUT_CTX.search(str(title or "")))


def _is_enter_or_space(key: Any) -> bool:
    return bool(re.search(r"(?:^|\+)(?:enter|return|space|numpadenter)$|^\s*$", str(key or "").strip(), re.I))


def _host_of(url: Any) -> str:
    try:
        return (urlparse(str(url or "")).hostname or "").lower()
    except ValueError:
        return ""


def _refusal(code: str, message: str) -> dict[str, str]:
    return {"code": code, "message": message}


def check(tool_name: str, args: Any, chat: str, session_id: str | None, call: Call | None = None) -> dict[str, str] | None:
    """None = go ahead; else ``{"code", "message"}`` (``payment_approval_required`` and friends). Never raises."""
    if tool_name not in GUARDED:
        return None
    try:
        return _check(tool_name, args if isinstance(args, dict) else {}, chat, session_id, call)
    except Exception:  # noqa: BLE001 - a crashing check must not wave a purchase through on a checkout page
        try:
            page = _page(chat, args)
            if checkout_context(page.get("url"), page.get("title")):
                return _refusal("payment_approval_required", "The purchase check could not run on this checkout page. Call request_payment "
                                "with the exact merchant, item, variant (rent or buy) and total, and wait for the user's approval.")
        except Exception:  # noqa: BLE001
            pass
        return None


def _check(tool: str, a: dict[str, Any], chat: str, session_id: str | None, call: Call | None) -> dict[str, str] | None:
    page = _page(chat, a)
    label = ""
    url = page.get("url")
    title = page.get("title")
    ctl: dict[str, Any] | None = None

    if tool == "user_browser_click":
        hit = ub_risk.ref_label(chat, a)
        label = hit[1] if hit else ""
        if not hit or not url:
            ctl = ub_risk.read_control(a, call)   # a selector / point / unseen ref: read the control from the live page
            if ctl:
                label = str(ctl.get("label") or label)
                url = ctl.get("url") or url
    elif tool == "user_browser_press":
        if not _is_enter_or_space(a.get("key")):
            return None
        ctl = ub_risk.read_control(a, call, active=True)
        label = str((ctl or {}).get("label") or "")
        url = (ctl or {}).get("url") or url
    elif tool == "user_browser_type":
        if not a.get("submit") and not re.search(r"[\r\n]$", str(a.get("text") or "")):
            return None
        ctl = ub_risk.read_control(a, call)
        url = (ctl or {}).get("url") or url
    elif tool == "user_browser_evaluate":
        if not SCRIPT_CLICK.search(str(a.get("expression") or "")):
            return None
        ctl = None

    in_checkout = checkout_context(url, title)

    # A page that wants the person (sign in again, a code, 3-D Secure): hands off while a payment of this chat is open.
    if page.get("reauth") and payments._OPEN.get(str(session_id or "")):
        return _refusal("user_action_required", (
            "The site is asking for the user's own step (signing in again, a code, or the bank's 3-D Secure check). Stop: do not "
            "type or click anything here. Tell the user in one short sentence to finish that step themselves in their browser, "
            "then check the page again. If they would rather not, cancel_payment."))

    if tool == "user_browser_click":
        final = bool(FINAL_LABEL.search(label)) or (bool(CONTINUE_LABEL.match(label)) and in_checkout)
        if not label and in_checkout:   # an unnamed control on a checkout page: fails closed
            final = True
    elif tool == "user_browser_evaluate":
        final = in_checkout or bool(FINAL_LABEL.search(page.get("text") or "")) and bool(page.get("text"))
        if final and not in_checkout and not any(FINAL_LABEL.search(ln.split('"')[1]) for ln in (page.get("text") or "").splitlines() if '"' in ln):
            final = False
    else:   # Enter / Space / typing with submit: only on a checkout page, or when the focused control is a final one
        final = in_checkout or bool(FINAL_LABEL.search(label))
    if not final:
        return None

    total, currency = page_total(page.get("text") or "", label)
    decision = payments.approval_for_purchase(
        session_id, host=_host_of(url), total_minor=total, currency=currency, variant=variant_of(label), read_at=page.get("read_at"))
    if decision.get("ok"):
        return None
    if decision.get("cancel"):
        payments._cancel_quiet(decision["cancel"])
        payments._forget_open(decision["cancel"])
    return _refusal(str(decision["code"]), str(decision["message"]))


# ------------------------------------------------------------------------------------------------ hooks and the tool layer
def _fingerprint(tool_name: str, args: Any) -> str:
    try:
        return tool_name + json.dumps(args, sort_keys=True, default=str)[:2000]
    except Exception:  # noqa: BLE001
        return tool_name


def pre_tool_call(tool_name: str = "", session_id: str | None = None, args: Any = None, task_id: str = "", **_: Any):
    """The approval hook's first step (``approvals._pre_tool_call``): refuses the call before any card is shown. A call it let
    through is remembered for a moment so the tool layer does not read the page again."""
    if tool_name not in GUARDED:
        return None
    chat = str(task_id or session_id or "")
    verdict = check(tool_name, args, chat, str(session_id) if session_id else None)
    if verdict:
        return {"action": "block", "message": f"{verdict['code']}: {verdict['message']}"}
    _PASSED[(chat, _fingerprint(tool_name, args))] = time.monotonic()
    while len(_PASSED) > 100:
        _PASSED.popitem(last=False)
    return None


def tool_layer_check(tool_name: str, args: Any, chat: str, session_id: str | None) -> dict[str, str] | None:
    """The tool handler's own check (defence in depth, and the only one where the hook does not run): skipped when the
    hook passed this exact call a moment ago."""
    stamp = _PASSED.pop((chat, _fingerprint(tool_name, args)), None)
    if stamp is not None and time.monotonic() - stamp < PASS_TTL:
        return None
    return check(tool_name, args, chat, session_id)


def error_result(verdict: dict[str, str]) -> str:
    return json.dumps({"ok": False, "error": {"code": verdict["code"], "message": verdict["message"]}})
