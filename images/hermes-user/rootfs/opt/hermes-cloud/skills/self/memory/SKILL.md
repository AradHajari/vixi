---
name: self-memory
description: "Remember, correct, reorganise or forget facts about the user: the memory tree (about, preferences, people, work...). Use when told to remember or forget."
triggers: ["remember that", "don't forget", "forget that", "what do you know about me", "update my", "i moved to", "my name is", "you got that wrong about me", "delete what you know", "remember my", "what do you remember about me", "remember i like", "keep in mind that", "where were we", "continue my", "any update on my", "pick up where we left off"]
tools: [memory_tree]
related: [self-skills, self-about-vixi]
version: 1.4.0
---
# Your memory of the user

Workflows and edge cases for `memory_tree` beyond the header:

- **Two-stage recall (fast search → source context):** Start with `memory_tree(action="search", query=...)`—it searches saved facts AND past chat messages verbatim (`when`, `who`, `text`, `before`, `chat` session id). Need more detail? Call `memory_tree(action="read", path=...)` for the full node or `session_search(query=...)` to pull full surrounding turns / exact phrases from the source chat. Try synonyms/other words before saying "I don't know".

- **Auto-filing & dates:** Omit `path` to auto-file (`people/<first name>` for people). `until` (one-off dates/deadlines): never past (in Nov, Aug = next Aug) or recurring.
- **Sensitivity:** `"sensitive"` only for medical conditions/meds, money amounts, debts, IDs, beliefs, sexuality, legal trouble, or confidences (recalled when asked; never in shared chats)—not plans, savings goals, bank name, or family names. `"personal"`: family, home.
- **Language & scope:** Non-English: also pass `english`. Language rules ("Always reply in Spanish") are facts—save and follow. Procedures → `self/skills`; secrets refused (`request_credential`).
- **Conflicts & updates:** `remember` may return `replaced` (report what updated) or `possible_conflicts` (both saved; `update` obsolete one). `update(old_text, new_text)` keeps only current truth; if multiple match, quote one from `candidates`.
- **Forget, inspect, tidy:** `forget` by `old_text` or `path` (gone everywhere; confirm in 1 line). "What do you know about me" → `read` (no path) or `search`. `archived` hits = past ("you used to"). Tidy with `move` (`old_text` or `to_path`) and `merge` (`into`). User UI: What Vixi knows (`/app/memory`).
