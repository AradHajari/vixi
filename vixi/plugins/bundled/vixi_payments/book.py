"""The ledger page's data and its limit edits (the desktop "Payments" page, ``dashboard/plugin_api.py``).

The page is the user's own screen: it reads the same ledger and settings the agent tools use, and an
edit of a limit there is the user's own click, written to the plugin's settings (the same values the
Settings → Plugins screen shows). The page cannot turn on live payments; that stays in Settings.
"""

from __future__ import annotations

from datetime import datetime, timezone, UTC
from typing import Any, Mapping, Optional

from .ledger import Ledger, Purchase
from .mandate import CATEGORIES, Mandate, MandateError, domain_matches, format_money, merchant_domain, to_minor

#: The settings the page edits, in the plugin's ``config_schema``.
EDITABLE = ("per_purchase_limit", "monthly_limit", "merchant_limits", "category_limits")


def _iso(ts: Optional[float]) -> Optional[str]:
    return None if ts is None else datetime.fromtimestamp(ts, UTC).isoformat(timespec="seconds")


def _row(p: Purchase) -> dict[str, Any]:
    out = {
        "id": p.id, "created_at": _iso(p.created_at), "status": p.status, "route": p.route,
        "merchant": p.merchant, "domain": p.domain, "category": p.category, "purpose": p.purpose,
        "amount": format_money(p.amount_minor, p.currency),
        "charged": None if p.final_minor is None else format_money(p.final_minor, p.currency),
        "reference": p.reference, "receipt_url": p.receipt_url, "reason": p.reason,
        "approved_until": _iso(p.expires_at) if p.status == "approved" else None,
    }
    return out


def _bar(spent: int, cap: Optional[int], currency: str) -> dict[str, Any]:
    return {
        "spent": format_money(spent, currency),
        "limit": None if cap is None else format_money(cap, currency),
        "left": None if cap is None else format_money(max(0, cap - spent), currency),
        "fraction": None if not cap else min(1.0, spent / cap),
        "blocked": cap == 0,
    }


def _plain(minor: Optional[int], mandate: Mandate) -> str:
    """A limit as the user types it ('150' / '12.50'), '' for none."""
    if minor is None:
        return ""
    text = format_money(minor, mandate.currency).rsplit(" ", 1)[0].replace(",", "")
    return text.removesuffix(".00")


def overview(ledger: Ledger, mandate: Mandate, *, limit: int = 100) -> dict[str, Any]:
    """Limits, this month's spend against each, and the latest purchases."""
    ledger.expire_stale()
    usage = ledger.usage(currency=mandate.currency)
    cur = mandate.currency
    merchants = [
        {"domain": key, **_bar(sum(v for d, v in usage.merchant_minor.items() if domain_matches(d, key)), cap, cur)}
        for key, cap in sorted(mandate.merchant_monthly_minor.items())
    ]
    categories = [
        {"category": key, **_bar(usage.category_minor.get(key, 0), cap, cur)}
        for key, cap in sorted(mandate.category_monthly_minor.items())
    ]
    return {
        "mode": "live" if mandate.live_enabled else "test",
        "currency": cur,
        "month": _bar(usage.month_minor, mandate.monthly_minor, cur),
        "per_purchase_limit": None if mandate.per_purchase_minor is None
        else format_money(mandate.per_purchase_minor, cur),
        "merchants": merchants,
        "categories": categories,
        "category_choices": list(CATEGORIES),
        "settings": {
            "per_purchase_limit": _plain(mandate.per_purchase_minor, mandate),
            "monthly_limit": _plain(mandate.monthly_minor, mandate),
            "merchant_limits": {k: _plain(v, mandate) for k, v in sorted(mandate.merchant_monthly_minor.items())},
            "category_limits": {k: _plain(v, mandate) for k, v in sorted(mandate.category_monthly_minor.items())},
        },
        "purchases": [_row(p) for p in ledger.recent(limit)],
    }


def validate_limits(body: Any, currency: str) -> dict[str, Any]:
    """The page's edit as the settings to write; raises :class:`MandateError` with a message for the
    user. Amounts stay strings as typed (the settings' type); empty means no limit."""
    if not isinstance(body, Mapping):
        raise MandateError("Send the limits as an object.")
    unknown = set(body) - set(EDITABLE)
    if unknown:
        raise MandateError(f"These cannot be changed here: {', '.join(sorted(unknown))}.")
    out: dict[str, Any] = {}

    def amount(value: Any, what: str) -> str:
        text = str(value if value is not None else "").strip()
        if text:
            try:
                to_minor(text, currency)
            except MandateError as exc:
                raise MandateError(f"{what}: {exc}") from None
        return text

    for key, what in (("per_purchase_limit", "Per-purchase limit"), ("monthly_limit", "Monthly limit")):
        if key in body:
            out[key] = amount(body[key], what)
    if "merchant_limits" in body:
        table = body["merchant_limits"] or {}
        if not isinstance(table, Mapping) or len(table) > 100:
            raise MandateError("Merchant limits must be up to 100 merchant → amount pairs.")
        merchants: dict[str, str] = {}
        for raw, value in table.items():
            domain = merchant_domain(raw)
            text = amount(value, domain)
            if not text:
                raise MandateError(f"Give {domain} an amount, or remove it.")
            merchants[domain] = text
        out["merchant_limits"] = merchants
    if "category_limits" in body:
        table = body["category_limits"] or {}
        if not isinstance(table, Mapping):
            raise MandateError("Category limits must be category → amount pairs.")
        categories: dict[str, str] = {}
        for raw, value in table.items():
            name = str(raw or "").strip().lower()
            if name not in CATEGORIES:
                raise MandateError(f"Unknown category {raw!r}.")
            text = amount(value, name)
            if not text:
                raise MandateError(f"Give {name} an amount, or remove it.")
            categories[name] = text
        out["category_limits"] = categories
    return out
