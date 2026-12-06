"""``pre_tool_call`` guard: no card is spent without an approved purchase that covers it.

* ``browser_vault action=fill`` of a **payment card**: allowed only while an approved ``card`` purchase
  exists for the card's own bound site. In test mode the card must also be a Stripe test card
  (read server-side from the local vault; the number never leaves this function). Upstream's own
  "fill this card?" confirmation still follows; this guard only adds the mandate.
* ``terminal`` running ``link-cli spend-request create``: allowed only for an approved ``stripe_link``
  purchase on that merchant with at least that amount.

Everything else passes untouched. The guard is fast (local reads only), because ``pre_tool_call`` is
timeout-bounded and fails closed.
"""

from __future__ import annotations

import logging
import re
import shlex
from typing import Any, Callable, Optional
from urllib.parse import urlsplit

from .mandate import MandateError, merchant_domain

logger = logging.getLogger(__name__)

# Stripe's documented test card numbers (https://docs.stripe.com/testing). Nothing else counts as a
# test card, so test mode can never spend a real card.
STRIPE_TEST_CARDS = frozenset({
    "4242424242424242", "4000056655665556", "5555555555554444", "2223003122003222", "5200828282828210",
    "5105105105105100", "378282246310005", "371449635398431", "6011111111111117", "6011000990139424",
    "3056930009020004", "36227206271667", "3566002020360505", "6200000000000005",
    "4000002500003155", "4000002760003184", "4000000000003220", "4000000000000002", "4000000000009995",
    "4000000000000069", "4000000000000127", "4000000000000119",
})


def _block(message: str) -> dict[str, str]:
    return {"action": "block", "message": message}


def _card_host(meta: Any) -> list[str]:
    origins = list(getattr(meta, "allowed_origins", None) or []) or (
        [str(meta.origin)] if getattr(meta, "origin", None) else [])
    hosts = []
    for origin in origins:
        host = (urlsplit(origin).hostname or "").lower()
        if host:
            hosts.append(host)
    return hosts


class Guard:
    def __init__(self, payments_fn: Callable[[], Any], *, live_enabled: Callable[[], bool],
                 vault_lookup: Optional[Callable[[str], Any]] = None,
                 card_number: Optional[Callable[[str], Optional[str]]] = None):
        self._payments = payments_fn
        self._live = live_enabled
        self._lookup = vault_lookup or _vault_meta
        self._card_number = card_number or _local_card_number

    def __call__(self, tool_name: str = "", args: Any = None, **kwargs: Any) -> Optional[dict[str, str]]:
        try:
            args = args if isinstance(args, dict) else {}
            if tool_name == "browser_vault" and str(args.get("action") or "") == "fill":
                return self._vault_fill(str(args.get("handle") or ""))
            if tool_name == "terminal" and "link-cli" in str(args.get("command") or ""):
                return self._link(str(args.get("command") or ""))
        except Exception:
            logger.warning("vixi-payments guard failed; blocking to be safe", exc_info=True)
            return _block("BLOCKED: the payments guard could not check this action.")
        return None

    def _vault_fill(self, handle: str) -> Optional[dict[str, str]]:
        try:
            meta = self._lookup(handle)
        except LookupError as exc:  # locked manager: the item's kind is unknown
            return _block(f"BLOCKED: {exc} Unlock it first with browser_vault action=unlock, then fill again.")
        if meta is None or getattr(meta, "kind", "") != "payment":
            return None
        hosts = _card_host(meta)
        purchase = next((p for p in (self._payments().approved_card_purchase(h) for h in hosts) if p), None)
        if purchase is None:
            return _block("BLOCKED: filling a payment card needs an approved purchase for this site. Call "
                          "payments_request first (merchant, merchant_url, amount, purpose); the user approves it.")
        if not self._live():
            number = self._card_number(handle)
            if number is None or re.sub(r"\D", "", number) not in STRIPE_TEST_CARDS:
                return _block("BLOCKED: payments are in test mode, and this saved card is not a Stripe test card. "
                              "The owner has to turn on live payments before a real card can be used.")
        self._payments().ledger.note(purchase.id, "card_fill_allowed", {"handle": handle})
        return None

    def _link(self, command: str) -> Optional[dict[str, str]]:
        try:
            words = shlex.split(command)
        except ValueError:
            words = command.split()
        if "spend-request" not in words or "create" not in words:
            return None
        def flag(name: str) -> Optional[str]:
            for i, word in enumerate(words):
                if word == name and i + 1 < len(words):
                    return words[i + 1]
                if word.startswith(name + "="):
                    return word.split("=", 1)[1]
            return None
        amount, url = flag("--amount"), flag("--merchant-url")
        try:
            cents = int(str(amount))
            domain = merchant_domain(url)
        except (TypeError, ValueError, MandateError):
            return _block("BLOCKED: a Stripe Link spend request needs --amount (cents) and --merchant-url so it "
                          "can be checked against an approved purchase.")
        if self._payments().approved_link_purchase(domain, cents, "USD") is None:
            return _block("BLOCKED: no approved purchase covers this Stripe Link spend. Call payments_request "
                          "with route=stripe_link (USD) first; the user approves it.")
        return None


def _vault_meta(handle: str) -> Any:
    from agent.vault_backends.base import UnlockRequired, backend_for_handle

    backend = backend_for_handle(handle)
    if backend is None:
        return None
    try:
        return backend.get_meta(handle)
    except UnlockRequired:
        raise LookupError(f"{backend.display_name} is locked.") from None


def _local_card_number(handle: str) -> Optional[str]:
    """Card number of a card in Hermes's own vault (``vault_…``); ``None`` for any other source."""
    if not handle.startswith("vault_"):
        return None
    from agent.vault_store import get_vault_store

    secret = get_vault_store().resolve_secret(handle)
    return str(secret.get("card_number") or "") or None
