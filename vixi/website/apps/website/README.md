# @hermes/website — public site + web app (W6.1–W6.3)

Next.js 16 (App Router, `output: "standalone"`), React 19, Tailwind v4. Every API call goes through `HermesClient` from `packages/client`.

- **Public site**: `/` landing · `/pricing` · `/downloads` · `/docs` (`/help` redirects) · `/privacy` · `/terms` (drafts) · `/status` (live `${api}/healthz` + `${edge}/healthz`)
- **Auth**: `/signup`, `/signin` — email + password, email code (shows the code when the server echoes `devCode` on staging), Google/Apple buttons only when `GET /v1/config` `features` enables them.
- **Web app** `/app` (client components): first-run *Creating your Hermes…*, *Waking Hermes…* (edge WS presence + `/v1/instance` polling + `wake`), Chat (sessions sidebar, streaming markdown with code highlighting, tool step pills, Stop / Esc, rename/delete), Connections hub (oauth popup · device code with Copy & Open + polling · paste token · secure secret modal · *Needs setup by admin* for 501/unconfigured), credential-request modal (live `events` frames + pending list), payment mandate modal (signed with the device key), Devices (revoke, *This device*, approve a computer pairing code), Settings (account/sign out, coding default engine + the B9 ask-once dialog, best of two, keep awake, review mode, spend caps, saved credentials, theme).
- **Device key**: Ed25519 seed in IndexedDB (localStorage fallback) via `loadOrCreateDeviceKey(store, crypto.getRandomValues)`; tokens in the same store.

## Env

Hostnames come only from env, read **at runtime** and served to the browser as `/config.json`, so one image serves every environment. See `.env.example`.

| Var | Purpose |
|---|---|
| `NEXT_PUBLIC_HERMES_API_URL` (or `HERMES_API_URL`) | Control API base. Default `http://127.0.0.1:4010` (mock). |
| `NEXT_PUBLIC_HERMES_EDGE_URL` (or `HERMES_EDGE_URL`) | Edge base. If empty, taken from `GET {api}/v1/config`. |
| `NEXT_PUBLIC_HERMES_WEB_URL` | Optional absolute site URL for the install snippet. |
| `HERMES_NODE_INSTALLER_URL` | Optional; `/install/node.sh` hands off to it. |

Installer links are not configurable: they come from `packages/ui/src/lib/downloads.ts` (`/files/*` on every website host, served by the downloads nginx). The old `NEXT_PUBLIC_ANDROID_APK_URL` is ignored.

The control API and edge must allow CORS from the web origin (`authorization, content-type` headers; expose `x-hermes-woke`).

## Develop

```sh
pnpm install
pnpm --filter @hermes/mock-api start        # control :4010, edge :4011 (admin@hermes.test / admin-password)
pnpm --filter @hermes/website dev           # http://localhost:3000
```

## Test

```sh
pnpm --filter @hermes/website typecheck
pnpm --filter @hermes/website test          # vitest (chat reducer, formatting, safe redirects…)
pnpm --filter @hermes/website build         # next build (type-checks too)
cd apps/website && pnpm exec playwright test   # starts mock-api + the standalone build; desktop + Pixel 7
```

Against a live deployment (tests are mock/live agnostic: each creates its own data, asserts behaviour rather than canned text, and uses real-model timeouts):

```sh
sh apps/website/scripts/e2e-staging.sh                    # deployed staging website + real API/edge/instances
E2E_LOCAL_APP=1 sh apps/website/scripts/e2e-staging.sh   # this branch's build, served under the staging origin
```

or by hand: `E2E_BASE_URL=https://www… E2E_API_URL=https://api… E2E_EDGE_URL=https://edge… pnpm --filter @hermes/website exec playwright test`.

- Each worker (= project) signs up one shared account for non-model tests; tests that spend model budget (chat, stop,
  keyboard, rename) sign up their own. Every account's instance is put to sleep (`force`) when its tests end, so live runs
  don't hold awake instances. Auth stays well under the 20/min/IP limit.
- `E2E_LOCAL_APP=1` routes the live website origin to the local standalone server (`next build` first), so a branch is
  verified against the real backend before deploy with the same origin (CORS unchanged).
- `E2E_DEV_KEY` (from the Keychain item `hermes-agent/HERMES_STAGING_DEV_KEY` in `e2e-staging.sh`; never printed) makes
  staging echo email codes for the email-code test. That test skips when `/v1/config` disables email codes.
- Mock-only: the payment mandate (proposed by the instance's internal API) and the both-engines-connected "ask once" dialog
  (needs a real Codex device login).

Screenshots land in `evidence/W6.1` (public), `evidence/W6.2` (auth / creating / waking), `evidence/W6.3` (app).

## Docker

```sh
docker build -f apps/website/Dockerfile -t hermes-website .     # from the repo root
docker run -p 3000:3000 -e HERMES_API_URL=… -e HERMES_EDGE_URL=… hermes-website
sh apps/website/scripts/docker-smoke.sh hermes-website           # routes, health, non-root check
```

Runs as `node` (uid 1000), port 3000, healthcheck on `/config.json`. `scripts/serve-standalone.mjs` runs the same standalone server locally.
