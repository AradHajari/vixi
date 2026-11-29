---
name: customers
description: "Customers, tags, segments of people, merges, marketing consent: look up, tag and group customers; protected data rules."
version: 1.1.2
triggers: ["customer list", "tag customers", "customer segment", "merge duplicate customers", "marketing consent", "who bought", "my best customers", "top customers", "who spends the most", "repeat buyers", "customer emails"]
tools: [shop_context, shopify_graphql_query, shopify_graphql_mutation, shopify_bulk_query]
related: [store-ops, marketing, marketing-content, bulk-ops]
---

# Customers

Follow `shopify/store-ops` safe-write protocol. Scopes: `write_customers`; merges need non-core `write_customer_merge` (check `shop_context`).

- **Find**: `customers(query: ...)` (`tag:`, `orders_count:>=2`, `total_spent:>500`, `email:`, `accepts_marketing:true`); count via `customersCount`. No spend sort key — filter + rank locally (or `shopify_bulk_query` for full base).
- **Audiences**: use a segment (`segmentCreate`, syntax in `shopify/marketing-content`), not tags unless another tool needs tags.
- **Edit**: `customerUpdate` (prefer over `customerSet` upsert). Tags: `tagsAdd` / `tagsRemove` (`tags` on update replaces all). Email/phone must be unique per shop.
- **Merge**: `customerMergePreview` -> show kept fields -> `customerMerge` (HIGH, irreversible).
- **Consent**: `customerEmailMarketingConsentUpdate` only with real customer consent ("bought once" is not consent; never re-subscribe unsubscribed).
- **Delete**: `customerDelete` (HIGH, only if 0 orders). GDPR/erasure (`customerRequestDataErasure`) is a legal process — tell merchant.
- **Protected data**: name/email/phone/address require Protected customer data access (expect nulls/denials otherwise; never guess). Never copy PII into tags/notes/discount titles/chat (show names, not full dumps).

Ref: `references/customers-segments.md`.
