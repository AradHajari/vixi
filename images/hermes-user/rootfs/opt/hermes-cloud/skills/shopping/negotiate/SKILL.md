---
name: shopping-negotiate
description: "Negotiate a price as the user, ask sellers to show the item works (video, serial), check it, and spot scams on marketplaces, cars and rentals."
triggers: ["negotiate the price", "get them to lower it", "make an offer", "counter offer", "does the item really work", "is this a scam", "lowball", "can you haggle", "ask for a video of it working", "what should i offer"]
tools: [deals, file_inspect, shop_rank]
related: [shopping-marketplace-buy, shopping-marketplace-sell, shopping-cars, shopping-real-estate]
version: 1.0.2
---
# Negotiating, proof, safety

- **Strategy & offers:** Ground in 3+ **sold** comps. Set target, walk-away (`price_floor` in `deals`), and first offer (typically 15-25% below asking when justified). Never exceed walk-away or commit unseen unless user authorized "go up to X". One ask/message with rationale (comps, flaws, same-day pickup); meet halfway ≤2x, then hold/walk; never invent offers/stories. Log each offer: `deals(action="update", id, offer={by:"us"|"them", amount})`.
- **Proof before travelling:** Electronics: power-on video, About/Settings (model/storage), battery health/cycles, serial (lock/stolen check). Phones: IMEI blacklist check, carrier-unlocked, iCloud/Google removed. Cars: VIN, service records, odometer + running dash photos (`shopping/cars`). Furniture/appliances: wear photos, running video. Verify received media via `file_inspect` (model/serial match, unedited), log `deals(action="update", id, proof={kind, ref, verdict})`, report verified vs unverified.
- **Scam red flags (state plainly):** Upfront deposit/payment, gift cards/wire/crypto/Zelle, "shipping only" on local listing, far-below-market price, new/empty profile, moving to WhatsApp/email, phone verification codes, overpayment refunds, rentals without viewing (`shop_rank` auto-flags via `notes`). Meet in daylight at a public place (e.g. police exchange zone), test before paying, bring someone.
