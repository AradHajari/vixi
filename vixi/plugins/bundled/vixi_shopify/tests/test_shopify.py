"""vixi-shopify against a fake dev store: reads, approval-gated writes, throttling, auth modes."""

from __future__ import annotations

import json

import pytest

TOKEN = "shpat_test_token"  # the fake store's token (conftest.TOKEN)

SHOP = "vixi-test.myshopify.com"


def make(plugin, mods, store, tmp_path, *, answer=True, token=TOKEN, client_creds=None, sleeps=None):
    prompts = []

    def approver(title, description):
        prompts.append((title, description))
        return answer

    def client():
        if client_creds:
            tokens = mods.client.TokenSource(SHOP, client_id=client_creds[0], client_secret=client_creds[1],
                                             base_url=store.url)
        else:
            tokens = mods.client.TokenSource(SHOP, token=token)
        sleep = (lambda s: sleeps.append(s)) if sleeps is not None else (lambda s: None)
        return mods.client.ShopifyClient(SHOP, tokens, base_url=store.url, sleep=sleep)

    tools = plugin.Plugin(object(), approver=approver, client=client, changes_file=lambda: tmp_path / "changes.jsonl")
    return tools, prompts


class TestOperations:
    def test_parse(self, mods):
        op = mods.operations.parse('mutation Fix($p: ProductUpdateInput!) { a: productUpdate(product: $p) '
                                   '{ product { id } userErrors { field message } } tagsAdd(id: "x", tags: ["}"]) '
                                   '{ userErrors { message } } }')
        assert op.kind == "mutation" and op.name == "Fix" and op.fields == ["productUpdate", "tagsAdd"]
        assert op.risk == "change"
        assert mods.operations.parse("{ shop { name } }").kind == "query"
        assert mods.operations.parse('mutation { refundCreate(input: {}) { refund { id } } }').risk == "high"
        assert mods.operations.parse('mutation { fulfillmentCreate(fulfillment: {}) { fulfillment { id } } }'
                                     ).risk == "customer-facing"
        q = mods.operations.parse('# mutation { productDelete }\nquery { products(first: 1, query: "mutation") '
                                  '{ nodes { id } } }')
        assert q.kind == "query" and q.fields == ["products"]

    def test_unreadable_documents_are_refused(self, mods):
        for doc in ("", "query { a } query { b }", "mutation { a(", "...F", "{ ...F } fragment F on Shop { id }"):
            with pytest.raises(mods.operations.DocumentError):
                mods.operations.parse(doc)

    def test_shop_domain(self, mods):
        assert mods.client.normalize_shop("https://Vixi-Test.myshopify.com/admin") == SHOP
        assert mods.client.normalize_shop("vixi-test") == SHOP
        with pytest.raises(mods.client.ShopifyError):
            mods.client.normalize_shop("evil.example.com")


class TestReads:
    def test_store_overview(self, plugin, mods, store, tmp_path):
        tools, _ = make(plugin, mods, store, tmp_path)
        out = json.loads(tools.store({"low_stock_threshold": 4}))
        assert out["ok"] and out["store"]["name"] == "Vixi Test Store"
        assert out["scopes"] == ["read_orders", "write_products"]
        assert out["counts"]["unfulfilled"] == 1 and out["low_stock"][0]["sku"] == "MUG-1"
        req = store.requests[-1]
        assert req["path"] == "/admin/api/2026-10/graphql.json" and req["token"] == TOKEN
        assert req["variables"] == {"low": "inventory_quantity:<=4"}

    def test_lists_page(self, plugin, mods, store, tmp_path):
        tools, _ = make(plugin, mods, store, tmp_path)
        out = json.loads(tools.orders({"query": "financial_status:paid", "first": 500}))
        assert out["ok"] and out["data"]["orders"]["nodes"][0]["name"] == "#1001"
        assert store.requests[-1]["variables"] == {"first": 50, "after": None, "query": "financial_status:paid"}

    def test_graphql_is_read_only(self, plugin, mods, store, tmp_path):
        tools, _ = make(plugin, mods, store, tmp_path)
        refused = json.loads(tools.graphql({"query": "mutation { productDelete(input: {id: \"1\"}) { deletedProductId } }"}))
        assert not refused["ok"] and "shopify_mutate" in refused["error"]
        assert not json.loads(tools.graphql({"query": "{ __schema { types { name } } }"}))["ok"]
        assert store.requests == []
        assert json.loads(tools.graphql({"query": "{ products(first: 1) { nodes { id } } }"}))["ok"]

    def test_throttled_reads_retry(self, plugin, mods, store, tmp_path):
        sleeps = []
        tools, _ = make(plugin, mods, store, tmp_path, sleeps=sleeps)
        store.throttle = 2
        assert json.loads(tools.products({}))["ok"]
        assert len(store.requests) == 3 and sleeps == [0.5, 0.5]  # (50 - 49) / 100 → the 0.5 s floor

    def test_bad_token(self, plugin, mods, store, tmp_path):
        tools, _ = make(plugin, mods, store, tmp_path, token="shpat_wrong")
        out = json.loads(tools.store({}))
        assert not out["ok"] and "refused the access token (401)" in out["error"]
        assert "shpat_wrong" not in json.dumps(out)

    def test_client_credentials(self, plugin, mods, store, tmp_path):
        tools, _ = make(plugin, mods, store, tmp_path, client_creds=("cid", "s3cret"))
        assert json.loads(tools.products({}))["ok"] and store.issued_tokens == 1
        bad, _ = make(plugin, mods, store, tmp_path, client_creds=("cid", "nope"))
        assert "refused the app credentials" in json.loads(bad.products({}))["error"]


