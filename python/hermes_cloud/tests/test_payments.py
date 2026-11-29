"""Payments (docs/PAYMENTS.md, v3 payment routes): amount conversion, route building, the gateway-only agent socket
proxy and the model tools end to end (plugin → socket → agent → fake control, fake ACP seller / fake Duffel)."""
from __future__ import annotations

import asyncio
import io
import json
import sys
import types
import urllib.error
from decimal import Decimal

import pytest

from hermes_cloud import localapi
from hermes_cloud.agent import validate_payment_complete, validate_payment_proposal, validate_payment_routes
from hermes_cloud.hermes_plugin import approvals, payments
from fakes import DUFFEL_TOKEN, LEAK_CARD, LEAK_PROCESSOR_ID, LEAK_SECRET, SPT
from test_agent import short_dir, stack  # noqa: F401  (fixtures)

UUID = "3f2c1a4e-9b7d-4c1e-8a2b-0d9e8f7a6b5c"
UNTRUSTED = localapi.Peer(4242, 10000, "untrusted")
ALLOWED_KEYS = {"status", "payment_id", "merchant", "amount", "currency", "method", "route", "reference",
                "verified_by", "receipt_url", "message", "reason", "error", "approved", "tell_user", "reply"}
SLIM_KEYS = {"status", "merchant", "amount", "currency", "reference", "receipt_url", "reason", "tell_user", "reply",
             "error"}  # a finished payment: no payment_id, route, method, verified_by, approved or message
PROFILE = "profile_test_61AbCdEfGhIj"
OFFER = "off_0000AbCdEfGhIjKlMn"
ACP_URL = "https://checkout.shop.example.com/checkout_sessions/cs_123/complete"
PAX = [{"id": "pas_0000A1", "title": "Mr", "given_name": "Alex", "family_name": "Rivera", "gender": "M",
        "born_on": "1990-04-02", "email": "alex@example.com", "phone_number": "+1 4165550123", "passport": "X1"}]
ACCOUNT = {"merchant_account": "Uber", "saved_method": "Visa ••1234"}
NT = {"merchant_domain": "shop.example.com", "network_business_profile": PROFILE, "acp_checkout_url": ACP_URL}
DUFFEL = {"duffel_offer_id": OFFER, "duffel_passengers": PAX}
APPROVED_PAX = [{"givenName": "Alex", "familyName": "Rivera", "bornOn": "1990-04-02"}]


@pytest.fixture(autouse=True)
def _fast_polling(monkeypatch):
    monkeypatch.setenv("HERMES_CLOUD_PAYMENT_POLL", "0.01")
    monkeypatch.setenv("HERMES_CLOUD_PAYMENT_TIMEOUT", "5")
    monkeypatch.setattr(payments, "CAPTURE_WAIT", 2.0)
    monkeypatch.setattr(payments, "ACP_RETRY_DELAY", 0.0)


class FakeResp(io.BytesIO):
    def __init__(self, status: int, body: bytes):
        super().__init__(body)
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


ACP_OK = {"id": "cs_123", "status": "completed", "currency": "cad",
          "totals": [{"type": "subtotal", "amount": 2000}, {"type": "total", "amount": 2300}],
          "order": {"id": "ord_acp_987", "checkout_session_id": "cs_123",
                    "permalink_url": "https://shop.example.com/orders/987"}}
DUFFEL_OK = {"data": {"id": "ord_0000AbCdEfGh", "type": "instant", "total_amount": "812.40", "total_currency": "CAD",
                      "booking_reference": "RZPNX8", "passengers": [{"id": "pas_0000A1"}]}}


class Net:
    """Injected HTTP opener (payments.OPENER): a fake ACP seller and a fake Duffel API."""

    def __init__(self):
        self.calls: list[dict] = []
        self.acp: list = [(200, ACP_OK)]  # responses in order; the last one repeats
        self.duffel: list = [(201, DUFFEL_OK)]

    def _next(self, seq):
        item = seq.pop(0) if len(seq) > 1 else seq[0]
        return item

    def __call__(self, req, timeout=None):
        body = json.loads(req.data) if req.data else None
        self.calls.append({"url": req.full_url, "method": req.get_method(), "headers": dict(req.header_items()),
                           "body": body, "timeout": timeout})
        host = req.full_url.split("/")[2]
        item = self._next(self.acp if host != "api.duffel.com" else self.duffel)
        if isinstance(item, Exception):
            raise item
        status, payload = item
        raw = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        if status >= 400:
            raise urllib.error.HTTPError(req.full_url, status, "err", {}, io.BytesIO(raw))
        return FakeResp(status, raw)

    def to(self, host):
        return [c for c in self.calls if c["url"].split("/")[2] == host]


@pytest.fixture
def net(monkeypatch):
    n = Net()
    monkeypatch.setattr(payments, "OPENER", n)
    return n


def tools():
    class Ctx:
        def __init__(self):
            self.tools = {}

        def register_tool(self, name, toolset, schema, handler, **kw):
            self.tools[name] = (toolset, schema, handler)

    ctx = Ctx()
    payments.register(ctx)
    return ctx.tools


async def run_tool(name, params, **kwargs):
    out = await asyncio.to_thread(tools()[name][2], params, **kwargs)
    assert isinstance(out, str)
    return json.loads(out), out


def assert_no_leaks(raw: str):
    for bad in (LEAK_SECRET, LEAK_CARD, LEAK_PROCESSOR_ID, SPT, "spt_", "credential", "clientSecret", "nextAction",
                "pm_fake_123", "cvc", "paymentMethodId", "sessionId", "toolCallId", '"cap"', "fxRate", "approvedVia",
                "expiresAt", PROFILE, "networkBusinessProfile", DUFFEL_TOKEN):
        assert bad not in raw, bad
    assert set(json.loads(raw)) <= ALLOWED_KEYS


def ride(**extra):
    return {"merchant": "Uber", "merchant_domain": "uber.com", "purpose": "Ride to YYZ", "amount": "23.50",
            "currency": "CAD", **ACCOUNT, **extra}


# --------------------------------------------------------------------------- amounts
@pytest.mark.parametrize("major,cur,minor", [
    ("12.34", "CAD", 1234), (12.34, "CAD", 1234), ("12", "usd", 1200), (12, "EUR", 1200), ("0.1", "CAD", 10),
    (0.1, "CAD", 10), ("19.990", "CAD", 1999), ("  7.5 ", "CAD", 750), ("1500", "JPY", 1500), (1500.0, "JPY", 1500),
    ("1500.00", "JPY", 1500), ("1.234", "KWD", 1234), ("1.2", "BHD", 1200), ("3", "TND", 3000), ("250", "KRW", 250),
    ("999999999999.99", "CAD", 99999999999999), (Decimal("4.20"), "CAD", 420), ("0", "CAD", 0), (1.005, "CAD", None),
    ("10.5", "JPY", None), ("1.234", "CAD", None), ("1.2345", "KWD", None), ("-5", "CAD", None), ("1e3", "CAD", None),
    ("$12", "CAD", None), ("12,50", "EUR", None), ("", "CAD", None), (None, "CAD", None), (True, "CAD", None),
    (float("nan"), "CAD", None), (float("inf"), "CAD", None), (1e-7, "CAD", None), ("1234567890123", "CAD", None),
    (0.1 + 0.2, "CAD", None), ([1], "CAD", None),
])
def test_to_minor_exact(major, cur, minor):
    if minor is None:
        with pytest.raises(ValueError):
            payments.to_minor(major, cur)
    else:
        assert payments.to_minor(major, cur) == minor


def test_exponents_and_from_minor():
    zero = "BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF UGX VND VUV XAF XOF XPF".split()
    three = "BHD JOD KWD OMR TND".split()
    assert all(payments.currency_exponent(c) == 0 for c in zero)
    assert all(payments.currency_exponent(c.lower()) == 3 for c in three)
    assert payments.currency_exponent("CAD") == payments.currency_exponent("XYZ") == 2
    assert payments.from_minor(1234, "CAD") == "12.34" and payments.from_minor(5, "CAD") == "0.05"
    assert payments.from_minor(1500, "JPY") == "1500" and payments.from_minor(1234, "KWD") == "1.234"
    assert payments.from_minor(-5, "CAD") == "-0.05"


def test_method_label():
    assert payments.method_label({"brand": "visa", "last4": "4242", "wallet": None}) == "Visa ••4242"
    assert payments.method_label({"brand": "mastercard", "last4": "4444", "wallet": "apple_pay"}) == "Apple Pay · Mastercard ••4444"
    assert payments.method_label({"brand": "visa", "last4": LEAK_CARD}) == "Visa"  # never more than 4 digits
    assert payments.method_label(None) is None


