# Playbook: weekend sale on best sellers

Defaults: top 10 active products by 30d units, 20% off, Fri 00:00-Sun 23:59 shop TZ, automatic discount, no stacking.
1. `shop_context` (currency) + `shopify_store_overview` (`ianaTimezone`); confirm %, window, count, ranking metric.
2. **Best sellers**: `BulkOrderLines` (`shopify/bulk-ops/references/bulk-queries.md`, 30d, `-status:cancelled -test:true`), sum `quantity` by `product.id`; skip DRAFT/ARCHIVED, OOS, or already-discounted. Preview via `SalePricePreview` (title, units, old -> sale price).
3. **Mechanism**:
   - **A (recommended)**: automatic discount (`shopify/marketing/references/discounts.md`, `items.products.productsToAdd`) — no price writes, auto-ends at `endsAt`, undo via `discountAutomaticDeactivate` (cart/checkout only, no product-page strikethrough).
   - **B (strikethrough)**: `compareAtPrice`=old, `price`=sale via `productVariantsBulkUpdate` (`shopify/catalog/references/variants.md`) — offer `schedule/reminders` to revert; undo via `version_restore(checkpoint: seq, dry_run: true)` or `bulk-reprice.md`.
4. **Apply & verify**: preview products, window (shop TZ + UTC), mechanism, customer view (no revenue promises) -> confirm -> mutate -> verify via `SaleCheck` (`SCHEDULED`/`ACTIVE`, dates, items). Report discount ID + undo plan; offer email/banner copy (Vixi cannot send email; `shopify/marketing-content`).

```graphql
query SaleCheck($id: ID!) { automaticDiscountNode(id: $id) { id automaticDiscount { ... on DiscountAutomaticBasic { title status startsAt endsAt summary customerGets { value { ... on DiscountPercentage { percentage } } items { ... on DiscountProducts { products(first: 20) { nodes { id title } } } } } } } } }
query SalePricePreview($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id title status totalInventory priceRangeV2 { minVariantPrice { amount currencyCode } } compareAtPriceRange { minVariantCompareAtPrice { amount } } } } }
```
