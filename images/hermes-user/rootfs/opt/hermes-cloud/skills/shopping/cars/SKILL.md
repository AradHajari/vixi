---
name: shopping-cars
description: "Find a car, SUV, hatchback or truck near the user (or rent/lease): AutoTrader, CarGurus, Kijiji, Marketplace; history checks, fair price, contacting sellers."
triggers: ["find me a used car", "used hatchback under", "used sedan", "car under 15000", "is this car a good deal", "check the vin", "autotrader listings", "carfax report", "best suv near me", "contact the dealer", "rent a car", "lease deals"]
tools: [browser_exec, user_browser_open, maps, shop_rank, deals, web_search]
related: [shopping-negotiate, shopping-marketplace-buy, shopping-maps, payments-pay]
version: 1.0.2
---
# Cars

- **Brief:** All-in budget, body type, must-haves (AWD, seats, fuel), max km/miles & age, travel radius, dealer/private OK.
- **Search & rank:** CA: autotrader.ca, cargurus.ca (deal ratings), kijijiautos.ca, FB Marketplace. US: autotrader.com, cargurus.com, cars.com, carvana.com (filter by postcode + radius). Extract year, make, model, trim, km, price, dealer/private, location, deal rating, accidents, link; `web_search` owner reviews + recalls (tc.canada.ca / nhtsa.gov). Run `maps(action="distances")`, then `shop_rank` (`price`, `distance_km`, `condition` from age/km, seller `rating`, deal rating + accidents in `notes`).
- **Before buying:** Get VIN → history report (Carfax Canada/Carfax/AutoCheck; paid via `payments/pay`) + VIN recall check. Mechanic pre-purchase inspection: `maps(action="nearby", kind="car_repair")`. Ontario private sales: require UVIP + lien check. Dealers: ask out-the-door price incl. fees/tax. Offers/proof: `shopping/negotiate`. Message via listing site, track in `deals` (1 `group`/search; follow-ups in `shopping/marketplace-buy`).
- **Rentals & leases:** Rentals: compare Turo, airport desks, `web_search` on total incl. insurance/fees. Leases: total term cost (money factor, residual, fees).
