---
name: shopping-marketplace-buy
description: "Buy used near the user: search Facebook Marketplace, Kijiji, Craigslist, eBay local; shortlist by price and distance, message sellers as the user, track deals."
triggers: ["find on facebook marketplace", "used laptop near me", "message the sellers", "kijiji listings for", "craigslist car under", "find me a used couch nearby", "marketplace deals near my address", "contact the seller for me", "offerup", "second hand", "is it still available"]
tools: [user_browser_open, user_browser_text, user_browser_type, user_browser_click, maps, shop_rank, shop_check, deals, automation_create]
related: [shopping-negotiate, shopping-maps, browser-my-browser, schedule-reminders, shopping-cars]
version: 1.0.3
---
# Buying used on marketplaces

FB Marketplace + messaging need user's signed-in browser; Kijiji, Craigslist, eBay search works in cloud browser (messaging needs user login).

1. **Brief & search:** Item/must-haves, max price, radius, pickup/delivery, address (`shopping/maps`). FB: `facebook.com/marketplace/<city>/search?query={q}&maxPrice={n}&radius={km}&sortBy=price_ascend` (set location radius if needed); also `kijiji.ca`, `<city>.craigslist.org/search/sss?query={q}`, OfferUp (US), eBay local. Open promising listings (price, condition, description, seller name/join date, ratings, area). Collect 10-30, drop misses, run `maps(action="distances", origin=<home>, destinations=[each listing's area/postcode, never just city])` + `shop_rank` (`source`, `price`, `condition`, `distance_km`, `reviews`, listing text in `notes`). Show distance + `shop_check`ed link per row.
2. **Track, message & follow up:** `deals(action="add", kind="buy", group=<search>, ...)` for top 3-6. Message from listing's Message button (short, specific, ask proof per `shopping/negotiate`; browser tools handle approval card); log `deals(action="update", id, status="messaged", note=...)`. Schedule 1-2h agent automation (`automation_create`, `schedule/reminders`) to handle inbox replies, proof, counters ≤ max price, and `deals` updates (stop on user pick or 3 days).
3. **Close:** `deals(action="summary", group=...)` table (item, seller, agreed vs asked, proof, distance, pickup time, link + pick). User confirms meetup; pay in person or platform checkout—never upfront (`shopping/negotiate`).