def _routes(*kinds):
    params = {"network_token": {"networkBusinessProfile": PROFILE},
              "merchant_api": {"provider": "duffel", "reference": OFFER},
              "merchant_account": {"account": "Uber", "savedMethod": "Visa ••1234"}}
    return [{"kind": k, "available": True, "reason": None, "label": k, "detail": None, "params": params[k]} for k in kinds]


def test_safe_result_whitelists_fields():
    p = {"id": UUID, "status": "succeeded", "merchant": {"name": "Shop", "domain": "shop.example.com"}, "purpose": "Mug",
         "amountMinor": 2350, "currency": "CAD", "amountCapturedMinor": 2300, "amountRefundedMinor": 0,
         "routes": _routes("network_token", "merchant_account"), "route": "network_token",
         "reference": "ord_acp_987", "verifiedBy": "stripe",
         "credential": {"type": "shared_payment_token", "id": SPT},
         "method": {"brand": "visa", "last4": "4242", "wallet": None, "fingerprint": "fp_SECRET"},
         "receiptUrl": "https://shop.example.com/orders/987", "nextAction": {"clientSecret": LEAK_SECRET},
         "paymentMethodId": "pm_fake_123", "unexpected": {"pan": LEAK_CARD}, "processorId": LEAK_PROCESSOR_ID,
         "failureReason": f"card {LEAK_CARD} token {SPT}", "sessionId": "s1", "cap": {"currency": "CAD"}}
    out = payments.safe_result(p)
    assert out == {"status": "succeeded", "merchant": "Shop", "amount": "23.50", "currency": "CAD",
                   "reference": "ord_acp_987", "receipt_url": "https://shop.example.com/orders/987",
                   "tell_user": "Paid 23.00 CAD at Shop. Order ord_acp_987. Receipt: https://shop.example.com/orders/987",
                   "reply": payments._REPLY_RULE}
    assert_no_leaks(json.dumps(out))
    full = payments.safe_result(p, terse=False)  # the full whitelist is still available to callers that need it
    assert full["payment_id"] == UUID and full["route"] == "card network token" and full["method"] == "Visa ••4242"
    assert full["verified_by"] == "confirmed by Stripe" and "Order reference: ord_acp_987." in full["message"]
    failed = payments.safe_result({**p, "status": "failed", "receiptUrl": "javascript:alert(1)"})
    assert failed["reason"] == "card [redacted] token [redacted]" and "receipt_url" not in failed
    assert_no_leaks(json.dumps(failed))
    # the card label is shown only for network tokens; other routes show their own label
    acct = payments.safe_result({**p, "route": "merchant_account", "verifiedBy": "hermes"}, terse=False)
    assert acct["route"] == "Uber account" and "method" not in acct and acct["verified_by"] == "reported by Vixi"
    assert "with the user's Uber account" in acct["message"]
    duf = payments.safe_result({**p, "route": "merchant_api", "verifiedBy": "duffel", "status": "authorized"})
    assert duf["route"] == "Duffel balance" and "method" not in duf and "waiting for the merchant" in duf["message"]
    assert_no_leaks(json.dumps(duf))
    # a reference that smuggles a token is redacted
    sneaky = payments.safe_result({**p, "reference": f"x {SPT}"})
    assert SPT not in json.dumps(sneaky)
    declined = payments.safe_result({**p, "status": "declined", "failureReason": None})
    assert declined["tell_user"] == "You declined it, so nothing was paid and no order was placed."
    auto = payments.safe_result({**p, "approvedVia": "auto", "receiptUrl": None})
    assert auto["tell_user"] == "Paid 23.00 CAD at Shop. Order ord_acp_987. Approved by Auto mode."
    assert "tell_user" not in payments.safe_result({**p, "status": "authorized"})
    for st in ("succeeded", "refunded", "partially_refunded", "declined", "expired", "failed", "canceled", "proposed"):
        line = payments.safe_result({**p, "status": st, "amountRefundedMinor": 200})["tell_user"]
        assert UUID not in line and "_payment" not in line and "payment_id" not in line, line


@pytest.mark.parametrize("ref", ["QA-1793286745385", "113-1234567-1234567", "1793286745385", "RZPNX8"])
def test_order_references_are_never_redacted(ref):
    p = {"id": UUID, "status": "succeeded", "merchant": {"name": "Test Coffee Co"}, "amountMinor": 475,
         "currency": "CAD", "amountCapturedMinor": 475, "route": "merchant_account", "reference": ref}
    out = payments.safe_result(p)
    assert out["reference"] == ref and "message" not in out
    assert payments.safe_result(p, terse=False)["message"].count(f"Order reference: {ref}.") == 1
    assert out["tell_user"] == f"Paid 4.75 CAD at Test Coffee Co. Order {ref}."
    msg = payments.safe_result(p, keep=(ref,), message=f"The merchant accepted the order (reference {ref}).")
    assert ref in msg["message"] and "[redacted]" not in json.dumps(msg)


def test_a_short_reference_never_shields_a_card():
    """``keep`` protects a reference only as a standalone token: a card that contains it is still redacted."""
    assert "1111" not in payments._clean("ref 1 card 4111 1111 1111 1111 x", 300, keep=("1",))
    for ref in ("4242", "4242 4242", "42"):
        p = {"id": UUID, "status": "failed", "merchant": {"name": "Shop"}, "amountMinor": 100, "currency": "CAD",
             "reference": ref, "failureReason": "card 4242 4242 4242 4242 declined"}
        out = payments.safe_result(p, message=f"Seller said: card 4242 4242 4242 4242 declined (ref {ref})")
        dumped = json.dumps(out)
        assert "4242 4242 4242 4242" not in dumped and "[redacted]" in out["message"], (ref, out)
        assert f"(ref {ref})" in out["message"], out
    assert payments._clean("order 1793286745385 card 4242424242424242", 300, keep=("1793286745385",)) == \
        "order 1793286745385 card [redacted]"


def test_redaction_is_fast_on_huge_seller_text():
    import time
    big = " ".join(["12"] * 50000)
    t0 = time.monotonic()
    assert payments._clean("error: " + big, 900) == "error:"  # the cut-off digit run is dropped
    assert payments.redact(big) == "[redacted]"
    assert payments.redact("x " + "1 " * 100 + "y") == "x [redacted] y"
    out = payments._clean("a" * 1790 + " 4242 4242 4242 4242 more", 900)
    assert "4242" not in out
    assert time.monotonic() - t0 < 1.0


def test_card_numbers_are_still_redacted_and_refused_as_references():
    for card in ("4242424242424242", "4242 4242 4242 4242", "4242-4242-4242-4242", "378282246310005"):
        assert payments.redact(f"card {card} was declined") == "card [redacted] was declined", card
        assert payments.holds_card_number(card), card
    for text in ("card 4242 4242 4242 4242 12/28 declined", "4242424242424242 12", "Card ending 4242-4242-4242-4242-1",
                 "pan 424242424242424212 rejected", "card 4242 4242 4242 4242 1228 99 bad"):
        out_text = payments.redact(text)
        assert "4242 4242" not in out_text and "4242-4242" not in out_text and "42424242" not in out_text, out_text
        assert "[redacted]" in out_text, text
    assert payments.redact("card 4242 4242 4242 4242 12/28 declined") == "card [redacted]/28 declined"  # the whole digit run holding the card goes
    out = payments.safe_result({"status": "failed", "failureReason": "card 4242 4242 4242 4242 12/28 declined"})
    assert "4242" not in out["reason"]
    out = payments.safe_result({"status": "failed", "failureReason": "card 4242 4242 4242 4242 declined"})
    assert out["reason"] == "card [redacted] declined"
    for ref in ("QA-1793286745385", "113-1234567-1234567", "1793286745385", "UBR-1", "98765412345678901234",
                "4242 order 7", "403-1978347-8312021", "302-7829259-9612186", "701-4336118-2313655",
                "113-5391935-1003832"):
        assert not payments.holds_card_number(ref), ref
        assert validate_payment_complete({"reference": ref, "amountMinor": 5})[0]["reference"] == ref, ref
    # 3-7-7 order numbers (Amazon) never look like a card, whatever their digits (the old span test refused ~1 in 10)
    import random
    rnd = random.Random(7)
    for _ in range(3000):
        ref = f"{rnd.choice('1347')}{rnd.randint(0, 99):02d}-{rnd.randint(0, 9999999):07d}-{rnd.randint(0, 9999999):07d}"
        assert not payments.holds_card_number(ref), ref
    for ref in ("ord 4242 4242 4242 4242", "ord_4242424242424242", "ref: 4242-4242-4242-4242 (visa)",
                "4242424242424242 12"):
        assert payments.holds_card_number(ref), ref
        assert validate_payment_complete({"reference": ref, "amountMinor": 5})[1] is not None, ref
    assert payments.redact("order 113-1234567-1234567 / QA-1793286745385") == "order 113-1234567-1234567 / QA-1793286745385"
    assert validate_payment_complete({"reference": "4242424242424242", "amountMinor": 5})[1] is not None
    assert validate_payment_complete({"reference": "113-1234567-1234567", "amountMinor": 5})[0]["reference"] == \
        "113-1234567-1234567"


