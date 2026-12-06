"""Vixi agent payments: spending limits, an approval for every purchase, a ledger.

Registers, from ``register(ctx)``:

* tools (toolset ``vixi_payments``): ``payments_status``, ``payments_request``, ``payments_complete``,
  ``payments_cancel``, and ``flights_search`` when ``DUFFEL_ACCESS_TOKEN`` is set;
* a ``pre_tool_call`` guard: a saved card is filled (``browser_vault``) and a Stripe Link spend request is
  created only under an approved purchase (``guard.py``);
* the ``/payments`` slash command: limits, this month's spend and the ledger.

Every purchase is approved by the user through the plugin API's per-call consent prompt
(``ctx.request_consent``, the same prompt the vault uses for card fills): it offers
only approve-once or deny, ignores YOLO / "approvals off", reaches the desktop, web and mobile app
(and the Vixi push "Vixi needs your approval"), and declines on its own in cron or other unattended runs.
"""

from __future__ import annotations

import json
import logging
import sqlite3
import threading
from typing import Any, Optional

from .duffel import DuffelClient, DuffelError, is_test_token, summarize_offer
from .guard import Guard
from .ledger import Ledger
from .mandate import CATEGORIES, Mandate, MandateError, format_money
from .service import Payments, PaymentsError, ROUTES

logger = logging.getLogger(__name__)
PLUGIN_ID = "vixi-payments"
TOOLSET = "vixi_payments"

_lock = threading.Lock()
_ledgers: dict[str, Ledger] = {}


def _ledger() -> Ledger:
    """One ledger per Hermes home (profiles keep separate books)."""
    from hermes_constants import get_hermes_home
    from plugins.plugin_storage import plugin_db

    key = str(get_hermes_home())
    with _lock:
        if key not in _ledgers:
            _ledgers[key] = Ledger(lambda: plugin_db(PLUGIN_ID, "ledger.db"))
        return _ledgers[key]


def ask_user(ctx: Any):
    """The purchase approver: the plugin API's per-call consent prompt (``ctx.request_consent``)."""
    return lambda message, description: ctx.request_consent(message, description,
                                                            title="Approve this purchase?", high_risk=True)


def _duffel_token() -> str:
    from agent.secret_scope import get_secret_str

    return get_secret_str("DUFFEL_ACCESS_TOKEN", "").strip()


def _duffel_client() -> Optional[DuffelClient]:
    token = _duffel_token()
    return DuffelClient(token) if token else None


