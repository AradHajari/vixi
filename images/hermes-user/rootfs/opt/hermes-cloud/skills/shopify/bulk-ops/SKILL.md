---
name: bulk-ops
description: "Export or change many records at once (bulk queries, batched writes): large reads and safe batched mutations."
version: 1.1.2
triggers: ["export all orders", "update many products", "bulk edit", "csv export", "change prices for everything", "raise all prices", "change every price", "update all products at once", "for every product", "increase prices by percent"]
tools: [shopify_bulk_query, shopify_graphql_query, shopify_graphql_mutation, version_history, version_restore]
related: [store-ops, catalog, analytics, playbooks]
---

# Bulk operations

Follow `shopify/store-ops` safe-write protocol.

- **Reads >~500 records**: `shopify_bulk_query` (read-only; inner query uses `edges { node }`, no `first`). Smaller: paginate `shopify_graphql_query`.
- **Batched writes** (`bulkOperationRunMutation` unavailable — no staged uploads; say so):
  1. Read targets, compute diff, preview count + 5 before/after samples, confirm.
  2. Note newest `seq` in `version_history` (checkpoint for `version_restore(checkpoint: seq, dry_run: true)`).
  3. Apply sequentially, 1 mutation/call (`productVariantsBulkUpdate` <=250 variants/1 product; `metafieldsSet` <=25; `inventoryAdjustQuantities` multi-change).
  4. Stop on first `userErrors`; re-read samples per batch; report counts + checkpoint undo.
- **Pitfalls**: `status: RUNNING` -> poll `resume: <operation_id>` (never start a 2nd export). `resumed: true` on a new call = attached existing export — verify match. Flat JSONL rows join via `__parentId`; keep nesting <=2 connections, minimal fields. Capped at `max_rows` (default 2,000, max 10,000); on `truncated: true`, narrow filter — never report partial totals as full. Orders >60d need `read_all_orders`. Re-read snapshot before mutating; no parallel writes.

Ref: `references/bulk-queries.md`.
