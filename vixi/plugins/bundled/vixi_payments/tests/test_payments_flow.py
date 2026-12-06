"""Mandate rules, the purchase flow, the ledger and Duffel booking (against a local fake Duffel)."""

from __future__ import annotations

import json
import sqlite3

import pytest


def settings(**overrides):
    base = {"currency": "USD", "per_purchase_limit": "100", "monthly_limit": "300"}
    base.update(overrides)
    return lambda key, default=None: base.get(key, default)


def make(mods, ledger, approver, duffel=lambda: None, **limits):
    mandate = lambda: mods.mandate.Mandate.from_settings(settings(**limits))
    return mods.service.Payments(ledger, mandate, approver, duffel=duffel)


def buy(payments, amount="20.00", url="https://www.example-shop.com/checkout", **extra):
    params = {"merchant": "Example Shop", "merchant_url": url, "amount": amount, "category": "shopping",
              "purpose": "USB-C cable for the laptop"}
    params.update(extra)
    return payments.request(params, session_id="s1")


# ---- mandate ------------------------------------------------------------------------------------

class TestMandate:
    def test_minor_units(self, mods):
        m = mods.mandate
        assert m.to_minor("12.5", "USD") == 1250
        assert m.to_minor("1000", "JPY") == 1000
        assert m.to_minor("1.234", "KWD") == 1234
        for bad in ("12.345", "-1", "abc", "nan", True):
            with pytest.raises(m.MandateError):
                m.to_minor(bad, "USD")
        assert m.format_money(123456, "USD") == "1,234.56 USD"

    def test_domains(self, mods):
        m = mods.mandate
        assert m.merchant_domain("https://WWW.Amazon.com/cart") == "amazon.com"
        assert m.merchant_domain("shop.example.org") == "shop.example.org"
        with pytest.raises(m.MandateError):
            m.merchant_domain("http://insecure.example")
        assert m.domain_matches("pay.amazon.com", "amazon.com")
        assert not m.domain_matches("notamazon.com", "amazon.com")

    def test_limits(self, mods):
        m = mods.mandate
        mandate = m.Mandate.from_settings(settings(merchant_limits={"amazon.com": "50", "blocked.com": "0"},
                                                   category_limits={"electronics": "60"}))
        usage = m.Usage(month_minor=25000, merchant_minor={"smile.amazon.com": 4000},
                        category_minor={"electronics": 5000})
        ok = dict(currency="USD", domain="shop.com", category="groceries", usage=m.Usage())
        assert m.check(mandate, amount_minor=10000, **ok) is None
        assert "per-purchase" in m.check(mandate, amount_minor=10001, **ok)
        assert "monthly limit" in m.check(mandate, amount_minor=6000, **dict(ok, usage=usage))
        assert "in EUR" in m.check(mandate, amount_minor=100, **dict(ok, currency="EUR"))
        assert "amazon.com" in m.check(mandate, amount_minor=1500, **dict(ok, domain="amazon.com", usage=usage))
        assert "blocked" in m.check(mandate, amount_minor=1, **dict(ok, domain="www.blocked.com"))
        assert "electronics" in m.check(mandate, amount_minor=1500, **dict(ok, category="electronics", usage=usage))

    def test_bad_settings_are_rejected(self, mods):
        with pytest.raises(mods.mandate.MandateError):
            mods.mandate.Mandate.from_settings(settings(category_limits={"yachts": "1"}))
        live = mods.mandate.Mandate.from_settings(settings(live_enabled="yes"))
        assert live.live_enabled is False  # only a real boolean true turns live on


# ---- purchase flow ------------------------------------------------------------------------------

