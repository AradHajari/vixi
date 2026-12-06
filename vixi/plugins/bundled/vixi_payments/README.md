# vixi-payments

Vixi buys things for you inside limits you set, and asks you before every purchase. Card numbers never
reach the model.

## What it does

- **Spending limits**: per purchase, per calendar month (UTC), per merchant domain
  (`{"amazon.com": "150"}`, `"0"` blocks) and per category. Edit them on the desktop **Payments** page,
  in Settings → Plugins → Vixi Payments, or with `hermes plugins config vixi-payments`. Amounts are
  decimal amounts of one limit currency; a purchase in another currency is refused, not converted.
- **An approval for every purchase.** `payments_request` checks the limits, then asks you with
  `ctx.request_consent`, the plugin API's per-call consent prompt (the prompt the vault uses before it
  fills a card). It offers only
  approve-once or deny. YOLO and "approvals off" do not skip it. It shows up in the CLI and in the
  desktop, web and mobile approval cards, and Vixi Cloud also pushes "Vixi needs your approval" to
  your phone. Cron and other unattended runs are refused. Pending, approved and completed purchases
  count against the limits. An approval expires after `approval_minutes` (default 30) if nothing is
  bought.
- **Card data stays out of the model.** Payment cards live in the browser vault (Settings →
  Passwords & Logins → Add, or `hermes vault add`), bound to the shop's site. A `pre_tool_call` guard
  lets `browser_vault action=fill` write a card only while an approved purchase exists for that
  card's own site. Upstream's own "fill this card?" confirmation still follows. The same guard
  refuses a Stripe Link `link-cli spend-request create` (from the `stripe-link-cli` skill) unless an
  approved `stripe_link` purchase covers that merchant and amount.
- **A ledger.** The desktop and web app's **Payments** page (sidebar) shows your limits, this month's
  spend against each and every purchase with its status, amount, order number and reason, and edits
  the limits. In any chat, `/payments` shows the same. `payments_status` gives the agent the same
  view. The data is in `plugin-data/vixi-payments/ledger.db`. Its event journal is
  append-only: SQLite triggers reject UPDATE and DELETE.
- **Flights through Duffel.** `flights_search` returns offers. `payments_request` with
  `duffel_offer_id` and the passenger details re-reads the offer from Duffel and puts the flights and
  passengers in the approval prompt. After you approve, the plugin books exactly that offer from
  your Duffel balance. The model never calls the booking API itself. The order's total is checked
  against the approval, and the booking reference goes into the ledger.
- **Test mode until you turn on live.** With `live_enabled` off (the default), only Stripe test card
  numbers (4242 4242 4242 4242 and the others listed on docs.stripe.com/testing) can be filled, and
  only `duffel_test_` tokens are accepted.

## Turn it on

It ships with Vixi (desktop bundle, `install.sh`, the cloud agent image) under
`vixi/plugins/bundled/`, **off**. Turn it on per profile in the desktop app: Capabilities → Plugins
→ Vixi Payments (the agent half), and the Payments page (its desktop half, off too) in the same
list. Or: `hermes plugins enable vixi-payments`, then `hermes plugins config vixi-payments` for
limits and the optional Duffel token. The page's routes answer only while the agent half is on;
otherwise the page says how to turn it on.

## How to verify

1. Automated: `scripts/run_tests.sh vixi/plugins/bundled/vixi_payments/tests` (44 tests). They cover:
   - the limit rules and minor units;
   - approve, decline, a prompt that fails, expiry, the monthly reset and over-limit refusals;
   - the append-only journal;
   - the Duffel search and booking flow against a local fake Duffel;
   - the **real** upstream consent prompt on the gateway path (including YOLO not skipping it, and
     no one to ask meaning decline);
   - the card-fill guard over the **real** local vault;
   - the Stripe Link guard;
   - registration;
   - the Payments page's routes (overview, limit edits saved to settings and enforced on the next
     purchase, bad edits refused, routes off while the plugin is off).

   The page itself: `cd apps/desktop && npx vitest run src/vixi/payments-page.test.tsx` (off by
   default, no stylesheet until it renders, limits/spend/purchases, saving limits, server refusals
   in the dialog, the "off here" state, every bundled locale key for key).

   In a real headless Chrome (opt-in, Chrome installed):
   `HERMES_E2E_BROWSER=1 scripts/run_tests.sh vixi/plugins/bundled/vixi_payments/tests/test_card_guard_browser.py -m integration`.
   The plugin is loaded by the real plugin manager and every call goes through the agent's tool
   path (`handle_function_call`) against a local Stripe-like checkout page: no fill without an
   approved purchase; the approval card; a non-test card refused in test mode; the Stripe test card
   `4242 4242 4242 4242` filled by upstream's real `browser_vault` after its own confirmation and
   received by the shop; no tool result carrying the number or CVC; the window closed after
   `payments_complete`.

   `hermes plugins doctor vixi/plugins/bundled/vixi_payments --ci` passes.
2. By hand, in test mode:
   - Make a test-mode Stripe Payment Link for $10 in a Stripe sandbox. Its checkout runs on
     `https://buy.stripe.com`.
   - Add a test card for it: `hermes vault add` with kind payment, number `4242424242424242`,
     origin `https://buy.stripe.com`.
   - Ask Vixi to "pay this link: <the payment link>". You should get an approval card. Approve it,
     and the agent fills the card on that site and pays. The payment shows in the Stripe test
     dashboard.
   - Type `/payments`. The purchase appears as approved, then completed once the agent reports the
     order.
   - Ask for a $500 purchase. Vixi should refuse it as over your limit without asking.
3. Flights (needs a Duffel account, free; not created for you): set a `duffel_test_` token
   (app.duffel.com → Developers → Access tokens, test mode). Ask
   "find a flight from LHR to JFK next month for one adult and book the cheapest". Approve it. The
   ledger shows the Duffel booking reference, and the order is visible in Duffel's test dashboard.

## Intentionally not built

- **Stripe Issuing virtual cards.** Issuing would let Stripe enforce the amount at the card network.
  But it needs an Issuing-enabled Stripe account in the US, UK or EEA, and the owner's Stripe account
  is in Canada. The vault-card route enforces the merchant site and needs a reported order within
  the approved amount. Issuing can be added later as one more route behind the same mandate and
  approval.
- **Network tokens and Shared Payment Tokens (legacy "network_token" route).** They are a Stripe
  preview API and need a hosted control plane holding the Stripe customer. That fits Vixi Cloud's
  accounts service better than an agent plugin.
- **Biometric (Face ID) approval of payments.** The mobile app shows the gateway's approval card, but
  no high-risk (hold + Face ID) approval path exists yet (see `vixi/mobile/README.md`). When it lands,
  `ctx.request_consent` is the one place to mark these prompts high-risk.
- **Refunds.** Refunds go through the merchant. Vixi holds no money.

`ctx.request_consent` is a small Vixi addition to the plugin API (`vixi/UPSTREAM-EDITS.md`) over
upstream's `request_elicitation_consent`, the only prompt that never auto-approves. The integration
tests call the real one. Under `plugins.isolation: host` the prompt cannot reach you, so every purchase is declined (fail
closed).