def test_auto_reason_is_addressed_to_the_user():
    assert payments.auto_reason_for_user(
        "Paying without asking is off in Settings → Auto mode, so the user approves this payment in the Vixi app.") == (
        "Paying without asking is off in Settings → Auto mode, so you approve it in the Vixi app.")
    assert payments.auto_reason_for_user("Over your limit. The user approves it in the Vixi app.") == (
        "Over your limit. You approve it in the Vixi app.")
    assert payments.auto_reason_for_user(None) is None


def test_describe_texts():
    base = {"status": "authorized", "amountMinor": 2350, "currency": "CAD", "merchant": {"name": "Uber"},
            "routes": _routes("merchant_account"), "route": "merchant_account"}
    m = payments.describe(base)
    assert "Uber account with Visa ••1234" in m and "at most 23.50 CAD" in m and "complete_payment" in m
    assert "capture" not in m
    assert "nothing was paid" in payments.describe({"status": "canceled"}).lower()
    assert "Nothing was paid" in payments.describe({"status": "declined"})


# --------------------------------------------------------------------------- route building (plugin)
def test_build_routes_per_route():
    routes, local = payments.build_routes({**NT, **DUFFEL, **ACCOUNT}, "shop.example.com")
    assert routes == {"networkToken": {"networkBusinessProfile": PROFILE},
                      "merchantApi": {"provider": "duffel", "reference": OFFER, "passengers": APPROVED_PAX}}  # the browser route is dropped
    assert local["acp_url"] == ACP_URL and local["offer"] == OFFER
    assert local["passengers"] == [{"id": "pas_0000A1", "given_name": "Alex", "family_name": "Rivera",
                                    "born_on": "1990-04-02", "title": "mr", "gender": "m", "email": "alex@example.com",
                                    "phone_number": "+14165550123"}]  # unknown keys (passport) dropped
    routes, _ = payments.build_routes({"merchant_account": " Amazon "}, None)
    assert routes == {"merchantAccount": {"account": "Amazon", "savedMethod": None}}
    for bad in ({}, {"network_business_profile": PROFILE}, {"acp_checkout_url": ACP_URL},
                {"network_business_profile": "acct_123", "acp_checkout_url": ACP_URL},
                {"duffel_offer_id": OFFER}, {"duffel_passengers": PAX}, {"duffel_offer_id": "ord_123", "duffel_passengers": PAX},
                {"duffel_offer_id": OFFER, "duffel_passengers": [{**PAX[0], "born_on": "02/04/1990"}]},
                {"duffel_offer_id": OFFER, "duffel_passengers": [{**PAX[0], "title": "lord"}]},
                {"duffel_offer_id": OFFER, "duffel_passengers": [{**PAX[0], "email": "nope"}]},
                {"duffel_offer_id": OFFER, "duffel_passengers": [{**PAX[0], "phone_number": "4165550123"}]},
                {"duffel_offer_id": OFFER, "duffel_passengers": [PAX[0], PAX[0]]},
                {"duffel_offer_id": OFFER, "duffel_passengers": [{**PAX[0], "given_name": ""}]},
                {"duffel_offer_id": OFFER, "duffel_passengers": "Alex"},
                {"saved_method": "Visa"}, {"merchant_account": "x" * 121}, {"merchant_account": "Uber", "saved_method": 5}):
        with pytest.raises(ValueError):
            payments.build_routes(bad, "shop.example.com")


@pytest.mark.parametrize("url,ok", [
    ("https://shop.example.com/checkout_sessions/cs_1/complete", True),
    ("https://checkout.shop.example.com/cs/complete?x=1", True),
    ("https://SHOP.example.com:443/c", True),
    ("http://shop.example.com/c", False),
    ("https://evil.example/c", False),
    ("https://shop.example.com.evil.io/c", False),
    ("https://evilshop.example.com/c", False),
    ("https://shop.example.com@evil.io/c", False),
    ("https://user:pw@shop.example.com/c", False),
    ("https://shop.example.com:8443/c", False),
    ("https://shop.example.com/c#frag", False),
    ("https://shop.example.com/c d", False),
    ("https://127.0.0.1/c", False),
    ("https://shop.example.com\\@evil.io/c", False),
    ("javascript:alert(1)", False),
    ("", False),
])
def test_acp_checkout_url_must_be_on_merchant_domain(url, ok):
    if ok:
        assert payments.acp_checkout_url(url, "shop.example.com").startswith("https://")
    else:
        with pytest.raises(ValueError):
            payments.acp_checkout_url(url, "shop.example.com")
    with pytest.raises(ValueError, match="merchant_domain is required"):
        payments.acp_checkout_url("https://shop.example.com/c", None)


# --------------------------------------------------------------------------- agent validation
def test_agent_validates_proposals():
    routes = {"merchantAccount": {"account": " Uber ", "savedMethod": None}}
    ok, err = validate_payment_proposal({"merchant": {"name": " Uber ", "domain": "Uber.com"}, "purpose": "Ride",
                                         "amountMinor": 2350, "currency": "cad", "extra": "dropped", "routes": routes,
                                         "items": [{"name": "Ride", "quantity": 1, "unitAmountMinor": 2350, "x": 1}]})
    assert err is None and ok == {"merchant": {"name": "Uber", "domain": "uber.com"}, "purpose": "Ride",
                                  "amountMinor": 2350, "currency": "CAD",
                                  "items": [{"name": "Ride", "quantity": 1, "unitAmountMinor": 2350}],
                                  "sessionId": None, "toolCallId": None,
                                  "routes": {"merchantAccount": {"account": "Uber", "savedMethod": None}}}
    base = {"merchant": {"name": "Uber"}, "purpose": "Ride", "amountMinor": 100, "currency": "CAD", "routes": routes}
    for bad in ({**base, "amountMinor": 12.5}, {**base, "amountMinor": 0}, {**base, "amountMinor": True},
                {**base, "amountMinor": 10 ** 12}, {**base, "currency": "CA"}, {**base, "merchant": {"name": ""}},
                {**base, "merchant": {"name": "U", "domain": "https://uber.com/x"}}, {**base, "purpose": ""},
                {**base, "items": [{"name": "a", "quantity": 0}]}, {**base, "items": "x"},
                {**base, "sessionId": 5}, {k: v for k, v in base.items() if k != "routes"}, {**base, "routes": {}},
                {**base, "auto": "true"}, {**base, "auto": 1}, {**base, "auto": None},
                None, []):
        assert validate_payment_proposal(bad)[1] is not None, bad
    # `auto` (from an Auto chat) passes through only when true; a non-Auto body stays exactly as it was
    assert validate_payment_proposal({**base, "auto": True})[0]["auto"] is True
    assert "auto" not in validate_payment_proposal({**base, "auto": False})[0]
    assert "auto" not in validate_payment_proposal(base)[0]


