---
name: shopping-deal-finder
description: "Hunt the best deal or value: sales and Black Friday pages, deal forums, price history, used and open box; check every link and explain the pick."
triggers: ["best deal on", "black friday deals", "cyber monday", "boxing day deal", "best value for my money", "best bang for my buck", "is this a good deal", "is this a good price", "was it cheaper before", "lowest price it has been", "deal finder", "cheap but reliable", "on sale right now", "any deals on", "lowest price ever", "price drop"]
tools: [shop_rank, shop_check, marketplace_search, web_search, web_extract, browser_exec, user_browser_open, user_browser_text, maps]
related: [shopping-find-best, shopping-marketplace-buy, shopping-negotiate, browser-my-browser]
version: 1.2.0
---
# Deal finder

For "best deal/value", sales, and "is this a good price" (`shopping/find-best` steps 1-2 first; sources: `skill_find(path="shopping/deal-finder", file="references/deals.md")`).

- **Search 4 lanes in parallel (no helpers, no blocking questions):** 3-6 parallel `web_search` calls, then `web_extract` top 1-3 product links in 1 call—same turn. Capture model, source, price, shipping, condition, rating, returns, real url. Country/currency from memory/profile/wording, else US/USD (state it).
  1. **Stores:** 4-8 retailers, sale/Black Friday pages, flyers.
  2. **Deal forums:** RedFlagDeals (CA) or Slickdeals (US), last 14 days; confirm on store page.
  3. **Price history:** usual + lowest price ("was" price ≠ history; no data → say so).
  4. **Used / open box** (if OK): `marketplace_search(query, near, max_price, new_price=<best new price from lane 1>)` (Facebook Marketplace + eBay in the user's browser, Kijiji + Craigslist public; ranked, scam-flagged, `vs_new_pct`). Unconnected browser → say so once, keep the public results.
- **Rank & check:** put the best used listings next to the new options in `shop_rank`; say plainly whether used saves enough over new (warranty, returns). `shop_rank` all options (URLs, budget, `maps` pickup distances) for price, reliability, distance, condition, deal history, red flags. `shop_check` every other shown link + price; replace dead links, fix missing prices, mark `blocked` "confirm in your browser", mark unopened "from search results" (never "checked").
- **Reply (same turn):** Answer even if a check fails (flag unverified; add date checked). Top 3 table (option, total, condition, arrives/km, returns) — option cell IS its real product/listing link (never search page; no URL, no row); missing fields = "not stated" (no guesses/conversions). Add 2-3 lines on `why_pick`, all red flags, thread/history links. Buying: `shopping/find-best` step 4.