SCHEMAS: dict[str, dict[str, Any]] = {
    "payments_status": {
        "name": "payments_status",
        "description": ("Show the user's spending limits, what is spent and left this month, open purchases and the "
                        "latest ledger entries. Call it before planning a purchase."),
        "parameters": {"type": "object", "properties": {
            "limit": {"type": "integer", "description": "How many recent ledger entries (default 10, max 50)."}},
            "additionalProperties": False},
    },
    "payments_request": {
        "name": "payments_request",
        "description": (
            "Ask the user to approve ONE purchase before paying for anything. Checks the user's spending limits, then "
            "shows the user an approval prompt; returns approved, declined or over_limit. Nothing may be paid without "
            "an approved purchase: saved cards only fill on an approved merchant site, Stripe Link spends need one, "
            "and flights (duffel_offer_id + passengers) are booked by this tool itself after approval. Use the final "
            "total including tax and shipping. Never ask the user for card numbers. One request per purchase; if the "
            "price goes up, cancel and request again."),
        "parameters": {"type": "object", "properties": {
            "merchant": {"type": "string", "description": "Merchant name as shown on its site."},
            "merchant_url": {"type": "string", "description": "https address of the merchant's checkout site."},
            "amount": {"type": "string", "description": "Final total as a decimal string, e.g. '24.99'."},
            "currency": {"type": "string", "description": "ISO currency code; default: the user's limit currency."},
            "category": {"type": "string", "enum": list(CATEGORIES)},
            "purpose": {"type": "string", "description": "One sentence: what is bought and why."},
            "items": {"type": "array", "items": {"type": "object", "properties": {
                "name": {"type": "string"}, "quantity": {"type": "integer"},
                "unit_price": {"type": "string"}}, "required": ["name"]}},
            "route": {"type": "string", "enum": [r for r in ROUTES if r != "duffel"],
                      "description": "card (default): a saved card filled on the merchant's page; stripe_link: "
                                     "the stripe-link-cli skill (USD)."},
            "duffel_offer_id": {"type": "string", "description": "Flights only: an offer id from flights_search."},
            "passengers": {"type": "array", "description": "Flights only: one per offer passenger, in order.",
                           "items": {"type": "object", "properties": {
                               "given_name": {"type": "string"}, "family_name": {"type": "string"},
                               "born_on": {"type": "string", "description": "YYYY-MM-DD"},
                               "gender": {"type": "string", "enum": ["m", "f"]},
                               "title": {"type": "string", "enum": ["mr", "ms", "mrs", "miss", "dr"]},
                               "email": {"type": "string"}, "phone_number": {"type": "string",
                                                                              "description": "+15555550123"}}}},
        }, "additionalProperties": False},
    },
    "payments_complete": {
        "name": "payments_complete",
        "description": ("Record that an approved purchase was paid: the merchant's order number and the amount actually "
                        "charged (never more than approved). Not for flights."),
        "parameters": {"type": "object", "properties": {
            "purchase_id": {"type": "string"}, "amount": {"type": "string"},
            "reference": {"type": "string", "description": "Order or confirmation number."},
            "receipt_url": {"type": "string"}}, "required": ["purchase_id", "amount", "reference"],
            "additionalProperties": False},
    },
    "payments_cancel": {
        "name": "payments_cancel",
        "description": "Cancel an approved purchase you will not make (price changed, out of stock, user changed mind).",
        "parameters": {"type": "object", "properties": {
            "purchase_id": {"type": "string"}, "reason": {"type": "string"}},
            "required": ["purchase_id"], "additionalProperties": False},
    },
    "flights_search": {
        "name": "flights_search",
        "description": ("Search flight offers (Duffel). Returns offers with ids, prices and segments. To book one, call "
                        "payments_request with duffel_offer_id and the passengers; offers expire after a while."),
        "parameters": {"type": "object", "properties": {
            "origin": {"type": "string", "description": "IATA airport or city code, e.g. YVR."},
            "destination": {"type": "string"}, "departure_date": {"type": "string", "description": "YYYY-MM-DD"},
            "return_date": {"type": "string", "description": "YYYY-MM-DD for a round trip."},
            "adults": {"type": "integer", "description": "1-9, default 1"},
            "cabin_class": {"type": "string", "enum": ["economy", "premium_economy", "business", "first"]},
            "max_results": {"type": "integer", "description": "default 5, max 15"}},
            "required": ["origin", "destination", "departure_date"], "additionalProperties": False},
    },
}


