"""The desktop Payments page's routes (``dashboard/plugin_api.py``) over a real ledger and config."""

from __future__ import annotations

import importlib.util
import sys

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from conftest import PLUGIN_DIR


def _enable(names, disabled=()):
    from hermes_cli.config import save_config
    save_config({"plugins": {"enabled": list(names), "disabled": list(disabled)}}, merge_existing=True)


@pytest.fixture
def api(plugin, monkeypatch):
    _enable(["vixi-payments"])
    name = "vixi_payments_dashboard_api_under_test"
    spec = importlib.util.spec_from_file_location(name, PLUGIN_DIR / "dashboard" / "plugin_api.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    monkeypatch.setattr(module._pkg, "_ledgers", {})  # a fresh ledger per HERMES_HOME
    app = FastAPI()
    app.include_router(module.router, prefix="/api/plugins/vixi-payments")
    yield TestClient(app), module
    sys.modules.pop(name, None)


def _buy(module, *, approve=True, **params):
    pkg = module._pkg
    payments = pkg.Payments(pkg._ledger(), module._mandate_now, lambda m, d: approve)
    base = {"merchant": "Example Shop", "merchant_url": "https://shop.example.com/cart", "amount": "20",
            "currency": "USD", "category": "shopping", "purpose": "Desk lamp"}
    return payments.request({**base, **params})


def test_empty_ledger_shows_defaults(api):
    client, _ = api
    data = client.get("/api/plugins/vixi-payments/overview").json()
    assert data["mode"] == "test"
    assert data["month"] == {"spent": "0.00 USD", "limit": "300.00 USD", "left": "300.00 USD",
                             "fraction": 0.0, "blocked": False}
    assert data["per_purchase_limit"] == "100.00 USD"
    assert data["settings"] == {"per_purchase_limit": "100", "monthly_limit": "300",
                                "merchant_limits": {}, "category_limits": {}}
    assert data["purchases"] == []
    assert "groceries" in data["category_choices"]


def test_limits_edit_is_saved_and_enforced(api):
    client, module = api
    res = client.put("/api/plugins/vixi-payments/limits", json={
        "per_purchase_limit": "50", "monthly_limit": "",
        "merchant_limits": {"https://www.shop.example.com": "30"}, "category_limits": {"Travel": "0"}})
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["settings"] == {"per_purchase_limit": "50", "monthly_limit": "",
                                "merchant_limits": {"shop.example.com": "30"}, "category_limits": {"travel": "0"}}
    assert data["month"]["limit"] is None
    assert data["categories"][0]["blocked"] is True

    from hermes_cli.config import load_config_readonly
    saved = load_config_readonly()["plugins"]["entries"]["vixi-payments"]["settings"]
    assert saved["per_purchase_limit"] == "50" and saved["merchant_limits"] == {"shop.example.com": "30"}

    # The agent's next purchase is held to the edited limits.
    assert _buy(module, amount="25")["status"] == "approved"
    refused = _buy(module, amount="10")
    assert refused["status"] == "refused" and "shop.example.com" in refused["reason"]
    assert _buy(module, amount="5", merchant_url="https://air.example", category="travel")["status"] == "refused"

    page = client.get("/api/plugins/vixi-payments/overview").json()
    assert [p["status"] for p in page["purchases"]] == ["refused", "refused", "approved"]
    assert page["merchants"][0] == {"domain": "shop.example.com", "spent": "25.00 USD", "limit": "30.00 USD",
                                    "left": "5.00 USD", "fraction": pytest.approx(25 / 30), "blocked": False}
    assert page["month"]["spent"] == "25.00 USD"


@pytest.mark.parametrize("body, needle", [
    ({"monthly_limit": "abc"}, "Monthly limit"),
    ({"per_purchase_limit": "1.234"}, "decimals"),
    ({"merchant_limits": {"http://shop.example": "5"}}, "https"),
    ({"merchant_limits": {"shop.example": ""}}, "amount"),
    ({"category_limits": {"yachts": "5"}}, "Unknown category"),
    ({"live_enabled": True}, "cannot be changed here"),
    (["50"], "object"),
])
def test_bad_edits_are_refused_and_nothing_is_written(api, body, needle):
    client, _ = api
    res = client.put("/api/plugins/vixi-payments/limits", json=body)
    assert res.status_code == 400 and needle in res.json()["detail"]
    from hermes_cli.config import load_config_readonly
    assert "vixi-payments" not in ((load_config_readonly().get("plugins") or {}).get("entries") or {})


@pytest.mark.parametrize("enabled, disabled", [([], []), (["vixi-payments"], ["vixi-payments"])])
def test_routes_answer_only_while_the_plugin_is_on(api, enabled, disabled):
    client, _ = api
    _enable(enabled, disabled)
    assert client.get("/api/plugins/vixi-payments/overview").status_code == 404
    assert client.put("/api/plugins/vixi-payments/limits", json={"monthly_limit": "1"}).status_code == 404
    from hermes_cli.config import load_config_readonly
    assert "entries" not in (load_config_readonly().get("plugins") or {})


def test_purchase_rows_carry_what_the_page_shows(api):
    client, module = api
    approved = _buy(module)
    pkg = module._pkg
    payments = pkg.Payments(pkg._ledger(), module._mandate_now, lambda m, d: True)
    payments.complete({"purchase_id": approved["purchase_id"], "amount": "19.50", "reference": "ORD-1"})
    _buy(module, approve=False, purpose="Second lamp")
    rows = client.get("/api/plugins/vixi-payments/overview").json()["purchases"]
    assert rows[0]["status"] == "declined" and rows[0]["purpose"] == "Second lamp"
    assert rows[1]["status"] == "completed" and rows[1]["charged"] == "19.50 USD" and rows[1]["reference"] == "ORD-1"
    assert rows[1]["created_at"].endswith("+00:00")
    assert not any("card" in key and "number" in key for row in rows for key in row)
