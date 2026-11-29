---
name: shopping-marketplace-sell
description: "Sell the user's things: price from sold comparables, write and post the listing on Facebook Marketplace or Kijiji, answer buyers, negotiate, set pickup."
triggers: ["sell my laptop", "list this on facebook marketplace", "post my couch on kijiji", "how much can i sell it for", "write a listing for", "reply to the buyers", "someone offered", "relist it", "sell it for me", "mark as sold", "put it up for sale", "what is my used item worth"]
tools: [user_browser_open, user_browser_upload, user_browser_type, user_browser_click, web_search, deals, file_inspect, automation_create]
related: [shopping-negotiate, browser-my-browser, files-read, schedule-reminders]
version: 1.0.2
---
# Selling for the user

1. **Facts, photos & price:** Item, exact model, condition/flaws, inclusions, box/receipt, pickup neighbourhood, lowest price (`price_floor`). Inspect photos via `file_inspect` (none → ask for 4-8 clear photos incl. damage). Price from **sold** comps (not asking): eBay sold (`ebay.ca/sch/i.html?_nkw={q}&LH_Sold=1&LH_Complete=1`), Marketplace/Kijiji comps, new retail; suggest listing ~10-15% above floor with 1-line why.
2. **Draft & post:** Title = brand + model + key spec; description = honest condition/flaws, specs, inclusions, neighbourhood (never full address), "cash or e-transfer on pickup". Confirm draft with user. FB: `facebook.com/marketplace/create/item` in user's browser (`user_browser_upload` workspace files, ≤5/call, ≤5 MB each; app handles approval card). Kijiji: `kijiji.ca` post-ad. Log `deals(action="add", kind="sell", item, price_asked, price_floor, url=<listing>, status="listed")`.
3. **Buyers & close:** Poll `facebook.com/marketplace/inbox` every 1-2h via `automation_create` (`schedule/reminders`); answer + counter (`shopping/negotiate`; never < `price_floor` without asking). Log each serious buyer in `deals` (`counterpart`, `offer={by, amount}`). User confirms public meetup; cash or received e-transfer on pickup only (reject overpayment, cheques, shipping agents, phone codes). Mark sold, `deals(action="update", id, status="sold", price_agreed)`, report.
