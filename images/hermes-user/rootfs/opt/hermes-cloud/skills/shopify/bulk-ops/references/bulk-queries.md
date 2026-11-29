# Bulk queries & batched writes

`shopify_bulk_query {query, resume, max_rows, wait_s}` (read-only; `max_rows` default 2,000 / max 10,000; `wait_s` default 25 / max 55). Pass inner named query; child rows have `__parentId`.
- Existing export running -> attaches (`resumed:true`; verify match). Statuses: `RUNNING` -> `resume:<operation_id>`; `COMPLETED`; `FAILED|CANCELED|EXPIRED` (`error_code`, `partial:true`); `REJECTED` (`user_errors`).
- Rules: `edges{node{...}}` (no `nodes`, no `first`/`after`); <=2 nested connections; minimal fields; standard `query:` (>60d orders need `read_all_orders`); `truncated:true` -> narrow filter; group flat rows by `__parentId`.
- `BulkOrderLines`: group by `product.id`/`variant.id`, sum `quantity`, value = `quantity * discountedUnitPriceSet` (or `originalUnitPriceSet` pre-discount); exclude cancelled/test, report refunds separately.
- **Batched writes** (no `bulkOperationRunMutation` / staged JSONL — state plainly): read & diff -> preview count + 5 samples -> note newest `seq` in `version_history` (checkpoint for `version_restore(checkpoint:seq,dry_run:true)`) -> apply sequentially, 1 op/call (`productVariantsBulkUpdate` <=250 variants/1 product or 3-5 small aliased `productUpdate` roots; `metafieldsSet` <=25; `inventoryAdjustQuantities` multi-change). Never split >50-item arrays to dodge HIGH-risk approval; no parallel writes; pause on `THROTTLED`; stop on first `userErrors`; re-read samples.

```graphql
query BulkCatalog{products(query:"status:active"){edges{node{id title handle status vendor productType tags totalInventory variants{edges{node{id sku price compareAtPrice inventoryQuantity}}}}}}}
query BulkOrderLines{orders(query:"created_at:>=2026-09-19 -status:cancelled -test:true"){edges{node{id name createdAt lineItems{edges{node{id quantity title sku product{id title}variant{id}discountedUnitPriceSet{shopMoney{amount currencyCode}}}}}}}}}
query BulkCustomers{customers(query:"orders_count:>=1"){edges{node{id displayName tags numberOfOrders createdAt amountSpent{amount currencyCode}lastOrder{id createdAt}defaultEmailAddress{emailAddress marketingState}}}}}
query BulkInventory{inventoryItems(query:"tracked:true"){edges{node{id sku tracked variant{id displayName product{id title}}inventoryLevels{edges{node{id location{id name}quantities(names:["available","on_hand"]){name quantity}}}}}}}}
query BulkSeoGaps{products(query:"status:active"){edges{node{id title handle seo{title description}descriptionHtml}}}}
query CurrentBulk{currentBulkOperation(type:QUERY){id status errorCode objectCount fileSize url partialDataUrl createdAt completedAt}}
```
