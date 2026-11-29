"""Payment tools (toolset hermes_cloud): ``request_payment``, ``payment_status``, ``complete_payment``,
``cancel_payment``. Contract: ``docs/PAYMENTS.md`` ("Payment routes (v3 …)").

Hermes never charges a card itself for a purchase. Each payment offers the routes that work for that merchant:

* ``network_token``: the seller accepts Stripe Shared Payment Tokens (Agentic Commerce Protocol). On approval control
  issues a token limited to the approved amount; this module reads it in-process (``credential``), POSTs it to the
  seller's ACP checkout ``complete`` endpoint and reports the seller's order. Stripe confirms the charge.
* ``merchant_api``: a Duffel flight paid from the user's Duffel balance. This module creates the order for exactly
  the approved offer through the user's Duffel connection and reports the order id (control verifies it at Duffel).
* ``merchant_account``: the user's own account at the merchant with a card on file. The model places the order
  there itself and reports it with ``complete_payment`` (amount ≤ approved).

Flow: the model proposes (with every route that applies) -> control creates it (``proposed``) and the user's app
shows an inline payment card -> the user picks a route and approves with a passkey / biometrics on their device
(never here) -> ``authorized`` = approved, waiting for the merchant -> the purchase goes through ONLY the approved
route -> ``succeeded`` (paid at the merchant) or ``canceled`` (nothing paid).

Safety:
* Approval is enforced by control, in EVERY approval mode including Auto (owner rule 2026-11-22; it replaced the
  2026-11-09 Auto policy): the instance cannot approve anything, only propose, report a completed purchase (<= approved)
  and cancel. Every proposal waits for the user's own approval on their device (Face ID / fingerprint / passkey or
  password); nothing is approved automatically or by the agent's own click. The tool therefore never sends ``auto``;
  an older control that still answers ``auto`` is read only for its reason text. The agent socket endpoints behind these
  tools are gateway-only (the model's terminal gets 403).
* Open payments never outlive their turn: ``post_llm_call`` / the next turn's ``pre_llm_call`` cancel an approved
  merchant-account payment that was not completed (:func:`cancel_open`), and the browser purchase guard
  (``purchase_guard.py``) refuses a final purchase click unless an approved payment of this chat covers the page.
* Results are WHITELISTED (``safe_result``): status, payment id, merchant, amount + currency, the route label, the
  merchant's order reference, who verified it, a card label for network tokens, receipt URL, a short message, a
  reason for unsuccessful payments and ``tell_user`` (one plain sentence for the reply). A finished payment is slim
  (status, merchant, amount, reference, receipt, reason, ``tell_user`` and ``reply``, the rule "answer with tell_user
  and nothing else"); in-progress and error results keep the payment id and the next-step message.
* ``complete_payment``: the reference is the merchant's order number and is optional for the merchant account route
  when the merchant shows none. A refused reference (a card number, not printable) leaves the payment approved with a
  message that names the way on; a second refusal cancels it (``MAX_REFUSALS``), so a stuck loop never leaves it
  held. Control closes an abandoned approved payment after 30 minutes anyway. Card numbers (Luhn) are
  redacted from free text; the order reference is kept as is (a card number is refused as a reference). The Shared
  Payment Token never appears in any result, message or exception (``spt_…`` is redacted everywhere, including in what
  a seller echoes back).
* Money is integer minor units; amounts from the model are parsed as decimal text (never float arithmetic) with
  the same exponent table as ``packages/protocol/src/payments.ts``.
Stdlib only.
"""
from __future__ import annotations

import http.client
import json
import math
import os
import re
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict
from decimal import Decimal
from typing import Any, Callable

from . import client, connected

TOOLSET = "hermes_cloud"
PAYMENT_TOOLS = ("request_payment", "payment_status", "complete_payment", "cancel_payment")

# ISO-4217 exponents that differ from 2 (same lists as packages/protocol/src/payments.ts).
ZERO_DECIMAL = frozenset({"BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV",
                          "XAF", "XOF", "XPF"})
THREE_DECIMAL = frozenset({"BHD", "JOD", "KWD", "OMR", "TND"})
MAX_MINOR = 10 ** 11

STATUSES = frozenset({"proposed", "processing", "requires_action", "authorized", "succeeded", "partially_refunded",
                      "refunded", "declined", "expired", "failed", "canceled"})
AWAITING = frozenset({"proposed", "requires_action", "processing"})  # the user / bank / processor still has to act
UNSUCCESSFUL = frozenset({"declined", "expired", "failed", "canceled"})
TERMINAL = UNSUCCESSFUL | {"succeeded", "partially_refunded", "refunded"}
TRANSIENT = frozenset({"authorized", "processing", "requires_action"})
# The one instruction a result gives about the reply (the ``reply`` key). A finished payment is reported with a slim
# result, so the model has nothing but ``tell_user`` to write from (QA UX-MONEY-5: bullets, ids and tool names).
_REPLY_RULE = ("Reply to the user with tell_user and nothing else: one sentence, in their language. It already says "
               "everything that applies (status, amount, order number), even if they asked for more. Add nothing: no ids, "
               "no tool names, no list, and no note about steps you skipped or tools you did not call.")
_REPLY_HOLD = "Do not tell the user about this step yet."
# An approved merchant-account payment is not finished: the model still has to place the order. When it stops here
# instead (it cannot order, or declines to record an order it did not place), its free-form status report was the
# multi-line reply with the payment id and tool names (QA UX-MONEY-5, recheck F3).
_REPLY_OPEN = ("Do not tell the user about this step yet: your next call is complete_payment or cancel_payment. If you "
               "must stop and ask the user, write one short plain sentence: no payment id, no tool names, no list.")
_REPLY_WAIT = ("The payment is waiting for the user. Do nothing that buys, orders or rents. If you answer, one short plain "
               "sentence asking them to approve it on their device: no payment id, no tool names, no list.")
_REPLY_ERROR = "Do what the message says; when you do tell the user, one short sentence without ids or tool names."
_SLIM_KEYS = ("status", "merchant", "amount", "currency", "reference", "receipt_url", "reason", "tell_user", "error")
ROUTE_KINDS = ("network_token", "merchant_api", "merchant_account")

DEFAULT_TIMEOUT = 16 * 60.0  # payments expire 15 min after creation; poll a little longer to see the expiry
CAPTURE_WAIT = 60.0  # how long to wait for control to confirm a reported purchase (Stripe / Duffel verification)
ACP_API_VERSION = "2025-09-29"
ACP_ATTEMPTS = 3  # network errors / 5xx are retried with the same Idempotency-Key (safe by ACP's contract)
ACP_RETRY_DELAY = 1.0
MAX_RESPONSE = 200_000

_UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
_DOMAIN_RE = re.compile(r"^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
_AMOUNT_RE = re.compile(r"^(\d{1,12})(?:\.(\d+))?$")
_CURRENCY_RE = re.compile(r"^[A-Za-z]{3}$")
# A run of 13-19 digits (single spaces / dashes allowed): redacted when it passes the Luhn check (a card number), even
# inside a seller's error. Order references are never card-redacted (they are refused at input when they hold one).
_CARD_CANDIDATE = re.compile(r"(?<![\dA-Za-z])\d(?:[ -]?\d){12,}(?![\dA-Za-z])")  # any digit run with single separators
_MAX_CARD_RUN = 120  # a longer run is redacted whole, unchecked
_MAX_REF_SCAN = 1000
_CARD_PREFIX = re.compile(r"^(?:4|5[1-5]|2(?:2[2-9]|[3-6]\d|7[01]|720)|3[47]|6(?:011|5|4[4-9])|3(?:0[0-5]|[68])|35(?:2[89]|[3-8]))")
_SPT_ANY = re.compile(r"spt_[A-Za-z0-9_-]*", re.IGNORECASE)  # Shared Payment Tokens: never echoed anywhere
_SPT_RE = re.compile(r"^spt_[A-Za-z0-9_]{6,200}$")
_CTRL = re.compile(r"[\x00-\x1f\x7f]+")
_NBP_RE = re.compile(r"^profile_(?:test_)?[A-Za-z0-9]{10,100}$")
_OFFER_RE = re.compile(r"^off_[A-Za-z0-9]{10,64}$")
_ORDER_RE = re.compile(r"^ord_[A-Za-z0-9]{6,64}$")
_PRINTABLE_RE = re.compile(r"^[^\x00-\x1f\x7f]+$")

_BRANDS = {"visa": "Visa", "mastercard": "Mastercard", "amex": "Amex", "american_express": "Amex",
           "discover": "Discover", "jcb": "JCB", "diners": "Diners Club", "unionpay": "UnionPay",
           "interac": "Interac", "cartes_bancaires": "Cartes Bancaires", "eftpos_au": "eftpos"}
_WALLETS = {"apple_pay": "Apple Pay", "google_pay": "Google Pay", "link": "Link"}
_VERIFIED = {"stripe": "confirmed by Stripe", "duffel": "verified with Duffel", "hermes": "reported by Vixi"}

# Tests inject a fake HTTP opener here (``opener(request, timeout=…)`` like urllib.request.urlopen).
OPENER: Callable[..., Any] | None = None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow redirects: the card token / order request goes only to the URL that was checked."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401, ARG002
        return None


_DEFAULT_OPENER = urllib.request.build_opener(_NoRedirect)


def _opener() -> Callable[..., Any]:
    return OPENER or _DEFAULT_OPENER.open


# --------------------------------------------------------------------------- money
def currency_exponent(currency: str) -> int:
    c = str(currency).upper()
    return 0 if c in ZERO_DECIMAL else 3 if c in THREE_DECIMAL else 2


def normalize_currency(currency: Any) -> str:
    if not isinstance(currency, str) or not _CURRENCY_RE.match(currency.strip()):
        raise ValueError("currency must be a 3-letter ISO-4217 code like CAD, USD or JPY")
    return currency.strip().upper()


def to_minor(major: Any, currency: str) -> int:
    """``"12.34"`` / ``12.34`` -> ``1234`` by exact decimal parsing. Raises ValueError on bad input or on more
    decimals than the currency allows (``"10.5"`` JPY, ``"1.234"`` CAD)."""
    cur = str(currency).upper()
    exp = currency_exponent(cur)
    if isinstance(major, bool) or major is None:
        raise ValueError(f"Invalid amount: {major!r}")
    if isinstance(major, int):
        s = str(major)
    elif isinstance(major, float):
        if not math.isfinite(major):
            raise ValueError(f"Invalid amount: {major!r}")
        s = repr(major)  # shortest round-trip decimal text; parsed as text below, no float arithmetic
    elif isinstance(major, Decimal):
        s = format(major, "f")
    elif isinstance(major, str):
        s = major.strip()
    else:
        raise ValueError(f"Invalid amount: {major!r}")
    m = _AMOUNT_RE.match(s)
    if not m:
        raise ValueError(f"Invalid amount: {major!r} (use a plain decimal number like 12.34, no currency symbol)")
    frac = (m.group(2) or "").rstrip("0")
    if len(frac) > exp:
        raise ValueError(f"{cur} allows at most {exp} decimals (got {major!r})")
    return int(m.group(1)) * 10 ** exp + (int(frac.ljust(exp, "0")) if frac else 0)


def from_minor(amount_minor: int, currency: str) -> str:
    """``1234, "CAD"`` -> ``"12.34"``; ``500, "JPY"`` -> ``"500"``."""
    exp = currency_exponent(currency)
    neg, a = amount_minor < 0, abs(int(amount_minor))
    if exp == 0:
        return f"{'-' if neg else ''}{a}"
    s = str(a).rjust(exp + 1, "0")
    return f"{'-' if neg else ''}{s[:-exp]}.{s[-exp:]}"


def _money(amount_minor: int, currency: str) -> str:
    return f"{from_minor(amount_minor, currency)} {currency}"


# --------------------------------------------------------------------------- result whitelisting
def _luhn(digits: str) -> bool:
    if not digits.isdigit():
        return False
    total = 0
    for i, ch in enumerate(reversed(digits)):
        d = int(ch) * (2 if i % 2 else 1)
        total += d - 9 if d > 9 else d
    return total % 10 == 0


def holds_card_number(v: str) -> bool:
    """The value holds a payment card number: a run of 13-19 digits (single spaces / dashes allowed) with a card brand
    prefix and a valid Luhn check, alone or inside other text (``4242 4242 4242 4242``, ``ord 4242-4242-4242-4242``).
    Real order numbers (``QA-1793286745385``, ``113-1234567-1234567``) don't. Same rule as ``holdsCardNumber`` in
    packages/protocol/src/dlp.ts; used to refuse an order reference that is (or carries) a card number."""
    return any(_holds_card(m.group(), prefix=True) for m in _CARD_CANDIDATE.finditer(v[:_MAX_REF_SCAN]))


_CARD_SHAPES = frozenset({(4, 4, 4, 4), (4, 6, 5), (4, 4, 4, 4, 3)})  # how a card is written with separators


def _holds_card(run: str, *, prefix: bool = False) -> bool:
    """A digit run (single spaces / dashes allowed) contains a card number.

    Redaction (``prefix=False``) is deliberately broad, so a card followed by more digits (``4242 4242 4242 4242 12/28``)
    is still caught: any span of whole digit groups with 13-19 digits that passes Luhn, or any 13-19 digit window with a
    card brand prefix inside one group.

    The input check (``prefix=True``, refusing an order reference) must not refuse a real order number by chance, and
    3-7-7 numbers (Amazon ``403-1978347-8312021``) contain digit spans that pass prefix + Luhn about 1 time in 10. So
    it only looks at card-shaped writing: one unseparated group of 13-19 digits (or such a number at the start of a
    longer group), or consecutive groups written 4-4-4-4, 4-6-5 or 4-4-4-4-3; each needs a brand prefix and Luhn."""
    groups = re.findall(r"\d+", run)
    if prefix:
        for g in groups:
            for end in range(13, min(len(g), 19) + 1):
                if _CARD_PREFIX.match(g[:end]) and _luhn(g[:end]):
                    return True
        for i in range(len(groups)):
            for shape in _CARD_SHAPES:
                seq = groups[i:i + len(shape)]
                if tuple(len(g) for g in seq) == shape and _CARD_PREFIX.match("".join(seq)) and _luhn("".join(seq)):
                    return True
        return False
    for i in range(len(groups)):
        span = ""
        for g in groups[i:]:
            span += g
            if len(span) > 19:
                break
            if len(span) >= 13 and _luhn(span):
                return True
    for g in groups:
        for start in range(0, len(g) - 12):
            for end in range(start + 13, min(len(g), start + 19) + 1):
                w = g[start:end]
                if _CARD_PREFIX.match(w) and _luhn(w):
                    return True
    return False


def redact(text: str, keep: tuple[str, ...] = ()) -> str:
    """Remove Shared Payment Tokens and card numbers (13-19 digits passing the Luhn check, also when more digits
    follow them). A digit run that holds a card is redacted whole; one longer than ``_MAX_CARD_RUN`` characters is
    redacted without checking (bounded work on seller text). ``keep``: order references never card-redacted, but only
    where a digit run lies wholly inside a standalone occurrence of one, so a short reference (``4242``) can't shield
    a card that merely contains it."""
    t = _SPT_ANY.sub("[redacted]", text)
    spans = [m.span() for k in dict.fromkeys(keep) if k
             for m in re.finditer(r"(?<![\dA-Za-z])" + re.escape(k) + r"(?![\dA-Za-z])", t)]

    def sub(m: re.Match[str]) -> str:
        a, b = m.span()
        if any(x <= a and b <= y for x, y in spans):
            return m.group()
        return "[redacted]" if len(m.group()) > _MAX_CARD_RUN or _holds_card(m.group()) else m.group()
    return _CARD_CANDIDATE.sub(sub, t)


def _cut(s: str, limit: int) -> str | None:
    s = s.strip()
    if not s:
        return None
    return s if len(s) <= limit else s[: limit - 1] + "…"


def _clean(v: Any, limit: int, keep: tuple[str, ...] = ()) -> str | None:
    """Control characters out, tokens and card numbers redacted (see :func:`redact` for ``keep``). Seller text can be
    huge: it is cut to twice ``limit`` before redaction, dropping a digit run the cut split in two."""
    if not isinstance(v, str):
        return None
    if len(v) > limit * 2:
        v = v[: limit * 2].rstrip("0123456789 -")
    return _cut(redact(_CTRL.sub(" ", v), keep), limit)


def _clean_ref(v: Any, limit: int = 200) -> str | None:
    """The merchant's order reference: control characters and tokens out, digits kept (``QA-1793286745385``,
    ``113-1234567-1234567``). A card number can't be one: it is refused when reported (:func:`holds_card_number`)."""
    if not isinstance(v, str):
        return None
    return _cut(_SPT_ANY.sub("[redacted]", _CTRL.sub(" ", v)), limit)


def method_label(method: Any) -> str | None:
    """``{brand:"visa", last4:"4242", wallet:null}`` -> ``"Visa ••4242"`` (wallets: ``"Apple Pay · Visa ••4242"``)."""
    if not isinstance(method, dict):
        return None
    brand = method.get("brand")
    name = None
    if isinstance(brand, str):
        name = _BRANDS.get(brand.lower())
        if name is None and re.fullmatch(r"[A-Za-z][A-Za-z _-]{0,23}", brand):
            name = brand.replace("_", " ").title()
    last4 = method.get("last4")
    tail = f"••{last4}" if isinstance(last4, str) and re.fullmatch(r"\d{4}", last4) else None
    card = " ".join(x for x in (name, tail) if x) or None
    wallet = _WALLETS.get(method.get("wallet")) if isinstance(method.get("wallet"), str) else None
    if wallet:
        return f"{wallet} · {card}" if card else wallet
    return card


def _int(v: Any) -> int | None:
    return v if isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= MAX_MINOR else None


def _receipt(v: Any) -> str | None:
    if isinstance(v, str) and len(v) <= 1000 and re.fullmatch(r"https://[^\s\"'<>]+", v) and not _SPT_ANY.search(v):
        return v
    return None


def _route(p: dict[str, Any]) -> str | None:
    r = p.get("route")
    return r if r in ROUTE_KINDS else None


def _route_params(p: dict[str, Any], kind: str) -> dict[str, Any]:
    for r in p.get("routes") or []:
        if isinstance(r, dict) and r.get("kind") == kind and isinstance(r.get("params"), dict):
            return r["params"]
    return {}


def _account(p: dict[str, Any]) -> tuple[str, str | None]:
    params = _route_params(p, "merchant_account")
    merchant = p.get("merchant") if isinstance(p.get("merchant"), dict) else {}
    account = _clean(params.get("account"), 120) or _clean(merchant.get("name"), 120) or "merchant"
    return account, _clean(params.get("savedMethod"), 60)


def route_label(p: dict[str, Any]) -> str | None:
    """Human label of the approved route: "card network token", "Duffel balance", "Uber account"."""
    r = _route(p)
    if r == "network_token":
        return "card network token"
    if r == "merchant_api":
        return "Duffel balance"
    if r == "merchant_account":
        return f"{_account(p)[0]} account"
    return None


def routes_phrase(p: dict[str, Any]) -> str:
    """Which way(s) to pay the user is offered and with which card, for the proposal text: "Vixi saved card Visa ••4242",
    "Amazon Prime Video's own saved card on its site", "Duffel balance". Whitelisted fields only."""
    out: list[str] = []
    for r in p.get("routes") or []:
        if not isinstance(r, dict) or r.get("available") is False:
            continue
        kind = r.get("kind")
        if kind == "network_token":
            detail = _clean(r.get("detail"), 40)
            out.append(f"Vixi saved card{f' {detail}' if detail else ''}")
        elif kind == "merchant_api":
            out.append("Duffel balance")
        elif kind == "merchant_account":
            params = r.get("params") if isinstance(r.get("params"), dict) else {}
            merchant = p.get("merchant") if isinstance(p.get("merchant"), dict) else {}
            account = _clean(params.get("account"), 120) or _clean(merchant.get("name"), 120) or "the merchant"
            saved = _clean(params.get("savedMethod"), 60)
            out.append(f"{account}'s own saved card on its site" + (f" ({saved})" if saved else ""))
    return " or ".join(out)


def describe(p: dict[str, Any]) -> str:
    """Short human message for a payment's current state (built only from whitelisted fields)."""
    st = p.get("status")
    cur = p.get("currency") if isinstance(p.get("currency"), str) and _CURRENCY_RE.match(p["currency"]) else None
    amt = _int(p.get("amountMinor"))
    money = _money(amt, cur) if cur and amt is not None else "the amount"
    merchant = _clean((p.get("merchant") or {}).get("name") if isinstance(p.get("merchant"), dict) else None, 120)
    to = f" to {merchant}" if merchant else ""
    route = _route(p)
    label = method_label(p.get("method")) if route in (None, "network_token") else None
    if route == "merchant_api":
        via = " from the user's Duffel balance"
    elif route == "merchant_account":
        via = f" with the user's {_account(p)[0]} account"
    else:
        via = f" with {label}" if label else ""
    captured = _int(p.get("amountCapturedMinor")) or 0
    refunded = _int(p.get("amountRefundedMinor")) or 0
    ref = _clean_ref(p.get("reference"))
    if st == "proposed":
        how = routes_phrase(p)
        return (f"WAITING for the user to approve {money}{to} on their own device (Face ID, fingerprint or passkey)"
                + (f", to be paid with {how}" if how else "") + ". Stop here: place no order and click nothing that buys.")
    if st == "requires_action":
        return "Waiting for the user to confirm the payment with their bank (3-D Secure) in the Vixi app."
    if st == "processing":
        return "The payment is processing."
    if st == "authorized":
        if route == "merchant_account":
            account, saved = _account(p)
            with_saved = saved or "the card on file"
            return (f"Approved. It is paid with the user's {account} account with {with_saved} ({account}'s own saved card on its site). FIRST "
                    f"read the final page again (user_browser_snapshot) and check the item, rent or buy, and the total "
                    f"including tax: they must match what was approved (for at most {money}{to}). If anything differs, call "
                    "cancel_payment and tell the user; do not click. If it matches, click only the one final control that "
                    "places exactly that order, then record it with complete_payment: the merchant's order number as "
                    "reference (leave it out only if the merchant shows none) and the final amount. If the site asks to "
                    "sign in again, confirm a code or approve with the bank (3-D Secure), STOP: tell the user to finish that "
                    "step themselves in their browser, then check again. If you cannot place the order or it does not go "
                    "ahead, call cancel_payment now: never leave an approved payment open.")
        return f"Approved ({money}{to}{via}), waiting for the merchant to confirm the order."
    if st == "succeeded":
        paid = _money(captured, cur) if cur and captured else money
        out = f"Paid {paid}{to}{via}."
        if cur and amt is not None and 0 < captured < amt:
            out = f"Paid {paid}{to}{via} (approved up to {money})."
        if ref:
            out += f" Order reference: {ref}."
        verified = _VERIFIED.get(p.get("verifiedBy"))  # type: ignore[arg-type]
        if verified:
            out += f" ({verified[0].upper() + verified[1:]}.)"
        return out
    if st == "partially_refunded":
        return f"Refunded {_money(refunded, cur) if cur else 'part'} of the {_money(captured, cur) if cur else 'payment'} paid{to}."
    if st == "refunded":
        return f"Refunded in full ({_money(refunded, cur) if cur and refunded else money}){to}."
    if st == "declined":
        return "The user declined this payment. Nothing was paid. Do not retry unless the user asks."
    if st == "expired":
        return "The user did not approve in time and the request expired. Nothing was paid. Ask the user before requesting again."
    if st == "failed":
        return "The payment failed and nothing was paid. Tell the user why; they can choose another way to pay on a new request."
    if st == "canceled":
        return "The payment was canceled; nothing was paid."
    return "Unknown payment state."


_DEFAULT_REASONS = {"declined": "Declined by the user.", "expired": "The user did not approve in time.",
                    "failed": "The payment failed.", "canceled": "Canceled."}

# Control's reasons for not approving in Auto mode are written about "the user"; the reply speaks to them.
_TO_USER = ((re.compile(r"\bso (?:the user|they) approves? this payment\b"), "so you approve it"),
            (re.compile(r"\bThe user approves it\b"), "You approve it"),
            (re.compile(r"\bwithout the user\b"), "without you"))


def auto_reason_for_user(reason: Any) -> str | None:
    """Control's "not approved automatically" reason, addressed to the user."""
    r = _clean(reason, 300)
    if not r:
        return None
    for rx, sub in _TO_USER:
        r = rx.sub(sub, r)
    return r


def user_line(p: dict[str, Any], auto_reason: str | None = None) -> str | None:
    """One short sentence for the user (``tell_user``), built only from whitelisted fields: no ids, no tool names.
    None while the model still has work to do (authorized / processing / requires_action)."""
    st = p.get("status")
    cur = p.get("currency").upper() if isinstance(p.get("currency"), str) and _CURRENCY_RE.match(p["currency"]) else None
    amt = _int(p.get("amountMinor"))
    merchant = _clean(p["merchant"].get("name"), 120) if isinstance(p.get("merchant"), dict) else None
    merchant = merchant.rstrip(". ") if merchant else None
    captured = _int(p.get("amountCapturedMinor")) or 0
    if st == "succeeded":
        paid = captured or amt
        out = f"Paid {_money(paid, cur)}" if cur and paid else "Paid"
        out += f" at {merchant}." if merchant else "."
        ref = _clean_ref(p.get("reference"))
        if ref:
            out += f" Order {ref.rstrip('.')}."
        if p.get("approvedVia") == "auto":
            out += " Approved by Auto mode."
        receipt = _receipt(p.get("receiptUrl"))
        if receipt:
            out += f" Receipt: {receipt}"
        return out
    if st in ("partially_refunded", "refunded"):
        refunded = _int(p.get("amountRefundedMinor")) or 0
        total = captured or amt
        if cur and refunded and total:
            return f"Refunded {_money(refunded, cur)} of {_money(total, cur)}" + (f" from {merchant}." if merchant else ".")
        return "Refunded" + (f" by {merchant}." if merchant else ".")
    if st == "declined":
        return "You declined it, so nothing was paid and no order was placed."
    if st == "expired":
        return "The payment request expired, so nothing was paid and no order was placed."
    if st == "canceled":
        return "Canceled. Nothing was paid."
    if st == "failed":
        why = _clean(p.get("failureReason"), 200)
        return f"The payment didn't go through: {why.rstrip('.')}. Nothing was paid." if why \
            else "The payment didn't go through. Nothing was paid."
    if st == "proposed":
        how = routes_phrase(p)
        base = auto_reason or "It's waiting for your approval on your device (Face ID, fingerprint or passkey)."
        return base if auto_reason else (base[:-1] + (f", to pay with {how}." if how else "."))
    return None


def safe_result(p: dict[str, Any] | None, *, message: str | None = None, error: str | None = None,
                payment_id: str | None = None, keep: tuple[str, ...] = (), tell: str | None = None,
                auto_reason: str | None = None, terse: bool | None = None, reply: str | None = None) -> dict[str, Any]:
    """Whitelist what the model may see of a payment. Anything not listed here (``credential``, route params, processor
    ids, …) is dropped. ``keep``: order references quoted in ``message`` (never card-redacted); ``tell``: overrides the
    ``tell_user`` sentence; ``auto_reason``: why Auto mode did not approve it (already addressed to the user).

    A finished payment (``terse``; default: terminal status, no error, no message of the caller's own) is slim: status, merchant, amount,
    reference, receipt, reason, ``tell_user`` and ``reply`` (the one rule for the answer), and no payment id, route,
    verified_by, approved or message, so the model has nothing to write a status report from. Results the model still
    has to act on keep the id and the next-step ``message``; ``reply`` says whether to tell the user yet."""
    p = p if isinstance(p, dict) else {}
    st = p.get("status")
    out: dict[str, Any] = {"status": st if st in STATUSES else ("error" if error else "unknown")}
    pid = p.get("id") if isinstance(p.get("id"), str) and _UUID_RE.match(p["id"]) else payment_id
    if pid:
        out["payment_id"] = pid.lower()
    merchant = p.get("merchant")
    name = _clean(merchant.get("name"), 120) if isinstance(merchant, dict) else None
    if name:
        out["merchant"] = name
    cur = p.get("currency")
    amt = _int(p.get("amountMinor"))
    if isinstance(cur, str) and _CURRENCY_RE.match(cur) and amt is not None:
        out["amount"] = from_minor(amt, cur.upper())
        out["currency"] = cur.upper()
    rlabel = route_label(p)
    if rlabel:
        out["route"] = rlabel
    if _route(p) in (None, "network_token"):
        label = method_label(p.get("method"))
        if label:
            out["method"] = label
    ref = _clean_ref(p.get("reference"))
    if ref:
        out["reference"] = ref
    verified = _VERIFIED.get(p.get("verifiedBy")) if isinstance(p.get("verifiedBy"), str) else None
    if verified:
        out["verified_by"] = verified
    receipt = _receipt(p.get("receiptUrl"))
    if receipt:
        out["receipt_url"] = receipt
    if st in UNSUCCESSFUL:
        out["reason"] = _clean(p.get("failureReason"), 300) or _DEFAULT_REASONS[st]
    if p.get("approvedVia") == "auto":
        out["approved"] = "automatically by Auto mode"
    out["message"] = _clean(message, 900, keep=(*keep, *((ref,) if ref else ()))) if message \
        else (describe(p) if p else "No payment information.")
    line = tell or (user_line(p, auto_reason) if p else None)
    if line:
        out["tell_user"] = _clean(line, 400, keep=(*keep, *((ref,) if ref else ())))
    if error:
        out["error"] = _clean(error, 64) or "error"
    slim = (st in TERMINAL and not error and message is None) if terse is None else terse
    if slim and "tell_user" in out:
        out = {k: out[k] for k in _SLIM_KEYS if k in out}
        out["reply"] = _REPLY_RULE
    elif reply:
        out["reply"] = reply
    elif error:
        out["reply"] = _REPLY_ERROR
    elif "tell_user" in out:
        out["reply"] = _REPLY_RULE
    elif st == "authorized" and _route(p) == "merchant_account":
        out["reply"] = _REPLY_OPEN
    elif st in TRANSIENT:
        out["reply"] = _REPLY_HOLD
    return out


def _fail(message: str, *, error: str = "invalid", payment_id: str | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {"status": "error"}
    if payment_id:
        out["payment_id"] = payment_id
    out["message"] = _clean(message, 600) or "error"
    out["error"] = error
    return out


# --------------------------------------------------------------------------- agent socket
def _timing() -> tuple[float, float]:
    try:
        timeout = float(os.environ.get("HERMES_CLOUD_PAYMENT_TIMEOUT", DEFAULT_TIMEOUT))
    except ValueError:
        timeout = DEFAULT_TIMEOUT
    try:
        poll = float(os.environ.get("HERMES_CLOUD_PAYMENT_POLL", "2"))
    except ValueError:
        poll = 2.0
    return min(max(timeout, 0.0), DEFAULT_TIMEOUT), max(poll, 0.01)


def _code(payload: Any) -> str:
    if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
        return str(payload["error"].get("code") or "error")
    return "error"


def _err(payload: Any, status: int) -> str:
    return redact(client._err(payload, status))


def _call(method: str, path: str, body: Any = None) -> tuple[int, Any]:
    try:
        return client.call(method, path, body, timeout=30.0)
    except client.AgentUnavailable as exc:
        return 503, {"error": {"code": "agent_unavailable", "message": redact(str(exc))[:200]}}


def _get(pid: str) -> tuple[int, Any]:
    return _call("GET", f"/payments/{pid}")


def _wait(pid: str, waiting: frozenset[str], last: dict[str, Any] | None, timeout: float, poll: float
          ) -> tuple[dict[str, Any] | None, str | None]:
    """Poll until the status leaves ``waiting``. Returns (latest payment, None) or (latest, error/"timeout").
    Transient failures (agent/control down, 404 right after creation, 429) are retried until the deadline."""
    deadline = time.monotonic() + timeout
    while True:
        if last is not None and last.get("status") not in waiting:
            return last, None
        if time.monotonic() >= deadline:
            return last, "timeout"
        time.sleep(poll)
        st, payload = _get(pid)
        if st == 200 and isinstance(payload, dict):
            last = payload
        elif 400 <= st < 500 and st not in (404, 408, 429):
            return last, _err(payload, st)


def _valid_id(v: Any) -> str:
    if not isinstance(v, str) or not _UUID_RE.match(v.strip()):
        raise ValueError("payment_id must be the payment_id returned by request_payment")
    return v.strip().lower()


def _normalize_domain(v: Any) -> str | None:
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    if not isinstance(v, str):
        raise ValueError("merchant_domain must be a domain like uber.com")
    d = re.sub(r"^[a-z][a-z0-9+.-]*://", "", v.strip().lower())
    d = re.split(r"[/?#:]", d, maxsplit=1)[0]
    d = d[4:] if d.startswith("www.") else d
    if not _DOMAIN_RE.match(d):
        raise ValueError("merchant_domain must be a bare domain like uber.com")
    return d


def _items(raw: Any, currency: str) -> list[dict[str, Any]]:
    if raw is None:
        return []
    if not isinstance(raw, list) or len(raw) > 50:
        raise ValueError("items must be a list of at most 50 line items")
    out = []
    for it in raw:
        if not isinstance(it, dict) or not isinstance(it.get("name"), str) or not it["name"].strip():
            raise ValueError("each item needs a name")
        q = it.get("quantity", 1)
        if isinstance(q, float) and q.is_integer():
            q = int(q)
        if not isinstance(q, int) or isinstance(q, bool) or not 1 <= q <= 1000:
            raise ValueError("item quantity must be a whole number from 1 to 1000")
        u = it.get("unit_amount", it.get("unitAmount"))
        out.append({"name": it["name"].strip()[:200], "quantity": q,
                    "unitAmountMinor": None if u is None or u == "" else to_minor(u, currency)})
    return out


# --------------------------------------------------------------------------- route inputs
def _given(v: Any) -> bool:
    return v is not None and not (isinstance(v, str) and not v.strip()) and v != []


def _text(v: Any, name: str, lo: int, hi: int) -> str:
    if not isinstance(v, str) or not lo <= len(v.strip()) <= hi or not _PRINTABLE_RE.match(v.strip()):
        raise ValueError(f"{name} must be text of {lo}-{hi} characters")
    return v.strip()


def acp_checkout_url(v: Any, domain: str | None) -> str:
    """The seller's ACP checkout ``complete`` URL: https on ``merchant_domain`` (or a subdomain), port 443, no
    userinfo / fragment / odd characters. Returned rebuilt from its checked parts."""
    if domain is None:
        raise ValueError("merchant_domain is required with acp_checkout_url (the checkout must be on the seller's domain)")
    if not isinstance(v, str) or not 1 <= len(v.strip()) <= 2000 or re.search(r"[\s\\\"'<>`{}|^]", v.strip()) \
            or _CTRL.search(v):
        raise ValueError("acp_checkout_url must be the seller's https checkout URL")
    u = urllib.parse.urlsplit(v.strip())
    try:
        port = u.port
    except ValueError:
        port = -1
    host = (u.hostname or "").lower()
    if u.scheme.lower() != "https" or "@" in u.netloc or u.username or u.password or u.fragment \
            or port not in (None, 443) or not _DOMAIN_RE.match(host):
        raise ValueError("acp_checkout_url must be a plain https URL (no login, port or fragment)")
    if host != domain and not host.endswith("." + domain):
        raise ValueError(f"acp_checkout_url must be on merchant_domain {domain} (got {host})")
    return urllib.parse.urlunsplit(("https", host, u.path or "/", u.query, ""))


_TITLES = frozenset({"mr", "ms", "mrs", "miss", "dr"})
_EMAIL_RE = re.compile(r"^[^@\s\"'<>]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?\.[A-Za-z]{2,63}$")
_PHONE_RE = re.compile(r"^\+[1-9]\d{6,14}$")
_DATE_RE = re.compile(r"^(19|20)\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$")
_PAX_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,100}$")


def duffel_passengers(raw: Any) -> list[dict[str, str]]:
    """Validate the passengers for a Duffel order; only the known keys are kept."""
    if not isinstance(raw, list) or not 1 <= len(raw) <= 9:
        raise ValueError("duffel_passengers must list 1-9 passengers (one per passenger id of the offer)")
    out: list[dict[str, str]] = []
    for p in raw:
        if not isinstance(p, dict):
            raise ValueError("each passenger must be an object")
        pid = p.get("id")
        if not isinstance(pid, str) or not _PAX_ID_RE.match(pid.strip()):
            raise ValueError("each passenger needs the passenger id from the offer (pas_…)")
        title = p.get("title")
        if not isinstance(title, str) or title.strip().lower() not in _TITLES:
            raise ValueError("passenger title must be one of mr, ms, mrs, miss, dr")
        gender = p.get("gender")
        if not isinstance(gender, str) or gender.strip().lower() not in ("m", "f"):
            raise ValueError("passenger gender must be m or f (as on the passport)")
        born = p.get("born_on")
        if not isinstance(born, str) or not _DATE_RE.match(born.strip()):
            raise ValueError("passenger born_on must be a date YYYY-MM-DD")
        email = p.get("email")
        if not isinstance(email, str) or len(email.strip()) > 254 or not _EMAIL_RE.match(email.strip()):
            raise ValueError("passenger email must be an email address")
        phone = p.get("phone_number")
        if not isinstance(phone, str) or not _PHONE_RE.match(phone.strip().replace(" ", "")):
            raise ValueError("passenger phone_number must be in international format, e.g. +14165550123")
        out.append({"id": pid.strip(), "given_name": _text(p.get("given_name"), "passenger given_name", 1, 100),
                    "family_name": _text(p.get("family_name"), "passenger family_name", 1, 100),
                    "born_on": born.strip(), "title": title.strip().lower(), "gender": gender.strip().lower(),
                    "email": email.strip(), "phone_number": phone.strip().replace(" ", "")})
    if len({p["id"] for p in out}) != len(out):
        raise ValueError("each passenger id may appear only once")
    return out


def approved_passenger(p: dict[str, str]) -> dict[str, str]:
    """The part of a Duffel passenger the user approves (``routes.merchantApi.passengers`` in control)."""
    return {"givenName": p["given_name"], "familyName": p["family_name"], "bornOn": p["born_on"]}


def _pax_key(ps: list[dict[str, Any]]) -> list[str]:
    def norm(v: Any) -> str:
        return " ".join(unicodedata.normalize("NFKC", v).split()).lower() if isinstance(v, str) else ""
    return sorted(f"{norm(p.get('givenName'))}|{norm(p.get('familyName'))}|{str(p.get('bornOn') or '').strip()}" for p in ps
                  if isinstance(p, dict))


def build_routes(params: dict[str, Any], domain: str | None) -> tuple[dict[str, Any], dict[str, Any]]:
    """-> (``ProposePayment.routes``, local context the plugin needs later: ACP URL / Duffel passengers)."""
    routes: dict[str, Any] = {}
    local: dict[str, Any] = {}
    nbp, acp = params.get("network_business_profile"), params.get("acp_checkout_url")
    if _given(nbp) or _given(acp):
        if not (_given(nbp) and _given(acp)):
            raise ValueError("network_business_profile and acp_checkout_url go together (card network token route)")
        if not isinstance(nbp, str) or not _NBP_RE.match(nbp.strip()):
            raise ValueError("network_business_profile must be the seller's Stripe profile id (profile_…)")
        local["acp_url"] = acp_checkout_url(acp, domain)
        routes["networkToken"] = {"networkBusinessProfile": nbp.strip()}
    offer, pax = params.get("duffel_offer_id"), params.get("duffel_passengers")
    if _given(offer) or _given(pax):
        if not (_given(offer) and _given(pax)):
            raise ValueError("duffel_offer_id and duffel_passengers go together (Duffel balance route)")
        if not isinstance(offer, str) or not _OFFER_RE.match(offer.strip()):
            raise ValueError("duffel_offer_id must be a Duffel offer id (off_…)")
        local["offer"] = offer.strip()
        local["passengers"] = duffel_passengers(pax)
        # Who flies is part of what the user approves (signed hash, shown on the payment card); control checks the
        # Duffel order's passengers and flights against it before the payment counts as paid.
        routes["merchantApi"] = {"provider": "duffel", "reference": offer.strip(),
                                 "passengers": [approved_passenger(p) for p in local["passengers"]]}
    account, saved = params.get("merchant_account"), params.get("saved_method")
    if _given(account) or _given(saved):
        if not _given(account):
            raise ValueError("saved_method needs merchant_account (the user's account at the merchant)")
        routes["merchantAccount"] = {"account": _text(account, "merchant_account", 1, 120),
                                     "savedMethod": _text(saved, "saved_method", 1, 60) if _given(saved) else None}
    if "merchantAccount" in routes and ("networkToken" in routes or "merchantApi" in routes):
        # Vixi's own saved route wins: the browser checkout in the user's own browser is only for a merchant with no such route.
        routes.pop("merchantAccount")
        local["browser_route_dropped"] = True
    if not routes:
        raise ValueError(
            "Give at least one payment route: network_business_profile + acp_checkout_url (the seller accepts card "
            "network tokens / ACP checkout), duffel_offer_id + duffel_passengers (a Duffel flight offer), or "
            "merchant_account (+ saved_method) for the user's own account at the merchant with a card on file.")
    return routes, local


def tool_call_id_from_context(kwargs: dict[str, Any]) -> str | None:
    """The current tool call id, if upstream exposes it (handler kwargs or ``tools.approval_context``). Fail-soft."""
    for key in ("tool_call_id", "call_id"):
        v = kwargs.get(key)
        if isinstance(v, str) and v:
            return v[:200]
    try:
        from tools import approval_context as ctx  # gateway-only module  # noqa: PLC0415
    except Exception:  # noqa: BLE001
        return None
    for name in ("get_current_tool_call_id", "get_tool_call_id", "current_tool_call_id",
                 "get_observability_context", "get_current_observability_context", "get_current_context"):
        fn = getattr(ctx, name, None)
        if not callable(fn):
            continue
        try:
            v = fn()
        except Exception:  # noqa: BLE001
            continue
        if isinstance(v, dict):
            v = v.get("tool_call_id") or v.get("toolCallId")
        elif v is not None and not isinstance(v, str):
            v = getattr(v, "tool_call_id", None)
        if isinstance(v, str) and v:
            return v[:200]
    return None


# --------------------------------------------------------------------------- per-payment context (in-process)
# What request_payment needs after approval but control does not store: the seller's ACP URL, the Duffel passengers.
# state: pending (route not used yet) / running (being used now) / sent (merchant accepted, report to control
# pending) / unknown (merchant outcome unknown: never retried automatically).
_CTX_MAX = 256
_CTX_TTL_S = 3600.0
_CTX: OrderedDict[str, dict[str, Any]] = OrderedDict()
_CTX_LOCK = threading.Lock()


_REFUSALS: OrderedDict[str, int] = OrderedDict()  # payment id -> complete_payment calls refused for a bad order reference
MAX_REFUSALS = 2


def _prune_ctx_unlocked(now: float | None = None) -> None:
    """Keep _CTX and _REFUSALS bounded (LRU + 1h TTL on idle/terminal entries). Caller holds _CTX_LOCK."""
    now = time.monotonic() if now is None else now
    stale = [k for k, v in _CTX.items() if now - float(v.get("_ts", now)) > _CTX_TTL_S]
    for k in stale:
        _CTX.pop(k, None)
        _REFUSALS.pop(k, None)
    while len(_CTX) > _CTX_MAX:
        old_k, _ = _CTX.popitem(last=False)
        _REFUSALS.pop(old_k, None)
    while len(_REFUSALS) > _CTX_MAX:
        _REFUSALS.popitem(last=False)


def _store_ctx(pid: str, entry: dict[str, Any]) -> None:
    with _CTX_LOCK:
        entry = {**entry, "_ts": time.monotonic()}
        _CTX[pid] = entry
        _CTX.move_to_end(pid)
        _prune_ctx_unlocked()


def _forget(pid: str) -> None:
    with _CTX_LOCK:
        _CTX.pop(pid, None)
        _REFUSALS.pop(pid, None)


# --------------------------------------------------------------------------- open payments of a chat (in-process)
# session id -> payment id -> what the browser purchase guard and the turn-end cleanup need. Never holds ids of other chats.
_OPEN: OrderedDict[str, dict[str, dict[str, Any]]] = OrderedDict()
_TURN: OrderedDict[str, str] = OrderedDict()   # session id -> the turn the last pre_llm_call saw
APPROVED_MAX_AGE = 20 * 60.0   # an approval the guard still honours (control closes an abandoned one after 30 min)


def _track(session_id: str | None, pid: str, payment: dict[str, Any] | None, params: dict[str, Any] | None = None) -> None:
    """Remember a payment of this chat (request_payment / payment_status). ``variant`` words come from the purpose and
    the items, so the guard can tell a rental from a purchase."""
    if not session_id:
        return
    p = payment if isinstance(payment, dict) else {}
    merchant = p.get("merchant") if isinstance(p.get("merchant"), dict) else {}
    items = p.get("items") if isinstance(p.get("items"), list) else []
    words = " ".join([str(p.get("purpose") or "")] + [str(i.get("name") or "") for i in items if isinstance(i, dict)])
    with _CTX_LOCK:
        chat = _OPEN.setdefault(str(session_id), {})
        entry = chat.setdefault(pid, {"turn": _TURN.get(str(session_id)), "approved_at": None})
        entry["merchant"] = _clean(merchant.get("name"), 120) or entry.get("merchant")
        entry["domain"] = _clean(merchant.get("domain"), 253) or entry.get("domain")
        entry["words"] = words[:600] or entry.get("words", "")
        for key in list(chat)[:-20]:   # bounded
            chat.pop(key, None)
        _OPEN.move_to_end(str(session_id))
        while len(_OPEN) > _CTX_MAX:
            _OPEN.popitem(last=False)
    _persist_open(add=(pid, str(session_id)))


def _forget_open(pid: str) -> None:
    with _CTX_LOCK:
        for chat in _OPEN.values():
            chat.pop(pid, None)
    _persist_open(drop=pid)


# The open ids also live on disk (ids only, no amounts or card data): a hard stop (SIGKILL, power loss, a sign-out that
# outran the gateway's drain) loses the in-process list, and an approved payment must never outlive its turn.
OPEN_FILE = "vixi-open-payments.json"


def _open_path() -> str:
    return os.path.join(os.environ.get("HERMES_HOME") or "/opt/data", OPEN_FILE)


def _read_open() -> dict[str, str]:
    try:
        with open(_open_path(), encoding="utf-8") as f:
            data = json.load(f)
        return {str(k): str(v) for k, v in data.items()} if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _write_open(data: dict[str, str]) -> None:
    path = _open_path()
    try:
        if not data:
            os.unlink(path)
            return
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f)
        os.replace(tmp, path)
    except FileNotFoundError:
        pass
    except OSError:
        pass   # best effort: the 30 min expiry in control still closes an abandoned approval


