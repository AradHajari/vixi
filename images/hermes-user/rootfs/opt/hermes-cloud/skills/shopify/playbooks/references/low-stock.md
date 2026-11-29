# Playbook: low stock & reorder list

Read-only unless merchant asks to tag/hide products.
1. `shop_context` + `shopify_store_overview` (first 10 low variants only).
2. Pull all low variants (`inventory_quantity:<=N`, default `N=5` and state it) via `LowStockVariants` (`shopify/inventory/references/inventory.md`).
3. Velocity: 30d units via `BulkOrderLines` (`shopify/bulk-ops/references/bulk-queries.md`) grouped by `variant.id`. `days_of_cover = available / (units30 / 30)` (0 sales -> "no recent sales").
4. Optional `custom.reorder_point` metafield (below; never guess if unset).
5. Table: product, variant/SKU, available, incoming, sold 30d, days of cover, `reorder = max(0, velocity * lead_days + safety - available - incoming)` (ask `lead_days`; state formula).
6. Only if asked: `tagsAdd` `low-stock` or set OOS to `DRAFT` (storefront-visible: preview & confirm). Untracked variants lack stock; `inventoryQuantity` sums across locations; never alter stock to fix reports.

```graphql
query ProductsWithReorderPoint($q: String, $after: String) { products(first: 100, after: $after, query: $q) { pageInfo { hasNextPage endCursor } nodes { id title totalInventory reorderPoint: metafield(namespace: "custom", key: "reorder_point") { value } variants(first: 50) { nodes { id sku inventoryQuantity } } } } }
```
