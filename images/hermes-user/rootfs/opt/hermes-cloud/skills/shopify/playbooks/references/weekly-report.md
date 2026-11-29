# Playbook: weekly report

Window: last 7 full days vs prior 7 (state dates + shop TZ from `shopify_store_overview`).
1. Run `WeeklyNumbers` for orders, new customers, unfulfilled, low stock. Use `shopifyqlQuery` (`shopify/analytics/references/shopifyql.md`) for trends/channels when available; else note "computed from orders".
2. Net refunds; exclude test/cancelled orders and state exclusions. >250 weekly orders -> paginate or bulk (never extrapolate page 1). Report `shopMoney` currency (note if multi-currency).
3. Top 5 products (units & revenue) via `BulkOrderLines` (`shopify/bulk-ops/references/bulk-queries.md`) or `SalesWindow` (`shopify/analytics/references/shopifyql.md`).
4. Format: headline metrics + WoW delta (both values), 3 wins, 3 issues (unfulfilled >3d, low stock, refund spikes), 3 suggested actions — no unsupported causes. Sending via email/Slack/Telegram uses `messaging/sending`, not Shopify.

```graphql
query WeeklyNumbers($thisWeek: String!, $lastWeek: String!, $unfulfilled: String!) {
  thisWeek: ordersCount(query: $thisWeek, limit: 10000) { count precision } lastWeek: ordersCount(query: $lastWeek, limit: 10000) { count precision }
  unfulfilled: ordersCount(query: $unfulfilled, limit: 10000) { count precision } newCustomers: customersCount(query: "created_at:>=2026-10-12", limit: 10000) { count precision }
  lowStock: productVariantsCount(query: "inventory_quantity:<=5 product_status:active", limit: 5000) { count precision }
  recent: orders(first: 250, query: $thisWeek, sortKey: CREATED_AT) { nodes { id createdAt cancelledAt test currentTotalPriceSet { shopMoney { amount currencyCode } } totalRefundedSet { shopMoney { amount } } } }
}
```
