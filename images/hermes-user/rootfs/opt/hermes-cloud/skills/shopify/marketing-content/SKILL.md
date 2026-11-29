---
name: marketing-content
description: "Email copy, banners, announcement text, customer segments, UTM links, recording a campaign: marketing content and what Shopify Email cannot do here."
version: 1.0.2
triggers: ["write a sale email", "banner text", "announcement bar", "newsletter copy", "customer segment for a campaign", "utm link", "send a campaign", "subject line", "write product ad copy", "instagram caption for my store", "email to my customers"]
tools: [shopify_graphql_query, shopify_graphql_mutation]
related: [store-ops, marketing, customers, content, automation-apps]
---

# Marketing content, segments & campaigns

Follow `shopify/store-ops` safe-write protocol. Scopes: `write_marketing_events`, `write_content`, `write_customers` (segments).

- **Boundaries (state early)**:
  - CAN: build customer segments; write email-ready copy (subjects, preview, body, CTA, code), banners/announcements (<=~60 chars, 1 CTA), SEO copy, blog drafts, UTM links; log external campaigns (`marketingActivityCreateExternal`) for attribution.
  - CANNOT: send/schedule Shopify Email or read its metrics, edit checkout HTML, run Meta/Google/TikTok ads.
- **Copy**: merchant facts only (no fake urgency, stock claims, unsupported "best price", or conversion/open-rate promises); match brand voice (ask for 1 example if missing).
- **Audiences**: `segmentCreate` from real fields — verify filter names via `segmentFilters` (segment syntax != ShopifyQL or customer search). Preview count before drafting. Market only to `SUBSCRIBED` customers (`shopify/customers`); never export addresses without approval.
- **Related**: pages/blogs -> `shopify/content`; SEO -> `shopify/markets-i18n-seo`.

Ref: `references/activities-segments.md`.
