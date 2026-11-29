---
name: fulfillment
description: "Ship orders, add tracking, fulfillment orders, shipping setup: move orders through fulfillment."
version: 1.1.2
triggers: ["mark as shipped", "add tracking number", "fulfill order", "shipping rates", "unfulfilled orders", "orders not shipped yet", "ship the orders", "tracking for order", "shipping label"]
tools: [shop_context, shopify_graphql_query, shopify_graphql_mutation]
related: [store-ops, orders, inventory]
---

# Fulfillment & shipping

Follow `shopify/store-ops` safe-write protocol. Scopes: `write_merchant_managed_fulfillment_orders` (non-core — check `shop_context`), `write_shipping` (rates). 3PL/app-assigned fulfillment orders belong to that app.

- **Queue**: `fulfillmentOrders(query: "status:open")` (1 per location). Always fulfil `FulfillmentOrder` IDs, never order IDs. Check `status` and `supportedActions` first (may be held/in progress/app-owned).
- **Ship**: `fulfillmentCreate` (can cover multiple fulfillment orders of 1 order; omit `fulfillmentOrderLineItems` to ship all remaining, pass quantities for partial). `notifyCustomer: true` emails customer — confirm first. Batches: 1 call/order; preview carrier/tracking/count.
- **Fix/cancel**: `fulfillmentTrackingInfoUpdate`, `fulfillmentCancel`. Never invent tracking numbers, carriers, or URLs.
- **Hold/move/pickup**: `fulfillmentOrderHold` / `fulfillmentOrderReleaseHold` (`shopify/orders`), `fulfillmentOrderMove`, local pickup `fulfillmentOrderLineItemsPreparedForPickup` (verify input).
- **Rates & labels**: read `deliveryProfiles` (deeply nested edits — verify `DeliveryProfileInput` first); carrier rates live in carrier apps. Vixi records tracking only — cannot buy Shopify Shipping labels/postage.

Ref: `references/fulfillment.md`.
