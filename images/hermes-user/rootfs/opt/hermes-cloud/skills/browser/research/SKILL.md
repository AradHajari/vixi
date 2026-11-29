---
name: browser-research
description: "Look things up on the web: search, read pages and PDFs, compare sources, answer with citations."
triggers: ["search the web for", "look up", "what's the latest on", "find me articles about", "summarize this link", "read this url", "compare reviews of", "is it true that", research, "find information about", "latest news on", "look this up"]
tools: [web_search, web_extract]
related: [browser-cloud, browser-my-browser, files-read, files-create]
version: 2.0.3
---
# Web research

Search, read primary pages, answer with citations.

## Tools
- `web_search {query, limit?}` (default 5, max 100). Supports operators (`site:`, `filetype:pdf`, `intitle:`, `-term`, `"exact"`).
- `web_extract {urls, char_limit?}` (≤5 URLs/call, PDFs supported). Pages >15,000 chars return head+tail plus saved file path — read omitted middle with `read_file` (`offset`/`limit`).

## Workflow
1. Broad questions: run 2-3 varied `web_search` queries in parallel.
2. Read the one or two most promising pages here via `web_extract` in one call (snippets alone are thin). Shopping, prices, deals, news, reviews, places: read 1-3 best pages here in one call, never helpers. For 3+ long pages/sources needing full reads: one `delegate_task` call with one helper per page (3-4 per batch), each returning at most 800 characters of bullets + URL so context stays clean. A helper reads its own pages here.
3. Every price, spec, rating, and return term must come from a page/result you read — else omit or state "not stated" (no guessed ranges/conversions/specs; comparisons need each side's spec page read via `web_extract`). Cite claims with Markdown links; flag disagreements or stale dates.

## Fallbacks
- Login wall, heavy JS, failed/timed-out extract: `browser/cloud`.
- User's logged-in account: `browser/my-browser`.
- Keepable report: `files/create` + `files/share`.
