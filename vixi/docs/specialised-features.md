# Specialised features (P4): payments, Shopify, education, media

> **Parked (2026-12-18):** `vixi_payments`, `vixi_shopify`, `vixi_study`, `vixi_dlp`, and the
> `vixi-payments` desktop page (`vixi/desktop/plugins/vixi-payments/`) have been parked on tag
> `pre-simplify-2026-12-18` during simplification. Restore any plugin with:
> `git checkout pre-simplify-2026-12-18 -- vixi/plugins/bundled/<name>`
> (plus `vixi/desktop/plugins/vixi-payments` and `apps/desktop/src/vixi/payments-page.test.tsx` for payments).

Each feature was a Hermes plugin under `vixi/plugins/bundled/`, Vixi's bundled-plugin root
(`vixi/backend/bundled_plugins.py`), **off** by default. Only `vixi-planner` remains in-tree
(also off by default, opt-in via `plugins.enabled`). The underlying public plugin APIs
(`ctx.request_consent(..., high_risk=...)` and `aux_llm_request` middleware) remain in core.

| Feature | Plugin | Status |
|---|---|---|
| Agent payments, flights | `vixi-payments` | Parked at `pre-simplify-2026-12-18` (spending limits, per-purchase approval, card-fill guard, ledger page, Duffel flights) |
| Shopify store ops | `vixi-shopify` | Parked at `pre-simplify-2026-12-18` (Admin GraphQL reads, approval-gated writes, change log, throttle-aware retries) |
| Education | `vixi-study` | Parked at `pre-simplify-2026-12-18` (Canvas/Google Classroom read-only, study plans, quizzes, FSRS-5 flashcards) |
| Data-loss rules (Teams DLP) | `vixi-dlp` | Parked at `pre-simplify-2026-12-18` (redaction/blocking in turn, auxiliary, and tool requests; `/dlp`) |
| Media | none | Not built; see below |

## Approvals

Payments and Shopify writes ask through `ctx.request_consent`, a small Vixi addition to the plugin
API (`vixi/UPSTREAM-EDITS.md`) over upstream's `request_elicitation_consent`, the prompt upstream uses
before a vault card fill. Upstream's documented plugin route is a `pre_tool_call`
`approve` directive. That route was not used because it auto-approves under YOLO or
`approvals.mode: off` and offers "always allow". The consent prompt instead:

- offers only approve-once or deny;
- reaches the CLI and the desktop, web and mobile approval cards (Vixi Cloud also pushes "Vixi needs
  your approval");
- declines in cron and unattended runs.

Both ask with `high_risk=True`. On the phone (Vixi Cloud's phone approvals) a high-risk request has no
Approve on its notification: the owner opens it in the app, holds Approve, then confirms with Face ID,
fingerprint or the passcode. Deny works from the notification.

## Sandbox runs

- **Stripe (card guard):** proven end to end in a real headless Chrome with a Stripe test card
  through upstream's real `browser_vault` fill on a local Stripe-like checkout page
  (`vixi/plugins/bundled/vixi_payments/tests/test_card_guard_browser.py`, opt-in with
  `HERMES_E2E_BROWSER=1`). A run against Stripe's own hosted test checkout needs a Stripe sandbox
  Payment Link from the owner.
- **Duffel:** test mode needs a Duffel account (free signup at app.duffel.com, then a `duffel_test_`
  token). No account was created; the booking flow is tested against a local fake of Duffel's API.
  To run it for real, the owner creates the account and sets the token.
- **Shopify:** a dev store needs a Shopify Partner account; tested against a local fake Admin API.
- **Canvas / Google Classroom:** need a school or a Google Cloud OAuth client; tested against local
  fakes.

## Media: why nothing was built

In legacy Vixi, "media" was not generation. It was a **legal media finder** (`hermes-cloud/docs/MEDIA.md`):

- search public-domain and openly licensed films, music, audiobooks and books (Internet Archive,
  Gutenberg, LibriVox, Wikimedia Commons, ccMixter);
- download them on the instance with aria2 (including BitTorrent with web seeds) and remux them with
  ffmpeg;
- stream them while downloading through signed edge URLs;
- show where-to-watch cards for copyrighted titles.

It was not rebuilt:

- **Most of the value was in the app.** The streaming player, EPUB reader and title cards depended on
  the legacy edge's signed media URLs and the files service. None of that exists in the upstream
  gateway, so a plugin could only download files.
- **High legal and operational risk.** Deciding whether an item may be shared needs curated rules per
  collection. Torrents and multi-GB downloads need disk quotas and cleanup on small cloud volumes.
- **Upstream already covers the cheap part.** The agent can search Gutenberg, the Internet Archive or
  LibriVox with its web and browser tools, download an open file with its terminal and file tools,
  and the desktop Library previews it.

Generated media is upstream's too: `image_gen` and `video_gen` plugins, TTS and STT (`speech/`), and
vision.

If the owner wants the finder back, it should be its own plugin with a strict allow-list of
collections, no BitTorrent, and a desktop tool-media renderer for playback.

## Follow-ups (not in this change)

- Ship the plugins in the Vixi Cloud agent image (`vixi/cloud/images/agent/Dockerfile` and
  `configure.py`, the way `vixi-cloud` is shipped) and in the desktop bundle.
- Vixi-hosted OAuth for Shopify app installs and Google Classroom (the connectors work). The study
  plugin takes a connector token provider through `set_token_provider`.
- A desktop page for the payments ledger and limits. Today the ledger is `/payments` and the limits
  are the plugin's settings form.
