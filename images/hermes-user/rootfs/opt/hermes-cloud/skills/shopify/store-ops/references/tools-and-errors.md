# Tools, limits, errors, approvals & undo

## Limits & pagination
- Doc <=100 KB, vars <=2 MB, response <=500 KB, cost <=1000, 30 s timeout, depth <=25, <=100 aliases, no subscriptions, 1 op/call (multi-op needs `operation_name`).
- IDs: GIDs (`gid://shopify/<Type>/<id>`). `first` <=250; paginate via `pageInfo { hasNextPage endCursor }`. Never run `__schema`/`__type` on live store (use Dev MCP).
- Over-limit: `truncated: true`, `data: null`, 16 KB `sample` -> narrow fields/lower `first`/use `shopify_bulk_query`. Truncated data verifies nothing.

## Results & errors
- `ok: true` iff `errors` & nested `userErrors` empty. Fields: `data`, `errors`, `error_summary` (`category`), `user_errors`, `cost`, `request_id`; mutations add `history` (`seq`, `restorable`, `note`), `change_status`, `approval`. Failure: `{ok: false, error: {code, message}}`.
- `missing_scope_or_protected_access`: name blocker, stop retrying (reconnect store for scope; Partner Dashboard for Protected customer data).
- `NOT_CONNECTED` / `STORE_NEEDS_ATTENTION`: connect/reconnect `shopify` (`accounts/overview`).
- `SHOP_CONFIRMATION_REQUIRED` / `MUTATION_REASON_REQUIRED`: fix `confirm_shop` (exact domain) or `reason` (>=3 chars); nothing sent.
- `NOT_A_QUERY` / `NOT_A_MUTATION`: wrong tool. `QUERY_COST_LIMIT_EXCEEDED`: fewer nodes/fields.
- `THROTTLED`: wait a few s, max 1 retry (reads auto-retry; writes never do).
- `TRANSPORT_AMBIGUITY` (mutation): write MAY have landed — query before retry.
- `APPROVAL_DENIED` / `APPROVAL_TIMEOUT` / `APPROVAL_UNAVAILABLE`: not applied; don't resend.

## Approval modes (`mode` in `shop_context`)
- `all_mutations`: asks on every write. `storefront`: asks unless all ops internal (`tagsAdd`/`tagsRemove`, draft orders, segments, `themeDuplicate`, `orderEditBegin`, inventory transfers, external marketing activities; order/customer notes ask). `full_auto`: skips card except high risk when `confirm_high_risk` is on. External coding agents always ask on high risk. Push card to Vixi app (~280 s wait), shows title + `reason`.

## History & undo
- Every write gets per-store `seq` (`version_history` newest first: `seq`, who, title, `status`, `restorable`; `version_show` details one).
- `version_restore`: `change` (`seq`/id) or `checkpoint` (`seq`: restores EVERY completed change after it, newest first, incl. owner/coding-agent edits; note newest `seq` before batch jobs). Run `dry_run: true` first; real restore needs `confirm_shop` + `reason`, asks approval, is recorded.
- `RESTORE_CONFLICT`: show conflict; `force: true` only after merchant approves overwriting newer edits. `NOT_RESTORABLE` / `NOTHING_TO_RESTORE` / `ALREADY_RESTORED`: state plainly.
- Restorable: product, variant, collection, page, article, menu, redirect, basic discount, metafield, tag, order-note, customer edits, stock adjust/set (creates undo via delete). Non-restorable: deletes, money moves, cancellations, sent emails, theme file writes, or no snapshot (`history.note`).

## Bulk reads & risk
- `shopify_bulk_query {query, resume, max_rows, wait_s}`: read-only, default 2,000 / max 10,000 rows, children have `__parentId`. `status: RUNNING` -> `resume: <operation_id>` (`shopify/bulk-ops`). No bulk mutations (no staged uploads) -> batch writes.
- Risk `normal`: reversible edits. Risk `high`: money (refund, capture, mark paid, order edit commit, gift cards), order cancel/delete, deletes (product/variant/customer/discount/location/market/theme), customer merge, bulk (>50 array items or >500 stock units/call). State amounts/counts in preview + `reason`.
- Blockers: customer PII -> Protected customer data; ShopifyQL -> `read_reports`; orders >60d -> `read_all_orders`.
