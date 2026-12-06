"""Vixi Shopify store operations: read orders, products, inventory and customers; change the store
only with the owner's approval.

Tools (toolset ``vixi_shopify``): ``shopify_store`` (health, scopes, counts, low stock, recent changes),
``shopify_orders``, ``shopify_products``, ``shopify_inventory``, ``shopify_customers``,
``shopify_graphql`` (any read-only Admin GraphQL query) and ``shopify_mutate`` (any write). Every write
is shown to the owner first through the plugin API's per-call consent prompt
(``ctx.request_consent``: approve once or deny; YOLO does not skip it; unattended runs are refused), with its risk (money / deletion / customer-facing) and the
exact values, then sent once and recorded in ``plugin-data/vixi-shopify/changes.jsonl``.
"""

from __future__ import annotations

import json
import logging
import time
from typing import Any, Callable, Optional

from .client import ShopifyClient, ShopifyError, TokenSource, normalize_shop
from .operations import DocumentError, describe, parse

logger = logging.getLogger(__name__)
PLUGIN_ID = "vixi-shopify"
TOOLSET = "vixi_shopify"

OVERVIEW = """query VixiOverview($low: String!) {
  shop { name myshopifyDomain currencyCode plan { displayName } }
  currentAppInstallation { accessScopes { handle } }
  productsCount { count }
  customersCount { count }
  ordersLast7Days: ordersCount(query: "created_at:>=-7d") { count }
  unfulfilled: ordersCount(query: "fulfillment_status:unfulfilled AND status:open") { count }
  lowStock: productVariants(first: 10, query: $low) { nodes { id sku displayName inventoryQuantity } }
  locations(first: 10) { nodes { id name isActive } }
}"""

ORDERS = """query VixiOrders($first: Int!, $after: String, $query: String) {
  orders(first: $first, after: $after, query: $query, sortKey: CREATED_AT, reverse: true) {
    pageInfo { hasNextPage endCursor }
    nodes { id name createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus
      currentTotalPriceSet { shopMoney { amount currencyCode } }
      customer { id displayName }
      lineItems(first: 20) { nodes { title quantity sku } } }
  }
}"""

PRODUCTS = """query VixiProducts($first: Int!, $after: String, $query: String) {
  products(first: $first, after: $after, query: $query, sortKey: UPDATED_AT, reverse: true) {
    pageInfo { hasNextPage endCursor }
    nodes { id title handle status vendor productType totalInventory
      variants(first: 20) { nodes { id title sku price inventoryQuantity } } }
  }
}"""

INVENTORY = """query VixiInventory($first: Int!, $after: String, $query: String) {
  productVariants(first: $first, after: $after, query: $query) {
    pageInfo { hasNextPage endCursor }
    nodes { id sku displayName inventoryQuantity
      inventoryItem { id tracked
        inventoryLevels(first: 10) { nodes { location { id name }
          quantities(names: ["available", "on_hand", "committed"]) { name quantity } } } } }
  }
}"""

CUSTOMERS = """query VixiCustomers($first: Int!, $after: String, $query: String) {
  customers(first: $first, after: $after, query: $query, sortKey: UPDATED_AT, reverse: true) {
    pageInfo { hasNextPage endCursor }
    nodes { id displayName createdAt tags numberOfOrders
      defaultEmailAddress { emailAddress }
      amountSpent { amount currencyCode } }
  }
}"""

_LIST_PARAMS = {
    "query": {"type": "string", "description": "Shopify search syntax, e.g. 'financial_status:paid created_at:>=2026-11-01'."},
    "first": {"type": "integer", "description": "Page size, 1-50 (default 20)."},
    "after": {"type": "string", "description": "endCursor from the previous page."},
}


def _list_schema(name: str, what: str) -> dict[str, Any]:
    return {"name": name, "description": what,
            "parameters": {"type": "object", "properties": dict(_LIST_PARAMS), "additionalProperties": False}}


