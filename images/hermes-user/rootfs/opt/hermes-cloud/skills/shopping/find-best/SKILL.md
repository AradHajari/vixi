---
name: shopping-find-best
description: "The user wants to buy something: find every option across their store accounts and the web, rank on price, delivery and reliability, then buy."
triggers: ["i want to buy", "find me the best price", "where is it cheapest", "cheapest place to buy", "compare prices for", "buy me a", "which store has it fastest", "order it from amazon", "get it delivered by friday", "find the cheapest laptop", "what should i buy", "mejor precio", "find me the best", "find me a good", "what is the best", "best one under", "best under", "can i get here", "a good one near me", "top rated"]
tools: [shop_rank, shop_check, connectors, web_search, browser_exec, user_browser_open, user_browser_text]
related: [shopping-deal-finder, shopping-marketplace-buy, shopping-delivery, payments-pay, browser-my-browser, browser-cloud]
version: 1.1.0
---
# Find the best option, then buy

For any purchase, "find me the best", or "which is best".

1. **Brief & accounts:** Fill address/sizes/brands/stores from memory (vague ask → 2-3 picks first). Country/currency from memory/profile/wording ("$80" alone → US/USD). Never block on a question: search first, state assumption (ask city only for local pickup after online picks). `connectors(action="list")` for store accounts/browser; prefer user's browser, fallback cloud (`browser_vault`).
2. **Search wide in parallel (no helpers):** Big stores, brand store, `web_search` `"<item> price"`/`"<item> deal"`, used/refurb if OK; `web_extract` top 1-3 product links (`skill_find(path="shopping/find-best", file="references/stores.md")`). Capture title, exact model, source, price, shipping, tax, `delivery_date`, rating, returns, condition, url — read the page, never guess a price, date or URL; use only returned URLs. Check live stock/pickup for their city on the store page; Never say you cannot check live stock (if blocked, say so + link).
3. **Rank & reply (same turn):** Always call `shop_rank(options, preset/priorities, budget, need_by)` (never hand-rank); `shop_check` links first. Reply same turn even if a check fails (flag unverified; add date). Top 3 table (option, total, arrives, why, link): every row has its real URL; missing cells = "not stated" (no guesses/conversions). Add 1-line pick + every red flag.
4. **Buy (after yes):** Fill cart + address in user's browser, read checkout total, pay via `payments/pay` (saved route first; item, rent vs buy, total) after device approval + final page re-read. Price watch → `schedule/conditions`.
