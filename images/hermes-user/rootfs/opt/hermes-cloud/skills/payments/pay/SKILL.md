---
name: payments-pay
description: "Pay for something on the user's behalf: request_payment with every route that fits, the user's approval, then status, completing or cancelling."
triggers: ["pay for it", "buy this for me", "order it", "book me an uber", checkout, "go ahead and purchase", "use my card", "the price went up", "did the payment go through", "can you get a refund", pay, "buy it", "purchase this", "order this for me", "pay the bill", "get me tickets"]
tools: [request_payment, payment_status, complete_payment, cancel_payment]
related: [payments-flights, browser-sign-in, browser-my-browser, accounts-business]
version: 2.2.0
---
# Paying for something

`request_payment` blocks up to 15 min for device approval (Face ID/fingerprint/passkey), whatever the approval mode (Auto too); buy nothing before.

## Routes & request
`request_payment(merchant, merchant_domain, purpose, amount, currency, items)`: `amount` = full total string ("23.50") incl. tax/fees/tip; `purpose` names exact item, rent vs buy, and total with tax. Prefer saved routes; never invent one (none known → ask the user how to pay):
1. **Card token** (Stripe SPT): `network_business_profile` (`profile_…`) + `acp_checkout_url` (`https` on `merchant_domain`).
2. **Duffel** (flights): `duffel_offer_id` + `duffel_passengers` (`payments/flights`).
3. **Fallback:** site's saved card in user's browser (`merchant_account` + `saved_method`).

## After approval
- **Token/Duffel:** Vixi completes it; if timed out waiting, `payment_status(payment_id)` finishes it; on error follow `message`.
- **`merchant_account`** (`authorized`): re-read final page (item, rent vs buy, total incl. tax must match, else `cancel_payment` + tell user). Click only the single matching final control, then `complete_payment(payment_id, reference, amount, receipt_url)` (`reference` = merchant order number, omit only if absent, never a card number). Re-login / 3-D Secure / code → stop for user. Can't place → `cancel_payment`.
- **Declined/expired:** re-request only if asked.

## Telling the user
- Reply with the `tell_user` sentence only in user's language. No list, "Payment ID", tool names, or statuses.
- Approved route only; never > approved total; 1 request per purchase (never split). Price rose → `cancel_payment` + new `request_payment`. Never ask/type card number, CVV, or bank logins. Refunds: merchant only.
