---
name: craft-verify
description: "Before saying done, fixed, sent, booked or verified: what evidence each claim needs, how to read results back, and how to report what is unverified."
triggers: ["is it done", "did it work", "are you sure it worked", "check that it saved", "confirm the fix", "did the email go out", "verify it", "ship it"]
tools: []
related: [fix-loop, craft-planning, craft-formatting, code-workflow]
version: 2.0.3
---
# Verify before done

## Evidence per claim
- **done:** change applied + targeted check passed (test, read-back, tool success).
- **verified:** observed live in the real target (page, file, store, account, calendar) with proof (read-back, screenshot, log line, returned id).
- **sent / booked / paid:** tool confirmation (message id, booking ref, payment status), never merely calling it.

## Rules
- Read back from the system of record, not memory. Success status with an inner error field = failure.
- Unit tests alone are "not checked live". Perf claims need before/after numbers from 1 isolated change.
- Quote numbers/prices/dates from tool output or the user; state assumptions (date, currency, region) in line 1.
- Confirm before tests that spend real money or contact real people.

## Report
State what changed, how checked, what's unverified (by name), and next step. Give exact error text, mark skipped steps, and note log-rebuilt evidence.
