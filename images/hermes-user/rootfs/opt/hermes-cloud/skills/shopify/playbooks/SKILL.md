---
name: playbooks
description: "Multi-step store jobs: low stock, win-back, weekly report, bulk reprice, SEO cleanup, refund handling, weekend sale."
version: 1.1.2
triggers: ["weekend sale", "win back customers", "weekly report", "reprice everything", "seo cleanup", "low stock alert", "handle a refund", "get ready for the holidays", "plan a sale", "step by step for my store", "store launch checklist"]
tools: [shop_context, shopify_store_overview, shopify_graphql_query, shopify_graphql_mutation, shopify_bulk_query, version_history, version_restore]
related: [store-ops, marketing, orders, analytics, inventory]
---

# Playbooks

Multi-step workflows combining `shopify/` leaves. Follow `shopify/store-ops` safe-write protocol. Open the matching reference, open named leaves only at that step, and end every job with changes, verification, and undo.

| Goal | Reference |
|---|---|
| Low stock / reorder list | `references/low-stock.md` |
| Win-back lapsed customers | `references/win-back.md` |
| Weekly performance report | `references/weekly-report.md` |
| Bulk reprice / round prices | `references/bulk-reprice.md` |
| SEO / alt-text cleanup | `references/seo-cleanup.md` |
| Refund handling | `references/refund-handling.md` |
| Weekend sale on best sellers | `references/weekend-sale.md` |

- Open with a 1-line plan + assumed defaults (period, threshold, %) so merchant can adjust.
- Prefer self-ending/reversible tools (discount with `endsAt`) over mass price edits.
- Never invent missing inputs (lead time, cost, consent) — ask or mark "needs info".
- Avoid scope creep (touch only agreed items); state dates in shop timezone + UTC; confirm once per batch with totals.
