# vixi-shopify

Run a Shopify store from Vixi. It can read anything in the store, and it changes the store only after
you approve each change.

## What it does

- **Reads** (Admin GraphQL API, version `api_version`, default `2026-10`):
  - `shopify_store`: shop, plan, currency, the API scopes you granted, product and customer counts,
    orders in the last 7 days, unfulfilled orders, low-stock variants, locations, and the last
    changes Vixi made.
  - `shopify_orders`, `shopify_products`, `shopify_inventory` (per location: available, on hand,
    committed) and `shopify_customers`, with Shopify search syntax and cursor paging.
  - `shopify_graphql`: any other read-only query. Mutations, subscriptions and introspection are
    refused.
- **Writes**: `shopify_mutate` takes one mutation and a reason. You see:
  - the operation;
  - its risk: **HIGH** for money movement (refunds, captures, gift cards, store credit) and
    deletions, **customer-facing** for emails, fulfilments and consent changes;
  - the exact values;
  - the reason.

  You approve once or deny. This is the same never-auto-approving prompt as payments. The mutation
  is sent once and never retried. A failure after sending is reported as "may or may not have been
  applied". Every `userErrors` list is collected, so a refused change is never reported as done.
  Each approved or declined change is written to `plugin-data/vixi-shopify/changes.jsonl`.
- **Rate limits.** Reads that hit `THROTTLED`, 429 or 5xx wait what Shopify's cost data says (or
  `Retry-After`) and try again, up to 3 attempts.
- **Connection.** Use either:
  - a custom app's Admin API access token (`SHOPIFY_ACCESS_TOKEN`), or
  - a Dev Dashboard app's client id and secret (`SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`). The
    plugin exchanges them for a token with the client-credentials grant and renews it before it
    expires. This works for an app installed on your own store.

  Tokens only go to `https://<shop>.myshopify.com`. The `shop` setting must be a myshopify.com domain.

## Turn it on

It ships with Vixi (desktop bundle, `install.sh`, the cloud agent image) under `vixi/plugins/bundled/`,
**off**. Turn it on per profile in the desktop app (Capabilities → Plugins → Vixi Shopify) or with
`hermes plugins enable vixi-shopify`; then set the shop and the token (or client id + secret) in its
settings or with `hermes plugins config vixi-shopify`.

Grant the app the scopes for what you want Vixi to do, for example `read_orders`, `write_products`,
`write_inventory`, `read_customers`, `write_fulfillments` and `write_discounts`. Customer names and
emails need Shopify's protected customer data access.

## How to verify

1. Automated: `scripts/run_tests.sh vixi/plugins/bundled/vixi_shopify/tests` (18 tests) against a fake dev
   store. They cover:
   - reads, paging and the throttle back-off;
   - a bad token (the token never appears in errors) and client credentials;
   - an approved write applied and logged;
   - a declined write that is never sent;
   - `userErrors` counted as failure;
   - no retry of writes;
   - the HIGH-risk label;
   - the real upstream prompt declining an unattended write.

   `hermes plugins doctor vixi/plugins/bundled/vixi_shopify --ci` passes.
2. Against a real development store (Partners → Stores → Add store → Development store):
   - Create an app with the scopes above and install it.
   - Set `shop` and the token, then ask "how is my store doing?". `shopify_store` should report the
     plan, scopes and low stock.
   - Ask "rename product X to Y". You should get an approval card showing `productUpdate` and the
     new title. Approve it, and the Shopify admin shows the change.
   - Ask for a refund. The card should be labelled HIGH risk. Deny it, and nothing is sent.

## Intentionally not built

- **Public OAuth app install (authorization-code flow).** Each shop has its own authorize host
  (`<shop>.myshopify.com`), and Shopify needs an HTTPS redirect registered for the app. Upstream's
  plugin `oauth:` block only allows fixed hosts and a loopback redirect, so a working install link
  needs a Vixi-hosted OAuth app: this belongs with Vixi's connectors and hosted OAuth apps. Custom
  app tokens and client credentials cover a merchant connecting their own store today.
- **Legacy extras:** change history with restore, playbooks, bulk operations, ShopifyQL analytics,
  and the coding-agent endpoint. Bulk reads and analytics can go through `shopify_graphql`. Restore
  needs per-field undo recipes that are only worth building once real usage shows which changes
  people undo.