def _persist_open(*, add: tuple[str, str] | None = None, drop: str | None = None) -> None:
    with _CTX_LOCK:
        data = _read_open()
        if add:
            data[add[0]] = add[1]
            for key in list(data)[:-40]:
                data.pop(key, None)
        if drop:
            if drop not in data:
                return
            data.pop(drop, None)
        _write_open(data)


def cancel_stale_open() -> list[str]:
    """Gateway start: cancel every approved merchant-account payment the previous process left open (it was cut off
    before its turn ended), and forget the rest. One still waiting for the person's approval stays theirs to decide.
    Ids whose status control could not tell now stay for the next try. Returns the canceled ids. Never raises."""
    out: list[str] = []
    try:
        left: dict[str, str] = {}
        for pid, sid in _read_open().items():
            st, pay = _get(pid)
            if st != 200 or not isinstance(pay, dict):
                if st != 404:
                    left[pid] = sid
                continue
            if pay.get("status") == "authorized" and _route(pay) == "merchant_account" and _cancel_quiet(pid) is not None:
                out.append(pid)
            elif pay.get("status") == "authorized" and _route(pay) == "merchant_account":
                left[pid] = sid
        with _CTX_LOCK:
            _write_open(left)
    except Exception:  # noqa: BLE001
        pass
    return out


