---
name: catalog
description: "Products, variants, options, prices, SKUs, tags, product status: create, edit, hide or sync products safely (Admin GraphQL)."
version: 1.1.2
triggers: ["add a product", "edit product price", "change sku", "product variants", "hide a product", "product tags", "duplicate a product", "sync products", "add a new product", "new item in my shop", "change the price of", "product description", "create a listing"]
tools: [shopify_graphql_query, shopify_graphql_mutation]
related: [store-ops, collections-media, inventory, bulk-ops, marketing]
---

# Catalog: products & variants

Follow `shopify/store-ops` safe-write protocol. Scope: `write_products`. Media/metafields/channels: `shopify/collections-media`.

- **Create**: `productCreate` (`status: DRAFT`, `product: ProductCreateInput`); creates 1 default variant (set price/SKU via `productVariantsBulkUpdate`).
- **Upsert/sync**: `productSet` (`synchronous: true`). Omitted variants are DELETED — never for partial edits.
- **Edit**: `productUpdate` (`product: ProductUpdateInput`, not deprecated `input:`), changed fields only.
- **Variants/prices/SKUs/cost**: `productVariantsBulkUpdate` (<=250/call, 1 product; single-variant mutations removed), `productVariantsBulkCreate`, `productVariantsBulkDelete`, `productVariantsBulkReorder`.
- **Options/tags**: `productOptionsCreate`, `productOptionUpdate`; `tagsAdd`/`tagsRemove` (`tags` on update replaces all).
- **Hide**: `productChangeStatus` (`DRAFT`/`ARCHIVED`) over `productDelete` (HIGH, non-restorable).
- **Sales**: `compareAtPrice` = original, `price` = sale; prefer timed discount (`shopify/marketing`).
- **Pitfalls (2026-04)**: `Money` = string (`"49.00"`). `descriptionHtml` = HTML (no Markdown, no invented specs). Handle change -> `redirectNewHandle: true` or redirect (`shopify/markets-i18n-seo`). Large catalog -> `shopify/bulk-ops`.

Refs: `references/products.md` · `references/variants.md`.
