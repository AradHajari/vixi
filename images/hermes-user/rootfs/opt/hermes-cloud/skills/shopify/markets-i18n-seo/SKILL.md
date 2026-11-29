---
name: markets-i18n-seo
description: "Markets, currencies, translations, SEO titles and descriptions, URL redirects: international and search settings."
version: 1.1.2
triggers: ["sell in another country", currency, "translate the store", "seo title", "meta description", "redirect old url", "sell internationally", "sell in europe", "prices in euros", "store in another language", "google ranking"]
tools: [shopify_graphql_query, shopify_graphql_mutation]
related: [store-ops, content, catalog, playbooks]
---

# Markets, translations & SEO

Follow `shopify/store-ops` safe-write protocol. Scopes: `write_markets`, `write_locales`, `write_translations`; SEO `write_products`/`write_content`; redirects `write_online_store_navigation`.

- **Markets**: read `markets`, `priceLists`, `shopLocales` first (`references/markets.md`); show before/after regions, currency, price adjustment & margin impact. Create as `DRAFT` (regions = country codes; currency/adjustments in price list). Verify market input shapes (conditions/web presences changed recently). Tax, duties, payments, domains live in Shopify admin Settings.
- **Translations**: `shopLocaleEnable` first (disabled locales fail) -> read current `translatableContentDigest` -> `translationsRegister`. Re-read digest if `outdated: true` / source changed. Keep brand names, SKUs, sizes; confirm before translating legal text or measurements.
- **SEO**: `seo { title description }` (~60 char title, 150-160 char description, unique, product facts only, no stuffing) via resource update mutations. Bulk cleanup: `shopify/playbooks` (`seo-cleanup.md`).
- **Redirects**: `urlRedirectCreate` (1 per path; check for loops) or `redirectNewHandle: true` on product/collection handle edits.

Refs: `references/markets.md` · `references/translations-seo.md`.