def _sweep_at_start() -> None:
    """Run ``cancel_stale_open`` in the background (the sidecar and control may still be coming up): a few tries."""
    def run() -> None:
        for delay in (0, 5, 20, 60, 120):
            if delay:
                time.sleep(delay)
            cancel_stale_open()
            if not _read_open():
                return
    if _read_open():
        threading.Thread(target=run, name="vixi-payments-sweep", daemon=True).start()


def _mark_approved(session_id: str | None, pid: str) -> None:
    if not session_id:
        return
    with _CTX_LOCK:
        e = _OPEN.get(str(session_id), {}).get(pid)
        if e is not None and e.get("approved_at") is None:
            e["approved_at"] = time.monotonic()
            e["turn"] = _TURN.get(str(session_id))


def approval_for_purchase(session_id: str | None, *, host: str, total_minor: int | None, currency: str | None,
                          variant: str | None, read_at: float | None) -> dict[str, Any]:
    """Decide whether the chat has an approved payment that covers a final purchase click on ``host``.

    Returns ``{"ok": True, "payment_id": ...}`` or ``{"ok": False, "code": ..., "message": ..., "cancel": pid | None}``.
    Codes: ``payment_approval_required`` (nothing approved for this page), ``payment_reverify_required`` (the final page
    was not re-read after the approval), ``payment_amount_changed`` / ``payment_item_changed`` (the page differs from
    what was approved: the open payment is canceled by the caller)."""
    how = ("Call request_payment with the exact merchant, item, variant (rent or buy) and the final total, then wait for the user "
           "to approve it on their device. Do not click anything that buys, rents or subscribes before that.")
    chat = dict(_OPEN.get(str(session_id or ""), {}))
    if not chat:
        return {"ok": False, "code": "payment_approval_required", "cancel": None,
                "message": f"No payment is approved for this purchase. {how}"}
    seen_waiting = False
    mismatch: dict[str, Any] | None = None
    for pid, e in reversed(list(chat.items())):
        st, pay = _get(pid)
        if st != 200 or not isinstance(pay, dict):
            continue
        status = pay.get("status")
        if status in AWAITING:
            seen_waiting = True
            continue
        if status != "authorized" or _route(pay) != "merchant_account":
            continue
        _mark_approved(session_id, pid)
        e = _OPEN.get(str(session_id), {}).get(pid) or e
        if not _domain_matches(host, pay):
            mismatch = {"ok": False, "code": "payment_approval_required", "cancel": None, "message": (
                "The approved payment is for another merchant than this page. " + how)}
            continue
        approved = _int(pay.get("amountMinor")) or 0
        cur = str(pay.get("currency") or "").upper()
        if total_minor is not None and (currency is None or currency == cur) and total_minor > approved:
            return {"ok": False, "code": "payment_amount_changed", "cancel": pid, "message": (
                f"This page asks {_money(total_minor, cur)} but the user approved at most {_money(approved, cur)}. The approved "
                "payment was canceled and nothing was bought. Tell the user the price differs; request_payment again with "
                "the exact item, variant and total only if they want it.")}
        words = str(e.get("words") or "").lower()
        if variant and words and variant in ("rent", "buy") and not _variant_ok(variant, words):
            return {"ok": False, "code": "payment_item_changed", "cancel": pid, "message": (
                f"The control you are about to use would {variant}, which is not what the user approved. The approved payment was "
                "canceled and nothing was bought. Tell the user, and request_payment again with the right variant if they want it.")}
        if read_at is None or (e.get("approved_at") is not None and read_at < e["approved_at"]):
            return {"ok": False, "code": "payment_reverify_required", "cancel": None, "message": (
                "Before the final click, read the final page again (user_browser_snapshot) and check the item, rent or buy, and "
                f"the total including tax against what the user approved ({_money(approved, cur)}). If anything differs, stop: "
                "cancel_payment and tell the user. If it matches, read the page now and click the final control once.")}
        if time.monotonic() - float(e.get("approved_at") or time.monotonic()) > APPROVED_MAX_AGE:
            continue
        return {"ok": True, "payment_id": pid}
    if mismatch:
        return mismatch
    if seen_waiting:
        return {"ok": False, "code": "payment_approval_required", "cancel": None, "message": (
            "The payment is still waiting for the user's approval on their device. Stop here: end your turn with one short "
            "sentence asking them to approve it, or wait with payment_status. Do not click anything that buys.")}
    return {"ok": False, "code": "payment_approval_required", "cancel": None,
            "message": f"No approved payment covers this purchase. {how}"}


