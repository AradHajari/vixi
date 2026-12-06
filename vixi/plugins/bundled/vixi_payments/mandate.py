"""Spending mandate: the limits the user sets, money in integer minor units, merchant domains.

Pure Python (no Hermes imports) so the rules are testable on their own. Amounts are never floats:
a user's "12.50" becomes 1250 minor units of the mandate currency, and a purchase in another
currency is refused rather than converted (no exchange rate is trusted to decide a limit).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any, Mapping, Optional
from urllib.parse import urlsplit

# ISO 4217 minor-unit exponents that are not 2.
_EXPONENTS = {
    "BIF": 0, "CLP": 0, "DJF": 0, "GNF": 0, "ISK": 0, "JPY": 0, "KMF": 0, "KRW": 0, "PYG": 0,
    "RWF": 0, "UGX": 0, "VND": 0, "VUV": 0, "XAF": 0, "XOF": 0, "XPF": 0,
    "BHD": 3, "IQD": 3, "JOD": 3, "KWD": 3, "LYD": 3, "OMR": 3, "TND": 3,
}
_CURRENCY_RE = re.compile(r"^[A-Z]{3}$")

CATEGORIES = (
    "groceries", "food_delivery", "restaurants", "travel", "transport", "shopping", "electronics",
    "subscriptions", "software", "entertainment", "utilities", "health", "education", "gifts", "other",
)


class MandateError(ValueError):
    """A value the mandate cannot accept (bad amount, currency, domain)."""


def currency_code(value: Any) -> str:
    code = str(value or "").strip().upper()
    if not _CURRENCY_RE.match(code):
        raise MandateError(f"currency must be a 3-letter ISO code, got {value!r}")
    return code


def exponent(currency: str) -> int:
    return _EXPONENTS.get(currency_code(currency), 2)


def to_minor(amount: Any, currency: str) -> int:
    """'12.5' USD -> 1250. Refuses negatives, NaN and more decimals than the currency has."""
    if isinstance(amount, bool):
        raise MandateError("amount must be a number")
    try:
        value = Decimal(str(amount).strip())
    except (InvalidOperation, ValueError):
        raise MandateError(f"amount must be a number, got {amount!r}") from None
    if not value.is_finite() or value < 0:
        raise MandateError(f"amount must be zero or more, got {amount!r}")
    scaled = value.scaleb(exponent(currency))
    if scaled != scaled.to_integral_value():
        raise MandateError(f"{amount} has more decimals than {currency_code(currency)} allows")
    return int(scaled)


def format_money(minor: int, currency: str) -> str:
    exp = exponent(currency)
    value = Decimal(int(minor)).scaleb(-exp)
    return f"{value:,.{exp}f} {currency_code(currency)}"


def merchant_domain(url_or_host: Any) -> str:
    """'https://www.Amazon.com/cart' -> 'amazon.com'. Only https sites (or a bare host) are accepted."""
    raw = str(url_or_host or "").strip()
    if not raw:
        raise MandateError("merchant_url is required")
    if "://" not in raw:
        raw = "https://" + raw
    parts = urlsplit(raw)
    if parts.scheme != "https":
        raise MandateError("merchant_url must be an https:// address")
    host = (parts.hostname or "").lower().rstrip(".")
    if not host or "." not in host or not re.fullmatch(r"[a-z0-9.-]+", host):
        raise MandateError(f"merchant_url has no usable host: {url_or_host!r}")
    return host.removeprefix("www.")


def domain_matches(host: str, domain: str) -> bool:
    """True when *host* is *domain* or one of its subdomains (pay.amazon.com is amazon.com)."""
    host = host.removeprefix("www.")
    return host == domain or host.endswith("." + domain)


@dataclass(frozen=True)
class Mandate:
    """The user's limits, in minor units of ``currency``. ``None`` means "no limit of this kind"."""

    currency: str = "USD"
    per_purchase_minor: Optional[int] = None
    monthly_minor: Optional[int] = None
    merchant_monthly_minor: Mapping[str, int] = field(default_factory=dict)
    category_monthly_minor: Mapping[str, int] = field(default_factory=dict)
    live_enabled: bool = False
    approval_minutes: int = 30

    @classmethod
    def from_settings(cls, get: Any) -> Mandate:
        """Build from plugin settings; ``get(key, default)`` is ``ctx.get_config``."""
        currency = currency_code(get("currency", "USD") or "USD")

        def limit(key: str, default: Any) -> Optional[int]:
            raw = get(key, default)
            if raw is None or str(raw).strip() == "":
                return None
            return to_minor(raw, currency)

        def table(key: str, normalize) -> dict[str, int]:
            raw = get(key, {}) or {}
            if not isinstance(raw, Mapping):
                raise MandateError(f"{key} must be a mapping")
            return {normalize(k): to_minor(v, currency) for k, v in raw.items()}

        def category(name: Any) -> str:
            value = str(name or "").strip().lower()
            if value not in CATEGORIES:
                raise MandateError(f"unknown category {name!r} in category_limits")
            return value

        minutes = int(get("approval_minutes", 30) or 30)
        return cls(
            currency=currency,
            per_purchase_minor=limit("per_purchase_limit", "100"),
            monthly_minor=limit("monthly_limit", "300"),
            merchant_monthly_minor=table("merchant_limits", merchant_domain),
            category_monthly_minor=table("category_limits", category),
            live_enabled=get("live_enabled", False) is True,
            approval_minutes=max(5, min(minutes, 24 * 60)),
        )

    def merchant_limit(self, domain: str) -> Optional[tuple[str, int]]:
        """The most specific merchant limit covering *domain*, as ``(key, minor)``."""
        best = None
        for key, minor in self.merchant_monthly_minor.items():
            if domain_matches(domain, key) and (best is None or len(key) > len(best[0])):
                best = (key, minor)
        return best

    def summary(self) -> dict[str, Any]:
        def show(minor: Optional[int]) -> Optional[str]:
            return None if minor is None else format_money(minor, self.currency)

        return {
            "currency": self.currency,
            "per_purchase_limit": show(self.per_purchase_minor),
            "monthly_limit": show(self.monthly_minor),
            "merchant_monthly_limits": {k: show(v) for k, v in self.merchant_monthly_minor.items()},
            "category_monthly_limits": {k: show(v) for k, v in self.category_monthly_minor.items()},
            "mode": "live" if self.live_enabled else "test",
            "approval_valid_minutes": self.approval_minutes,
        }


