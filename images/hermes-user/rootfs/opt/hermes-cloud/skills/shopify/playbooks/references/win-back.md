# Playbook: win-back campaign for lapsed customers

Audience + offer + copy + tracking + undo. Vixi cannot send Shopify Email (`shopify/marketing-content/references/activities-segments.md`).
1. **Defaults**: lapsed = no order in 90d, offer = 15% off for 14d (confirm), `SUBSCRIBED` only.
2. **Size**: `LapsedCount` below — show count + few display names (no PII dump).
3. **Segment**: `CreateSegment` (`shopify/marketing-content/references/activities-segments.md`) with `email_subscription_status = 'SUBSCRIBED'`.
4. **Discount**: segment-limited code (`shopify/marketing/references/discounts.md`) — unique code, `appliesOncePerCustomer: true`, `endsAt` set (storefront-visible: approval card).
5. **Copy & handover**: 3 subject lines (<50 chars, no false urgency), preview text, body, 1 CTA, code, end date (Shopify Email adds legal footer/unsubscribe). Deliver segment name, code, copy, and Marketing > Create campaign steps; optionally track marketing activity. Undo = `discountCodeDeactivate` (segment stays). Check usage via `CodeResults`.

```graphql
query LapsedCount($lapsed: String!, $all: String!) { lapsed: customersCount(query: $lapsed, limit: 10000) { count precision } everyone: customersCount(query: $all, limit: 10000) { count precision } }
# vars: {"lapsed":"orders_count:>=1 last_order_date:<2026-07-21 accepts_marketing:true","all":"orders_count:>=1"}
query CodeResults($id: ID!) { codeDiscountNode(id: $id) { id codeDiscount { ... on DiscountCodeBasic { title status startsAt endsAt asyncUsageCount usageLimit } } } }
```