class TestFlow:
    def test_approved_purchase_then_complete(self, mods, ledger, approver):
        payments = make(mods, ledger, approver)
        result = buy(payments, items=[{"name": "Cable", "quantity": 2, "unit_price": "10.00"}])
        assert result["success"] and result["status"] == "approved"
        message, description = approver.prompts[0]
        assert message == "Pay up to 20.00 USD at Example Shop"
        assert "2 × Cable @ 10.00 USD" in description and "test mode" in description
        assert "example-shop.com" in description
        done = payments.complete({"purchase_id": result["purchase_id"], "amount": "19.50", "reference": "A-1001",
                                  "receipt_url": "https://example-shop.com/r/1"})
        assert done["success"] and done["status"] == "completed" and done["charged"] == "19.50 USD"
        kinds = [e["kind"] for e in ledger.events(result["purchase_id"])]
        assert kinds == ["pending", "approved", "completed"]
        assert payments.status()["spent_this_month"] == "19.50 USD"

    def test_declined_and_broken_prompt(self, mods, ledger, approver):
        approver.answer = False
        declined = buy(make(mods, ledger, approver))
        assert declined["error_type"] == "declined" and declined["status"] == "declined"
        approver.answer = RuntimeError("ui gone")
        broken = buy(make(mods, ledger, approver))
        assert broken["status"] == "declined"  # a failing prompt never approves
        assert make(mods, ledger, approver).status()["spent_this_month"] == "0.00 USD"

    def test_over_limit_is_refused_without_asking(self, mods, ledger, approver):
        result = buy(make(mods, ledger, approver), amount="100.01")
        assert result["error_type"] == "over_limit" and "per-purchase" in result["reason"]
        assert approver.prompts == []

    def test_monthly_limit_counts_open_and_completed(self, mods, ledger, approver):
        payments = make(mods, ledger, approver, monthly_limit="150")
        first = buy(payments, amount="100")
        assert first["success"]
        second = buy(payments, amount="60")
        assert second["error_type"] == "over_limit" and "50.00 USD left" in second["reason"]
        payments.cancel({"purchase_id": first["purchase_id"]})
        assert buy(payments, amount="60")["success"]

    def test_approval_expires_and_frees_the_budget(self, mods, ledger, approver, clock):
        payments = make(mods, ledger, approver, monthly_limit="100", approval_minutes=10)
        first = buy(payments, amount="90")
        clock.now += 11 * 60
        late = payments.complete({"purchase_id": first["purchase_id"], "amount": "90", "reference": "X"})
        assert late["error_type"] == "not_approved" and late["status"] == "expired"
        assert buy(payments, amount="90")["success"]

    def test_charge_above_approval_is_refused(self, mods, ledger, approver):
        payments = make(mods, ledger, approver)
        pid = buy(payments, amount="20")["purchase_id"]
        over = payments.complete({"purchase_id": pid, "amount": "20.01", "reference": "A"})
        assert over["error_type"] == "over_mandate" and over["status"] == "approved"
        assert "over_mandate_reported" in [e["kind"] for e in ledger.events(pid)]

    def test_new_month_resets_spend(self, mods, ledger, approver, clock):
        payments = make(mods, ledger, approver, monthly_limit="100")
        pid = buy(payments, amount="100")["purchase_id"]
        payments.complete({"purchase_id": pid, "amount": "100", "reference": "A"})
        assert buy(payments, amount="1")["error_type"] == "over_limit"
        clock.now += 40 * 86400
        assert buy(payments, amount="1")["success"]

    def test_bad_input(self, mods, ledger, approver):
        payments = make(mods, ledger, approver)
        for bad in ({"merchant_url": "http://x.com"}, {"category": "yachts"}, {"amount": "1.001"},
                    {"items": [{"name": "x", "quantity": 0}]}):
            with pytest.raises((mods.service.PaymentsError, mods.mandate.MandateError)):
                buy(payments, **bad)
        assert approver.prompts == []

    def test_journal_is_append_only(self, mods, ledger, approver, tmp_path):
        pid = buy(make(mods, ledger, approver))["purchase_id"]
        conn = sqlite3.connect(tmp_path / "ledger.db")
        with pytest.raises(sqlite3.DatabaseError, match="append-only"):
            conn.execute("UPDATE events SET kind = 'x' WHERE purchase_id = ?", (pid,))
        with pytest.raises(sqlite3.DatabaseError, match="append-only"):
            conn.execute("DELETE FROM events")


# ---- Duffel -------------------------------------------------------------------------------------

PASSENGER = {"given_name": "Ada", "family_name": "Lovelace", "born_on": "1990-12-10", "gender": "f",
             "title": "ms", "email": "ada@example.com", "phone_number": "+15555550123"}


def duffel_client(mods, server, token="duffel_test_abc"):
    return lambda: mods.duffel.DuffelClient(token, base_url=server.url)


