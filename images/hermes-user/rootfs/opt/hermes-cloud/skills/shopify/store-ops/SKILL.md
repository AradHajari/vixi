---
name: store-ops
description: "Start here for anything in the merchant's Shopify store: which leaf to open, the tools, the safe-write protocol, approvals, undo and limits."
triggers: ["my shopify store", "change something in my store", "update the store", "undo that change", "approval mode", "what can you do in shopify", "is this safe", "shopify admin", "how is my shop doing", "my online store", "what should i do in my store", "check my shop"]
tools: [shop_context, shopify_store_overview, shopify_graphql_query, shopify_graphql_mutation, shopify_bulk_query, version_history, version_show, version_restore, coding_agents_status, coding_task_delegate, coding_task_status, coding_task_cancel]
related: [catalog, orders, analytics, playbooks, bulk-ops]
version: 3.0.2
---

# Shopify: start here, write safely

Open this first, then the matching `shopify/` leaf (metafields/channels -> `collections-media`, discounts -> `marketing`, copy/segments -> `marketing-content`, files/themes -> `content`, multi-step -> `playbooks`).

## Tools & basics
- `shop_context` first (exact `shop`, currency, scopes, approval mode; no store -> `accounts/overview`). `shopify_store_overview` gives timezone + 7d snapshot.
- IDs: GIDs (`gid://shopify/<Type>/<id>`). `first` <=250; paginate via `pageInfo { hasNextPage endCursor }`. Never run `__schema`/`__type` on live store.
- Limits, errors, approvals, risk & undo: `references/tools-and-errors.md` (`skill_find(path=<leaf>, file=<ref>)`).

## Safe-write protocol
1. `confirm_shop` = exact `shop` from `shop_context`. Missing scope -> name it and stop.
2. Verify unknown fields via Dev MCP (`mcp__shopify_dev_mcp__learn_shopify_api`, `introspect_graphql_schema`, `validate_graphql_codeblocks`) or flag unverified.
3. Read first (`shopify_graphql_query` / `shopify_bulk_query`); preview count + 3-5 before/after samples. >5 records: confirm first, batch writes.
4. Mutate via `shopify_graphql_mutation`: 1 op/call, select `userErrors { field message }`; never split to dodge approval.
5. `reason`: 1 plain sentence in merchant's words (approval card; include amounts/counts for high risk).
6. Any `userErrors` = failure. Re-read to verify before claiming done.
7. Undo: `version_history` (note `seq` before batches as checkpoint) -> `version_show` -> `version_restore(dry_run: true)` first. Money, deletes, sent emails, cancellations, theme file writes cannot restore.
8. Facts/prices only from store or merchant. Denied/timed-out approval = not done; offer smaller plan, never resend.

## Out of reach & coding
- Out of reach: sending Shopify Email (draft only), checkout HTML, card payments, ads, building Flow — state plainly, do the in-scope part.
- Theme/app code: `coding_agents_status` -> if connected, `coding_task_delegate` + `coding_task_status`/`coding_task_cancel` and verify; else do it yourself (never ask merchant to paste code).
