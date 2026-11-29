# Playbook: bulk reprice

Prefer an automatic discount (`weekend-sale.md`) for temporary promos.
1. **Scope**: confirm filter (vendor/collection/tag/type); read targets (`RepriceTargets` or `BulkCatalog` in `shopify/bulk-ops/references/bulk-queries.md`).
2. **Compute**: apply & state rounding rule, keep currency precision, flag prices < `unitCost`; don't edit `compareAtPrice` unless asked.
3. **Preview & confirm**: N variants across M products, 5 before/after samples, min/max delta, any < cost (>50 variants = HIGH-risk card).
4. **Apply**: note newest `seq` in `version_history` (checkpoint) -> `productVariantsBulkUpdate` (`allowPartialUpdates: false`, <=250/call, 1 product/call); stop on first `userErrors`.
5. **Verify & undo**: `VerifyReprice` samples + compare counts; undo = `version_restore(checkpoint: seq, dry_run: true)` first (conflicts need merchant ok for `force: true`).

```graphql
query RepriceTargets($q: String!, $after: String) { productVariants(first: 250, after: $after, query: $q) { pageInfo { hasNextPage endCursor } nodes { id sku price compareAtPrice product { id title vendor } inventoryItem { unitCost { amount currencyCode } } } } }
mutation ApplyReprice($productId: ID!, $variants: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $productId, variants: $variants, allowPartialUpdates: false) { productVariants { id sku price } userErrors { field message code } } }
query VerifyReprice($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id sku price compareAtPrice } } }
```
