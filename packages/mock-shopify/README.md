# @hermes/mock-shopify

A fake Shopify Admin GraphQL API (version 2026-04) for tests, Playwright e2e and local demos. It is not a canned-response stub:
every document is parsed and `validate()`d by graphql-js against the real SDL in `packages/shopify-schema/admin-2026-04.graphql`
and executed by in-memory resolvers, so an unknown field fails with `extensions.code: "undefinedField"` like on Shopify.

```ts
import { createMockShopify, MOCK_SHOP, MOCK_TOKEN } from "@hermes/mock-shopify";

const mock = createMockShopify({ seed: "demo", now: () => Date.parse("2026-10-19T12:00:00Z") });
// ctx.fetch drop-in: https://{shop}/admin/api/2026-04/graphql.json, /admin/oauth/access_token, bulk result urls
const res = await mock.fetch(`https://${MOCK_SHOP}/admin/api/2026-04/graphql.json`, {
  method: "POST",
  headers: { "x-shopify-access-token": MOCK_TOKEN, "content-type": "application/json" },
  body: JSON.stringify({ query: "{ shop { name } }" }),
});
```

## API

| Export | Purpose |
|---|---|
| `createMockShopify(opts?)` | `{shop?, token?, scopes?, seed?: "empty"\|"demo", now?, baseUrl?, bulkPolls?, oauth?: {clientId, clientSecret}, anyHost?}` returns the mock below |
| `mock.fetch(url, init)` | drop-in for `ctx.fetch`; throws `TypeError("fetch failed")` on injected network errors |
| `mock.store` | the in-memory state (`store.list("products")`, `store.get("orders", id)`, `store.insertOrder(...)`) for assertions and test setup |
| `mock.calls` | log of `{query, variables, operationName, token, status, mutation, at}` |
| `mock.failNext(kind, {times?, when?})` | `network`, `network_after` (mutation applied, connection then dropped), `500`, `502`, `503`, `401`, `403`, `429`, `throttled`, `bad_json`, `timeout`; `when: "query"\|"mutation"\|"any"` |
| `mock.throttleNext(n)` | next n GraphQL calls return `THROTTLED` with `extensions.cost.throttleStatus` |
| `mock.setScopes([...])`, `mock.revokeToken()`, `mock.reset(seed?)`, `mock.clearCalls()` | revoked token gives HTTP 401 until a new OAuth exchange issues a fresh token |
| `startMockShopifyServer({port?, host?, ...opts})` | real `node:http` server, same behaviour; returns `{url, graphqlUrl, close, mock}` |
| `mockOAuthInstall({clientSecret, state, shop?, code?, timestamp?})` | HMAC-signed callback query (`{code, params, query, searchParams}`), plus `verifyOAuthHmac(params, secret)` |
| `MOCK_SHOP`, `MOCK_TOKEN`, `DEFAULT_SCOPES`, `API_VERSION` | `demo-store.myshopify.com`, `shpat_mock_0000000000000000000000000000` (obviously fake), the Hermes core scope tier |

CLI: `pnpm --filter @hermes/mock-shopify start` (env `MOCK_SHOPIFY_PORT` (4020), `MOCK_SHOPIFY_TOKEN`, `MOCK_SHOPIFY_SHOP`,
`MOCK_SHOPIFY_SEED=empty`, `SHOPIFY_CLIENT_ID`/`SHOPIFY_CLIENT_SECRET` to make the token exchange check credentials).

## Behaviour worth knowing

- **Auth**: `X-Shopify-Access-Token` must equal the mock token, else HTTP 401 `[API] Invalid API key or access token ...`.
- **Scopes** are enforced per root field (`write_x` grants `read_x`). A miss returns `ACCESS_DENIED`:
  ``Access denied for orders field. Required access: `read_orders` access scope.`` Fulfillment orders accept any of the merchant-managed /
  assigned / third-party scopes or `write_fulfillments`. `metafieldsSet` and `metafieldDefinitions` check the owner type's scope.
- **Cost**: every response carries `extensions.cost` (`requestedQueryCost`, `actualQueryCost`, `throttleStatus`). Bucket 2000, restore 100/s on the
  injectable clock; a request above 1000 gets `MAX_COST_EXCEEDED`; an empty bucket gets `THROTTLED`.
- **Connections**: `first/after/last/before/reverse`, `pageInfo`, cursors; `first` or `last` is required (250 max) except inside bulk operations.
  `query:` supports `field:value`, `field:>=x`, `field:*wild*`, `-negation`, `AND`/`OR`, parentheses, quoted values, bare text; unknown fields
  produce `extensions.search[].warnings` like Shopify and are ignored.
- **Mutations** return payloads with `userErrors` (`field`, `message`, `code`) for the common cases: blank title, negative price, unknown id,
  duplicate handle/code/email, stale `compareDigest`/`changeFromQuantity`, over-refund, over-capture, bad quantities. They are atomic per call.
- **Unimplemented root fields** answer `mock-shopify: <field> is not implemented` (`extensions.code: NOT_IMPLEMENTED`), never a silent null.
- **Orders** keep derived fields (`displayFinancialStatus`, `totalRefundedSet`, `netPaymentSet`, `currentTotalPriceSet`, fulfillment status) consistent
  after refunds, captures, cancels, fulfillments. `refundCreate` only moves money for the `transactions` you pass (as on Shopify); restock lines
  put units back into `available`. `draftOrderComplete` commits inventory (`available` -> `committed`), `fulfillmentCreate` consumes it.
- **Bulk operations**: `bulkOperationRunQuery` runs the inner query without pagination limits, reports `RUNNING` for `bulkPolls` (default 1)
  polls then `COMPLETED`, and exposes `url` served by the mock (`/__mock/bulk/<id>.jsonl`, child lines carry `__parentId`). A missing scope
  in the inner query ends as `FAILED` / `ACCESS_DENIED`. One query at a time (`OPERATION_IN_PROGRESS`).
- **ShopifyQL**: `FROM sales SHOW total_sales, orders, ... [GROUP BY day|week|month|product_title|product_type] [SINCE -30d] [ORDER BY x DESC] [LIMIT n]`
  and `FROM sessions SHOW sessions, conversion_rate GROUP BY day` are computed from the store; anything else returns `parseErrors`.
- **Enums**: userError codes the mock invents that are not in a payload's enum fall back to `INVALID`/the first value, unless
  `MOCK_SHOPIFY_STRICT_ENUMS=1` (the test-suite sets it so mistakes fail loudly).
- Missing non-null fields get type-appropriate defaults (empty string, 0, `[]`, ...), so any selection on a real type resolves.

## Implemented root fields

Queries: `shop`, `currentAppInstallation`, `node(s)`, `product(s)`, `productByHandle`, `productByIdentifier`, `productsCount`, `productTags/Types/Vendors`,
`productVariant(s)`, `productVariantsCount`, `collection(s)`, `collectionByHandle/Identifier`, `collectionsCount`, `inventoryItem(s)`, `inventoryLevel`,
`location(s)`, `locationsCount`, `order(s)`, `ordersCount`, `refund`, `draftOrder(s)`, `draftOrdersCount`, `fulfillmentOrder(s)`, `assignedFulfillmentOrders`,
`customer(s)`, `customersCount`, `customerByIdentifier`, `segment(s)`, `segmentsCount`, `codeDiscountNode(s)`, `codeDiscountNodeByCode`, `automaticDiscountNode(s)`,
`discountNode(s)`, `discountNodesCount`, `giftCard(s)`, `giftCardsCount`, `page(s)`, `pagesCount`, `blog(s)`, `blogsCount`, `article(s)`, `menu(s)`,
`urlRedirect(s)`, `urlRedirectsCount`, `theme(s)`, `market(s)`, `primaryMarket`, `shopLocales`, `translatableResource(s)`, `metafieldDefinition(s)`,
`bulkOperation(s)`, `currentBulkOperation`, `shopifyqlQuery`, `webhookSubscriptions` (empty), `publicApiVersions`.

Mutations: `productCreate/Update/Delete/Set/ChangeStatus`, `productVariantsBulkCreate/Update/Delete`, `collectionCreate/Update/Delete/AddProducts/RemoveProducts`,
`inventoryAdjustQuantities`, `inventorySetQuantities`, `inventoryItemUpdate`, `tagsAdd/Remove`, `orderUpdate/Cancel/Close/Open/Capture/MarkAsPaid`, `refundCreate`,
`draftOrderCreate/Update/Delete/Complete`, `fulfillmentCreate`, `customerCreate/Update/Delete`, `segmentCreate/Update/Delete`,
`discountCodeBasicCreate/Update`, `discountCodeDelete/Activate/Deactivate`, `discountAutomaticBasicCreate/Update`, `discountAutomaticDelete/Activate/Deactivate`,
`giftCardCreate/Deactivate`, `pageCreate/Update/Delete`, `blogCreate/Delete`, `articleCreate/Update/Delete`, `menuCreate/Update/Delete`,
`urlRedirectCreate/Update/Delete`, `themeFilesUpsert/Delete`, `translationsRegister/Remove`, `metafieldsSet/Delete`, `metafieldDefinitionCreate/Delete`,
`bulkOperationRunQuery`, `bulkOperationCancel`.

## Demo seed

30 products in 5 collections (4 manual + a smart "On Sale" collection on the `sale` tag), 60 variants with SKUs and inventory at "Main Warehouse" and
"Downtown Store" (draft, archived, no description, no image, out-of-stock and low-stock cases), 50 orders over the last 45 days (paid, pending,
refunded, partially refunded, one cancelled; fulfilled and unfulfilled), 40 customers (repeat buyers, lapsed, never-ordered), 3 discounts
(one expired), 2 pages, a blog with 3 articles, menus, 3 redirects, 3 segments, metafield definitions, a second market, one gift card. Deterministic
(seeded PRNG, ids from a counter); pass `now` to pin dates.

## Tests

`cd packages/mock-shopify && npx vitest run` (the first run parses the 26k-line SDL, about a second). `pnpm --filter @hermes/mock-shopify typecheck`.
