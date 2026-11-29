# Playbook: refund handling (HIGH risk, irreversible)

1. Identify order (`name` `#1042` + customer name/email; ask if ambiguous). Show items, paid, refunded, fulfillment status (`RefundsSoFar`).
2. Clarify scope: full / items / shipping / partial. Returning goods -> returns flow (`shopify/orders/references/refunds-returns.md`).
3. Preview via `SuggestRefund`: show amount (shop currency), tax, shipping, gateway, restock + location, customer email flag.
4. Confirm explicitly with exact amount -> call `refundCreate` ONCE (put amount in `reason`). On `TRANSPORT_AMBIGUITY`/timeout, re-read `order.refunds` before retrying.
5. Verify `totalRefundedSet`, `displayFinancialStatus`, restocked qty; report refund ID/amounts. Optional internal note via `orderUpdate`. Disputes/chargebacks are read-only here (handle in Shopify Payments).

```graphql
query RefundsSoFar($id: ID!) { order(id: $id) { id name displayFinancialStatus totalPriceSet { shopMoney { amount currencyCode } } totalRefundedSet { shopMoney { amount currencyCode } } refunds { id createdAt note totalRefundedSet { shopMoney { amount } } refundLineItems(first: 10) { nodes { quantity lineItem { title } restockType } } } transactions(first: 10) { id kind status gateway amountSet { shopMoney { amount } } } } }
```
