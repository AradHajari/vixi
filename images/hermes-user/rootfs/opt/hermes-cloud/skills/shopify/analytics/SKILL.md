---
name: analytics
description: "Sales numbers, top products, revenue by period, ShopifyQL reports: answer questions about store performance."
version: 1.1.2
triggers: ["sales last week", "top selling products", "revenue this month", report, analytics, "best sellers", "how are sales", "how much did i sell", "best selling items", "store performance", "conversion rate"]
tools: [shop_context, shopify_store_overview, shopify_graphql_query, shopify_bulk_query]
related: [store-ops, orders, bulk-ops, playbooks]
---

# Analytics

Read-only performance reporting. Scopes (`shop_context`): `shopifyqlQuery` needs `read_reports` (+ Protected customer data on some tables); order fallbacks need `read_orders`.

- **Quick**: `shopify_store_overview` (7d, unfulfilled, low stock, timezone); counts: `ordersCount`, `productsCount`, `customersCount`.
- **Trends / top products / channels / regions**: `shopifyqlQuery` (report exact errors).
- **Fallbacks**: sum paginated `orders` (small windows) or aggregate `shopify_bulk_query` line items (`shopify/bulk-ops`).
- **Rules**: state date range, timezone, currency, exclusions (cancelled/test/refunds), exact vs approximate. Compare equal windows; show both numbers with %. Margin needs `unitCost` (say uncomputable if blank). Weekly report: `shopify/playbooks` (`weekly-report.md`).
- **Pitfalls**: `precision: AT_LEAST` -> "at least N". >250 orders: paginate/bulk (overview gross sales cap at 250, `grossSalesSampled`). ShopifyQL schemas vary by plan — check `tableData.columns` via small probe/docs. Data lags minutes-hours (don't compare partial today vs full day). No GA/Meta/TikTok data outside ShopifyQL.

Ref: `references/shopifyql.md`.