class Plugin:
    """Tool handlers bound to one context (settings come from ``ctx.get_config`` on every call)."""

    def __init__(self, ctx: Any, *, approver=None, ledger=_ledger, duffel=_duffel_client):
        self._ctx = ctx
        self._approver = approver or ask_user(ctx)
        self._ledger_fn = ledger
        self._duffel = duffel

    def mandate(self) -> Mandate:
        return Mandate.from_settings(lambda key, default=None: self._ctx.get_config(key, default))

    def payments(self) -> Payments:
        return Payments(self._ledger_fn(), self.mandate, self._approver, duffel=self._duffel)

    def _run(self, fn, params: Any, **kwargs: Any) -> str:
        try:
            return json.dumps(fn(params if isinstance(params, dict) else {}, **kwargs), default=str)
        except (PaymentsError, MandateError) as exc:
            return json.dumps({"success": False, "error_type": "invalid", "error": str(exc)})
        except Exception:
            logger.exception("vixi-payments tool failed")
            return json.dumps({"success": False, "error_type": "internal", "error": "The payments tool failed."})

    def status(self, params: Any, **_: Any) -> str:
        return self._run(lambda p: self.payments().status(min(50, int(p.get("limit") or 10))), params)

    def request(self, params: Any, **kwargs: Any) -> str:
        session = str(kwargs.get("session_id") or kwargs.get("task_id") or "")
        return self._run(lambda p: self.payments().request(p, session_id=session), params)

    def complete(self, params: Any, **_: Any) -> str:
        return self._run(lambda p: self.payments().complete(p), params)

    def cancel(self, params: Any, **_: Any) -> str:
        return self._run(lambda p: self.payments().cancel(p), params)

    def flights(self, params: Any, **_: Any) -> str:
        def search(p: dict) -> dict:
            client = self._duffel()
            if client is None:
                raise PaymentsError("flight search is not set up (DUFFEL_ACCESS_TOKEN is missing)")
            if not client.test_mode and not self.mandate().live_enabled:
                raise PaymentsError("the Duffel token is live but live payments are off; use a duffel_test_ token")
            origin, dest = str(p.get("origin") or "").upper(), str(p.get("destination") or "").upper()
            slices = [{"origin": origin, "destination": dest, "departure_date": str(p.get("departure_date") or "")}]
            if p.get("return_date"):
                slices.append({"origin": dest, "destination": origin, "departure_date": str(p["return_date"])})
            adults = int(p.get("adults") or 1)
            if not 1 <= adults <= 9:
                raise PaymentsError("adults must be 1 to 9")
            try:
                result = client.search(slices, adults, str(p.get("cabin_class") or "economy"))
            except DuffelError as exc:
                return {"success": False, "error": str(exc)}
            offers = sorted(result.get("offers") or [], key=lambda o: float(o.get("total_amount") or 0))
            limit = max(1, min(int(p.get("max_results") or 5), 15))
            return {"success": True, "mode": "test" if client.test_mode else "live",
                    "offers": [summarize_offer(o) for o in offers[:limit]], "total_offers": len(offers)}
        return self._run(search, params)

    def slash(self, raw_args: str = "", **_: Any) -> str:
        try:
            status = self.payments().status(limit=25)
        except (PaymentsError, MandateError, sqlite3.Error, OSError) as exc:
            return f"Payments: could not read the ledger ({type(exc).__name__})."
        limits = status["limits"]
        lines = [f"Payments ({limits['mode']} mode, limits in {limits['currency']})",
                 f"Per purchase: {limits['per_purchase_limit'] or 'no limit'} · Monthly: "
                 f"{limits['monthly_limit'] or 'no limit'} · Spent this month: {status['spent_this_month']}"]
        for key in ("merchant_monthly_limits", "category_monthly_limits"):
            if limits[key]:
                lines.append(key.replace("_", " ").capitalize() + ": " +
                             ", ".join(f"{k} {v}" for k, v in limits[key].items()))
        lines.append("")
        if not status["recent"]:
            lines.append("No purchases yet.")
        for p in status["recent"]:
            amount = p.get("charged") or p["amount"]
            ref = f" · ref {p['reference']}" if p.get("reference") else ""
            lines.append(f"{p['purchase_id']}  {p['status']:<9} {amount:>14}  {p['merchant']} — {p['purpose']}{ref}")
        lines.append("")
        lines.append("Change limits in Settings → Plugins → vixi-payments, or `hermes plugins config vixi-payments`.")
        return "\n".join(lines)


def register(ctx: Any) -> None:
    plugin = Plugin(ctx)
    for name, handler in (("payments_status", plugin.status), ("payments_request", plugin.request),
                          ("payments_complete", plugin.complete), ("payments_cancel", plugin.cancel)):
        ctx.register_tool(name=name, toolset=TOOLSET, schema=SCHEMAS[name], handler=handler)
    ctx.register_tool(name="flights_search", toolset=TOOLSET, schema=SCHEMAS["flights_search"],
                      handler=plugin.flights, check_fn=lambda: bool(_duffel_token()))
    guard = Guard(plugin.payments, live_enabled=lambda: plugin.mandate().live_enabled)
    ctx.register_hook("pre_tool_call", guard)
    ctx.register_command("payments", plugin.slash, description="Spending limits and the purchase ledger")
    logger.info("%s: registered (Duffel %s)", PLUGIN_ID,
                "test" if is_test_token(_safe_token()) else ("live" if _safe_token() else "off"))


def _safe_token() -> str:
    try:
        return _duffel_token()
    except RuntimeError:  # UnscopedSecretError at registration: the log line says "off", the tools still check
        logger.debug("%s: Duffel token not readable here", PLUGIN_ID, exc_info=True)
        return ""


__all__ = ["Plugin", "format_money", "register"]