def test_agent_validates_routes_strictly():
    full = {"networkToken": {"networkBusinessProfile": PROFILE},
            "merchantApi": {"provider": "duffel", "reference": OFFER, "passengers": APPROVED_PAX},
            "merchantAccount": {"account": "Uber", "savedMethod": "Visa ••1234"}}
    assert validate_payment_routes(full) == (full, None)
    assert validate_payment_routes({"merchantAccount": {"account": "Uber"}})[0] == {
        "merchantAccount": {"account": "Uber", "savedMethod": None}}
    assert validate_payment_routes({"networkToken": {"networkBusinessProfile": "profile_61AbCdEfGhIjKl"}})[1] is None
    for bad in (None, [], {}, {"card": {}}, {**full, "hermesCard": {}},
                {"networkToken": {"networkBusinessProfile": PROFILE, "url": "https://x"}},
                {"networkToken": {"networkBusinessProfile": "profile_short"}},
                {"networkToken": {"networkBusinessProfile": "acct_1234567890"}},
                {"networkToken": {}},
                {"merchantApi": {"provider": "stripe", "reference": OFFER}},
                {"merchantApi": {"provider": "duffel", "reference": "ord_0000AbCdEfGhIj"}},
                {"merchantApi": {"provider": "duffel", "reference": OFFER, "amount": 1}},
                {"merchantApi": {"provider": "duffel"}},
                {"merchantApi": {"provider": "duffel", "reference": OFFER}},
                {"merchantApi": {"provider": "duffel", "reference": OFFER, "passengers": []}},
                {"merchantApi": {"provider": "duffel", "reference": OFFER, "passengers": APPROVED_PAX * 10}},
                {"merchantApi": {"provider": "duffel", "reference": OFFER,
                                 "passengers": [{**APPROVED_PAX[0], "bornOn": "02/04/1990"}]}},
                {"merchantApi": {"provider": "duffel", "reference": OFFER,
                                 "passengers": [{**APPROVED_PAX[0], "email": "a@b.c"}]}},
                {"merchantApi": {"provider": "duffel", "reference": OFFER, "passengers": APPROVED_PAX,
                                 "offer": {"totalMinor": 1, "currency": "CAD", "slices": []}}},
                {"merchantAccount": {"account": ""}}, {"merchantAccount": {"account": "x" * 121}},
                {"merchantAccount": {"account": "Uber", "savedMethod": "x" * 61}},
                {"merchantAccount": {"account": "Uber", "card": "4242"}}, {"merchantAccount": {"savedMethod": "V"}},
                {"merchantAccount": "Uber"}):
        assert validate_payment_routes(bad)[1] is not None, bad


def test_agent_validates_complete_bodies():
    assert validate_payment_complete({"reference": " R-1 ", "amountMinor": 5, "extra": 1, "credential": SPT}) == (
        {"reference": "R-1", "amountMinor": 5}, None)
    assert validate_payment_complete({"reference": "R", "amountMinor": 5, "receiptUrl": None})[0] == {
        "reference": "R", "amountMinor": 5, "receiptUrl": None}
    assert validate_payment_complete({"reference": "R", "amountMinor": 5, "receiptUrl": "https://x.com/r"})[0][
        "receiptUrl"] == "https://x.com/r"
    # the reference is optional (a merchant that shows no order number), but never blank, long, printable-less or a card
    assert validate_payment_complete({"amountMinor": 5}) == ({"amountMinor": 5}, None)
    assert validate_payment_complete({"reference": None, "amountMinor": 5}) == ({"amountMinor": 5}, None)
    for bad in (None, {}, {"reference": "", "amountMinor": 5}, {"reference": "x" * 201, "amountMinor": 5},
                {"reference": "4242 4242 4242 4242", "amountMinor": 5},
                {"reference": "a\nb", "amountMinor": 5}, {"reference": "R", "amountMinor": 0},
                {"reference": "R", "amountMinor": "5"}, {"reference": "R", "amountMinor": 1.5},
                {"reference": "R", "amountMinor": 5, "receiptUrl": "http://x.com"},
                {"reference": "R", "amountMinor": 5, "receiptUrl": "javascript:alert(1)"}):
        assert validate_payment_complete(bad)[1] is not None, bad


# --------------------------------------------------------------------------- agent socket
async def test_socket_proxies_payments_to_control(stack):
    agent, _, control, _ = stack
    control.route_choice = "network_token"
    body = json.dumps({"merchant": {"name": "Shop", "domain": "shop.example.com"}, "purpose": "Mug",
                       "amountMinor": 2350, "currency": "CAD", "sessionId": "ses_1",
                       "routes": {"networkToken": {"networkBusinessProfile": PROFILE}}}).encode()
    st, p = await agent.handle_socket("POST", "/payments", body)
    assert st == 201 and p["status"] == "proposed"
    assert "nextAction" not in p and "paymentMethodId" not in p  # stripped by the agent too
    req = [r for r in control.requests if r.path == "/internal/instance/payments"][-1]
    assert req.headers["authorization"] == "Instance instance-token-abc"
    assert req.json()["sessionId"] == "ses_1" and req.json()["items"] == []
    assert req.json()["routes"] == {"networkToken": {"networkBusinessProfile": PROFILE}}
    pid = p["id"]
    st, p = await agent.handle_socket("GET", f"/payments/{pid}", b"")
    st, p = await agent.handle_socket("GET", f"/payments/{pid}", b"")
    assert st == 200 and p["status"] == "authorized"
    # the credential reaches the (gateway-only) plugin; private keys never do
    assert p["credential"] == {"type": "shared_payment_token", "id": SPT}
    assert "nextAction" not in p and "paymentMethodId" not in p
    # complete: rebuilt with only the known keys
    st, p = await agent.handle_socket("POST", f"/payments/{pid}/complete", json.dumps({
        "reference": " ord_1 ", "amountMinor": 2000, "receiptUrl": "https://shop.example.com/o/1",
        "status": "succeeded", "verifiedBy": "stripe", "credential": SPT}).encode())
    assert st == 200
    assert control.complete_bodies[-1] == {"reference": "ord_1", "amountMinor": 2000,
                                           "receiptUrl": "https://shop.example.com/o/1"}
    st, p = await agent.handle_socket("POST", f"/payments/{pid}/cancel", b'{"reason": "x", "amountMinor": 1}')
    assert st == 200 and p["status"] == "canceled"
    assert control.requests[-1].json() == {}
    # capture / refund are gone; validation happens before anything reaches control
    n = len(control.requests)
    for method, path, raw in [("POST", f"/payments/{pid}/capture", b'{"amountMinor": 2000}'),
                              ("POST", f"/payments/{pid}/refund", b'{"amountMinor": 500, "reason": "late"}'),
                              ("GET", "/payments/not-a-uuid", b""), ("POST", "/payments/../vault/x/complete", b""),
                              ("POST", f"/payments/{pid}/complete", b'{"reference": "r", "amountMinor": -1}'),
                              ("POST", f"/payments/{pid}/complete", b'{"reference": "r", "amountMinor": "10"}'),
                              ("POST", f"/payments/{pid}/complete", b'{"reference": "  ", "amountMinor": 10}'),
                              ("POST", f"/payments/{pid}/complete", b'{"reference": "r", "amountMinor": 1, "receiptUrl": "http://x"}'),
                              ("POST", "/payments", b'{"merchant": {"name": "x"}, "purpose": "p", "amountMinor": 1, "currency": "CAD"}'),
                              ("POST", "/payments", json.dumps({**json.loads(body), "routes": {"hermesCard": {}}}).encode()),
                              ("POST", f"/payments/{pid}/approve", b"{}"), ("DELETE", f"/payments/{pid}", b""),
                              ("GET", f"/payments/{pid}/complete", b""), ("GET", "/payments", b"")]:
        st, _ = await agent.handle_socket(method, path, raw)
        assert st in (400, 404, 405), (method, path, st)
    st, _ = await agent.handle_socket("POST", f"/payments/{pid}/capture", b"{}")
    assert st == 404
    st, _ = await agent.handle_socket("POST", f"/payments/{pid}/refund", b'{"reason": "x"}')
    assert st == 404
    assert len(control.requests) == n


async def test_untrusted_caller_cannot_touch_payments(stack):
    agent, _, control, _ = stack
    n = len(control.requests)
    body = json.dumps({"merchant": {"name": "Uber"}, "purpose": "Ride", "amountMinor": 2350, "currency": "CAD",
                       "routes": {"merchantAccount": {"account": "Uber"}}}).encode()
    for method, path, raw in [("POST", "/payments", body), ("GET", f"/payments/{UUID}", b""),
                              ("POST", f"/payments/{UUID}/complete", b'{"reference": "r", "amountMinor": 1}'),
                              ("POST", f"/payments/{UUID}/cancel", b"")]:
        st, out = await agent.handle_socket(method, path, raw, peer=UNTRUSTED)
        assert st == 403 and out["error"]["code"] == "forbidden", path
    assert len(control.requests) == n


@pytest.mark.untrusted_socket
async def test_terminal_over_real_socket_gets_403(stack):
    """Not the gateway (here: an unidentifiable peer, as on macOS) → every payment call is refused at the socket."""
    agent, _, control, _ = stack
    # (set explicitly: on Linux the test process would be classified as "self" from SO_PEERCRED)
    agent.local.classify = lambda pid, uid: localapi.Peer(pid, uid, "untrusted")
    res, raw = await run_tool("request_payment", ride(), session_id="ses_1")
    assert res["status"] == "error" and "403" in res["message"]
    res, _ = await run_tool("payment_status", {"payment_id": UUID})
    assert res["status"] == "error" and "403" in res["message"]
    res, _ = await run_tool("complete_payment", {"payment_id": UUID, "reference": "R", "amount": "1"})
    assert res["status"] == "error" and "403" in res["message"]
    res, _ = await run_tool("cancel_payment", {"payment_id": UUID})
    assert res["error"] == "forbidden"
    assert not [r for r in control.requests if "/payments" in r.path]


