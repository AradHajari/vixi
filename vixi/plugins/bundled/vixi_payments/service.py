"""Purchase flow: check the mandate, ask the user, record everything, book Duffel offers itself.

The approver is injected (production: upstream's per-call consent prompt, see ``__init__``), so the
whole flow runs in tests without a UI. The model never chooses whether a purchase is approved and
never sees card data: it gets ids, amounts and short reasons.
"""

from __future__ import annotations

import logging
import re
from typing import Any, Callable, Optional

from .duffel import DuffelClient, DuffelError, describe_slices, summarize_offer
from .ledger import Ledger, Purchase
from .mandate import CATEGORIES, Mandate, MandateError, check, currency_code, format_money, merchant_domain, to_minor

logger = logging.getLogger(__name__)

ROUTES = ("card", "stripe_link", "duffel")
ROUTE_LABELS = {
    "card": "saved card filled on the merchant's checkout page",
    "stripe_link": "Stripe Link one-time card",
    "duffel": "Duffel flight booking from your Duffel balance",
}
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_PRINTABLE = re.compile(r"^[\x20-\x7e]{1,200}$")

Approver = Callable[[str, str], bool]


class PaymentsError(Exception):
    """Bad input from the model; the message tells it what to fix."""


def _text(params: dict, key: str, limit: int, *, required: bool = True) -> str:
    value = str(params.get(key) or "").strip()
    if required and not value:
        raise PaymentsError(f"{key} is required")
    if len(value) > limit:
        raise PaymentsError(f"{key} is longer than {limit} characters")
    return value


def _items(raw: Any, currency: str) -> list[dict]:
    if raw in (None, ""):
        return []
    if not isinstance(raw, list) or len(raw) > 20:
        raise PaymentsError("items must be a list of up to 20 entries")
    out = []
    for item in raw:
        if not isinstance(item, dict):
            raise PaymentsError("each item is {name, quantity, unit_price}")
        name = _text(item, "name", 120)
        qty = item.get("quantity", 1)
        if not isinstance(qty, int) or isinstance(qty, bool) or not 1 <= qty <= 999:
            raise PaymentsError("item quantity must be a whole number from 1 to 999")
        entry: dict[str, Any] = {"name": name, "quantity": qty}
        if item.get("unit_price") not in (None, ""):
            entry["unit_minor"] = to_minor(item["unit_price"], currency)
        out.append(entry)
    return out


def public(p: Purchase) -> dict[str, Any]:
    """The purchase as the model and the ledger view see it."""
    out: dict[str, Any] = {
        "purchase_id": p.id, "status": p.status, "route": p.route, "merchant": p.merchant, "domain": p.domain,
        "category": p.category, "purpose": p.purpose, "amount": format_money(p.amount_minor, p.currency),
    }
    if p.final_minor is not None:
        out["charged"] = format_money(p.final_minor, p.currency)
    for key in ("reference", "receipt_url", "reason"):
        if getattr(p, key):
            out[key] = getattr(p, key)
    if p.status == "approved" and p.expires_at:
        out["approved_until"] = p.expires_at
    if p.details.get("flight"):
        out["flight"] = p.details["flight"]
    return out


