---
name: orders
description: "Find, edit, cancel or refund an order, returns, fulfillment holds, draft orders: read and change orders without losing money."
version: 1.1.2
triggers: ["refund an order", "cancel order", "find an order", "edit order", return, "draft order", "order on hold", "where is order", "customer wants a refund", "order number", "cancel this order", returns]
tools: [shopify_graphql_query, shopify_graphql_mutation]
related: [store-ops, fulfillment, customers, playbooks]
---

# Orders

Follow `shopify/store-ops` safe-write protocol. Scopes: `write_orders`, `write_order_edits`, `write_returns`, `write_draft_orders`.

- **Find**: `orders(query: ...)` (`financial_status:`, `fulfillment_status:`, `created_at:`, `tag:`, `name:#1042`); `ordersCount`. PII needs Protected customer data; >60d needs `read_all_orders`. Exclude test/cancelled from totals.
- **Notes/tags**: `orderUpdate` (`tags` replaces all -> use `tagsAdd`/`tagsRemove`).
- **Edit**: `orderEditBegin` -> edit mutations (use `calculatedOrder` ID, not order ID) -> `orderEditCommit` (HIGH). Edits don't collect/refund money — handle difference explicitly.
- **Cancel**: `orderCancel` (HIGH, async job, irreversible; requires `reason` + `restock`).
- **Refund**: ALWAYS `suggestedRefund` first (never compute tax / over-refund) -> ONE `refundCreate` (HIGH). Goods returning -> returns flow. Guide: `shopify/playbooks` (`refund-handling.md`).
- **Payments/holds/drafts**: `orderCapture` (HIGH, authorized), `orderMarkAsPaid` (HIGH, offline), `fulfillmentOrderHold`/`fulfillmentOrderReleaseHold`, `draftOrderCreate`/`draftOrderComplete`.
- **Pitfalls**: `TRANSPORT_AMBIGUITY` on money write -> re-read before retry (avoid double refund). `notify`/`notifyCustomer: true` emails customer — confirm first.

Refs: `references/queries-edits.md` · `references/refunds-returns.md`.