def _alnum(v: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(v or "").lower())


def _domain_matches(host: str, pay: dict[str, Any]) -> bool:
    """The page's host belongs to the approved merchant: its domain (or a sub-domain), else the merchant name against the
    host's main label, in either direction ("Amazon Prime Video" <-> primevideo.com / amazon.ca)."""
    host = (host or "").lower().strip(".")
    if not host:
        return False
    merchant = pay.get("merchant") if isinstance(pay.get("merchant"), dict) else {}
    dom = str(merchant.get("domain") or "").lower().strip(".")
    if dom.startswith("www."):
        dom = dom[4:]
    if dom and (host == dom or host.endswith("." + dom)):
        return True
    labels = host.split(".")
    sld = labels[-3] if len(labels) >= 3 and len(labels[-1]) == 2 and labels[-2] in ("co", "com", "org", "net", "ac") else \
        (labels[-2] if len(labels) >= 2 else labels[0])
    sld = _alnum(sld)
    if dom:
        # A domain was given: the same brand on another TLD / checkout host counts (amazon.ca for amazon.com), nothing looser.
        dsld = _alnum(dom.split(".")[-2]) if dom.count(".") >= 1 else ""
        return len(sld) >= 4 and sld == dsld
    name = _alnum(merchant.get("name"))
    return len(sld) >= 4 and (sld in name or (len(name) >= 4 and name in sld))
    return False