SCHEMAS: dict[str, dict[str, Any]] = {
    "shopify_store": {
        "name": "shopify_store",
        "description": ("Check the connected Shopify store: name, plan, currency, granted API scopes, product/customer "
                        "counts, orders in the last 7 days, unfulfilled orders, low-stock variants, locations and "
                        "the latest changes Vixi made. Call it first."),
        "parameters": {"type": "object", "properties": {
            "low_stock_threshold": {"type": "integer", "description": "Default 5."}}, "additionalProperties": False},
    },
    "shopify_orders": _list_schema("shopify_orders", "List orders, newest first, with totals, payment and fulfillment "
                                                      "status, customer and line items."),
    "shopify_products": _list_schema("shopify_products", "List products with status, inventory and variants (SKU, "
                                                          "price, quantity)."),
    "shopify_inventory": _list_schema("shopify_inventory", "Inventory by variant and location (available, on hand, "
                                                            "committed). Filter with e.g. 'sku:ABC-1' or "
                                                            "'inventory_quantity:<=5'."),
    "shopify_customers": _list_schema("shopify_customers", "List customers with order count, amount spent, tags "
                                                            "and email (needs Shopify's protected customer data access)."),
    "shopify_graphql": {
        "name": "shopify_graphql",
        "description": ("Run one read-only Shopify Admin GraphQL query for anything the list tools don't cover "
                        "(fulfillment orders, discounts, collections, metafields, analytics). Mutations are refused "
                        "here: use shopify_mutate."),
        "parameters": {"type": "object", "properties": {
            "query": {"type": "string"}, "variables": {"type": "object"}},
            "required": ["query"], "additionalProperties": False},
    },
    "shopify_mutate": {
        "name": "shopify_mutate",
        "description": (
            "Change the store with one Admin GraphQL mutation (update a product or price, adjust inventory with "
            "inventoryAdjustQuantities, tag or fulfil an order, create a discount, refund…). The owner sees the "
            "change and its values and must approve it; it is sent once, never retried. Pass values as variables, "
            "always request userErrors { field message }, and read back the result. If it fails after sending, "
            "check the store before trying again."),
        "parameters": {"type": "object", "properties": {
            "mutation": {"type": "string", "description": "One GraphQL mutation document."},
            "variables": {"type": "object"},
            "reason": {"type": "string", "description": "One sentence for the owner: what changes and why."}},
            "required": ["mutation", "reason"], "additionalProperties": False},
    },
}


def ask_owner(ctx: Any) -> Callable[[str, str], bool]:
    """The store-change approver: the plugin API's per-call consent prompt (``ctx.request_consent``)."""
    return lambda message, description: ctx.request_consent(message, description,
                                                            title="Approve this store change?", high_risk=True)


def _secret(name: str) -> str:
    from agent.secret_scope import get_secret_str

    return get_secret_str(name, "").strip()


def _changes_file():
    from plugins.plugin_storage import plugin_data_dir

    return plugin_data_dir(PLUGIN_ID) / "changes.jsonl"


