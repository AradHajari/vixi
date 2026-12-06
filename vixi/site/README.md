# Vixi AI marketing site

The public site at https://tavix.dev: home, use cases, pricing, downloads, integrations, security, trust, about,
brand, status, docs and the legal pages. Next.js 16 (App Router) with TypeScript, Tailwind 4 and next-intl,
exported as static HTML and served by nginx.

## Develop

```sh
cd vixi/site
npm install
npm run dev          # http://localhost:3200
```

`predev` and `prebuild` run three generators:

- `scripts/sync-brand.mjs` writes `app/tokens.css` from `../brand/tokens.json` and copies the logo and mascot files
  from `../brand` into `public/brand/`. Run `node scripts/sync-brand.mjs --check` to see whether they are stale.
- `scripts/sync-installers.mjs` writes the Vixi CLI installers the apps link to, `public/install.{sh,ps1,cmd}`
  (served at `tavix.dev/install.sh` …): upstream's `scripts/install.*`, repointed at github.com/AradHajari/vixi and
  branded.
- `scripts/reference-docs.mjs` renders upstream's docs (`website/docs`) through the app's brand rules into
  `.generated/` for the reference pages at `/docs/<path>` (`app/docs/[...slug]`), plus `public/docs/llms.txt` and the
  search index. Every docs link the app, CLI and agent use resolves there; pages about Nous-only services show a short
  "not part of Vixi" notice (`EXCLUDED`). The site's own guide pages in `app/docs/` win over upstream pages.

All three outputs are gitignored. `node --test vixi/links` (from the repo root) checks every tavix.dev link the
products ship against these routes.

## Check

```sh
npm run lint
npm run typecheck
npm run build        # static export to out/
npm test             # Playwright: every route, redirects, sitemap/robots/manifest, internal links and anchors
npm run lighthouse   # / and /pricing, mobile and desktop presets; fails under 95. Reports go to lighthouse/
npm start            # serve out/ on http://localhost:3200 (same rules as nginx.conf)
```

The first time Playwright runs on a machine, install its browser with `npx playwright install chromium`.

## Where things live

| What | File |
| --- | --- |
| Download links (GitHub Releases assets) | `lib/downloads.ts` |
| App, sign-in, repo and contact URLs | `lib/site.ts` |
| Plans and prices | `lib/plans.ts` |
| Use cases (slug, mascot pose, live or coming soon) | `lib/use-cases.ts` |
| Pages in the sitemap and tests | `lib/routes.ts` |
| Redirects | `redirects.json` (copy each one into `nginx.conf`; a test checks they match) |
| Header and footer links | `components/site/nav-data.ts` |
| All copy | `messages/en/<namespace>.json` |

When a release adds or renames an asset, change `lib/downloads.ts` only. Desktop installers are named
`Vixi-<version>-<os>-<arch>.<ext>`, so the release builds the site with `VIXI_DESKTOP_VERSION` set; without it the
desktop buttons open the latest release page.

Every release must publish these assets under the same names, because the site links to
`https://github.com/AradHajari/vixi/releases/latest/download/<file>`: the desktop installers and the Android APK
listed in `lib/downloads.ts`, plus the self-host files in `SELF_HOST` (`docker-compose.yml` and `install.sh`). That includes **`install.sh`**: the one-line
install command on the home page, /downloads and /docs/self-host runs
`curl -fsSL https://github.com/AradHajari/vixi/releases/latest/download/install.sh | sh`, so a release without an
`install.sh` asset breaks that command. When the App Store or Google Play listing
goes live, set `available: true` on that entry and add its store URL.

## Icons and Open Graph images

`npm run icons` rebuilds the favicon, apple icon and PWA icons from the brand mark, plus the PNG mascots in
`assets/og-mascot/` that the Open Graph cards use (the card renderer cannot read webp). The outputs are committed, so
run it only after the logo or mascot changes. Pages add a card with `app/<route>/opengraph-image.tsx` and
`ogImage()` from `lib/og.tsx`.

## Adding a language

English is the only locale for now. The structure is already set up for more:

1. Copy `messages/en/` to `messages/<locale>/` and translate the values. Keep the keys.
2. Add the locale to `LOCALES` and `LOCALE_INFO` in `i18n/config.ts`.
3. Switch `i18n/request.ts` from the fixed default locale to locale-prefixed routing (`app/[locale]/…` with
   next-intl's `defineRouting`) and add `generateStaticParams` for the locales, so every language is exported as
   static pages.

The language switcher in the header and footer lists every locale in `LOCALES`.

## Docker

The build context is the repo root, because the build reads `vixi/brand`, the brand transform in `vixi/desktop`,
upstream's docs in `website/docs` and the CLI installers in `scripts/` (`Dockerfile.dockerignore` sends only those):

```sh
docker build -f vixi/site/Dockerfile --build-arg VIXI_DESKTOP_VERSION=0.3.1 -t vixi-site .
docker run --rm -p 8080:8080 vixi-site      # http://localhost:8080
```

The image is nginx serving `out/`, with clean URLs, the redirects, long caching for hashed assets, security headers
and the 404 page.

## Credits

Vixi is built on the open-source [Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous Research
(MIT). The Inter Tight fonts in `assets/fonts/` are under the SIL Open Font License (`assets/fonts/OFL.txt`).