def _variant_ok(variant: str, words: str) -> bool:
    """A rental payment may not buy and a purchase may not rent. Words without either verb accept both."""
    rent = bool(re.search(r"\b(rent|rental|rented|renting)\b", words))
    buy = bool(re.search(r"\b(buy|bought|purchase|purchasing|own)\b", words))
    if variant == "rent":
        return rent or not buy
    return buy or not rent


def cancel_open(session_id: str | None, *, why: str = "turn ended", only_before_turn: str | None = None) -> list[str]:
    """Cancel this chat's approved merchant-account payments that were not completed (never leave one open), and forget the
    chat's finished ones. A payment still waiting for the user's approval is kept: the user can approve it later and the
    next turn picks it up through payment_status. Returns the canceled ids. Never raises."""
    out: list[str] = []
    try:
        for pid, e in list((_OPEN.get(str(session_id or ""), {})).items()):
            if only_before_turn is not None and (e.get("turn") == only_before_turn or e.get("approved_at") is None):
                continue   # a later turn only closes what an earlier turn saw approved (approved in between: the new turn decides)
            st, pay = _get(pid)
            if st != 200 or not isinstance(pay, dict):
                continue
            status = pay.get("status")
            if status in TERMINAL:
                _forget_open(pid)
            elif status == "authorized" and _route(pay) == "merchant_account":
                canceled = _cancel_quiet(pid)
                _forget_open(pid)
                if canceled is not None:
                    out.append(pid)
    except Exception:  # noqa: BLE001
        pass
    return out


def post_llm_call(session_id: Any = None, **_: Any) -> None:
    """The turn ended (finished, failed or stopped): an approved payment the order was not recorded for is canceled."""
    if session_id:
        cancel_open(str(session_id), why="turn ended")


def _on_turn_event(ev: Any) -> None:
    """The user stopped or steered a turn (Send now) or it ended: an approved payment that was not completed is canceled at once,
    not at the next turn (interrupts.subscribe: the gateway's stop request and turn end)."""
    try:
        if getattr(ev, "session_id", None) and (getattr(ev, "stopped", False) or getattr(ev, "kind", "") == "turn_ended"):
            cancel_open(str(ev.session_id), why="stopped by the user" if getattr(ev, "stopped", False) else "turn ended")
    except Exception:  # noqa: BLE001 - never breaks the gateway's stop path
        pass


try:  # imported lazily so a stripped build without interrupts.py still loads the payments tools
    from . import interrupts as _interrupts
    _interrupts.subscribe(_on_turn_event)
except Exception:  # noqa: BLE001
    pass


def pre_llm_call(session_id: Any = None, turn_id: Any = None, **_: Any) -> None:
    """A new turn: an approved payment left over from an earlier turn (the turn-end hook did not run: an error, a stop, a
    steer) is canceled before the agent can act on it."""
    if not session_id or not turn_id:
        return None
    sid, tid = str(session_id), str(turn_id)
    with _CTX_LOCK:
        prev = _TURN.get(sid)
        _TURN[sid] = tid
        _TURN.move_to_end(sid)
        while len(_TURN) > _CTX_MAX:
            _TURN.popitem(last=False)
    if prev is not None and prev != tid and _OPEN.get(sid):
        cancel_open(sid, why="new turn", only_before_turn=tid)
    return None


# --------------------------------------------------------------------------- tools
def request_payment(params: dict[str, Any], *, session_id: str | None = None, tool_call_id: str | None = None,
                    timeout: float | None = None, poll: float | None = None) -> dict[str, Any]:
    t_default, p_default = _timing()
    timeout = t_default if timeout is None else timeout
    poll = p_default if poll is None else poll
    try:
        merchant = params.get("merchant")
        if not isinstance(merchant, str) or not merchant.strip() or len(merchant.strip()) > 120:
            raise ValueError("merchant (1-120 chars) is required")
        purpose = params.get("purpose")
        if not isinstance(purpose, str) or not purpose.strip() or len(purpose.strip()) > 300:
            raise ValueError("purpose (1-300 chars) is required")
        currency = normalize_currency(params.get("currency"))
        amount = to_minor(params.get("amount"), currency)
        if not 0 < amount <= MAX_MINOR:
            raise ValueError("amount must be greater than 0")
        domain = _normalize_domain(params.get("merchant_domain"))
        routes, local = build_routes(params, domain)
        body = {"merchant": {"name": merchant.strip(), "domain": domain},
                "purpose": purpose.strip(), "amountMinor": amount, "currency": currency,
                "items": _items(params.get("items"), currency),
                "sessionId": str(session_id)[:200] if session_id else None,
                "toolCallId": tool_call_id[:200] if tool_call_id else None,
                "routes": routes}
    except ValueError as exc:
        return _fail(str(exc))

    st, payload = _call("POST", "/payments", body)
    if st not in (200, 201) or not isinstance(payload, dict) or not isinstance(payload.get("id"), str) \
            or not _UUID_RE.match(payload["id"]):
        return _fail(f"The payment request could not be created: {_err(payload, st)}", error=_code(payload))
    pid = payload["id"].lower()
    # An older control answers `auto` (never approved); only its reason text is used, so the user hears why nothing happened
    # on its own. Nothing is ever approved here (owner rule 2026-11-22).
    auto = payload.get("auto") if isinstance(payload.get("auto"), dict) else {}
    auto_reason = auto_reason_for_user(auto.get("reason")) if auto.get("approved") is False else None
    _store_ctx(pid, {**local, "state": "pending", "auto_reason": auto_reason})
    _track(session_id, pid, payload)

    last, err = _wait(pid, AWAITING, payload, timeout, poll)
    if err == "timeout":
        return safe_result(last, payment_id=pid, auto_reason=auto_reason, message=(
            (describe(last) if last else "WAITING for the user's approval on their own device.") +
            " Nothing is approved by Vixi. STOP now: do not click, order, rent or buy anything. Do NOT create another "
            "request. End your turn with one short sentence asking them to approve it, or check later with "
            "payment_status(payment_id) (that also completes the purchase once approved)."),
            reply=_REPLY_WAIT)
    if err:
        return safe_result(last, payment_id=pid, error="status_unavailable",
                           message=f"Could not read the payment status ({err}). Check with payment_status(payment_id).")
    if last and last.get("status") == "authorized":
        _mark_approved(session_id, pid)
    return _proceed(pid, last, poll)


def _proceed(pid: str, payment: dict[str, Any], poll: float) -> dict[str, Any]:
    """Act on a payment's current state: for an approved network_token / merchant_api payment, pay through exactly
    that route (once); everything else is just reported."""
    st = payment.get("status")
    with _CTX_LOCK:
        auto_reason = (_CTX.get(pid) or {}).get("auto_reason")
    if st in TERMINAL:
        _forget(pid)
    route = _route(payment)
    if st != "authorized" or route not in ("network_token", "merchant_api"):
        return safe_result(payment, payment_id=pid, auto_reason=auto_reason)
    with _CTX_LOCK:
        ctx = _CTX.get(pid)
        state = ctx.get("state") if ctx else None
        if ctx and state in ("pending", "sent") and (route != "network_token" or ctx.get("acp_url")) \
                and (route != "merchant_api" or ctx.get("offer")):
            ctx["state"] = "running"
    if ctx is None or (route == "network_token" and not ctx.get("acp_url")) \
            or (route == "merchant_api" and not ctx.get("offer")):
        return safe_result(payment, payment_id=pid, error="context_lost", message=(
            "The user approved this payment, but Vixi no longer has the checkout details it needs (for example "
            "after a restart), so nothing was bought or paid. Call cancel_payment(payment_id), then request_payment "
            "again."))
    if state == "running":
        return safe_result(payment, payment_id=pid, message=(
            "Vixi is completing this purchase right now. Do not order again; check payment_status(payment_id) "
            "in a minute."))
    if state == "unknown":
        return safe_result(payment, payment_id=pid, error="merchant_unreachable", message=ctx.get("note") or (
            "It is unknown whether the merchant accepted the order. Do not order again; tell the user."))
    next_state: str | None = None
    report: dict[str, Any] | None = None
    note: str | None = None
    try:
        if state == "sent":
            res, next_state = _report_complete(pid, payment, ctx["report"], poll)
            report = ctx["report"]
        elif route == "network_token":
            res, next_state, report = _pay_network_token(pid, payment, ctx["acp_url"], poll)
        else:
            res, next_state, report = _pay_duffel(pid, payment, ctx, poll)
        if next_state == "unknown":
            note = res.get("message")
        return res
    finally:
        with _CTX_LOCK:
            if next_state is None:
                _CTX.pop(pid, None)
            elif pid in _CTX:
                _CTX[pid]["state"] = next_state
                _CTX[pid]["_ts"] = time.monotonic()
                if report:
                    _CTX[pid]["report"] = report
                if note:
                    _CTX[pid]["note"] = note
                _CTX.move_to_end(pid)


def _cancel_quiet(pid: str) -> dict[str, Any] | None:
    st, res = _call("POST", f"/payments/{pid}/cancel", {})
    _forget(pid)
    return res if st == 200 and isinstance(res, dict) else None


def _report_complete(pid: str, payment: dict[str, Any], report: dict[str, Any], poll: float
                     ) -> tuple[dict[str, Any], str | None]:
    """Tell control the merchant accepted the order; wait (briefly) for its verification."""
    ref = report["reference"]
    st, res = _call("POST", f"/payments/{pid}/complete", report)
    if st == 403 and _code(res) == "over_mandate":
        return safe_result(payment, payment_id=pid, error="over_mandate", keep=(ref,), message=(
            f"The merchant accepted order {ref}, but its total is above what the user approved, so Vixi AI "
            "refused to record it. Tell the user right away so they can check the order with the merchant.")), None
    if st != 200 or not isinstance(res, dict):
        retry = st >= 500 or st in (408, 429) or _code(res) in ("agent_unavailable", "verification_unavailable")
        return safe_result(payment, payment_id=pid, error="report_failed", keep=(ref,), message=(
            f"The merchant accepted the order (reference {ref}), but confirming it with Vixi AI failed "
            f"({_err(res, st)}). Do NOT order again. "
            + ("Call payment_status(payment_id) in a minute to retry." if retry else "Tell the user."))), \
            ("sent" if retry else None)
    last, _ = _wait(pid, frozenset({"authorized", "processing"}), res, CAPTURE_WAIT, poll)
    last = last or res
    if last.get("status") in ("authorized", "processing"):
        who = "Stripe" if _route(last) == "network_token" else "the merchant"
        return safe_result(last, payment_id=pid, keep=(ref,), message=(
            f"The merchant accepted the order (reference {ref}); confirmation from {who} is still pending. Do NOT "
            "order again; check payment_status(payment_id) in a minute.")), "sent"
    return safe_result(last, payment_id=pid), None


