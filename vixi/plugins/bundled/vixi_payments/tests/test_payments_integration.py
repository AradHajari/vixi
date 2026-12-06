"""The plugin against upstream pieces: the real consent prompt (gateway path), the real local vault
for the card-fill guard, and registration through a plugin context."""

from __future__ import annotations

import json

import pytest

from approval import gate as approval_gate
from approval.context import set_current_session_key

SESSION = "test:vixi-payments"


@pytest.fixture
def gateway(monkeypatch):
    """A gateway session whose approval card is answered by ``answer`` (records each card)."""
    from approval import context as approval_context

    set_current_session_key(SESSION)
    monkeypatch.setenv("HERMES_SESSION_KEY", SESSION)
    monkeypatch.setenv("HERMES_GATEWAY_SESSION", "1")
    monkeypatch.setattr(approval_context, "_get_approval_config", lambda: {"mode": "manual", "timeout": 30})
    state = {"answer": "once", "cards": []}

    def notify(data):
        state["cards"].append(data)
        approval_gate.resolve_gateway_approval(SESSION, state["answer"])

    approval_gate.register_gateway_notify(SESSION, notify)
    yield state
    approval_gate.unregister_gateway_notify(SESSION)


def card_tools(plugin, fake_ctx, ledger, **settings):
    ctx = fake_ctx(settings)
    return plugin.Plugin(ctx, ledger=lambda: ledger)  # the production approver


def request(tools, amount="12.00"):
    return json.loads(tools.request({"merchant": "Example Shop", "merchant_url": "https://shop.example.com",
                                     "amount": amount, "category": "shopping", "purpose": "Phone case"}))


class TestRealApprovalPrompt:
    def test_gateway_card_approves_once(self, plugin, fake_ctx, ledger, gateway):
        result = request(card_tools(plugin, fake_ctx, ledger))
        assert result["status"] == "approved"
        card = gateway["cards"][0]
        assert card["command"] == "Pay up to 12.00 USD at Example Shop"
        assert "Phone case" in card["description"]
        assert card.get("allow_permanent") is False and card.get("allow_session") is False

    def test_gateway_deny(self, plugin, fake_ctx, ledger, gateway):
        gateway["answer"] = "deny"
        assert request(card_tools(plugin, fake_ctx, ledger))["status"] == "declined"

    def test_yolo_does_not_skip_the_prompt(self, plugin, fake_ctx, ledger, gateway, monkeypatch):
        monkeypatch.setenv("HERMES_YOLO_MODE", "1")
        gateway["answer"] = "deny"
        assert request(card_tools(plugin, fake_ctx, ledger))["status"] == "declined"
        assert len(gateway["cards"]) == 1

    def test_no_one_to_ask_declines(self, plugin, fake_ctx, ledger, monkeypatch):
        for var in ("HERMES_GATEWAY_SESSION", "HERMES_INTERACTIVE"):
            monkeypatch.delenv(var, raising=False)
        set_current_session_key("test:vixi-payments:unattended")
        assert request(card_tools(plugin, fake_ctx, ledger))["status"] == "declined"


# ---- card-fill guard over the real local vault ------------------------------------------------

@pytest.fixture
def vault():
    from agent.vault_store import get_vault_store

    store = get_vault_store()
    def add(number, origin="https://shop.example.com", kind="payment"):
        if kind == "login":
            return store.add_item(kind="login", label="Shop login", origin=origin,
                                  secret={"identifier_type": "email", "identifier": "me@example.com", "password": "pw"}).id
        return store.add_item(kind="payment", label="Visa", origin=origin,
                              secret={"card_number": number, "exp_month": "12", "exp_year": "2030", "cvc": "123"}).id
    return add


def guard_for(plugin, fake_ctx, ledger, approver, **settings):
    tools = plugin.Plugin(fake_ctx(settings), approver=approver, ledger=lambda: ledger)
    return tools, plugin.Guard(tools.payments, live_enabled=lambda: tools.mandate().live_enabled)


def fill(guard, handle):
    return guard(tool_name="browser_vault", args={"action": "fill", "handle": handle}, task_id="t")


