# ShopifyQL & analytics fallbacks

`shopifyqlQuery` needs `read_reports` (in `write_reports`); customer tables need Protected customer data. Plan limits vary (cohort/behaviour). Report `parseErrors`/access errors, then use fallbacks. Data lags minutes-hours.
- Syntax: `FROM <table> SHOW <metrics> [GROUP BY <dim>] [WHERE <cond>] [SINCE <date>] [UNTIL <date>] [ORDER BY <col> [DESC]] [LIMIT n]` (ignore `VISUALIZE`).
- Tables: `sales|products|orders|sessions|customers` (verify columns via Dev MCP `introspect_graphql_schema`/`search_docs_chunks` or tiny probe reading `tableData.columns`).
- `sales` metrics: `total_sales|gross_sales|net_sales|orders|average_order_value|units_sold`; dims: `product_title|product_type|vendor|day|week|month|billing_country|sales_channel|referrer_source`.
- Dates: `-7d|-30d|-3m|-1y|today|startOfMonth|startOfLastMonth|endOfLastMonth|YYYY-MM-DD`; `COMPARE TO previous_period`; `WITH TOTALS`.
- Fallbacks: small windows -> `SalesWindow` (sum `currentTotalPriceSet` - `totalRefundedSet`; state window, currency, excluded cancelled/test); big windows/best sellers -> `BulkOrderLines` (`shopify/bulk-ops/references/bulk-queries.md`). No GA/Meta/TikTok or ad-spend outside ShopifyQL; margin needs `unitCost`.

```graphql
query RunShopifyQL($q: String!) { shopifyqlQuery(query: $q) { parseErrors tableData { columns { name displayName dataType } rows } } }
# q: "FROM sales SHOW product_title, units_sold, net_sales GROUP BY product_title SINCE -30d UNTIL today ORDER BY net_sales DESC LIMIT 10"
query SalesWindow($q: String!, $after: String) { orders(first: 250, after: $after, query: $q) { pageInfo { hasNextPage endCursor } nodes { id name createdAt test cancelledAt currentTotalPriceSet { shopMoney { amount currencyCode } } totalRefundedSet { shopMoney { amount } } currentSubtotalLineItemsQuantity } } }
# q: "created_at:>=2026-10-01 created_at:<2026-11-01 -status:cancelled"
query StoreCounts { ordersCount(query: "created_at:>=2026-10-01", limit: 10000) { count precision } productsCount(query: "status:active") { count } customersCount { count } }
```