class Plugin:
    def __init__(self, ctx: Any, *, approver: Optional[Callable[[str, str], bool]] = None,
                 client: Optional[Callable[[], ShopifyClient]] = None, changes_file: Callable = _changes_file):
        self._ctx = ctx
        self._approve = approver or ask_owner(ctx)
        self._client_fn = client or self._default_client
        self._changes_file = changes_file

    # ---- plumbing -------------------------------------------------------------------------

    def _default_client(self) -> ShopifyClient:
        shop = normalize_shop(self._ctx.get_config("shop", "") or _secret("SHOPIFY_SHOP"))
        tokens = TokenSource(shop, token=_secret("SHOPIFY_ACCESS_TOKEN"), client_id=_secret("SHOPIFY_CLIENT_ID"),
                             client_secret=_secret("SHOPIFY_CLIENT_SECRET"))
        return ShopifyClient(shop, tokens, api_version=str(self._ctx.get_config("api_version", "2026-10")))

    def _run(self, fn: Callable[[dict], dict], params: Any) -> str:
        try:
            return json.dumps(fn(params if isinstance(params, dict) else {}), default=str)
        except (ShopifyError, DocumentError) as exc:
            return json.dumps({"ok": False, "error": str(exc)})
        except Exception:
            logger.exception("vixi-shopify tool failed")
            return json.dumps({"ok": False, "error": "The Shopify tool failed."})

    def _page(self, document: str, params: dict) -> dict:
        first = max(1, min(int(params.get("first") or 20), 50))
        variables = {"first": first, "after": params.get("after") or None, "query": params.get("query") or None}
        return self._client_fn().execute(document, variables, write=False)

    def _record(self, entry: dict) -> None:
        try:
            with open(self._changes_file(), "a", encoding="utf-8") as fh:
                fh.write(json.dumps(entry, sort_keys=True, default=str) + "\n")
        except OSError:
            logger.warning("vixi-shopify: could not write the change log", exc_info=True)

    def recent_changes(self, limit: int = 10) -> list[dict]:
        try:
            lines = self._changes_file().read_text(encoding="utf-8").splitlines()
        except (OSError, FileNotFoundError):
            return []
        out = []
        for line in lines[-limit:][::-1]:
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            out.append({k: entry.get(k) for k in ("at", "fields", "reason", "outcome", "user_errors")})
        return out

    # ---- tools ----------------------------------------------------------------------------

    def store(self, params: Any, **_: Any) -> str:
        def run(p: dict) -> dict:
            threshold = max(0, min(int(p.get("low_stock_threshold") or 5), 10_000))
            client = self._client_fn()
            result = client.execute(OVERVIEW, {"low": f"inventory_quantity:<={threshold}"}, write=False)
            data = result.get("data") or {}
            scopes = sorted(s.get("handle") for s in ((data.get("currentAppInstallation") or {})
                                                      .get("accessScopes") or []))
            return {"ok": not result["errors"], "shop": client.shop, "api_version": client.api_version,
                    "store": data.get("shop"), "scopes": scopes,
                    "counts": {k: (data.get(k) or {}).get("count") for k in
                               ("productsCount", "customersCount", "ordersLast7Days", "unfulfilled")},
                    "low_stock": (data.get("lowStock") or {}).get("nodes"),
                    "locations": (data.get("locations") or {}).get("nodes"),
                    "errors": result["errors"], "recent_changes": self.recent_changes()}
        return self._run(run, params)

    def orders(self, params: Any, **_: Any) -> str:
        return self._run(lambda p: self._page(ORDERS, p), params)

    def products(self, params: Any, **_: Any) -> str:
        return self._run(lambda p: self._page(PRODUCTS, p), params)

    def inventory(self, params: Any, **_: Any) -> str:
        return self._run(lambda p: self._page(INVENTORY, p), params)

    def customers(self, params: Any, **_: Any) -> str:
        return self._run(lambda p: self._page(CUSTOMERS, p), params)

    def graphql(self, params: Any, **_: Any) -> str:
        def run(p: dict) -> dict:
            document = str(p.get("query") or "")
            op = parse(document)
            if op.kind != "query":
                raise DocumentError(f"this tool only reads; send {op.kind}s through shopify_mutate")
            if any(f.startswith("__") for f in op.fields) or "__schema" in document or "__type" in document:
                raise DocumentError("schema introspection is not available; use the Shopify Admin API reference")
            variables = p.get("variables") if isinstance(p.get("variables"), dict) else None
            return self._client_fn().execute(document, variables, write=False)
        return self._run(run, params)

    def mutate(self, params: Any, **_: Any) -> str:
        def run(p: dict) -> dict:
            document = str(p.get("mutation") or "")
            reason = str(p.get("reason") or "").strip()[:300]
            if not reason:
                raise DocumentError("reason is required: one sentence the owner reads before approving")
            op = parse(document)
            if op.kind != "mutation":
                raise DocumentError("shopify_mutate takes one mutation; use the read tools for queries")
            variables = p.get("variables") if isinstance(p.get("variables"), dict) else None
            client = self._client_fn()
            title, description = describe(op, variables, reason, client.shop)
            entry = {"at": time.time(), "shop": client.shop, "fields": op.fields, "risk": op.risk, "reason": reason,
                     "variables": variables}
            try:
                approved = bool(self._approve(title, description))
            except Exception:
                logger.exception("vixi-shopify: the approval prompt failed; the change is declined")
                approved = False  # a broken prompt never approves
            if not approved:
                self._record(dict(entry, outcome="declined"))
                return {"ok": False, "declined": True,
                        "error": "The owner did not approve this change. Do not retry it another way; ask them."}
            try:
                result = client.execute(document, variables, write=True)
            except ShopifyError as exc:
                self._record(dict(entry, outcome="unknown", error=str(exc)))
                raise
            outcome = "applied" if result["ok"] else ("refused" if result["user_errors"] else "failed")
            self._record(dict(entry, outcome=outcome, user_errors=result["user_errors"], errors=result["errors"]))
            return dict(result, risk=op.risk, outcome=outcome)
        return self._run(run, params)


def register(ctx: Any) -> None:
    plugin = Plugin(ctx)

    def configured() -> bool:
        try:
            return bool((ctx.get_config("shop", "") or _secret("SHOPIFY_SHOP")) and (
                _secret("SHOPIFY_ACCESS_TOKEN") or (_secret("SHOPIFY_CLIENT_ID") and _secret("SHOPIFY_CLIENT_SECRET"))))
        except RuntimeError:  # UnscopedSecretError: no profile scope here, so the tools stay hidden
            logger.debug("vixi-shopify: secrets not readable here", exc_info=True)
            return False

    for name, handler in (("shopify_store", plugin.store), ("shopify_orders", plugin.orders),
                          ("shopify_products", plugin.products), ("shopify_inventory", plugin.inventory),
                          ("shopify_customers", plugin.customers), ("shopify_graphql", plugin.graphql),
                          ("shopify_mutate", plugin.mutate)):
        ctx.register_tool(name=name, toolset=TOOLSET, schema=SCHEMAS[name], handler=handler, check_fn=configured)