class TestCardFillGuard:
    def test_no_purchase_no_fill(self, plugin, fake_ctx, ledger, approver, vault):
        _, guard = guard_for(plugin, fake_ctx, ledger, approver)
        blocked = fill(guard, vault("4242 4242 4242 4242"))
        assert blocked["action"] == "block" and "payments_request" in blocked["message"]

    def test_approved_purchase_allows_test_card_on_that_site_only(self, plugin, fake_ctx, ledger, approver, vault):
        tools, guard = guard_for(plugin, fake_ctx, ledger, approver)
        pid = request(tools)["purchase_id"]
        handle = vault("4242424242424242")
        assert fill(guard, handle) is None
        assert "card_fill_allowed" in [e["kind"] for e in ledger.events(pid)]
        other = vault("4242424242424242", origin="https://other.example.net")
        assert fill(guard, other)["action"] == "block"

    def test_real_card_needs_live_mode(self, plugin, fake_ctx, ledger, approver, vault):
        tools, guard = guard_for(plugin, fake_ctx, ledger, approver)
        request(tools)
        real = vault("4111 1111 1111 1112")
        assert "test mode" in fill(guard, real)["message"]
        tools, guard = guard_for(plugin, fake_ctx, ledger, approver, live_enabled=True)
        assert fill(guard, real) is None

    def test_completed_purchase_closes_the_window(self, plugin, fake_ctx, ledger, approver, vault):
        tools, guard = guard_for(plugin, fake_ctx, ledger, approver)
        pid = request(tools)["purchase_id"]
        tools.complete({"purchase_id": pid, "amount": "12.00", "reference": "R1"})
        assert fill(guard, vault("4242424242424242"))["action"] == "block"

    def test_logins_and_other_tools_pass(self, plugin, fake_ctx, ledger, approver, vault):
        _, guard = guard_for(plugin, fake_ctx, ledger, approver)
        login = vault(None, kind="login")
        assert fill(guard, login) is None
        assert guard(tool_name="browser_vault", args={"action": "list"}) is None
        assert guard(tool_name="terminal", args={"command": "ls"}) is None

    def test_stripe_link_spend_needs_matching_approval(self, plugin, fake_ctx, ledger, approver):
        tools, guard = guard_for(plugin, fake_ctx, ledger, approver)
        cmd = ("link-cli spend-request create --payment-method-id pm_1 --merchant-name Shop "
               "--merchant-url https://shop.example.com --amount {} --request-approval")
        assert guard(tool_name="terminal", args={"command": cmd.format(1200)})["action"] == "block"
        json.loads(tools.request({"merchant": "Shop", "merchant_url": "https://shop.example.com", "amount": "12.00",
                                  "category": "shopping", "purpose": "Case", "route": "stripe_link"}))
        assert guard(tool_name="terminal", args={"command": cmd.format(1200)}) is None
        assert guard(tool_name="terminal", args={"command": cmd.format(1201)})["action"] == "block"
        assert guard(tool_name="terminal", args={"command": "link-cli auth status"}) is None


class TestRegistration:
    def test_register_and_slash(self, plugin, fake_ctx, monkeypatch):
        ctx = fake_ctx({"merchant_limits": {"amazon.com": "50"}})
        plugin.register(ctx)
        assert set(ctx.tools) == {"payments_status", "payments_request", "payments_complete", "payments_cancel",
                                  "flights_search"}
        assert {t["toolset"] for t in ctx.tools.values()} == {"vixi_payments"}
        assert ctx.tools["flights_search"]["check_fn"]() is False
        monkeypatch.setenv("DUFFEL_ACCESS_TOKEN", "duffel_test_x")
        assert ctx.tools["flights_search"]["check_fn"]() is True
        assert len(ctx.hooks["pre_tool_call"]) == 1
        text = ctx.commands["payments"]("")
        assert "test mode" in text and "No purchases yet." in text and "amazon.com 50.00 USD" in text
        status = json.loads(ctx.tools["payments_status"]["handler"]({}))
        assert status["limits"]["per_purchase_limit"] == "100.00 USD"

    def test_manifest_lists_what_register_registers(self, plugin, fake_ctx):
        import hermes_yaml as yaml
        from pathlib import Path

        manifest = yaml.safe_load((Path(plugin.__file__).parent / "plugin.yaml").read_text())
        ctx = fake_ctx()
        plugin.register(ctx)
        assert sorted(manifest["provides_tools"]) == sorted(ctx.tools)
        assert manifest["provides_hooks"] == sorted(ctx.hooks)
