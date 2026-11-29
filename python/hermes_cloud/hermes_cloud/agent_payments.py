"""Payment proposal/completion validation and control-proxy route helpers extracted from agent.py (PY-19)."""
from __future__ import annotations

import re
from typing import Any
from urllib.parse import unquote

from .hermes_plugin.payments import holds_card_number

# ---------------------------------------------------------------------- payments validation (ProposePayment)
_UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
_DOMAIN_RE = re.compile(r"^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
_CURRENCY_RE = re.compile(r"^[A-Za-z]{3}$")
_MAX_MINOR = 10 ** 11
# Never forwarded to the instance even if control ever included them (InstancePayment has neither).
_PAYMENT_PRIVATE_KEYS = ("nextAction", "paymentMethodId", "clientSecret")


def _is_amount(v: Any, *, allow_zero: bool = False) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and (0 if allow_zero else 1) <= v <= _MAX_MINOR


def _bad_method() -> tuple[int, Any]:
    return 405, {"error": {"code": "invalid", "message": "method not allowed"}}


def _opt_str(v: Any, limit: int) -> str | None:
    if v is None:
        return None
    if not isinstance(v, str) or len(v) > limit:
        raise ValueError
    return v or None


def validate_payment_proposal(d: Any) -> tuple[dict[str, Any] | None, str | None]:
    """Validate and rebuild a ``ProposePayment`` body (only known keys reach control). ``auto`` (the proposal comes from
    an Auto chat, docs/AUTO-MODE.md) passes through as a strict boolean, only when true; control re-checks Settings →
    Auto mode → payments and the caps before approving anything itself."""
    if not isinstance(d, dict):
        return None, "body required"
    m = d.get("merchant")
    if not isinstance(m, dict) or not isinstance(m.get("name"), str) or not 1 <= len(m["name"].strip()) <= 120:
        return None, "merchant.name (1-120 chars) is required"
    domain = m.get("domain")
    if domain is not None:
        if not isinstance(domain, str) or not _DOMAIN_RE.match(domain.strip().lower()):
            return None, "merchant.domain must be a bare domain like uber.com"
        domain = domain.strip().lower()
    purpose = d.get("purpose")
    if not isinstance(purpose, str) or not 1 <= len(purpose.strip()) <= 300:
        return None, "purpose (1-300 chars) is required"
    if not _is_amount(d.get("amountMinor")):
        return None, "amountMinor must be a positive integer (minor units)"
    cur = d.get("currency")
    if not isinstance(cur, str) or not _CURRENCY_RE.match(cur):
        return None, "currency must be an ISO-4217 code"
    items_in = d.get("items") if d.get("items") is not None else []
    if not isinstance(items_in, list) or len(items_in) > 50:
        return None, "items must be a list of at most 50"
    items: list[dict[str, Any]] = []
    for it in items_in:
        if not isinstance(it, dict) or not isinstance(it.get("name"), str) or not 1 <= len(it["name"].strip()) <= 200:
            return None, "each item needs a name (1-200 chars)"
        q = it.get("quantity", 1)
        if not isinstance(q, int) or isinstance(q, bool) or not 1 <= q <= 1000:
            return None, "item quantity must be an integer 1-1000"
        u = it.get("unitAmountMinor")
        if u is not None and not _is_amount(u, allow_zero=True):
            return None, "item unitAmountMinor must be a non-negative integer or null"
        items.append({"name": it["name"].strip(), "quantity": q, "unitAmountMinor": u})
    try:
        session_id = _opt_str(d.get("sessionId"), 200)
        tool_call_id = _opt_str(d.get("toolCallId"), 200)
    except ValueError:
        return None, "sessionId / toolCallId must be strings of at most 200 chars"
    routes, err = validate_payment_routes(d.get("routes"))
    if err:
        return None, err
    auto = d.get("auto", False)
    if not isinstance(auto, bool):
        return None, "auto must be a boolean"
    out: dict[str, Any] = {"merchant": {"name": m["name"].strip(), "domain": domain}, "purpose": purpose.strip(),
                           "amountMinor": d["amountMinor"], "currency": cur.upper(), "items": items,
                           "sessionId": session_id, "toolCallId": tool_call_id, "routes": routes}
    if auto:
        out["auto"] = True  # only when set: a non-Auto proposal stays exactly as before
    return out, None


# ProposeRoutes (packages/protocol/src/payments.ts): strict objects, at least one route.
_NBP_RE = re.compile(r"^profile_(?:test_)?[A-Za-z0-9]{10,100}$")
_OFFER_RE = re.compile(r"^off_[A-Za-z0-9]{10,64}$")
_PRINTABLE_RE = re.compile(r"^[^\x00-\x1f\x7f]+$")
_DATE_RE = re.compile(r"^(19|20)\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$")
_HTTPS_URL_RE = re.compile(r"^https://[^\s\"'<>]+$")


def _trimmed(v: Any, lo: int, hi: int) -> str | None:
    if not isinstance(v, str):
        return None
    s = v.strip()
    return s if lo <= len(s) <= hi else None


def validate_payment_routes(r: Any) -> tuple[dict[str, Any] | None, str | None]:
    """Validate and rebuild ``ProposePayment.routes`` (unknown keys anywhere are rejected, like zod ``.strict()``)."""
    if not isinstance(r, dict):
        return None, "routes is required (networkToken / merchantApi / merchantAccount)"
    unknown = set(r) - {"networkToken", "merchantApi", "merchantAccount"}
    if unknown:
        return None, f"unknown route {sorted(unknown)[0]!r}"
    out: dict[str, Any] = {}
    nt = r.get("networkToken")
    if nt is not None:
        if not isinstance(nt, dict) or set(nt) != {"networkBusinessProfile"}:
            return None, "routes.networkToken must be {networkBusinessProfile}"
        prof = _trimmed(nt["networkBusinessProfile"], 1, 200)
        if not prof or not _NBP_RE.match(prof):
            return None, "routes.networkToken.networkBusinessProfile must be a Stripe profile id (profile_…)"
        out["networkToken"] = {"networkBusinessProfile": prof}
    ma = r.get("merchantApi")
    if ma is not None:
        if not isinstance(ma, dict) or set(ma) != {"provider", "reference", "passengers"}:
            return None, "routes.merchantApi must be {provider, reference, passengers}"
        ref = _trimmed(ma["reference"], 1, 200)
        if ma["provider"] != "duffel" or not ref or not _OFFER_RE.match(ref):
            return None, "routes.merchantApi must be {provider: \"duffel\", reference: \"off_…\"}"
        pax_in = ma["passengers"]
        if not isinstance(pax_in, list) or not 1 <= len(pax_in) <= 9:
            return None, "routes.merchantApi.passengers must list 1-9 passengers"
        pax: list[dict[str, str]] = []
        for p in pax_in:
            if not isinstance(p, dict) or set(p) != {"givenName", "familyName", "bornOn"}:
                return None, "each routes.merchantApi passenger must be {givenName, familyName, bornOn}"
            given, family = _trimmed(p["givenName"], 1, 100), _trimmed(p["familyName"], 1, 100)
            born = _trimmed(p["bornOn"], 10, 10)
            if not given or not family or not born or not _DATE_RE.match(born):
                return None, "each routes.merchantApi passenger needs givenName, familyName (1-100 chars), bornOn YYYY-MM-DD"
            pax.append({"givenName": given, "familyName": family, "bornOn": born})
        out["merchantApi"] = {"provider": "duffel", "reference": ref, "passengers": pax}
    mc = r.get("merchantAccount")
    if mc is not None:
        if not isinstance(mc, dict) or not set(mc) <= {"account", "savedMethod"} or "account" not in mc:
            return None, "routes.merchantAccount must be {account, savedMethod?}"
        account = _trimmed(mc["account"], 1, 120)
        if not account:
            return None, "routes.merchantAccount.account must be 1-120 chars"
        saved = mc.get("savedMethod")
        if saved is not None:
            saved = _trimmed(saved, 1, 60)
            if not saved:
                return None, "routes.merchantAccount.savedMethod must be 1-60 chars or null"
        out["merchantAccount"] = {"account": account, "savedMethod": saved}
    if not out:
        return None, "at least one route is required"
    return out, None


def validate_payment_complete(d: Any) -> tuple[dict[str, Any] | None, str | None]:
    """Validate and rebuild a ``CompletePayment`` body (only reference, amountMinor, receiptUrl reach control)."""
    if not isinstance(d, dict):
        return None, "body required"
    out: dict[str, Any] = {}
    if d.get("reference") is not None:  # optional: a merchant that shows no order number is recorded without one
        ref = _trimmed(d.get("reference"), 1, 200)
        if not ref or not _PRINTABLE_RE.match(ref):
            return None, "reference must be 1-200 printable chars (or left out)"
        if holds_card_number(ref):
            return None, "reference must be the merchant's order number, not a card number"
        out["reference"] = ref
    if not _is_amount(d.get("amountMinor")):
        return None, "amountMinor must be a positive integer (minor units)"
    out["amountMinor"] = d["amountMinor"]
    if "receiptUrl" in d:
        url = d["receiptUrl"]
        if url is not None:
            url = _trimmed(url, 1, 1000)
            if not url or not _HTTPS_URL_RE.match(url):
                return None, "receiptUrl must be an https URL or null"
        out["receiptUrl"] = url
    return out, None


def _strip_payment(status: int, payload: Any) -> tuple[int, Any]:
    # `credential` (the Shared Payment Token of an approved network_token payment) is passed through on purpose: the
    # socket is gateway-only and the payments plugin hands it to the seller in-process, never to the model.
    if isinstance(payload, dict):
        payload = {k: v for k, v in payload.items() if k not in _PAYMENT_PRIVATE_KEYS}
    return status, payload



class AgentPaymentsMixin:
    """Payment route mixin for :class:`hermes_cloud.agent.Agent`."""

    async def payments_route(self, method: str, p: str, data: Any) -> tuple[int, Any]:
        """Gateway-only (checked in handle_socket) proxy to control's ``/internal/instance/payments*``.

        The instance can only propose, read, report a completed purchase (``complete``: ≤ approved, verified by
        control) and cancel; the approval (incl. the route) happens on the user's device with a passkey/biometric
        proof, never here. ``capture`` / ``refund`` no longer exist (payment routes v3)."""
        parts = p.split("/")[2:]  # "/payments/<id>/<action>" -> [id, action]
        if not parts:
            if method != "POST":
                return _bad_method()
            body, err = validate_payment_proposal(data)
            if err:
                return 400, {"error": {"code": "invalid", "message": err}}
            self.on_user_activity()  # the user has to approve on their device; keep the instance up meanwhile
            return _strip_payment(*await self.control_proxy("POST", "/internal/instance/payments", body))
        pid = unquote(parts[0])
        if not _UUID_RE.match(pid) or len(parts) > 2:
            return 400, {"error": {"code": "invalid", "message": "payment id must be a UUID"}}
        base = f"/internal/instance/payments/{pid.lower()}"
        if len(parts) == 1:
            if method != "GET":
                return _bad_method()
            return _strip_payment(*await self.control_proxy("GET", base))
        action = parts[1]
        if action not in ("complete", "cancel"):
            return 404, {"error": {"code": "not_found", "message": p}}
        if method != "POST":
            return _bad_method()
        out: dict[str, Any] = {}
        if action == "complete":
            out, err = validate_payment_complete(data)
            if err:
                return 400, {"error": {"code": "invalid", "message": err}}
        return _strip_payment(*await self.control_proxy("POST", f"{base}/{action}", out))