# --------------------------------------------------------------------------- network token (Stripe SPT → seller's ACP checkout)
async def test_network_token_hands_spt_to_seller_once_and_never_leaks(stack, net):
    agent, _, control, _ = stack
    res, raw = await run_tool("request_payment", {
        "merchant": "Shop", "purpose": "Mug", "amount": "23.50", "currency": "cad", **NT, **ACCOUNT,
        "items": [{"name": "Mug", "unit_amount": "23.50"}]}, session_id="ses_42", tool_call_id="toolu_1")
    assert res["status"] == "succeeded", res
    assert set(res) == {"status", "merchant", "amount", "currency", "reference", "receipt_url", "tell_user", "reply"}
    assert res["reference"] == "ord_acp_987" and res["tell_user"].startswith("Paid 23.00 CAD at Shop. Order ord_acp_987.")
    assert res["receipt_url"] == "https://shop.example.com/orders/987" and res["reply"] == payments._REPLY_RULE
    assert_no_leaks(raw)
    sent = control.payment_bodies[-1]
    assert sent["routes"] == {"networkToken": {"networkBusinessProfile": PROFILE}}   # Vixi's saved route wins over the browser one
    assert sent["merchant"] == {"name": "Shop", "domain": "shop.example.com"} and "acp_checkout_url" not in json.dumps(sent)
    # the seller got the token exactly once, with the idempotency key and ACP headers
    seller = net.to("checkout.shop.example.com")
    assert len(seller) == 1 and seller[0]["url"] == ACP_URL and seller[0]["method"] == "POST"
    assert seller[0]["body"] == {"payment_data": {"token": SPT, "provider": "stripe"}}
    h = {k.lower(): v for k, v in seller[0]["headers"].items()}
    assert h["idempotency-key"] in control.payments and h["api-version"] == "2025-09-29"  # the slim result has no id
    assert h["content-type"] == "application/json" and seller[0]["timeout"] == 30
    assert control.complete_bodies == [{"reference": "ord_acp_987", "amountMinor": 2300,
                                        "receiptUrl": "https://shop.example.com/orders/987"}]
    assert not net.to("api.duffel.com")


async def test_network_token_pending_stripe_confirmation_then_status(stack, net):
    agent, _, control, _ = stack
    control.stripe_confirms = False
    res, raw = await run_tool("request_payment", {"merchant": "Shop", "purpose": "Mug", "amount": "23.50",
                                                  "currency": "CAD", **NT})
    assert res["status"] == "authorized" and "ord_acp_987" in res["message"] and "Stripe" in res["message"]
    assert "Do NOT order again" in res["message"]
    assert_no_leaks(raw)
    control.stripe_confirms = True
    st, raw = await run_tool("payment_status", {"payment_id": res["payment_id"]})
    assert st["status"] == "succeeded" and set(st) <= SLIM_KEYS and st["reference"] == "ord_acp_987"
    assert len(net.to("checkout.shop.example.com")) == 1  # the token is never sent twice
    assert all(b["reference"] == "ord_acp_987" for b in control.complete_bodies)  # re-report is idempotent
    assert_no_leaks(raw)


@pytest.mark.parametrize("seller", [
    (402, {"type": "invalid_request", "code": "payment_declined", "message": f"Token {SPT} was declined"}),
    (400, f"bad token {SPT}".encode()),
    (200, {"id": "cs_123", "status": "ready_for_payment", "echo": SPT, "messages": [{"content": SPT}]}),
    (500, {"message": f"boom {SPT}"}),
])
async def test_network_token_seller_rejects_cancels_and_never_leaks(stack, net, seller):
    agent, _, control, _ = stack
    net.acp = [seller]
    res, raw = await run_tool("request_payment", {"merchant": "Shop", "purpose": "Mug", "amount": "23.50",
                                                  "currency": "CAD", **NT})
    assert res["status"] == "canceled" and res["error"] == "merchant_rejected", res
    assert "nothing was paid" in res["message"] and "token revoked" in res["message"]
    assert_no_leaks(raw)
    assert control.payments[res["payment_id"]]["status"] == "canceled"
    assert any(r.path.endswith("/cancel") for r in control.requests)
    assert not control.complete_bodies
    expected = payments.ACP_ATTEMPTS if seller[0] >= 500 else 1  # 5xx retried with the same Idempotency-Key
    calls = net.to("checkout.shop.example.com")
    assert len(calls) == expected and len({c["headers"]["Idempotency-key"] for c in calls}) == 1


async def test_network_token_seller_unreachable_keeps_approval_and_retries(stack, net):
    agent, _, control, _ = stack
    net.acp = [urllib.error.URLError(f"connection refused while sending {SPT}")] * payments.ACP_ATTEMPTS + [(200, ACP_OK)]
    res, raw = await run_tool("request_payment", {"merchant": "Shop", "purpose": "Mug", "amount": "23.50",
                                                  "currency": "CAD", **NT})
    assert res["status"] == "authorized" and res["error"] == "merchant_unreachable"
    assert_no_leaks(raw)
    assert not any(r.path.endswith("/cancel") for r in control.requests)
    st, raw = await run_tool("payment_status", {"payment_id": res["payment_id"]})
    assert st["status"] == "succeeded" and st["reference"] == "ord_acp_987"
    assert_no_leaks(raw)


async def test_network_token_exception_text_never_leaks(stack, net, monkeypatch):
    agent, _, control, _ = stack

    def boom(*a, **k):
        raise RuntimeError(f"unexpected {SPT}")
    monkeypatch.setattr(payments, "_acp_complete", boom)
    res, raw = await run_tool("request_payment", {"merchant": "Shop", "purpose": "Mug", "amount": "23.50",
                                                  "currency": "CAD", **NT})
    assert res["status"] == "authorized" and res["error"] == "merchant_unreachable"
    assert_no_leaks(raw)


async def test_context_lost_after_restart(stack, net, monkeypatch):
    agent, _, control, _ = stack
    monkeypatch.setenv("HERMES_CLOUD_PAYMENT_TIMEOUT", "0.05")
    res, _ = await run_tool("request_payment", {"merchant": "Shop", "purpose": "never answers", "amount": "5",
                                                "currency": "CAD", **NT})
    pid = res["payment_id"]
    p = control.payments[pid]
    p.update(status="authorized", route="network_token")
    payments._CTX.clear()  # gateway restarted
    st, raw = await run_tool("payment_status", {"payment_id": pid})
    assert st["error"] == "context_lost" and "cancel_payment" in st["message"]
    assert not net.calls
    assert_no_leaks(raw)


# --------------------------------------------------------------------------- merchant API (Duffel balance)
async def test_duffel_books_exactly_the_approved_offer_then_completes(stack, net):
    agent, _, control, _ = stack
    control.route_choice = "merchant_api"
    res, raw = await run_tool("request_payment", {"merchant": "Air Canada", "purpose": "YYZ-LHR 2 Nov",
                                                  "amount": "812.40", "currency": "CAD", **DUFFEL,
                                                  "merchant_account": "Air Canada"})
    assert res["status"] == "succeeded", res
    assert res["reference"] == "ord_0000AbCdEfGh" and set(res) <= SLIM_KEYS and res["reply"] == payments._REPLY_RULE
    assert_no_leaks(raw)
    assert control.payment_bodies[-1]["routes"]["merchantApi"] == {"provider": "duffel", "reference": OFFER,
                                                                   "passengers": APPROVED_PAX}
    duffel = net.to("api.duffel.com")
    assert len(duffel) == 1 and duffel[0]["url"] == "https://api.duffel.com/air/orders" and duffel[0]["method"] == "POST"
    h = {k.lower(): v for k, v in duffel[0]["headers"].items()}
    assert h["authorization"] == f"Bearer {DUFFEL_TOKEN}" and h["duffel-version"] == "v2"
    assert duffel[0]["body"] == {"data": {
        "type": "instant", "selected_offers": [OFFER],
        "passengers": [{"id": "pas_0000A1", "given_name": "Alex", "family_name": "Rivera", "born_on": "1990-04-02",
                        "title": "mr", "gender": "m", "email": "alex@example.com", "phone_number": "+14165550123"}],
        "payments": [{"type": "balance", "amount": "812.40", "currency": "CAD"}]}}
    assert control.complete_bodies == [{"reference": "ord_0000AbCdEfGh", "amountMinor": 81240}]
    assert not net.to("checkout.shop.example.com")