# ---- network token (Stripe Shared Payment Token -> seller's ACP checkout)
def _acp_complete(url: str, token: str, pid: str) -> tuple[str, Any]:
    """POST the token to the seller's checkout. -> ("ok", payload) / ("rejected", reason) / ("unreachable", None).
    The token is removed from everything read back before parsing."""
    data = json.dumps({"payment_data": {"token": token, "provider": "stripe"}}).encode()
    headers = {"Content-Type": "application/json", "Accept": "application/json", "Idempotency-Key": pid,
               "API-Version": ACP_API_VERSION, "User-Agent": "HermesCloud/0.1"}
    status, raw = 0, b""
    for attempt in range(ACP_ATTEMPTS):
        if attempt:
            time.sleep(ACP_RETRY_DELAY * attempt)
        req = urllib.request.Request(url, data=data, method="POST", headers=headers)
        try:
            with _opener()(req, timeout=30) as resp:
                status, raw = resp.status, resp.read(MAX_RESPONSE + 1)
        except urllib.error.HTTPError as exc:
            status = exc.code
            try:
                raw = exc.read(MAX_RESPONSE + 1)
            except Exception:  # noqa: BLE001
                raw = b""
        except (urllib.error.URLError, OSError, http.client.HTTPException, ValueError):
            status, raw = 0, b""
            continue
        if status >= 500 or status == 429:
            continue
        break
    if status == 0:
        return "unreachable", None
    text = raw[:MAX_RESPONSE].decode(errors="replace").replace(token, "[redacted]")
    try:
        payload: Any = json.loads(text) if text else None
    except ValueError:
        payload = None
    if not 200 <= status < 300:
        reason = None
        if isinstance(payload, dict):
            err = payload.get("error") if isinstance(payload.get("error"), dict) else payload
            reason = _clean(err.get("message"), 200) or _clean(err.get("code"), 64)
        return "rejected", f"HTTP {status}" + (f": {reason}" if reason else "")
    if not isinstance(payload, dict) or payload.get("status") != "completed":
        got = _clean(payload.get("status"), 40) if isinstance(payload, dict) else None
        return "rejected", f"checkout status {got or 'unknown'}, not completed"
    return "ok", payload


def _pay_network_token(pid: str, payment: dict[str, Any], url: str, poll: float
                       ) -> tuple[dict[str, Any], str | None, dict[str, Any] | None]:
    st, fresh = _get(pid)
    if st == 200 and isinstance(fresh, dict):
        payment = fresh
    if payment.get("status") != "authorized":
        return safe_result(payment, payment_id=pid), ("pending" if payment.get("status") in AWAITING else None), None
    cred = payment.get("credential")
    token = cred.get("id") if isinstance(cred, dict) and cred.get("type") == "shared_payment_token" else None
    if not isinstance(token, str) or not _SPT_RE.match(token):
        return safe_result(payment, payment_id=pid, error="token_unavailable", message=(
            "The payment is approved but its card network token is not available yet. Check again with "
            "payment_status(payment_id) in a minute.")), "pending", None
    try:
        outcome, data = _acp_complete(url, token, pid)
    except Exception:  # noqa: BLE001 - never let an exception (which could carry the token) escape
        outcome, data = "unreachable", None
    finally:
        token = None  # noqa: F841 - drop the only reference
    if outcome == "unreachable":
        return safe_result(payment, payment_id=pid, error="merchant_unreachable", message=(
            "Could not reach the seller's checkout. The payment is still approved and nothing was bought; call "
            "payment_status(payment_id) to try again, or cancel_payment(payment_id) if the purchase should not "
            "go ahead.")), "pending", None
    if outcome == "rejected":
        canceled = _cancel_quiet(pid)
        return safe_result(canceled or payment, payment_id=pid, error="merchant_rejected",
                           tell="The seller didn't accept the order, so nothing was paid.", message=(
            f"The seller did not accept the order ({data}). The payment was canceled and the card token revoked, "
            "so nothing was paid. Tell the user; if they still want it, check the price and availability and call "
            "request_payment again.")), None, None
    order = data.get("order") if isinstance(data.get("order"), dict) else {}
    ref = None
    for cand in (order.get("id"), data.get("id")):
        c = _clean_ref(cand) if isinstance(cand, str) else None
        if c and _PRINTABLE_RE.match(c) and not holds_card_number(c):
            ref = c
            break
    approved = _int(payment.get("amountMinor")) or 0
    amount = approved
    for t in data.get("totals") or []:
        if isinstance(t, dict) and t.get("type") == "total" and _int(t.get("amount")):
            amount = t["amount"]
            break
    report: dict[str, Any] = {"reference": ref or f"acp-{pid}", "amountMinor": amount}
    receipt = _receipt(order.get("permalink_url"))
    if receipt:
        report["receiptUrl"] = receipt
    res, next_state = _report_complete(pid, payment, report, poll)
    return res, next_state, report


# ---- merchant API (Duffel order paid from the user's Duffel balance)
def _duffel_reason(body: Any) -> str | None:
    if isinstance(body, dict) and isinstance(body.get("errors"), list) and body["errors"]:
        e = body["errors"][0] if isinstance(body["errors"][0], dict) else {}
        return _clean(e.get("message"), 200) or _clean(e.get("title"), 120) or _clean(e.get("code"), 64)
    return None


def _pay_duffel(pid: str, payment: dict[str, Any], ctx: dict[str, Any], poll: float
                ) -> tuple[dict[str, Any], str | None, dict[str, Any] | None]:
    approved_params = _route_params(payment, "merchant_api")
    approved_offer = approved_params.get("reference")
    approved_pax = approved_params.get("passengers")
    if (approved_offer != ctx.get("offer") or not isinstance(approved_pax, list)
            or _pax_key(approved_pax) != _pax_key([approved_passenger(p) for p in ctx.get("passengers") or []])):
        canceled = _cancel_quiet(pid)
        return safe_result(canceled or payment, payment_id=pid, error="offer_mismatch",
                           tell="Nothing was booked or paid: the approved offer didn't match the one to book.", message=(
            "The approved offer or passengers do not match the ones Vixi was asked to book, so nothing was booked "
            "and the payment was canceled. Call request_payment again with the offer to buy.")), None, None
    cur = str(payment.get("currency") or "").upper()
    approved = _int(payment.get("amountMinor")) or 0
    body = {"data": {"type": "instant", "selected_offers": [approved_offer], "passengers": ctx["passengers"],
                     "payments": [{"type": "balance", "amount": from_minor(approved, cur), "currency": cur}]}}
    try:
        res = connected.place_duffel_order(body, opener=_opener())
    except client.AgentUnavailable:
        return safe_result(payment, payment_id=pid, error="agent_unavailable", message=(
            "Could not read the Duffel connection right now; nothing was booked. Call payment_status(payment_id) to "
            "try again.")), "pending", None
    err = res.get("error") if isinstance(res.get("error"), dict) else None
    status = res.get("status") if isinstance(res.get("status"), int) else 0
    data = res.get("body", {}).get("data") if isinstance(res.get("body"), dict) else None
    if (err and err.get("code") == "network") or status >= 500 or (res.get("ok") and not isinstance(data, dict)):
        return safe_result(payment, payment_id=pid, error="merchant_unreachable", message=(
            "Duffel did not answer clearly, so it is unknown whether the flight was booked. Do NOT book again. "
            "Check the user's Duffel orders with connected_api (GET /air/orders) and tell the user; if there is no "
            "new order, cancel_payment(payment_id).")), "unknown", None
    if err or not res.get("ok"):
        canceled = _cancel_quiet(pid)
        if err:
            why = ("Duffel is not connected" if err.get("code") == "not_connected"
                   else f"the Duffel connection could not be used ({_clean(err.get('code'), 40)})")
        else:
            why = f"Duffel refused the order ({_duffel_reason(res.get('body')) or f'HTTP {status}'})"
        return safe_result(canceled or payment, payment_id=pid, error="merchant_rejected",
                           tell="The flight couldn't be booked, so nothing was paid.", message=(
            f"Nothing was booked: {why}. The payment was canceled, so nothing was paid. The offer may have expired "
            "or its price changed: search again (connected_api POST /air/offer_requests), then call request_payment "
            "with the new offer and price for the user to approve.")), None, None
    oid = data.get("id")
    if not isinstance(oid, str) or not _ORDER_RE.match(oid):
        return safe_result(payment, payment_id=pid, error="merchant_unreachable", message=(
            "Duffel answered without an order id, so it is unknown whether the flight was booked. Do NOT book "
            "again; check the user's Duffel orders and tell the user.")), "unknown", None
    amount = approved
    if str(data.get("total_currency") or "").upper() == cur:
        try:
            amount = to_minor(str(data.get("total_amount")), cur) or approved
        except ValueError:
            amount = approved
    report = {"reference": oid, "amountMinor": amount}
    res2, next_state = _report_complete(pid, payment, report, poll)
    return res2, next_state, report


def payment_status(params: dict[str, Any], *, poll: float | None = None, session_id: str | None = None) -> dict[str, Any]:
    poll = _timing()[1] if poll is None else poll
    try:
        pid = _valid_id(params.get("payment_id"))
    except ValueError as exc:
        return _fail(str(exc))
    st, payload = _get(pid)
    if st != 200 or not isinstance(payload, dict):
        return _fail(f"Could not read the payment: {_err(payload, st)}", error=_code(payload), payment_id=pid)
    if session_id:
        _track(session_id, pid, payload)
        if payload.get("status") == "authorized":
            _mark_approved(session_id, pid)
    return _proceed(pid, payload, poll)


def _recoverable(payment: dict[str, Any], pid: str, why: str, *, error: str = "invalid") -> dict[str, Any]:
    """A refused ``complete_payment`` input is not a dead end: the payment is still approved and nothing was recorded,
    and the result says so and names the one way on (QA BUG-MONEY-4: the model could not tell, and gave up or
    announced a success it had not recorded)."""
    return safe_result(payment, payment_id=pid, error=error, message=(
        f"{why} The payment is still approved and nothing was recorded. Call complete_payment again with the merchant's "
        "real order number (or without reference if the merchant showed none) and the final amount."))