class Payments:
    def __init__(self, ledger: Ledger, mandate: Callable[[], Mandate], approver: Approver, *,
                 duffel: Callable[[], Optional[DuffelClient]] = lambda: None):
        self.ledger = ledger
        self._mandate = mandate
        self._approve = approver
        self._duffel = duffel

    # ---- reads ----------------------------------------------------------------------------

    def status(self, limit: int = 10) -> dict[str, Any]:
        mandate = self._mandate()
        self.ledger.expire_stale()
        usage = self.ledger.usage(currency=mandate.currency)
        left = None if mandate.monthly_minor is None else max(0, mandate.monthly_minor - usage.month_minor)
        return {
            "limits": mandate.summary(),
            "spent_this_month": format_money(usage.month_minor, mandate.currency),
            "left_this_month": None if left is None else format_money(left, mandate.currency),
            "open": [public(p) for p in self.ledger.open_purchases()],
            "recent": [public(p) for p in self.ledger.recent(limit)],
        }

    def approved_card_purchase(self, host: str) -> Optional[Purchase]:
        """The approved card purchase that lets a saved card be filled on *host*, if any."""
        from .mandate import domain_matches
        self.ledger.expire_stale()
        for p in self.ledger.open_purchases():
            if p.status == "approved" and p.route == "card" and domain_matches(host, p.domain):
                return p
        return None

    def approved_link_purchase(self, domain: str, amount_minor: int, currency: str) -> Optional[Purchase]:
        from .mandate import domain_matches
        self.ledger.expire_stale()
        for p in self.ledger.open_purchases():
            if (p.status == "approved" and p.route == "stripe_link" and domain_matches(domain, p.domain)
                    and p.currency == currency and amount_minor <= p.amount_minor):
                return p
        return None

    # ---- the flow -------------------------------------------------------------------------

    def request(self, params: dict, *, session_id: str = "") -> dict[str, Any]:
        mandate = self._mandate()
        offer_id = str(params.get("duffel_offer_id") or "").strip()
        route = "duffel" if offer_id else str(params.get("route") or "card").strip()
        if route not in ROUTES:
            raise PaymentsError(f"route must be one of {', '.join(ROUTES)}")
        details: dict[str, Any] = {}
        if route == "duffel":
            client, offer, passengers = self._duffel_offer(offer_id, params.get("passengers"), mandate)
            summary = summarize_offer(offer)
            currency = currency_code(offer.get("total_currency"))
            amount_minor = to_minor(offer.get("total_amount"), currency)
            merchant = f"Duffel · {summary.get('airline') or 'flight'}"
            domain, category = "duffel.com", "travel"
            purpose = _text(params, "purpose", 300, required=False) or "Flight booking"
            items = [{"name": describe_slices(summary)[:120] or "Flight", "quantity": len(passengers)}]
            details = {"flight": summary, "passengers": [
                {"given_name": p["given_name"], "family_name": p["family_name"], "born_on": p["born_on"]}
                for p in passengers]}
        else:
            client = offer = passengers = None
            merchant = _text(params, "merchant", 120)
            domain = merchant_domain(params.get("merchant_url"))
            category = str(params.get("category") or "other").strip().lower()
            if category not in CATEGORIES:
                raise PaymentsError(f"category must be one of {', '.join(CATEGORIES)}")
            purpose = _text(params, "purpose", 300)
            currency = currency_code(params.get("currency") or mandate.currency)
            amount_minor = to_minor(params.get("amount"), currency)
            items = _items(params.get("items"), currency)
        if route == "duffel" and amount_minor > to_minor(params.get("amount") or "0", currency) > 0:
            raise PaymentsError(f"the offer now costs {format_money(amount_minor, currency)}, more than the "
                                f"{params.get('amount')} you expected; tell the user the new price first")

        window = mandate.approval_minutes * 60
        with self.ledger.transaction() as db:
            usage = self.ledger.usage(db, currency=mandate.currency)
            reason = check(mandate, amount_minor=amount_minor, currency=currency, domain=domain,
                           category=category, usage=usage)
            status = "refused" if reason else "pending"
            pid = self.ledger.insert(
                db, status=status, route=route, merchant=merchant, domain=domain, category=category,
                purpose=purpose, items=items, amount_minor=amount_minor, currency=currency, reason=reason,
                expires_at=None if reason else self.ledger.clock() + window, session_id=session_id or None,
                details=details)
        if reason:
            return {"success": False, "error_type": "over_limit", **public(self.ledger.get(pid)),
                    "next": "Do not try to pay another way. Tell the user why, or offer something that fits."}

        message, description = self._prompt(mandate, merchant, domain, category, purpose, items, amount_minor,
                                            currency, route, usage.month_minor, details)
        try:
            approved = bool(self._approve(message, description))
        except Exception:
            logger.exception("vixi-payments: the approval prompt failed; the purchase is declined")
            approved = False  # a broken prompt never approves
        if not approved:
            p = self.ledger.transition(pid, expect=("pending",), status="declined",
                                       reason="The user did not approve this purchase.")
            return {"success": False, "error_type": "declined", **public(p or self.ledger.get(pid)),
                    "next": "Do not retry or pay another way. Ask the user what they want instead."}
        p = self.ledger.transition(pid, expect=("pending",), status="approved",
                                   expires_at=self.ledger.clock() + window)
        if p is None:  # expired or canceled while the prompt was open
            return {"success": False, "error_type": "not_open", **public(self.ledger.get(pid))}
        if route == "duffel":
            return self._book(p, client, offer, passengers)
        return {"success": True, **public(p), "next": self._next_step(p)}

    def complete(self, params: dict) -> dict[str, Any]:
        pid = _text(params, "purchase_id", 40)
        p = self.ledger.get(pid)
        if p is None:
            raise PaymentsError(f"no purchase {pid}")
        if p.route == "duffel":
            raise PaymentsError("flight bookings are completed by Vixi itself")
        self.ledger.expire_stale()
        p = self.ledger.get(pid)
        if p.status != "approved":
            return {"success": False, "error_type": "not_approved", **public(p)}
        charged = to_minor(params.get("amount"), p.currency)
        if charged > p.amount_minor:
            self.ledger.note(pid, "over_mandate_reported", {"amount_minor": charged})
            return {"success": False, "error_type": "over_mandate", **public(p),
                    "error": (f"{format_money(charged, p.currency)} is more than the approved "
                              f"{format_money(p.amount_minor, p.currency)}. Tell the user right away; if the "
                              "order went through, they may need to cancel it with the merchant.")}
        reference = _text(params, "reference", 200)
        if not _PRINTABLE.match(reference):
            raise PaymentsError("reference must be plain printable text")
        receipt = str(params.get("receipt_url") or "").strip() or None
        if receipt and not receipt.startswith("https://"):
            raise PaymentsError("receipt_url must be an https:// link")
        done = self.ledger.transition(pid, expect=("approved",), status="completed", final_minor=charged,
                                      reference=reference, receipt_url=receipt)
        return {"success": done is not None, **public(done or self.ledger.get(pid))}

    def cancel(self, params: dict) -> dict[str, Any]:
        pid = _text(params, "purchase_id", 40)
        p = self.ledger.transition(pid, expect=("pending", "approved"), status="canceled",
                                   reason=_text(params, "reason", 200, required=False) or "Canceled by the agent.")
        if p is None:
            existing = self.ledger.get(pid)
            if existing is None:
                raise PaymentsError(f"no purchase {pid}")
            return {"success": False, "error_type": "not_open", **public(existing)}
        return {"success": True, **public(p)}

    # ---- helpers --------------------------------------------------------------------------

    def _prompt(self, mandate: Mandate, merchant: str, domain: str, category: str, purpose: str, items: list,
                amount_minor: int, currency: str, route: str, used: int, details: dict) -> tuple[str, str]:
        money = format_money(amount_minor, currency)
        lines = [f"Purpose: {purpose}", f"Merchant: {merchant} ({domain}), category {category}",
                 f"Pay with: {ROUTE_LABELS[route]}"]
        if items:
            lines.append("Items: " + "; ".join(
                f"{i['quantity']} × {i['name']}" + (f" @ {format_money(i['unit_minor'], currency)}"
                                                     if "unit_minor" in i else "") for i in items))
        if details.get("flight"):
            lines.append("Flights: " + describe_slices(details["flight"]))
            lines.append("Passengers: " + ", ".join(
                f"{p['given_name']} {p['family_name']} ({p['born_on']})" for p in details["passengers"]))
        if mandate.monthly_minor is not None:
            lines.append(f"This month: {format_money(used, currency)} of {format_money(mandate.monthly_minor, currency)} "
                         "used before this purchase")
        lines.append("Mode: " + ("LIVE — real money" if mandate.live_enabled else "test mode (no real money)"))
        lines.append("Approve only if you want Vixi to spend this amount now. Card details never enter the chat.")
        return f"Pay up to {money} at {merchant}", "\n".join(lines)

    def _next_step(self, p: Purchase) -> str:
        if p.route == "card":
            return ("Go to the checkout on https://" + p.domain + ", call browser_vault action=list and fill the saved "
                    "card bound to that site with browser_vault action=fill. Never type card numbers yourself. "
                    "Do not place an order above the approved amount. Then call payments_complete with the "
                    "order number and the final amount (or payments_cancel if you don't buy).")
        return ("Create the Stripe Link spend request for at most the approved amount on this merchant, then call "
                "payments_complete with the order number and final amount (or payments_cancel).")

    def _duffel_offer(self, offer_id: str, raw_passengers: Any, mandate: Mandate):
        client = self._duffel()
        if client is None:
            raise PaymentsError("flight booking is not set up (DUFFEL_ACCESS_TOKEN is missing)")
        if not client.test_mode and not mandate.live_enabled:
            raise PaymentsError("the Duffel token is a live token, but live payments are off; use a duffel_test_ "
                                "token or ask the owner to turn on live mode")
        try:
            offer = client.offer(offer_id)
        except DuffelError as exc:
            raise PaymentsError(f"could not read the offer: {exc} Search again.") from None
        slots = offer.get("passengers") or []
        if not isinstance(raw_passengers, list) or len(raw_passengers) != len(slots):
            raise PaymentsError(f"this offer is for {len(slots)} passenger(s); give exactly that many passengers")
        passengers = []
        for slot, raw in zip(slots, raw_passengers):
            if not isinstance(raw, dict):
                raise PaymentsError("each passenger is an object")
            entry = {
                "id": slot.get("id"),
                "given_name": _text(raw, "given_name", 60), "family_name": _text(raw, "family_name", 60),
                "born_on": _text(raw, "born_on", 10), "gender": _text(raw, "gender", 1).lower(),
                "title": _text(raw, "title", 4).lower(), "email": _text(raw, "email", 120),
                "phone_number": _text(raw, "phone_number", 20),
            }
            if not _DATE.match(entry["born_on"]):
                raise PaymentsError("born_on must be YYYY-MM-DD")
            if entry["gender"] not in ("m", "f"):
                raise PaymentsError("gender must be m or f (Duffel's values)")
            if entry["title"] not in ("mr", "ms", "mrs", "miss", "dr"):
                raise PaymentsError("title must be one of mr, ms, mrs, miss, dr")
            if not entry["phone_number"].startswith("+"):
                raise PaymentsError("phone_number must be in international format, starting with +")
            passengers.append(entry)
        return client, offer, passengers

    def _book(self, p: Purchase, client: DuffelClient, offer: dict, passengers: list) -> dict[str, Any]:
        try:
            order = client.create_order(offer, passengers)
        except DuffelError as exc:
            failed = self.ledger.transition(p.id, expect=("approved",), status="failed", reason=f"Booking failed: {exc}")
            return {"success": False, "error_type": "booking_failed", **public(failed or p)}
        try:
            charged = to_minor(order.get("total_amount"), currency_code(order.get("total_currency")))
            same_currency = currency_code(order.get("total_currency")) == p.currency
        except MandateError:
            charged, same_currency = None, False
        reference = str(order.get("booking_reference") or order.get("id") or "")[:200]
        if charged is None or not same_currency or charged > p.amount_minor:
            self.ledger.note(p.id, "order_mismatch", {"order_id": order.get("id"), "total": order.get("total_amount"),
                                                       "currency": order.get("total_currency")})
            failed = self.ledger.transition(
                p.id, expect=("approved",), status="failed", reference=reference or None,
                reason="Duffel's order total does not match the approval. Check the booking in Duffel.")
            return {"success": False, "error_type": "order_mismatch", **public(failed or p)}
        details = dict(p.details, order_id=order.get("id"))
        done = self.ledger.transition(p.id, expect=("approved",), status="completed", final_minor=charged,
                                      reference=reference, details=details)
        return {"success": True, **public(done or p),
                "next": "Tell the user the booking reference. Changes or refunds go through the airline/Duffel."}