@dataclass(frozen=True)
class Usage:
    """This month's committed spend (pending, approved and completed purchases)."""

    month_minor: int = 0
    merchant_minor: Mapping[str, int] = field(default_factory=dict)
    category_minor: Mapping[str, int] = field(default_factory=dict)


def check(mandate: Mandate, *, amount_minor: int, currency: str, domain: str, category: str,
          usage: Usage) -> Optional[str]:
    """``None`` when the purchase fits every limit, else the reason (shown to the model and the user)."""
    money = lambda m: format_money(m, mandate.currency)
    if currency_code(currency) != mandate.currency:
        return (f"Your spending limits are in {mandate.currency}; this purchase is in {currency_code(currency)}. "
                "Ask the merchant for a price in your limit currency, or change the limit currency in settings.")
    if amount_minor <= 0:
        return "The amount must be more than zero."
    if mandate.per_purchase_minor is not None and amount_minor > mandate.per_purchase_minor:
        return f"{money(amount_minor)} is above your per-purchase limit of {money(mandate.per_purchase_minor)}."
    if mandate.monthly_minor is not None and usage.month_minor + amount_minor > mandate.monthly_minor:
        left = max(0, mandate.monthly_minor - usage.month_minor)
        return (f"{money(amount_minor)} would go over your monthly limit of {money(mandate.monthly_minor)} "
                f"({money(left)} left this month).")
    merchant = mandate.merchant_limit(domain)
    if merchant is not None:
        key, cap = merchant
        if cap == 0:
            return f"Purchases from {key} are blocked by your spending settings."
        used = sum(v for d, v in usage.merchant_minor.items() if domain_matches(d, key))
        if used + amount_minor > cap:
            return (f"{money(amount_minor)} would go over your monthly limit of {money(cap)} for {key} "
                    f"({money(max(0, cap - used))} left).")
    cap = mandate.category_monthly_minor.get(category)
    if cap is not None:
        if cap == 0:
            return f"Purchases in the '{category}' category are blocked by your spending settings."
        used = usage.category_minor.get(category, 0)
        if used + amount_minor > cap:
            return (f"{money(amount_minor)} would go over your monthly '{category}' limit of {money(cap)} "
                    f"({money(max(0, cap - used))} left).")
    return None
