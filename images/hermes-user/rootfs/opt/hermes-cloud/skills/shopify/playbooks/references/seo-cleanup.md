# Playbook: SEO cleanup

Storefront-visible: work in reviewed batches.
1. **Audit** (read-only): `SeoGapsPage`, `SeoAudit` (`shopify/markets-i18n-seo/references/translations-seo.md`), or `BulkSeoGaps` (`shopify/bulk-ops/references/bulk-queries.md`). Flag missing/duplicate `seo.title` (>~60 chars) & `seo.description` (>~160 chars), empty `descriptionHtml`, missing image `alt` (`shopify/collections-media/references/collections-media.md`).
2. **Scope & draft**: report counts + 5 examples/issue; confirm fixes + tone. Use only product facts (no invented materials/sizes/claims/certifications; mark missing facts "needs info").
3. **Preview & apply**: table (handle, field, before, after) for first 10; confirm batch size (~20). Note newest `seq` in `version_history` (checkpoint). Mutate via `productUpdate` (1/call) + `productUpdateMedia` (`alt`). Don't edit `handle` unless asked (pass `redirectNewHandle: true` or `urlRedirectCreate`).
4. **Verify & undo**: re-read fields, report fixed/skipped; undo = `version_restore(checkpoint: seq, dry_run: true)`.

```graphql
query SeoGapsPage($q: String, $after: String) { products(first: 50, after: $after, query: $q) { pageInfo { hasNextPage endCursor } nodes { id title handle productType vendor seo { title description } description(truncateAt: 200) media(first: 3) { nodes { id alt } } } } }
mutation ApplySeo($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id seo { title description } } userErrors { field message } } }
```