class TestDuffel:
    def test_search_and_book(self, mods, ledger, approver, duffel_server, plugin, fake_ctx):
        ctx = fake_ctx({"monthly_limit": "1000", "per_purchase_limit": "500"})
        tools = plugin.Plugin(ctx, approver=approver, ledger=lambda: ledger, duffel=duffel_client(mods, duffel_server))
        found = json.loads(tools.flights({"origin": "yvr", "destination": "sea", "departure_date": "2026-06-10"}))
        assert found["success"] and found["mode"] == "test"
        assert [o["offer_id"] for o in found["offers"]] == ["off_0000Cheap", "off_0000AbCdEf"]
        search = duffel_server.requests[0]
        assert search["body"]["data"]["slices"][0]["origin"] == "YVR"
        assert search["auth"] == "Bearer duffel_test_abc" and search["version"] == "v2"

        booked = json.loads(tools.request({"duffel_offer_id": "off_0000AbCdEf", "amount": "212.40",
                                           "passengers": [PASSENGER]}, session_id="s"))
        assert booked["success"] and booked["status"] == "completed"
        assert booked["reference"] == "RZPNX8" and booked["charged"] == "212.40 USD"
        assert "ZZ 8095 YVR→SEA" in approver.prompts[0][1] and "Ada Lovelace (1990-12-10)" in approver.prompts[0][1]
        order = duffel_server.requests[-1]["body"]["data"]
        assert order["selected_offers"] == ["off_0000AbCdEf"]
        assert order["payments"] == [{"type": "balance", "amount": "212.40", "currency": "USD"}]
        assert order["passengers"][0]["id"] == "pas_0001"

    def test_declined_flight_books_nothing(self, mods, ledger, approver, duffel_server):
        approver.answer = False
        payments = make(mods, ledger, approver, duffel=duffel_client(mods, duffel_server), per_purchase_limit="500")
        result = payments.request({"duffel_offer_id": "off_0000AbCdEf", "passengers": [PASSENGER]})
        assert result["status"] == "declined"
        assert not any(r["path"] == "/air/orders" for r in duffel_server.requests)

    def test_order_total_mismatch_fails(self, mods, ledger, approver, duffel_server):
        duffel_server.order_total = "250.00"
        payments = make(mods, ledger, approver, duffel=duffel_client(mods, duffel_server), per_purchase_limit="500")
        result = payments.request({"duffel_offer_id": "off_0000AbCdEf", "passengers": [PASSENGER]})
        assert result["error_type"] == "order_mismatch" and result["status"] == "failed"

    def test_price_rise_and_limits_apply(self, mods, ledger, approver, duffel_server):
        payments = make(mods, ledger, approver, duffel=duffel_client(mods, duffel_server))
        with pytest.raises(mods.service.PaymentsError, match="now costs"):
            payments.request({"duffel_offer_id": "off_0000AbCdEf", "amount": "150", "passengers": [PASSENGER]})
        over = payments.request({"duffel_offer_id": "off_0000AbCdEf", "passengers": [PASSENGER]})
        assert over["error_type"] == "over_limit"  # 212.40 > the 100 per-purchase default
        assert approver.prompts == []

    def test_live_token_needs_live_mode(self, mods, ledger, approver, duffel_server):
        payments = make(mods, ledger, approver, duffel=duffel_client(mods, duffel_server, "duffel_live_x"),
                        per_purchase_limit="500")
        with pytest.raises(mods.service.PaymentsError, match="live payments are off"):
            payments.request({"duffel_offer_id": "off_0000AbCdEf", "passengers": [PASSENGER]})

    def test_passenger_validation(self, mods, ledger, approver, duffel_server):
        payments = make(mods, ledger, approver, duffel=duffel_client(mods, duffel_server), per_purchase_limit="500")
        with pytest.raises(mods.service.PaymentsError, match="1 passenger"):
            payments.request({"duffel_offer_id": "off_0000AbCdEf", "passengers": [PASSENGER, PASSENGER]})
        with pytest.raises(mods.service.PaymentsError, match="international"):
            payments.request({"duffel_offer_id": "off_0000AbCdEf", "passengers": [dict(PASSENGER, phone_number="555")]})

    def test_refused_token_message(self, mods, duffel_server):
        client = mods.duffel.DuffelClient("bad", base_url=duffel_server.url)
        with pytest.raises(mods.duffel.DuffelError, match="refused the access token"):
            client.offer("off_0000AbCdEf")


def test_purchases_ask_as_high_risk(plugin):
    """A purchase is approved on the phone only with a hold and Face ID (``high_risk``)."""
    asked = []

    class Ctx:
        def request_consent(self, message, description, **kwargs):
            asked.append(kwargs)
            return False

    assert plugin.ask_user(Ctx())("Pay $42.00 at shop.test", "") is False
    assert asked == [{"title": "Approve this purchase?", "high_risk": True}]
