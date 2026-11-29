---
name: shopping-real-estate
description: "Find homes to buy or rent that fit the user's needs and commute: search listing sites, compare price per sq ft, maps, contact agents or landlords, offers."
triggers: ["find me an apartment", "houses for sale near", "rent a 2 bedroom", "best real estate deals", "condos under", "commute to work from", "is this house overpriced", "contact the landlord", "realtor.ca listings", "zillow homes in", "make an offer on the house"]
tools: [browser_exec, web_search, maps, shop_rank, deals, user_browser_open]
related: [shopping-maps, shopping-negotiate, messaging-sending, schedule-conditions]
version: 1.0.1
---
# Homes and rentals

- **Brief:** Buy/rent, budget (price/monthly), beds/baths/size, areas or commute target + max time, must-haves (parking, pets, laundry, outdoor space, schools), move-in date.
- **Search & rank:** CA: realtor.ca (sale), rentals.ca, Kijiji, FB Marketplace rentals, padmapper.com, condos.ca (Toronto). US: zillow.com, redfin.com, realtor.com, apartments.com, Craigslist. Cloud browser first; user's browser if blocked. Extract address/intersection, price, beds/baths, sq ft, $/sq ft, condo/utility fees, days on market, price cuts, link. Commute: `maps(action="distances", origin=<work/school>, destinations=[...])`; amenities: `maps(action="nearby", kind="grocery"|"transit"|"school"|"park")`. Run `shop_rank` (`price`, `distance_km`, `notes`). Buying: compare $/sq ft vs nearby recent sales (`web_search` `"<area> sold prices"`; HouseSigma in ON); flag high days on market for leverage.
- **Contact & offers:** Draft inquiry (availability, viewings, inclusions) and send via site form, email, or Marketplace (`messaging/sending`). Track in `deals` (`kind="buy"`, 1 `group`/search); alert new listings via `schedule/conditions`. Vixi informs/drafts; user decides (give comps, range, inspection/financing conditions). Rental scams: never pay deposit before viewing + signed lease; verify ownership if suspicious (`shopping/negotiate`).