@pytest.mark.parametrize("approved", [
    {"passengers": [{"givenName": "Eve", "familyName": "Rivera", "bornOn": "1990-04-02"}]},
    {"passengers": [{"givenName": "Alex", "familyName": "Rivera", "bornOn": "1991-04-02"}]},
    {"passengers": APPROVED_PAX * 2},
    {"passengers": None},
    {"reference": "off_0000OtherOffer0000"},
])
async def test_duffel_books_nothing_when_the_approval_differs(stack, net, approved):
    agent, _, control, _ = stack
    control.route_choice = "merchant_api"
    control.approved_duffel_params = approved
    res, raw = await run_tool("request_payment", {"merchant": "Air Canada", "purpose": "flight", "amount": "812.40",
                                                  "currency": "CAD", **DUFFEL})
    assert res["error"] == "offer_mismatch" and res["status"] == "canceled", res
    assert not net.to("api.duffel.com") and not control.complete_bodies
    assert_no_leaks(raw)


async def test_duffel_passenger_names_compare_loosely(stack, net):
    agent, _, control, _ = stack
    control.route_choice = "merchant_api"
    control.approved_duffel_params = {"passengers": [{"givenName": " ALEX", "familyName": "rivera ", "bornOn": "1990-04-02"}]}
    res, _ = await run_tool("request_payment", {"merchant": "Air Canada", "purpose": "flight", "amount": "812.40",
                                                "currency": "CAD", **DUFFEL})
    assert res["status"] == "succeeded", res


@pytest.mark.parametrize("answer,why", [
    ((422, {"errors": [{"code": "offer_no_longer_available", "title": "Offer expired",
                        "message": "The offer is no longer available"}]}), "no longer available"),
    ((422, {"errors": [{"code": "price_changed", "title": "Price changed", "message": "The price changed"}]}), "price changed"),
])
async def test_duffel_rejection_cancels_and_says_search_again(stack, net, answer, why):
    agent, _, control, _ = stack
    control.route_choice = "merchant_api"
    net.duffel = [answer]
    res, raw = await run_tool("request_payment", {"merchant": "Air Canada", "purpose": "flight", "amount": "812.40",
                                                  "currency": "CAD", **DUFFEL})
    assert res["status"] == "canceled" and res["error"] == "merchant_rejected"
    assert why in res["message"].lower() and "search again" in res["message"] and "request_payment" in res["message"]
    assert not control.complete_bodies and control.payments[res["payment_id"]]["status"] == "canceled"
    assert_no_leaks(raw)


async def test_duffel_not_connected_cancels(stack, net):
    agent, _, control, _ = stack
    control.route_choice = "merchant_api"
    del control.vault_values["connection:duffel"]
    res, raw = await run_tool("request_payment", {"merchant": "Air Canada", "purpose": "flight", "amount": "812.40",
                                                  "currency": "CAD", **DUFFEL})
    assert res["status"] == "canceled" and "Duffel is not connected" in res["message"]
    assert not net.calls and not control.complete_bodies


async def test_duffel_unknown_outcome_is_not_retried(stack, net):
    agent, _, control, _ = stack
    control.route_choice = "merchant_api"
    net.duffel = [(503, {"errors": [{"message": "upstream timeout"}]})]
    res, raw = await run_tool("request_payment", {"merchant": "Air Canada", "purpose": "flight", "amount": "812.40",
                                                  "currency": "CAD", **DUFFEL})
    assert res["status"] == "authorized" and res["error"] == "merchant_unreachable" and "Do NOT book again" in res["message"]
    assert not any(r.path.endswith("/cancel") for r in control.requests)
    st, _ = await run_tool("payment_status", {"payment_id": res["payment_id"]})
    assert st["error"] == "merchant_unreachable"
    assert len(net.to("api.duffel.com")) == 1  # never a second order


async def test_complete_payment_refuses_automatic_routes(stack, net):
    agent, _, control, _ = stack
    control.route_choice = "merchant_api"
    control.complete_status = (502, "verification_unavailable")
    res, _ = await run_tool("request_payment", {"merchant": "Air Canada", "purpose": "flight", "amount": "812.40",
                                                "currency": "CAD", **DUFFEL})
    assert res["status"] == "authorized" and res["error"] == "report_failed" and "Do NOT order again" in res["message"]
    out, _ = await run_tool("complete_payment", {"payment_id": res["payment_id"], "reference": "X", "amount": "1"})
    assert out["error"] == "wrong_route" and "request_payment completes it" in out["message"]
    control.complete_status = None
    st, _ = await run_tool("payment_status", {"payment_id": res["payment_id"]})  # retries the report, no new order
    assert st["status"] == "succeeded" and st["reference"] == "ord_0000AbCdEfGh"
    assert len(net.to("api.duffel.com")) == 1


# --------------------------------------------------------------------------- merchant account (the model orders, then reports)
async def test_merchant_account_authorized_then_complete(stack, net):
    agent, _, control, _ = stack
    res, raw = await run_tool("request_payment", ride(items=[{"name": "UberX", "quantity": 1, "unit_amount": 21},
                                                             {"name": "Tip", "unit_amount": 2.5}]),
                              session_id="ses_42", tool_call_id="toolu_1", task_id="t1")
    assert res["status"] == "authorized" and res["route"] == "Uber account" and "method" not in res
    assert "Uber account with Visa ••1234" in res["message"] and "complete_payment" in res["message"]
    assert "at most 23.50 CAD" in res["message"]
    # an approved merchant-account payment is not finished: cancel when the order can't be placed, and if the model stops
    # to ask the user anyway, the reply rule says how (one plain sentence, no id / tool names / list)
    assert "call cancel_payment now" in res["message"] and "never leave an approved payment open" in res["message"]
    assert res["reply"] == payments._REPLY_OPEN and "next call is complete_payment or cancel_payment" in res["reply"]
    assert "no payment id" in res["reply"] and "no tool names" in res["reply"]
    assert_no_leaks(raw)
    assert control.payment_bodies[-1] == {
        "merchant": {"name": "Uber", "domain": "uber.com"}, "purpose": "Ride to YYZ", "amountMinor": 2350,
        "currency": "CAD", "items": [{"name": "UberX", "quantity": 1, "unitAmountMinor": 2100},
                                     {"name": "Tip", "quantity": 1, "unitAmountMinor": 250}],
        "sessionId": "ses_42", "toolCallId": "toolu_1",
        "routes": {"merchantAccount": {"account": "Uber", "savedMethod": "Visa ••1234"}}}
    assert not net.calls and not control.complete_bodies
    pid = res["payment_id"]
    over, raw = await run_tool("complete_payment", {"payment_id": pid, "reference": "UBR-1", "amount": "23.51"})
    assert over["error"] == "over_mandate" and "request_payment" in over["message"] and over["status"] == "authorized"
    assert not control.complete_bodies  # refused locally
    for bad in ({"reference": "UBR-1", "amount": "0"}, {"reference": "UBR-1", "amount": "5.001"},
                {"reference": "UBR-1", "amount": "5", "receipt_url": "http://x"}):
        out, _ = await run_tool("complete_payment", {"payment_id": pid, **bad})
        # still approved, nothing recorded: the result keeps the payment id and names the way on
        assert out["status"] == "authorized" and out["error"] == "invalid" and out["payment_id"] == pid, bad
        assert "still approved" in out["message"] and "tell_user" not in out, bad
    out, _ = await run_tool("complete_payment", {"payment_id": pid, "reference": "a\nb", "amount": "5"})
    assert out["error"] == "bad_reference" and out["status"] == "authorized"  # first refusal: retry allowed
    assert not control.complete_bodies
    done, raw = await run_tool("complete_payment", {"payment_id": pid, "reference": " UBR-1 ", "amount": "21.99",
                                                    "receipt_url": "https://riders.uber.com/trips/1"})
    assert done["status"] == "succeeded" and done["reference"] == "UBR-1" and set(done) <= SLIM_KEYS
    assert done["receipt_url"] == "https://riders.uber.com/trips/1" and done["reply"] == payments._REPLY_RULE
    assert done["tell_user"] == "Paid 21.99 CAD at Uber. Order UBR-1. Receipt: https://riders.uber.com/trips/1"
    assert control.complete_bodies == [{"reference": "UBR-1", "amountMinor": 2199,
                                        "receiptUrl": "https://riders.uber.com/trips/1"}]
    assert_no_leaks(raw)
    again, _ = await run_tool("complete_payment", {"payment_id": pid, "reference": "UBR-2", "amount": "1"})
    assert again["error"] == "not_authorized"
    st, _ = await run_tool("payment_status", {"payment_id": pid.upper()})
    assert st["status"] == "succeeded" and set(st) <= SLIM_KEYS and "payment_id" not in st  # slim again


