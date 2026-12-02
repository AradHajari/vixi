---
name: shopping-marketplace-buy
description: "Buy used near the user: search Facebook Marketplace, Kijiji, Craigslist, eBay local; shortlist by price and distance, message sellers as the user, track deals."
triggers: ["find on facebook marketplace", "used laptop near me", "message the sellers", "kijiji listings for", "craigslist car under", "find me a used couch nearby", "marketplace deals near my address", "contact the seller for me", "offerup", "second hand", "is it still available"]
tools: [marketplace_search, user_browser_open, user_browser_text, user_browser_type, user_browser_click, maps, shop_rank, shop_check, deals, automation_create]
related: [shopping-negotiate, shopping-maps, browser-my-browser, schedule-reminders, shopping-cars]
version: 1.1.0
---
# Buying used on marketplaces

FB Marketplace + messaging need user's signed-in browser; Kijiji, Craigslist, eBay search works in cloud browser (messaging needs user login).

1. **Brief & search:** Item/must-haves, max price, radius, address (memory; else leave `near` empty: the user gets "Use my location"). One call: `marketplace_search(query, near, max_price, radius_km, new_price?)` reads Facebook Marketplace + eBay in the user's own browser and Kijiji + Craigslist publicly, drops accessories/"wanted"/sold ads, adds distances, ranks (scam flags, market median, % under new) and shows a listings card. `details=2` opens the top Facebook listings for condition, description, seller and join year before you recommend one. A source with `no_browser`/`browser_offline`: say once that Facebook needs their Chrome connected (the Connect button is shown) and give the rest; `login_required`: ask them to sign in to Facebook there. OfferUp (US): `user_browser_open` + `user_browser_text`. Reply with the top 3 (price, distance, condition, why, flags) as links.
2. **Track, message & follow up:** `deals(action="add", kind="buy", group=<search>, ...)` for top 3-6. Message from listing's Message button (short, specific, ask proof per `shopping/negotiate`; browser tools handle approval card); log `deals(action="update", id, status="messaged", note=...)`. Schedule 1-2h agent automation (`automation_create`, `schedule/reminders`) to handle inbox replies, proof, counters ≤ max price, and `deals` updates (stop on user pick or 3 days).
3. **Close:** `deals(action="summary", group=...)` table (item, seller, agreed vs asked, proof, distance, pickup time, link + pick). User confirms meetup; pay in person or platform checkout—never upfront (`shopping/negotiate`).
