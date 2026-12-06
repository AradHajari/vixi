"""Minimal Duffel Flights client: search offers, re-read one offer, book it from the Duffel balance.

Only the three calls the payments flow needs. Booking is never exposed as a tool: the plugin calls
``create_order`` itself, after the user approved that exact offer, price and passenger list.
Test mode is a ``duffel_test_`` token; a live token is refused unless the owner enabled live mode.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any, Optional

DUFFEL_API = "https://api.duffel.com"
DUFFEL_VERSION = "v2"
TIMEOUT = 30


class DuffelError(Exception):
    """A Duffel call failed; the message is safe to show (no token, no raw body beyond Duffel's own errors)."""


def is_test_token(token: str) -> bool:
    return token.startswith("duffel_test_")


class DuffelClient:
    def __init__(self, token: str, *, base_url: str = DUFFEL_API, timeout: float = TIMEOUT):
        if not token:
            raise DuffelError("DUFFEL_ACCESS_TOKEN is not set")
        self._token = token
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    @property
    def test_mode(self) -> bool:
        return is_test_token(self._token)

    def _request(self, method: str, path: str, body: Optional[dict] = None) -> dict[str, Any]:
        data = json.dumps({"data": body}).encode() if body is not None else None
        req = urllib.request.Request(self.base_url + path, data=data, method=method, headers={
            "Authorization": f"Bearer {self._token}", "Duffel-Version": DUFFEL_VERSION,
            "Accept": "application/json", "Content-Type": "application/json", "User-Agent": "Vixi",
        })
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                payload = json.loads(resp.read() or b"{}")
        except urllib.error.HTTPError as exc:
            raise DuffelError(_error_text(exc)) from None
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise DuffelError(f"Duffel could not be reached ({type(exc).__name__}).") from None
        except ValueError:
            raise DuffelError("Duffel answered with something that is not JSON.") from None
        if not isinstance(payload, dict) or not isinstance(payload.get("data"), dict):
            raise DuffelError("Duffel answered without data.")
        return payload["data"]

    def search(self, slices: list[dict], adults: int, cabin_class: str) -> dict[str, Any]:
        return self._request("POST", "/air/offer_requests?return_offers=true&supplier_timeout=20000", {
            "slices": slices, "passengers": [{"type": "adult"} for _ in range(adults)], "cabin_class": cabin_class,
        })

    def offer(self, offer_id: str) -> dict[str, Any]:
        if not offer_id.startswith("off_") or not offer_id.replace("_", "").isalnum():
            raise DuffelError("offer id must look like off_…")
        return self._request("GET", f"/air/offers/{offer_id}")

    def create_order(self, offer: dict[str, Any], passengers: list[dict[str, Any]]) -> dict[str, Any]:
        return self._request("POST", "/air/orders", {
            "type": "instant", "selected_offers": [offer["id"]], "passengers": passengers,
            "payments": [{"type": "balance", "amount": offer["total_amount"], "currency": offer["total_currency"]}],
        })


def _error_text(exc: urllib.error.HTTPError) -> str:
    try:
        body = json.loads(exc.read() or b"{}")
    except (OSError, ValueError):  # an unreadable or non-JSON error body
        body = {}
    errors = body.get("errors") if isinstance(body, dict) else None
    messages = [str(e.get("message") or e.get("title") or "") for e in errors or [] if isinstance(e, dict)] \
        if isinstance(errors, list) else []
    detail = "; ".join(m for m in messages if m)[:400]
    if exc.code in (401, 403):
        return "Duffel refused the access token (check DUFFEL_ACCESS_TOKEN)."
    return f"Duffel answered {exc.code}" + (f": {detail}" if detail else ".")


def summarize_offer(offer: dict[str, Any]) -> dict[str, Any]:
    """What the model and the approval prompt see of an offer."""
    slices = []
    for sl in offer.get("slices") or []:
        segments = []
        for seg in sl.get("segments") or []:
            carrier = (seg.get("marketing_carrier") or {}).get("iata_code") or ""
            segments.append({
                "from": (seg.get("origin") or {}).get("iata_code"), "to": (seg.get("destination") or {}).get("iata_code"),
                "departs": seg.get("departing_at"), "arrives": seg.get("arriving_at"),
                "flight": f"{carrier} {seg.get('marketing_carrier_flight_number') or ''}".strip(),
            })
        slices.append({"from": (sl.get("origin") or {}).get("iata_code"),
                       "to": (sl.get("destination") or {}).get("iata_code"),
                       "duration": sl.get("duration"), "segments": segments})
    return {
        "offer_id": offer.get("id"), "total": offer.get("total_amount"), "currency": offer.get("total_currency"),
        "airline": (offer.get("owner") or {}).get("name"), "expires_at": offer.get("expires_at"),
        "passenger_ids": [p.get("id") for p in offer.get("passengers") or []], "slices": slices,
    }


def describe_slices(summary: dict[str, Any]) -> str:
    parts = []
    for sl in summary.get("slices") or []:
        flights = ", ".join(f"{s['flight']} {s['from']}→{s['to']} {s['departs']}" for s in sl.get("segments") or [])
        parts.append(flights)
    return " | ".join(parts)
