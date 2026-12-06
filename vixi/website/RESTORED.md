# The original tavix.dev site, restored

`vixi/website` is hermes-cloud `apps/website` at commit `c5129990c` (the last production web ship, `sha-c512999`,
2026-12-03 20:11 EST), with the monorepo parts its Dockerfile builds from. The first commit that adds it is the
source unchanged. Everything changed since is listed here. Layout, sections, demos and components are the original's.

Build: `docker build -f apps/website/Dockerfile vixi/website` (deployed by `vixi/cloud/deploy/compose.hetzner.yaml`,
service `website`; who serves which path on tavix.dev is in `vixi/CONTRACT.md`).

## Configuration only (no source change)

- Runtime env: `NEXT_PUBLIC_HERMES_WEB_URL=https://tavix.dev`; `NEXT_PUBLIC_HERMES_API_URL=https://tavix.dev` and
  `NEXT_PUBLIC_HERMES_EDGE_URL=https://tavix.dev/models`. The status page probes `<api>/healthz` and `<edge>/healthz`,
  and Traefik answers those from the accounts app and the model proxy. The old `api.`/`edge.tavix.dev` are gone.
- Download buttons: the original links to `/files/vixi-ai-mac.zip`, `-windows-setup.exe`, `-linux.AppImage`,
  `-linux.deb` and `/files/vixi-ai.apk`. Traefik redirects them to
  `https://github.com/AradHajari/vixi/releases/latest/download/Vixi-${VIXI_DESKTOP_VERSION}-{mac-arm64.dmg,win-x64.exe,linux-x86_64.AppImage}`
  and `Vixi-android.apk`. The `.deb` link (no .deb is published) goes to the release page.
- `/signin`, `/signup`, `/login` (any locale) and `/app/*` redirect to `https://app.tavix.dev/sign-in`, `/sign-up`
  and the app root.

## URL and data strings

- Sign-in links (`/signin`, `/signup`, `/signup?for=…`, `/signup?plan=…`) now point to
  `https://app.tavix.dev/sign-in` or `/sign-up`; `/app` points to `https://app.tavix.dev`; `/app/devices` points to
  `https://app.tavix.dev/devices`. Files: site-chrome, mobile-menu, nav-data, hero, final-cta, pricing-faq,
  school-plans, pricing/plans (the Free card goes to `/downloads`), security, about, integrations, use-cases,
  use-cases/[slug], for/[audience], downloads, docs/quickstart.
- `components/docs/constants.ts`: `INSTALL_COMMAND` is now
  `curl -fsSL https://github.com/AradHajari/vixi/releases/latest/download/install.sh | sh` (was the v0.2.1 raw
  `deploy/install.sh`). `IMAGE_TAG` is now `latest`. `IMAGES` lists the current images.
- Downloads page: the server install command is now `curl -fsSL https://tavix.dev/install.sh | bash` + `hermes setup`
  (was `…/install/node.sh | sh` + `vixi-node login`). Its "Getting started" link goes to `/docs/getting-started`.
- Status page: removed the "Uptime history" line, which linked to the retired `status.tavix.dev`.
- Coming-soon flags (data): use cases travel, payments, shopping; integrations cards, Flights (duffel), Checkout
  (stripe), Shopify.

## Look and motion (from vixi/brand/tokens.json and vixi/site/app/globals.css)

The logo, mark, favicon and mascot art were already identical, and so were the light palette and iris. Ported:
- `packages/ui/src/styles/tokens.css`, dark theme: mist `#0f0f13`, cloud `#16161c`, line `#26262e`, surface-1/2
  to match. Light: accent-strong `#4a3fe0` (iris-ink).
- `packages/ui/src/styles/shared-primitives.css`: scroll reveal 12 px / 500 ms fade / 600 ms rise / 60 ms stagger
  up to 300 ms (was 8 px / 400 / 450 / 50 ms up to 200 ms). Card lift: 200 ms with the level-2 elevation shadow.

## Text

- Footer: a credit line under the blurb, "Vixi is based on Hermes Agent by Nous Research (MIT)", linking to
  https://github.com/NousResearch/hermes-agent (`footer.credit`, all 23 locales). The same credit is in the about
  story, the docs index, What is Vixi, FAQ and Contributing.
- Marketing copy (`messages/*.json`): 215 keys were corrected in all 23 locales. Topics: payments/booking marked
  coming soon, platforms, the new Free/Plus/Pro plans, the MIT licence, the desktop app instead of the computer
  connector, approval modes Manual/Smart/Off, account deletion at app.tavix.dev, and privacy/terms facts that were
  plainly wrong. Work/Teams/Education pages only got minimal "not available yet" edits. `_en-hashes.json` is
  refreshed for those keys.
- Docs (`app/[locale]/(site)/docs/*/page.tsx`): every page's text now describes the current Vixi (Hermes Agent).
  Section ids, order and components are unchanged; diagrams keep their shapes with true labels. Pages about
  products that no longer exist (payments, shopify, teams, learn, media, benchmarks) say so.

## Known gaps

- `components/docs/nav.ts` (docs page titles, leads, section titles, search keywords) is not updated yet, so some
  docs titles still name old features. The change list was drafted but not applied.
- `lib/plans-copy.test.ts` compares the plan copy with `@hermes/protocol` PLANS and fails after the plan copy
  update.
- The Chrome/Safari setup cards on /downloads and `browserSetup` still describe the old extension.
