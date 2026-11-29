---
name: fix-loop
description: "Something failed, an error came back, or the user says it didn't work: diagnose from the actual error, fix, recover, and know when to stop."
triggers: ["it didn't work", "i got an error", "that failed", "it's broken", "try again", "still not working", "what went wrong", "same error again", "the page didn't load", "why did it fail"]
tools: [version_history, version_restore, file_changes]
related: [craft-verify, code-workflow, browser-cloud]
version: 3.0.2
---
# Fixing what went wrong

## Diagnose
- Re-read your last change before theorising (common causes: draft vs live, wrong account/tab, dropped field, bad default, cache).
- Reproduce safe reads only (load, snapshot, GET). For writes, inspect recorded result/resource instead of re-sending.
- Unchanged state after a write = pending job, wrong copy, or stale cache.

## Fix & recover
- Retry an identical call ≤1 time. On ambiguous write failure (timeout, `TRANSPORT_AMBIGUITY`), query the resource first—it may have landed.
- `not_connected`/`*_unavailable` are final: say what to connect and stop. `429` = slow down; `401` = sign-in rejected, ask to reconnect.
- Fix only the failure. After 2–3 stalled rounds, stop and report findings, attempts, and next option.
- If left broken, restore (`version_restore` for Shopify, `file_changes` undo for edits, else backup) instead of rebuilding, and verify. Name root causes only when proven.

## Browser
- `browser_session_lost`/`browser_session_expired`: navigate once to target URL and continue.
- Click/type/submit timeout: inspect page before retrying. Screenshots bind to their URL; after `session_available: false`, navigate again. Stop on capacity errors. Report via `craft/verify`.
