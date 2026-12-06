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

- Docs sidebar (`components/docs/nav.ts`): page titles, leads, descriptions, section titles and search keywords
  match the rewritten pages (for example Helpers is now Subagents, and Research and the cloud browser is now
  Research and the browser). Section ids are unchanged. Every page stays listed; nothing is hidden or redirected.
- Downloads: the two old extension cards (Chrome, Safari) became one card in the same style with one line,
  "Use your own Chrome: connect it from the Vixi desktop app." (`downloads.browser.ownChrome`, all 23 locales).
- Free plan: "A small daily allowance of Vixi models, or use your own key" (`plans.items.free.features[1]`, all
  locales); the models and FAQ docs say the same, and "monthly allowance" became "allowance" in What is Vixi and
  Payments.
- Default approval mode is Smart, which asks only about risky actions: `security.modes.*` moves "This is the
  default" from Manual to Smart, `security.cta.lead` says Smart (all locales), and the security, quickstart,
  connections and concepts docs say it.

## The computer connector and the extension are retired

The legacy computer connector (vixi-node) and "Vixi AI for Chrome" don't work with the new Vixi. A Cloud Vixi uses
your computer and your real Chrome while you share them from the Vixi desktop app (Settings, Gateways, Vixi Cloud,
Your computer; see `vixi/docs/computer-relay.md`), and a Vixi on your computer has browser and computer use built in.

- Text (all 23 locales): the shopping FAQ ("Share your own Chrome from the Vixi desktop app"), the students FAQ
  ("with the Vixi desktop app" instead of the computer connector) and the privacy policy's browser paragraph
  (now "Your own Chrome": sharing from the desktop app, Stop, owner-only connection, what is read and logged).
- Docs: Your own browser, Devices and routing, Your computers and Apps and downloads say how a Cloud Vixi uses
  your Chrome or computer while you share it.
- Removed: the `nodewheel` stage and the browser-extension build in `apps/website/Dockerfile` (python/ is no longer
  in the build context), the `/install/node.sh` route and its test, the `/dl/vixi-ai-chrome.zip` route and
  `scripts/copy-extension.mjs`, and `HERMES_NODE_INSTALLER_URL`.
- Redirects (308, `next.config.ts`): `/install/node.sh`, `/dl/vixi-ai-chrome.zip`, `/dl/tavix-chrome.zip` and
  `/dl/hermes-chrome.zip` go to `/downloads`.
- Tests: the downloads e2e expects `hermes setup` and the four redirects; the unlocalized-routes e2e no longer
  lists `/install/node.sh`.

## Known gaps

- `lib/plans-copy.test.ts` compares the plan copy with `@hermes/protocol` PLANS and fails after the plan copy
  update.
- The old web app under `/app` (Traefik sends `/app` to app.tavix.dev, so nobody reaches it) still has its Chrome
  and Safari connect dialogs (`browserSetup` messages, `e2e/browser.spec.ts`); their download link now lands on
  /downloads.