def _refuse_reference(pid: str, payment: dict[str, Any], why: str) -> dict[str, Any]:
    """A refused order reference (a card number, a token, text that is not an order number) leaves the payment approved
    and tells the model how to continue; a second refusal for the same payment cancels it, so a stuck loop never leaves
    it held. Nothing is paid through Vixi either way."""
    with _CTX_LOCK:
        n = _REFUSALS[pid] = _REFUSALS.get(pid, 0) + 1
        _REFUSALS.move_to_end(pid)
        _prune_ctx_unlocked()
    if n >= MAX_REFUSALS:
        canceled = _cancel_quiet(pid)
        if canceled is not None:
            return safe_result(canceled, payment_id=pid, error="bad_reference", terse=True,
                               tell="I couldn't record the order, so I canceled the payment request. Nothing was "
                                    "paid through Vixi; if the order went through at the merchant, check it there.")
    out = _recoverable(payment, pid, why, error="bad_reference")
    out["message"] = _clean(out["message"] + " A second refusal cancels the payment.", 900)
    return out


def complete_payment(params: dict[str, Any], *, poll: float | None = None) -> dict[str, Any]:
    """Report an order placed in the user's own merchant account (merchant_account route only). The reference is the
    merchant's order number; it is left out only when the merchant shows none."""
    poll = _timing()[1] if poll is None else poll
    try:
        pid = _valid_id(params.get("payment_id"))
    except ValueError as exc:
        return _fail(str(exc))
    st, payment = _get(pid)
    if st != 200 or not isinstance(payment, dict):
        return _fail(f"Could not read the payment: {_err(payment, st)}", error=_code(payment), payment_id=pid)
    route = _route(payment)
    if route in ("network_token", "merchant_api"):
        return safe_result(payment, payment_id=pid, error="wrong_route", message=(
            f"This payment uses the {route_label(payment)} route: request_payment completes it itself, so do not "
            "call complete_payment. Check it with payment_status(payment_id)."))
    if payment.get("status") != "authorized" or route != "merchant_account":
        return safe_result(payment, payment_id=pid, error="not_authorized", message=(
            "Only an approved (authorized) payment for the user's merchant account can be completed. "
            + describe(payment)))
    cur = str(payment.get("currency") or "").upper()
    ref_in = params.get("reference")
    ref: str | None = None
    if ref_in is not None and not (isinstance(ref_in, str) and not ref_in.strip()):
        if not isinstance(ref_in, str) or not 1 <= len(ref_in.strip()) <= 200 or not _PRINTABLE_RE.match(ref_in.strip()):
            return _refuse_reference(pid, payment, "That is not an order number: it must be 1-200 printable characters.")
        if _SPT_ANY.search(ref_in) or holds_card_number(ref_in):
            return _refuse_reference(pid, payment, "That looks like a card number, not an order number.")
        ref = ref_in.strip()
    try:
        amount = to_minor(params.get("amount"), cur)
        if amount <= 0:
            raise ValueError("amount must be greater than 0")
        receipt = params.get("receipt_url")
        if _given(receipt):
            receipt = _receipt(receipt.strip() if isinstance(receipt, str) else receipt)
            if not receipt:
                raise ValueError("receipt_url must be an https URL")
        else:
            receipt = None
    except ValueError as exc:
        return _recoverable(payment, pid, f"{str(exc).rstrip('.')}.")
    approved = _int(payment.get("amountMinor")) or 0
    if amount > approved:
        return safe_result(payment, payment_id=pid, error="over_mandate", message=(
            f"{_money(amount, cur)} is more than the {_money(approved, cur)} the user approved. If the order is not "
            "placed yet, do not place it: cancel_payment and call request_payment again with the real total. If it "
            "was already placed, tell the user right away."))
    body: dict[str, Any] = {"amountMinor": amount}
    if ref:
        body["reference"] = ref
    if receipt:
        body["receiptUrl"] = receipt
    st, res = _call("POST", f"/payments/{pid}/complete", body)
    if st == 403 and _code(res) == "over_mandate":
        return safe_result(payment, payment_id=pid, error="over_mandate", message=(
            "That is more than the user approved, so it was not recorded. If the order is not placed yet, "
            "cancel_payment and call request_payment again with the real total; otherwise tell the user."))
    if st != 200 or not isinstance(res, dict):
        return safe_result(payment, payment_id=pid, error=_code(res), message=(
            f"Recording the purchase failed ({_err(res, st)}). Do not order again; try complete_payment again."))
    last, _ = _wait(pid, frozenset({"authorized", "processing"}), res, CAPTURE_WAIT, poll)
    last = last or res
    if last.get("status") in TERMINAL:
        _forget(pid)
        _forget_open(pid)
    return safe_result(last, payment_id=pid)


def cancel_payment(params: dict[str, Any]) -> dict[str, Any]:
    try:
        pid = _valid_id(params.get("payment_id"))
    except ValueError as exc:
        return _fail(str(exc))
    st, res = _call("POST", f"/payments/{pid}/cancel", {})
    if st == 200 and isinstance(res, dict):
        _forget(pid)
        _forget_open(pid)
        return safe_result(res, payment_id=pid)
    gst, cur = _get(pid)
    return safe_result(cur if gst == 200 and isinstance(cur, dict) else None, payment_id=pid, error=_code(res),
                       message=f"Could not cancel the payment ({_err(res, st)}).")


# --------------------------------------------------------------------------- schemas + registration
_ALWAYS = (
    " You never approve: the user does on their device (Face ID / fingerprint / passkey) in any approval mode, "
    "Auto too; buy nothing before. Never ask for card numbers or other payment details. A result with tell_user: answer "
    "with exactly that sentence and stop.")
_PID = {"type": "string", "description": "payment_id returned by request_payment."}
_AMOUNT = {"type": "string", "description": "Decimal amount in major units, e.g. \"23.50\"."}
# The fields as a list, not a nested schema (-400 chars on every request): _passengers() validates each one and the
# payments/flights leaf shows them in full.
_PASSENGER = {"type": "object", "description": (
    "All of: id (pas_…), title, given_name, family_name, gender, born_on, email, phone_number (payments/flights)")}

SCHEMAS: dict[str, dict[str, Any]] = {
    "request_payment": {
        "name": "request_payment",
        "description": (
            "Pay for the user: shows approval card and BLOCKS until they approve/decline (<=15m); buy nothing before. "
            "Prefer saved route (network_business_profile+acp_checkout_url or Duffel) over merchant_account; never "
            "invent a route—if none known, ask how to pay (payments/pay). State exact item, rent vs buy, full total "
            "(incl. tax/fees/tip). ONE request per purchase, never split. If price is higher or item changed on final page: "
            "cancel_payment, tell user, request again. Merchant account: after approval re-read final page, click final "
            "control, call complete_payment (stop on re-login/3DS for user). User approves on device in any approval "
            "mode (Auto too). Never ask for card numbers or other payment details. If result has tell_user: answer "
            "with exactly that sentence and stop."),
        "parameters": {
            "type": "object",
            "properties": {
                "merchant": {"type": "string"},
                "merchant_domain": {"type": "string", "description": "e.g. 'uber.com'."},
                "purpose": {"type": "string", "description": "1-line summary."},
                "amount": {"type": "string", "description": "Full total, e.g. '23.50'."},
                "currency": {"type": "string", "description": "ISO-4217."},
                "items": {"type": "array", "items": {"type": "object", "properties": {
                    "name": {"type": "string"}, "quantity": {"type": "integer"}, "unit_amount": {"type": "string"},
                }, "required": ["name"]}},
                "network_business_profile": {"type": "string", "description": "Card token: profile_…"},
                "acp_checkout_url": {"type": "string", "description": "Card token: ACP URL."},
                "duffel_offer_id": {"type": "string", "description": "Duffel: off_…"},
                "duffel_passengers": {"type": "array", "items": _PASSENGER, "description": "Duffel passengers."},
                "merchant_account": {"type": "string", "description": "Merchant account name."},
                "saved_method": {"type": "string", "description": "e.g. 'Visa ••1234'."},
            },
            "required": ["merchant", "purpose", "amount", "currency"],
        },
    },
    "payment_status": {
        "name": "payment_status",
        "description": ("Current status of a payment created with request_payment. request_payment and complete_payment "
                        "already return the final status: call this only after a timeout or for an older payment, "
                        "never right after them. If an approved card-token or Duffel payment was not completed yet "
                        "(request_payment stopped waiting), this completes it. A tell_user in the result is the whole "
                        "answer."),
        "parameters": {"type": "object", "properties": {"payment_id": _PID}, "required": ["payment_id"]},
    },
    "complete_payment": {
        "name": "complete_payment",
        "description": (
            "Merchant account route only: after the user approved and you placed the order in their account at the "
            "merchant, report it with the merchant's order number and the final amount (at most the approved "
            "amount; if it is higher, do not place the order: cancel_payment and request_payment again). The "
            "result's tell_user is the whole answer to the user; no ids or tool names."),
        "parameters": {"type": "object", "properties": {
            "payment_id": _PID,
            "reference": {"type": "string", "description": (
                "The merchant's order number / booking reference. Leave it out only when the merchant shows none; "
                "never a card number.")},
            "amount": {**_AMOUNT, "description": "Final amount charged by the merchant (decimal major units)."},
            "receipt_url": {"type": "string", "description": "Optional https link to the receipt / order page."}},
            "required": ["payment_id", "amount"]},
    },
    "cancel_payment": {
        "name": "cancel_payment",
        "description": ("Cancel a payment that is not paid yet (waiting for approval, or approved but the order was "
                        "not placed); nothing is paid and any card token is revoked. Use it when a purchase does not "
                        "go ahead or the price changed. Refunds of completed purchases are requested from the "
                        "merchant, not here. A tell_user in the result is the whole answer."),
        "parameters": {"type": "object", "properties": {"payment_id": _PID}, "required": ["payment_id"]},
    },
}


def _handler(name: str):
    def handler(params, **kwargs):
        params = params if isinstance(params, dict) else {}
        try:
            if name == "request_payment":
                res = request_payment(params, session_id=kwargs.get("session_id"),
                                      tool_call_id=tool_call_id_from_context(kwargs))
            elif name == "payment_status":
                res = payment_status(params, session_id=kwargs.get("session_id"))
            elif name == "complete_payment":
                res = complete_payment(params)
            else:
                res = cancel_payment(params)
        except Exception:  # noqa: BLE001 - never raise into the gateway; never echo unexpected data
            res = _fail("Internal error in the payment tool; check payment_status before retrying.", error="internal")
        return _SPT_ANY.sub("[redacted]", json.dumps(res, ensure_ascii=False))  # last line of defence
    return handler


def register(ctx) -> None:
    _sweep_at_start()   # an approved payment of a turn the last process never finished is cancelled now
    for name in PAYMENT_TOOLS:
        ctx.register_tool(name=name, toolset=TOOLSET, schema=SCHEMAS[name], handler=_handler(name))
    for hook, fn in (("post_llm_call", post_llm_call), ("pre_llm_call", pre_llm_call)):   # no approved payment outlives its turn
        try:
            ctx.register_hook(hook, fn)
        except Exception:  # noqa: BLE001 - an upstream without the hook: the guard and the 30 min expiry still apply
            pass
