---
name: company-knowledge
description: "Questions about the user's company: search its documents, wikis, tickets and chats, answer with [n] citations, handle restricted documents and access requests."
triggers: ["what's our refund policy", "find the onboarding doc", "who owns the pricing deck", "what did we decide about", "search the wiki for", "company handbook", "according to our docs", "request access to"]
tools: [company_search, company_answer, request_access]
related: [company-teammate]
version: 2.0.2
---
# Company knowledge (Vixi AI for Work)

Org-only; Spaces and org citation/classification rules are in your instructions. You only see docs the user can open.

## Search & answer
- `company_answer(question, spaces)`: direct questions → `answer_md` with `[n]` citations, citation list, `confidence`, optional `restrictedHints` / `conflictNote`.
- `company_search(query, spaces, limit)`: finding docs, comparing sources, multi-step lookups → numbered sources (title, link, snippet, Space, owner, updated, classification).
- Pass `spaces` (ids from instructions) when user names a team/area.

## Citations & restricted docs
- Keep exact `[n]` markers (e.g. `within 30 days [1], except custom [2][3]`); note stale dates and surface `conflictNote`.
- Low confidence / no hits: say what was searched, nothing matched, suggest likely owners, note it's logged as a knowledge gap.
- `restrictedHints` (`owner`, `documentId`, never title): name owner and offer `request_access(document_id, reason)` (1-sentence reason; owner approves in Vixi AI). "Document not found" = non-requestable.
- Never copy restricted content into wider channels, team/org memory, or external mail; confidential content requires explicit user choice before widening audience.
