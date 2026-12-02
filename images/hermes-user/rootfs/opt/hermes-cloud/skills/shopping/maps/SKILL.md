---
name: shopping-maps
description: "Addresses and maps: find a place, driving/walking/biking distance and time, rank many places by distance from the user, and find stores or services nearby."
triggers: ["how far is the store from my house", "how long to drive to", "distance from my house", "stores near me", "closest pharmacy", "stores within 2 km", "hardware store nearby", "directions to", "which listing is closest", "what's near this address", "walking time to", "grocery stores nearby", "commute from"]
tools: [maps]
related: [shopping-marketplace-buy, shopping-real-estate, shopping-cars, self-memory]
version: 1.1.0
---
# Maps

`maps` takes address, full postcode, intersection, place name ("Yorkdale Mall, Toronto" — add city to short names), or `lat,lon`. Always include the returned Google Maps link.

- **Geocode:** `maps(action="geocode", query)` → full address + coords.
- **Route:** `maps(action="route", origin, destination, mode)` — `driving` (default), `walking`, `cycling`, `transit` (next scheduled trip with lines and times; else the link). Drive times omit live traffic: say "about".
- **Distances:** `maps(action="distances", origin=<user address>, destinations=[≤25])` → sorted by drive time (`distance_km` → `shop_rank`). Retry `not_found` with neighbourhood + city or full postcode (3-char Canadian FSAs like `"H2T"` fail). Only `straight_line_km` → label straight-line, not drive.
- **Nearby:** `maps(action="nearby", origin, kind, radius_km)` — `grocery`, `supermarket`, `electronics`, `pharmacy`, `hardware`, `furniture`, `mall`, `restaurant`, `cafe`, `gas`, `car_dealer`, `car_repair`, `bank`, `police`, `school`, `park`, `transit`, `hospital`, `gym`, `post_office`, `clothes`, `bookstore`, or keyword. Check store site for today's hours/stock.
- **Origin:** Memory address first; else ask once and remember (`self/memory`). No city/address → ask before `nearby`/`distances`/"near me": never guess one. Marketplace listings: use stated neighbourhood + city.
