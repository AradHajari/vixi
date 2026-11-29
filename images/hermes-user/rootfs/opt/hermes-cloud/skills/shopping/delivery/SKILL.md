---
name: shopping-delivery
description: "Food, groceries and rides: compare Uber Eats, DoorDash, SkipTheDishes, Instacart, Uber and Lyft on total cost and arrival time, then order or book."
triggers: ["order food", "get me dinner delivered", "uber eats or doordash", "order groceries", "instacart order", "book me an uber", "cheapest ride to the airport", "how long for delivery", "get me a lyft", "grocery delivery today", "order from skip"]
tools: [shop_rank, maps, user_browser_open, user_browser_snapshot, user_browser_click, connectors]
related: [shopping-find-best, payments-pay, browser-my-browser, shopping-maps]
version: 1.0.2
---
# Food, groceries, rides

No personal APIs: use user's signed-in browser (address, saved card, Uber One/DashPass/Instacart+); check `connectors(action="list")`, fallback cloud browser + saved login.

- **Food:** Clarify what, where (restaurant/cuisine/budget), when (now/scheduled). Compare same restaurant on 2-3 apps (`ubereats.com`, `doordash.com`, `skipthedishes.com` CA). Read **cart** (not menu): item prices differ and cart adds delivery, service, small-order fees, tax, tip, ETA. `shop_rank` (`source`, `price`, `delivery_fee`, `service_fee`, `tax`, `tip`, `eta_minutes`, `rating`); show totals side by side and note if pickup is much cheaper.
- **Groceries:** Instacart (`instacart.ca`/`.com`) across 2+ stores (substitutions, fees, window); also Walmart, Costco same-day, Voilà, PC Express (CA), Amazon Fresh, Whole Foods (US). Build cart from list/photo/recipe; report missing/swapped items.
- **Rides:** Uber (`m.uber.com`), Lyft (`lyft.com`, US/parts of CA): enter pickup/drop-off, read tier prices + pickup ETA; `maps(action="route")` for distance/time. Note scheduled rides cost more.
- **Order:** Only user's pick (else show final cart: items, total incl. fees/tip, ETA, address). Tip: usual from memory or ask. Pay via `payments/pay` (`merchant_account` + exact cart total). Read order page for ETA; offer later check instead of polling.
