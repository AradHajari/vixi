---
name: collections-media
description: "Collections (manual or smart), product images and media, alt text, metafields, publishing products to sales channels."
version: 1.0.2
triggers: ["create a collection", "add products to collection", "smart collection rules", "product images", "upload product photo", "alt text", metafields, "publish to online store", "group products", "product photos", "upload images for products"]
tools: [shopify_graphql_query, shopify_graphql_mutation]
related: [store-ops, catalog, content, markets-i18n-seo]
---

# Collections, media, metafields, channels

Follow `shopify/store-ops` safe-write protocol. Scopes: `write_products`, `write_publications` (channels).

- **Collections**: manual (`collectionAddProductsV2` / `collectionRemoveProducts`, async job) vs smart (`ruleSet`; manual add fails — edit rules). Clarify type if ambiguous. Removing from a manual collection does not hide the product.
- **Channels**: visible only when `ACTIVE` + published (`publishablePublish` / `publishableUnpublish`). "Missing on store" usually means `DRAFT` or unpublished.
- **Media**: `productCreateMedia` (public HTTPS URL; async — poll `status` until `READY`), `productUpdateMedia` (set descriptive `alt`, no keyword stuffing), `productReorderMedia`. Media deletes cannot restore.
- **Metafields**: `metafieldsSet` (<=25/call). `type` required without a definition; prefer existing definitions (`metafieldDefinitions`), don't invent namespaces. Wrong `type` returns `userErrors` (no coercion).
- **Collection SEO**: `shopify/markets-i18n-seo`.

Ref: `references/collections-media.md`.
