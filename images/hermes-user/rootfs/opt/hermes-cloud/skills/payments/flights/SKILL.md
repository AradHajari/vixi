---
name: payments-flights
description: "Search flights with the user's Duffel connection and book one through request_payment with the offer id and passenger details."
triggers: ["find flights", "book a flight", "cheapest flight to", "flights to london next week", "fly from toronto to", "round trip to", "duffel", "change my flight"]
tools: [connected_api, request_payment, connectors]
related: [payments-pay, accounts-overview]
version: 2.1.2
---
# Flights with Duffel

`connected_api(connection="duffel")` (`api.duffel.com`; `Duffel-Version` auto-added). Only `GET` + offer search allowed; book via `request_payment`.

## Search
- `POST /air/offer_requests?return_offers=true`: `{"data":{"slices":[{"origin":"YYZ","destination":"LHR","departure_date":"2026-11-03"}],"passengers":[{"type":"adult"}],"cabin_class":"economy"}}` (2nd slice = return).
- Table 3-5 options: airline, times, stops, bags, exact total + currency (quote Duffel strings verbatim).
- Seats/bags: `GET /air/offers/{id}/available_services`. Re-read chosen offer (`GET /air/offers/{id}`) before booking (`expires_at` / price moves; expired → re-search).

## Book & limits
- `request_payment`: `duffel_offer_id` (`off_…`), `amount` (`total_amount`), `currency` (`total_currency`), `duffel_passengers` (per passenger: `id` (`pas_…`), `title` (`mr|ms|mrs|miss|dr`), `given_name`, `family_name`, `gender` (`m|f`), `born_on` (`YYYY-MM-DD`), `email`, `phone_number` (`+14165550123`), exact passport match; ask missing fields, never guess `born_on`).
- Vixi verifies offer, user approves, Vixi pays from Duffel balance (`not_verified` → re-search; details in `payments/pay`).
- `connected_api` writes: orders/payments → `use_request_payment`; other writes (services, changes, cancels) → `duffel_read_only` (user changes/cancels in Duffel dashboard).
- Setup: `connectors(action="connect", id="duffel")` (Connections tab → Duffel → Connect; Duffel dashboard → Developers → Access tokens in secure sheet, never chat).