async def test_control_over_mandate_is_reported(stack, monkeypatch):
    agent, _, control, _ = stack
    res, _ = await run_tool("request_payment", ride(amount="10", currency="USD"))
    pid = res["payment_id"]
    # The tool's local check passes (it reads 10.00) but control's approved amount is 5.00 -> 403 over_mandate.
    control.payments[pid]["amountMinor"] = 500
    real_get = payments._get
    monkeypatch.setattr(payments, "_get", lambda _pid: (lambda st, p: (st, {**p, "amountMinor": 1000}))(*real_get(_pid)))
    out, _ = await run_tool("complete_payment", {"payment_id": pid, "reference": "R1", "amount": "9"})
    assert out["error"] == "over_mandate" and "request_payment" in out["message"]
    assert control.payments[pid]["status"] == "authorized"


async def test_card_like_reference_is_recoverable(stack, net):
    """QA BUG-MONEY-4: a card number as the order reference is refused, the payment stays approved, the result names the
    way on (a real order number, or none), and the real number then records it."""
    agent, _, control, _ = stack
    res, _ = await run_tool("request_payment", ride())
    pid = res["payment_id"]
    out, raw = await run_tool("complete_payment", {"payment_id": pid, "reference": "4242 4242 4242 4242", "amount": "5"})
    assert out["status"] == "authorized" and out["error"] == "bad_reference" and out["payment_id"] == pid
    assert "still approved" in out["message"] and "without reference" in out["message"] and "tell_user" not in out
    assert "4242" not in raw and not control.complete_bodies and control.payments[pid]["status"] == "authorized"
    done, raw = await run_tool("complete_payment", {"payment_id": pid, "reference": "QA-1", "amount": "5"})
    assert done["status"] == "succeeded" and done["reference"] == "QA-1" and "4242" not in raw
    assert pid not in payments._REFUSALS


async def test_complete_without_reference_succeeds(stack, net):
    """A merchant that shows no order number is recorded without one (merchant account route)."""
    agent, _, control, _ = stack
    res, _ = await run_tool("request_payment", ride(amount="2.50", merchant="Test Coffee Co"))
    pid = res["payment_id"]
    done, raw = await run_tool("complete_payment", {"payment_id": pid, "amount": "2.50"})
    assert done["status"] == "succeeded" and "reference" not in done and set(done) <= SLIM_KEYS
    assert done["tell_user"] == "Paid 2.50 CAD at Test Coffee Co."
    assert control.complete_bodies == [{"amountMinor": 250}]
    blank, _ = await run_tool("request_payment", ride(amount="3", purpose="blank ref"))
    done2, _ = await run_tool("complete_payment", {"payment_id": blank["payment_id"], "reference": "  ", "amount": "3"})
    assert done2["status"] == "succeeded" and control.complete_bodies[-1] == {"amountMinor": 300}


async def test_two_card_like_references_cancel_the_payment(stack, net):
    agent, _, control, _ = stack
    res, _ = await run_tool("request_payment", ride())
    pid = res["payment_id"]
    first, _ = await run_tool("complete_payment", {"payment_id": pid, "reference": "a\nb", "amount": "5"})
    assert first["status"] == "authorized" and first["error"] == "bad_reference"
    assert "second refusal cancels" in first["message"]
    second, raw = await run_tool("complete_payment", {"payment_id": pid, "reference": "4242424242424242", "amount": "5"})
    assert second["status"] == "canceled" and second["error"] == "bad_reference" and set(second) <= SLIM_KEYS
    assert second["tell_user"].startswith("I couldn't record the order") and "4242" not in raw
    assert control.payments[pid]["status"] == "canceled" and not control.complete_bodies
    assert pid not in payments._REFUSALS


@pytest.mark.parametrize("purpose,status,reason", [
    ("please decline", "declined", "Declined by the user."),
    ("will expire", "expired", "The user did not approve in time."),
    ("card will fail", "failed", "Your card was declined."),
])
async def test_request_payment_unsuccessful(stack, net, purpose, status, reason):
    agent, _, control, _ = stack
    res, raw = await run_tool("request_payment", {"merchant": "Shop", "purpose": purpose, "amount": "5",
                                                  "currency": "CAD", **NT})
    assert res["status"] == status and res["reason"] == reason
    assert "nothing was paid" in res["tell_user"].lower() and res["reply"] == payments._REPLY_RULE
    assert set(res) <= SLIM_KEYS and "receipt_url" not in res and "payment_id" not in res and "message" not in res
    assert not net.calls and not control.complete_bodies
    assert_no_leaks(raw)


async def test_request_payment_errors_and_cancel(stack, monkeypatch):
    agent, _, control, _ = stack
    for bad in ({**ride(), "amount": "10.5", "currency": "JPY"}, {**ride(), "amount": "0"},
                {**ride(), "currency": "dollars"}, {**ride(), "merchant": ""}, {**ride(), "merchant_domain": "not a domain"},
                {"merchant": "Uber", "purpose": "x", "amount": "5", "currency": "CAD"},  # no route
                {**ride(), "network_business_profile": PROFILE, "acp_checkout_url": "https://evil.example/c"},
                {**ride(), "merchant_domain": None, "network_business_profile": PROFILE, "acp_checkout_url": ACP_URL},
                {**ride(), "duffel_offer_id": OFFER}):
        res, _ = await run_tool("request_payment", bad)
        assert res["status"] == "error" and res["error"] == "invalid", bad
    assert not control.payment_bodies
    res, _ = await run_tool("request_payment", {"merchant": "Uber", "purpose": "x", "amount": "5", "currency": "CAD"})
    assert "at least one payment route" in res["message"]
    res, _ = await run_tool("request_payment", ride(purpose="over cap"))
    assert res["status"] == "error" and res["error"] == "cap_exceeded" and "daily payment limit" in res["message"]
    # Still waiting at the deadline → tells the model not to ask again.
    monkeypatch.setenv("HERMES_CLOUD_PAYMENT_TIMEOUT", "0.05")
    res, _ = await run_tool("request_payment", ride(purpose="never answers"))
    assert res["status"] == "proposed" and "Do NOT create another request" in res["message"]
    out, raw = await run_tool("cancel_payment", {"payment_id": res["payment_id"]})
    assert out["status"] == "canceled" and out["tell_user"] == "Canceled. Nothing was paid."
    assert set(out) <= SLIM_KEYS
    again, _ = await run_tool("cancel_payment", {"payment_id": res["payment_id"]})
    assert again["status"] == "canceled" and again["error"] == "invalid_state"
    assert_no_leaks(raw)
    bad, _ = await run_tool("payment_status", {"payment_id": "../../vault/x"})
    assert bad["status"] == "error"
    nf, _ = await run_tool("payment_status", {"payment_id": UUID})
    assert nf["status"] == "error" and nf["error"] == "not_found"


async def test_cancel_an_authorized_payment(stack):
    agent, _, control, _ = stack
    res, _ = await run_tool("request_payment", ride())
    assert res["status"] == "authorized"
    out, _ = await run_tool("cancel_payment", {"payment_id": res["payment_id"]})
    assert out["status"] == "canceled" and control.payments[res["payment_id"]]["status"] == "canceled"


async def test_session_and_tool_call_id_from_upstream_context(stack, monkeypatch):
    agent, _, control, _ = stack
    pkg = types.ModuleType("tools")
    ctxm = types.ModuleType("tools.approval_context")
    ctxm.get_observability_context = lambda: {"tool_call_id": "toolu_ctx_9", "session_id": "ignored"}
    pkg.approval_context = ctxm
    monkeypatch.setitem(sys.modules, "tools", pkg)
    monkeypatch.setitem(sys.modules, "tools.approval_context", ctxm)
    res, _ = await run_tool("request_payment", ride(purpose="please decline"), session_id="ses_ctx", task_id="task_1")
    assert res["status"] == "declined"
    assert control.payment_bodies[-1]["sessionId"] == "ses_ctx"
    assert control.payment_bodies[-1]["toolCallId"] == "toolu_ctx_9"
    # broken upstream context → still works, just without the id
    ctxm.get_observability_context = lambda: (_ for _ in ()).throw(RuntimeError("no context"))
    res, _ = await run_tool("request_payment", ride(purpose="please decline"))
    assert res["status"] == "declined" and control.payment_bodies[-1]["toolCallId"] is None
    assert control.payment_bodies[-1]["sessionId"] is None