UPDATE = ("mutation Rename($product: ProductUpdateInput!) { productUpdate(product: $product) "
          "{ product { id title } userErrors { field message } } }")


class TestWrites:
    def test_approved_write_is_applied_and_logged(self, plugin, mods, store, tmp_path):
        tools, prompts = make(plugin, mods, store, tmp_path)
        out = json.loads(tools.mutate({"mutation": UPDATE, "reason": "Fix the product name",
                                       "variables": {"product": {"id": "gid://shopify/Product/1", "title": "Big Mug"}}}))
        assert out["ok"] and out["outcome"] == "applied"
        assert store.products["gid://shopify/Product/1"]["title"] == "Big Mug"
        title, description = prompts[0]
        assert title == f"Change {SHOP}: productUpdate"
        assert "Fix the product name" in description and "Big Mug" in description
        assert tools.recent_changes()[0]["outcome"] == "applied"

    def test_declined_write_is_not_sent(self, plugin, mods, store, tmp_path):
        tools, _ = make(plugin, mods, store, tmp_path, answer=False)
        out = json.loads(tools.mutate({"mutation": UPDATE, "reason": "r",
                                       "variables": {"product": {"id": "gid://shopify/Product/1", "title": "X"}}}))
        assert out["declined"] and store.requests == []
        assert tools.recent_changes()[0]["outcome"] == "declined"

    def test_user_errors_are_failures(self, plugin, mods, store, tmp_path):
        tools, _ = make(plugin, mods, store, tmp_path)
        out = json.loads(tools.mutate({"mutation": UPDATE, "reason": "r",
                                       "variables": {"product": {"id": "gid://shopify/Product/1", "title": ""}}}))
        assert not out["ok"] and out["outcome"] == "refused"
        assert out["user_errors"][0]["message"] == "Title can't be blank"

    def test_writes_are_never_retried(self, plugin, mods, store, tmp_path):
        tools, _ = make(plugin, mods, store, tmp_path)
        store.fail_writes_with = 503
        out = json.loads(tools.mutate({"mutation": UPDATE, "reason": "r",
                                       "variables": {"product": {"id": "gid://shopify/Product/1", "title": "Y"}}}))
        assert not out["ok"] and "may or may not have been applied" in out["error"]
        assert len(store.requests) == 1
        assert tools.recent_changes()[0]["outcome"] == "unknown"

    def test_high_risk_is_labelled(self, plugin, mods, store, tmp_path):
        tools, prompts = make(plugin, mods, store, tmp_path, answer=False)
        tools.mutate({"mutation": "mutation { refundCreate(input: {orderId: \"1\"}) { refund { id } } }",
                      "reason": "Refund the damaged mug"})
        assert "Risk: HIGH" in prompts[0][1]

    def test_mutate_needs_a_reason_and_a_mutation(self, plugin, mods, store, tmp_path):
        tools, prompts = make(plugin, mods, store, tmp_path)
        assert "reason is required" in json.loads(tools.mutate({"mutation": UPDATE}))["error"]
        assert "takes one mutation" in json.loads(tools.mutate({"mutation": "{ shop { name } }", "reason": "r"}))["error"]
        assert prompts == []


class TestRealApproval:
    def test_unattended_write_is_refused_by_upstream_prompt(self, plugin, mods, store, tmp_path, monkeypatch):
        from approval.context import set_current_session_key

        for var in ("HERMES_GATEWAY_SESSION", "HERMES_INTERACTIVE"):
            monkeypatch.delenv(var, raising=False)
        set_current_session_key("test:vixi-shopify:unattended")
        tools = plugin.Plugin(object(), client=lambda: mods.client.ShopifyClient(
            SHOP, mods.client.TokenSource(SHOP, token=TOKEN), base_url=store.url),
            changes_file=lambda: tmp_path / "c.jsonl")
        out = json.loads(tools.mutate({"mutation": UPDATE, "reason": "r",
                                       "variables": {"product": {"id": "gid://shopify/Product/1", "title": "Z"}}}))
        assert out["declined"] and store.requests == []


class TestRegistration:
    def test_tools_need_a_connection(self, plugin, ctx_cls, monkeypatch):
        ctx = ctx_cls({"shop": SHOP})
        plugin.register(ctx)
        assert len(ctx.tools) == 7 and {t["toolset"] for t in ctx.tools.values()} == {"vixi_shopify"}
        check = ctx.tools["shopify_mutate"]["check_fn"]
        assert check() is False
        monkeypatch.setenv("SHOPIFY_ACCESS_TOKEN", TOKEN)
        assert check() is True

    def test_manifest_matches(self, plugin, ctx_cls):
        import hermes_yaml
        from pathlib import Path

        manifest = hermes_yaml.safe_load((Path(plugin.__file__).parent / "plugin.yaml").read_text())
        ctx = ctx_cls()
        plugin.register(ctx)
        assert sorted(manifest["provides_tools"]) == sorted(ctx.tools)


def test_store_changes_ask_as_high_risk(plugin):
    """A store change is approved on the phone only with a hold and Face ID (``high_risk``)."""
    asked = []

    class Ctx:
        def request_consent(self, message, description, **kwargs):
            asked.append(kwargs)
            return True

    assert plugin.ask_owner(Ctx())("Refund order 1001", "Sends the customer $20.00") is True
    assert asked == [{"title": "Approve this store change?", "high_risk": True}]