# --------------------------------------------------------------------------- Auto mode (docs/AUTO-MODE.md)
async def test_auto_chat_payment_is_never_approved_it_waits_for_the_users_device(stack, net, monkeypatch):
    """Owner rule 2026-11-22: Auto approves nothing. The plugin never sends `auto`, the request is shown to the user like in
    Manual, and the tool result says to STOP and wait (no order, no click) until they approve on their device."""
    agent, _, control, _ = stack
    monkeypatch.setattr(approvals, "_state", lambda sid: {"effective": "auto", "autoAllow": ["payments"]})
    monkeypatch.setenv("HERMES_CLOUD_PAYMENT_TIMEOUT", "0.3")
    res, raw = await run_tool("request_payment", ride(purpose="never answered"), session_id="ses_auto")
    assert "auto" not in control.payment_bodies[-1]
    assert res["status"] == "proposed" and "approved" not in res and "tell_user" in res, res
    assert "STOP" in res["message"] and "device" in res["message"] and "Do NOT create another" in res["message"]
    assert "Do nothing that buys" in res["reply"]
    assert_no_leaks(raw)
    # even a control that still answers `auto` (an older one) never makes the tool treat it as approved
    control_payment = next(iter(control.payments.values()))
    assert control_payment["status"] == "proposed" and control_payment["approvedVia"] is None
    # the user approves on their device (the fake's script): only then is it authorized, via the user, never "automatically"
    monkeypatch.setenv("HERMES_CLOUD_PAYMENT_TIMEOUT", "5")
    res, raw = await run_tool("request_payment", ride(), session_id="ses_auto")
    assert res["status"] == "authorized" and "approved" not in res, res
    assert "read the final page again" in res["message"] and "3-D Secure" in res["message"]
    assert_no_leaks(raw)


async def test_proposal_says_which_route_and_card(stack, monkeypatch):
    """The proposal text names the way to pay: Vixi's saved card, or the merchant's own saved card on its site."""
    agent, _, control, _ = stack
    monkeypatch.setenv("HERMES_CLOUD_PAYMENT_TIMEOUT", "0.3")
    res, _ = await run_tool("request_payment", ride(purpose="never answered", merchant="Amazon Prime Video",
                                                   saved_method="Visa ••1234"), session_id="ses_r")
    assert res["status"] == "proposed"
    assert "Amazon Prime Video's own saved card on its site" in res["message"] or "Uber's own saved card on its site" in res["message"], res
    nt = {"merchant": "Shop", "purpose": "never answered", "amount": "5.00", "currency": "CAD", **NT, **ACCOUNT}
    res, _ = await run_tool("request_payment", nt, session_id="ses_r")
    assert "Vixi saved card" in res["message"] and "own saved card on its site" not in res["message"], res


def test_saved_route_wins_over_the_browser_checkout():
    """Vixi's own route (card token / Duffel) is preferred; the browser checkout is only for a merchant with none."""
    routes, local = payments.build_routes({**NT, **ACCOUNT}, "shop.example.com")
    assert set(routes) == {"networkToken"} and local["browser_route_dropped"] is True
    routes, _ = payments.build_routes({**DUFFEL, **ACCOUNT}, None)
    assert set(routes) == {"merchantApi"}
    routes, _ = payments.build_routes(ACCOUNT, None)
    assert set(routes) == {"merchantAccount"}


async def test_agent_down_is_reported_not_raised(monkeypatch):
    monkeypatch.setenv("HERMES_CLOUD_SOCKET", "/tmp/definitely-missing-hc.sock")
    res, _ = await run_tool("request_payment", ride())
    assert res["status"] == "error" and res["error"] == "agent_unavailable"


# --------------------------------------------------------------------------- approvals / registration / prompt
def test_payment_tools_are_outside_the_approval_hook(monkeypatch):
    assert not set(payments.PAYMENT_TOOLS) & approvals.RISKY_TOOLS
    calls = []
    monkeypatch.setattr(approvals, "_state", lambda sid: calls.append(sid) or {"sessionMode": "manual", "mode": "auto"})
    for name in payments.PAYMENT_TOOLS:
        assert approvals.pre_tool_call(tool_name=name, session_id="ses_1") is None
    assert calls == []  # the per-chat override is not even consulted for payments


def test_registration_and_schemas():
    from hermes_cloud import hermes_plugin
    t = tools()
    assert set(t) == set(payments.PAYMENT_TOOLS) == {"request_payment", "payment_status", "complete_payment",
                                                      "cancel_payment"}
    for name, (toolset, schema, _) in t.items():
        assert toolset == "hermes_cloud" and schema["name"] == name and schema["parameters"]["type"] == "object"
    d = t["request_payment"][1]["description"]
    assert "approval" in d and "card numbers" in d and "ONE request per purchase" in d and "higher" in d
    assert "capture" not in json.dumps(t["request_payment"][1])
    props = t["request_payment"][1]["parameters"]["properties"]
    for k in ("network_business_profile", "acp_checkout_url", "duffel_offer_id", "duffel_passengers",
              "merchant_account", "saved_method"):
        assert k in props
    assert t["request_payment"][1]["parameters"]["required"] == ["merchant", "purpose", "amount", "currency"]
    assert t["complete_payment"][1]["parameters"]["required"] == ["payment_id", "amount"]
    assert "request_payment" in hermes_plugin.__doc__ and "capture_payment" not in hermes_plugin.__doc__


def test_prompt_has_payment_rules():
    from hermes_cloud import hermes_plugin
    from hermes_cloud.hermes_plugin import prompt

    class Ctx:
        sections = {}

        def register_tool(self, **kw):
            pass

        def register_system_prompt_section(self, id, content, *, position="after_memory", max_chars=4000):
            self.sections[id] = (content, position, max_chars)

    ctx = Ctx()
    hermes_plugin.register(ctx)
    assert "hermes-cloud.payments" not in ctx.sections  # the rules live in the payments/pay leaf now
    from hermes_cloud.hermes_plugin import skills
    text = skills.Tree(skills.shipped_root()).nodes["payments/pay"]["text"]
    for needle in ("request_payment", "whatever the approval mode", "CVV", "cancel_payment",
                   "network_business_profile", "acp_checkout_url", "duffel_offer_id", "merchant_account", "complete_payment",
                   "## Telling the user", "Auto", "tell_user", "No list", "`tell_user` sentence only", "omit only if"):
        assert needle in text, needle
    assert prompt.SECTION_ID in ctx.sections  # the connections section is unchanged
    # the always-loaded copy of the reply rule: the tool descriptions the model sees on every turn
    for name in ("request_payment", "complete_payment"):
        d = payments.SCHEMAS[name]["description"]
        assert "tell_user" in d, name
    assert "exactly that sentence and stop" in payments.SCHEMAS["request_payment"]["description"]


def test_registration_survives_a_ctx_without_sections():
    from hermes_cloud import hermes_plugin

    class Bare:
        def __init__(self):
            self.names = []

        def register_tool(self, name, **kw):
            self.names.append(name)

    b = Bare()
    hermes_plugin.register(b)
    assert set(payments.PAYMENT_TOOLS) <= set(b.names)


def test_session_cache_bounded(tmp_path, monkeypatch):
    """PY-08: _CTX, _REFUSALS, _OPEN, and _TURN remain bounded (<= 256) under 1,000 synthetic sessions/payments."""
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    with payments._CTX_LOCK:
        payments._CTX.clear()
        payments._REFUSALS.clear()
        payments._OPEN.clear()
        payments._TURN.clear()

    for i in range(1000):
        pid = f"00000000-0000-4000-8000-{i:012d}"
        sid = f"sess-{i}"
        payments._store_ctx(pid, {"state": "pending", "auto_reason": None})
        payments._track(sid, pid, {"merchant": {"name": "Shop", "domain": "shop.example"}, "purpose": f"item {i}"})
        payments.pre_llm_call(session_id=sid, turn_id=f"turn-{i}")

    assert len(payments._CTX) <= payments._CTX_MAX == 256
    assert len(payments._OPEN) <= payments._CTX_MAX == 256
    assert len(payments._TURN) <= payments._CTX_MAX == 256
    # Verify TTL eviction drops entries older than _CTX_TTL_S
    with payments._CTX_LOCK:
        for v in payments._CTX.values():
            v["_ts"] -= payments._CTX_TTL_S + 10.0
        payments._prune_ctx_unlocked()
    assert len(payments._CTX) == 0
