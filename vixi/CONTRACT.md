# Vixi interfaces between workstreams

Every Vixi piece builds against this file. If you change an interface, change it here in the same commit.

## Hosts (production; staging prefixes the first label with `staging-`)

| Host | Served by | What |
|---|---|---|
| `tavix.dev`, `www.tavix.dev` | `vixi/site` | Marketing site, pricing, downloads, docs, legal |
| `app.tavix.dev` | `vixi/cloud/accounts` | Sign in/up, account, billing, devices, OIDC issuer, Vixi API. "Open Vixi" sends the user to their agent |
| `app.tavix.dev/admin` | `vixi/cloud/accounts` | Operator console (health, users, instances, plans, model spend, diagnostics at `/admin/diagnostics/<id>`, audit). Only verified accounts whose email is in `VIXI_ADMIN_EMAILS`; everyone else gets a 404. See vixi/cloud/deploy/README.md "Admin console" |
| internal only | `vixi/cloud/accounts` provisioner, `provisioner:8090` | Ops API for the admin console (`src/provisioner/ops-api.ts`): `GET /ops/health`, `GET /ops/agents/<container>`, `GET /ops/agents/<container>/logs?tail=N`, `POST /ops/agents/<container>/restart\|stop`. Bearer derived from `VIXI_ENCRYPTION_KEY` (`src/lib/ops-token.ts`); agent containers only |
| `<slug>.agents.tavix.dev` | One agent container per user, via the edge | Upstream gateway with the webapp enabled. Its UI is the Vixi web app |
| `api.tavix.dev`, `edge.tavix.dev` | `retired-api` (nginx, `vixi/cloud/deploy/retired-api`) | Hosts of the retired "Vixi AI" desktop app (dev.tavix.desktop, retired 2026-12-06). Every request: `410 {"error":{"code":"app_retired","message":"… Download the new Vixi app at tavix.dev/downloads."}}`, which the old app shows under "Can't open Vixi" |
| `models.tavix.dev` | `vixi/cloud` LiteLLM | Public OpenAI-compatible endpoint (`/v1`), virtual keys only; the master key is never exposed. Cloud agents use the internal address |
| internal only | `vixi/cloud` LiteLLM | The same proxy on the internal network: cloud agents call it with their per-user virtual key |
| `tavix.dev/status.json` | `vixi/cloud/monitor` (Traefik routes only this path on the apex) | Public uptime feed for a status page, CORS `*`, cached 30 s: `{ version: 1, generatedAt, status: "up"\|"degraded"\|"down", checks: [{ id, name, group: "service"\|"infra", status, latencyMs, checkedAt, since, uptime24h, uptime7d, uptime30d, detail? }], incidents: [{ check, name, status, startedAt, endedAt }] }` (`detail` on service checks only). Field meanings: vixi/cloud/deploy/README.md "Monitoring" |

Local dev uses `*.localhost` over **https on port 8443** (http on 8080 redirects): `https://app.localhost:8443`, `https://models.localhost:8443/v1`, `https://<slug>.agents.localhost:8443`. The certificate comes from a private dev CA (`vixi/cloud/deploy/scripts/dev-ca.sh`) that agent containers trust, because upstream's OIDC provider refuses plain-http issuers that are not loopback.

### Paths the products link to on `tavix.dev`

Every link the apps, CLI, agent and installers ship to `tavix.dev` must be a site route; `node --test vixi/links` checks it.

| Path | What |
|---|---|
| `/docs`, `/docs/<guide>` | The site's own guides (`getting-started`, `desktop`, `mobile`, `cloud`, `self-host`, `privacy-security`) |
| `/docs/<upstream path>` | Reference docs rendered from `apps/docs/content/en` (every path upstream's docs had, e.g. `/docs/user-guide/messaging/telegram`); `/docs/llms.txt` |
| `/install.sh`, `/install.ps1`, `/install.cmd` | The Vixi CLI installers (upstream's, repointed at the Vixi repository) |
| `/status`, `/privacy`, `/terms`, `/support` | Status, legal, support |
| `/downloads`, `/download/{mac,windows,linux,ios,android}` | Downloads (direct asset links need the release version: `Vixi-<version>-mac-arm64.dmg`, `Vixi-<version>-linux-{x86_64,arm64}.AppImage`) |

### Who serves `tavix.dev`

Two containers share the host (`vixi/cloud/deploy/compose.hetzner.yaml`, Traefik path rules):

- `website`, the original site (`vixi/website`, hermes-cloud `apps/website` as deployed until 2026-12-06), owns `tavix.dev` and `www.tavix.dev` (www redirects to the apex). Every path not listed below is its: the home page, `/pricing`, `/downloads`, `/docs` and its own guides (`/docs/<slug>` for each folder in `vixi/website/apps/website/app/[locale]/(site)/docs/`), `/status`, `/privacy`, `/terms`, `/support`, `/about`, the locale-prefixed pages, `/.well-known/*`.
- `site` (`vixi/site`) serves only the paths the original site does not have: `/install.sh`, `/install.ps1`, `/install.cmd`, `/oauth/*`, `/download/*` (redirects to `/downloads`), `/og/*`, and every `/docs/` path that is not one of the original's own pages (the guides `getting-started`, `desktop`, `mobile`, `cloud`, `self-host`, `privacy-security`, the upstream reference such as `/docs/user-guide/messaging/telegram`, `/docs/llms.txt`). It also receives `/_next/static/*`; a file it doesn't have is fetched from `website` (`deploy/website/site-nginx.conf`).
- Traefik itself answers: `/healthz` (the accounts app's `/api/health`) and `/models/healthz` (LiteLLM's liveliness) for the original status page; `/files/vixi-ai-{mac.zip,windows-setup.exe,linux.AppImage,linux.deb}` and `/files/vixi-ai.apk` (the original download buttons) with redirects to the release assets on GitHub (`VIXI_DESKTOP_VERSION`); `/signin`, `/signup`, `/login` and `/app/*` (the old web app) with redirects to `app.tavix.dev`.

A new page in `vixi/website` whose path the `site` rule also matches (a new `/docs/<slug>`) needs its slug added to the rule's exception list.

### Releases

Vixi's source and releases are `github.com/AradHajari/vixi` (issues, releases, `git clone`). Source updates (`hermes update`, `hermes_cli/source_releases.py`) resolve stable from that repository's latest GitHub release and `main` from its branch. There is no channel feed (upstream's R2 records) yet: other channels report that none is published. Desktop apps from 0.23.8 on update from the latest GitHub release's `stable-mac.yml`, `stable.yml` (Windows NSIS) and `stable-linux[-arm64].yml`, which every release must carry beside its zip, installer and AppImages (vixi/UPSTREAM-EDITS.md "Desktop updates"); 0.23.7 and older have no update feed and are updated by installing the new release once.

## Identity

- `app.tavix.dev` is a standard OIDC provider (authorization code + PKCE). The issuer URL is published at `/.well-known/openid-configuration`.
- Every agent container trusts that issuer through the `vixi` dashboard-auth provider in `vixi/plugins/vixi_cloud`. The provider behaves like upstream `self_hosted` and also requires the ID token's `sub` to equal `VIXI_OWNER_SUB`, the owner of that instance.
- Agent container env:

  | Variable | Value |
  |---|---|
  | `VIXI_OIDC_ISSUER` | The issuer URL |
  | `VIXI_OIDC_CLIENT_ID` | `vixi-agent`: one public client; the redirect URI pattern is `https://*.agents.tavix.dev/...` |
  | `VIXI_OWNER_SUB` | The owning user's id |
  | `VIXI_INSTANCE_TOKEN` | Secret the agent uses to call the Vixi API as itself |
  | `VIXI_API_URL` | `https://app.tavix.dev` |
  | `VIXI_PUBLIC_URL` | The instance's own URL, `https://<slug>.agents.tavix.dev` (the webapp's `public_url`) |
  | `VIXI_MODEL_BASE_URL`, `VIXI_MODEL_API_KEY` | LiteLLM (internal address, `/v1`) and the user's virtual key; the image's start-up step makes them the `vixi` model provider |
  | `VIXI_DEFAULT_MODEL`, `VIXI_MODELS`, `VIXI_PLAN` | The plan's default model alias, allowed aliases (comma-separated) and plan id |
  | `VIXI_COMPUTER_RELAY` | Optional. `off` turns off the computer relay below (default on) |

- The mobile app (`vixi/mobile`) signs in with a third public client, `vixi-mobile`: authorization code + PKCE (S256), redirect URI `vixi://auth/callback`, scopes `openid profile email offline_access` (refresh tokens rotate). Sign-in runs in the system browser session (ASWebAuthenticationSession, Custom Tabs), never in the app's WebView; the app's WebView sends the accounts host's sign-in pages (`/sign-in`, `/sign-up`) back to native sign-in. `prompt=create` opens the sign-up page and resumes the authorization after the email is verified. Revocation (`revocation_endpoint` in discovery, `/api/auth/oauth2/revoke`) accepts the refresh token with `client_id` only.
- Access tokens from `vixi-desktop` and `vixi-mobile` call the Vixi API as `Bearer`. Without a `resource` parameter they are opaque; with `resource=https://app.tavix.dev/api` (on authorize and token) they are JWTs with that audience. Both are accepted. Tokens issued to `vixi-agent` are not.
- The desktop app adds a user's cloud agent as an upstream "remote gateway" connection, `https://<slug>.agents.tavix.dev`, using sign-in mode. It finds the URL with `GET https://app.tavix.dev/api/me/agent` (session or bearer). Response: `{ url, status: "running"|"sleeping"|"provisioning"|"none", plan }`.

## Local homes

The desktop app and the `vixi` command keep their data in Vixi's own home: `~/.vixi` (macOS, Linux), `%LOCALAPPDATA%\vixi` (Windows), with upstream's `HERMES_DATA_DIR_SUFFIX` for channel builds. `VIXI_HOME` overrides it. A Hermes Agent install's home (`~/.hermes`, `%LOCALAPPDATA%\hermes`, or its `HERMES_HOME`) is never used, read or written: a packaged app ignores an inherited `HERMES_HOME` outside Vixi's home and the Windows registry value, and the `vixi` command replaces a `HERMES_HOME` inside a Hermes install's home. Inside the runtime the home is still passed as `HERMES_HOME`. Rules: `apps/desktop/electron/data-paths.mjs`, `vixi/backend/home.py`.

The served installers (`tavix.dev/install.sh`, `install.ps1`; `vixi/site/scripts/sync-installers.mjs`) install into the same home: `${VIXI_HOME:-~/.vixi}/hermes-agent` (`%LOCALAPPDATA%\vixi\hermes-agent`). An inherited `HERMES_HOME` belongs to a Hermes install and is ignored; `--hermes-home` stays the explicit choice.

## Vixi API (on `app.tavix.dev`)

Session cookie, or a `Bearer` OAuth access token from the issuer, unless marked otherwise.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/me` | `{ id, email, name, plan, createdAt }` |
| GET | `/api/me/agent` | See above. Creates the instance on first call when the plan allows |
| POST | `/api/me/agent/wake` | Wake a sleeping instance; returns when it is ready, or 202 with `Retry-After` |
| POST | `/api/me/model-access` | **Bearer OAuth access token** (public client `vixi-desktop`, PKCE, loopback redirect `http://127.0.0.1:<port>/callback`). Returns `{ baseUrl, apiKey, models: [{id, label, tier}], defaultModel, plan, allowance }` (`defaultModel`: the plan's default, which a local agent signed in to the account picks first): the user's LiteLLM virtual key and the public, OpenAI-compatible proxy URL, so a *local* desktop agent can use Vixi models through the `vixi` model-provider plugin. Idempotent: returns the same key until it is rotated |
| POST | `/api/me/model-access/rotate` | Bearer. Revokes the key and returns a new one |
| POST | `/api/me/web-session` | **Bearer only.** `{ next }` (an `https://` URL on `app.tavix.dev` or the caller's agent host) → `{ url }`: a one-time, short-lived (≤ 60 s) URL on `app.tavix.dev` (`/api/auth/vixi/web-session?code=…`) that sets the browser session cookie and redirects to `next`; a used or expired link lands on `/sign-in?error=link_expired`. Any other `next` is a 400 `invalid_next`. The mobile app opens it in its WebView so the agent's OIDC sign-in completes silently. 404 means unsupported; the app then falls back to the agent's normal sign-in |
| POST | `/api/push/register` | `{ platform: "ios"\|"android"\|"web", token, deviceName }` → `{ id }` |
| DELETE | `/api/push/register/:id` | Unregister a device |
| POST | `/api/internal/push` | **Instance token auth.** `{ title, body, url?, category? }`; sends to the owner's devices. `url` (an agent URL, an agent path such as `/sessions/42`, or a `vixi://` link) is delivered as a top-level custom key `url` in the APNs payload and in the FCM `data` map; the apps open it on tap. Inside the owner's quiet hours it arrives silently (`interruption-level: passive`, no sound); it carries the "needs you" `badge` |
| GET | `/api/internal/usage` | **Instance token auth.** Plan allowance and spend for the owner |
| GET, PUT | `/api/me/notification-prefs` | `{ quietHours: { enabled, start: "22:00", end: "07:00", includeApprovals, timeZone } }` (24-hour local times, IANA zone; start inclusive, end exclusive, may wrap midnight) |
| POST | `/api/internal/approvals` | **Agent auth** (below). Ask the owner: see "Phone approvals" |
| GET | `/api/internal/approvals/decisions?wait=<s ≤ 25>` | **Agent auth.** Long poll for this agent's answers |
| POST | `/api/internal/approvals/:id/settle` | **Agent auth.** `{ outcome }`: how the request ended on the agent |
| GET | `/api/approvals` | The requests waiting for the user, oldest first: `{ approvals: [view], needsYou }` |
| GET | `/api/approvals/:id` | One request (`view`), in any state |
| POST | `/api/approvals/:id/resolve` | Bearer, **or** a notification's `actionToken` in the body: `{ decision: "approve"\|"deny"\|"reply", text?, actionToken?, confirmed? }` → `view` |
| POST | `/api/stripe/webhook` | Stripe signature auth |
| GET | `/api/me/store` | Bearer. In-app purchase state for the mobile app: `{ apple, google, accountToken, products: [{ id, plan, interval }], plan, billedBy: "none"\|"stripe"\|"apple"\|"google"\|"team", status, renews }` (`team`: an organization's Team plan, nothing to buy). `apple`/`google` are `false` until the owner turns that store on (see "In-app purchases"); the app offers no purchase then |
| POST | `/api/billing/apple/transactions` | Bearer. `{ signedTransaction }` (a StoreKit 2 JWS) → verified against Apple's root, stored, `{ plan }`. The app sends every new or restored transaction here before it finishes it |
| POST | `/api/billing/apple/notifications` | App Store Server Notifications V2 (`{ signedPayload }`, JWS verified against Apple's root; no other auth) |
| POST | `/api/billing/google/purchases` | Bearer. `{ productId, purchaseToken }` → verified with the Play Developer API (`purchases.subscriptionsv2`), acknowledged, stored, `{ plan }` |
| POST | `/api/billing/google/rtdn` | Play Real-time developer notifications (Pub/Sub push; Google-signed OIDC token whose audience is `GOOGLE_PLAY_RTDN_AUDIENCE`). The purchase is re-read from the Play API, never taken from the message |
| POST | `/api/admin/instances/:slug/wake\|sleep\|restart` | **Admin session only** (`VIXI_ADMIN_EMAILS`, same origin; others 404). `wake` → `{ ok, ready }`, others `{ ok }`. Audited (`admin.instance.<action>`) |
| GET | `/api/admin/diagnostics/:id/download` | **Admin session only.** The bundle as uploaded (`application/gzip`). Audited (`admin.diagnostics.downloaded`) |
| POST | `/api/diagnostics/upload-url` | **Instance token** (a cloud agent) or session / Bearer OAuth (a local install signed in to Vixi). Upstream's diagnostics client: `{ contentType: "application/gzip", sizeBytes }` (≤ 32 MiB, 20 a day per account) → `{ id, uploadUrl, viewUrl, expiresAt, retentionDays: 30 }`. `viewUrl` is the staff-only `/admin/diagnostics/<id>`. 503 `diagnostics_unavailable` while no bucket is configured |
| PUT | `/api/diagnostics/uploads/:id?token=…` | The `uploadUrl` above: one gzip body of exactly `sizeBytes`, within an hour, once. Stored in the private diagnostics bucket; the report and its object are deleted after 30 days |
| POST | `/v1/telegram/pairings` | **Anonymous** (rate-limited per IP), upstream's Telegram onboarding protocol. `{ bot_name? }` → 201 `{ pairing_id, poll_token, suggested_username, deep_link, qr_payload, expires_at }` (10 minutes). 503 `telegram_manager_bot_token_not_configured` without a manager bot |
| GET | `/v1/telegram/pairings/:id` | `Bearer <poll_token>`. `{ status: "waiting" }` until the person creates the bot in Telegram, then once `{ status: "ready", token, bot_username, owner_user_id }` (the token is fetched from Telegram at that moment and never stored); afterwards 410 `claimed`. 401 `unauthorized`, 404 `not_found`, 410 `expired`, 502 `telegram_token_fetch_failed` (retryable) |
| POST | `/api/telegram/webhook` | Telegram, `X-Telegram-Bot-Api-Secret-Token` (derived from the manager bot token). Registered at start-up; only `managed_bot` updates |
| POST | `/v1/telemetry` | **Anonymous**, upstream's shared-metrics contract (opt-in in the apps): one `hermes.shared_metrics.v1`–`v4` package, JSON or gzip, ≤ 1 MiB → 202 `{ status: "accepted", duplicate }`; 400 invalid, 413 too large, 429 rate-limited. Only daily totals per metric and dimensions are kept, plus package ids (30 days, to drop resends); no install id |
| GET | `/api/shares` | Session, `Bearer` access token, **or instance token**. The owner's share links, newest first (`?sessionId=` narrows to one chat): `{ shares: Share[] }` |
| POST | `/api/shares` | Same auth. `{ kind: "chat", chat: ChatSnapshot, title?, sessionId?, expiresInDays? }` or `{ kind: "file", file: { name, mime, data (base64, ≤ 25 MB) }, title?, sessionId?, expiresInDays? }` → 201 `Share`. `expiresInDays` is 1, 7, 30 or null (no expiry). 409 `too_many_shares` (500 active), 413 `too_large` (chat 5 MB), 503 `shares_unavailable` (no storage configured) |
| DELETE | `/api/shares/:id` | Same auth. Revoke: the link stops working and the stored copy is deleted; idempotent, 204. Another user's id is a 404 |

## Share links

Public, read-only copies of a chat or a file at `https://app.tavix.dev/s/<token>`, rendered by the accounts service in the Vixi look (`/s/<token>/raw` serves a file's bytes: images, PDF and plain text inline, everything else as a download, never HTML or SVG). No account is needed to read one. The token is 43 base64url characters, `HMAC(secret, "share:" + id)` with the secret derived from `VIXI_ENCRYPTION_KEY`; only its SHA-256 is stored. The owner lists and revokes links at `/links` on the accounts host and in the apps' Share dialogs.

- **Who uploads.** The agent that owns the chat or file: a cloud agent with its instance token, a local agent with its signed-in Vixi account's access token. The desktop, web app and mobile app ask their agent through `/api/vixi/shares` (`GET`, `POST /chat {session_id, title?, expires_in_days?}`, `POST /file {name, data_url, session_id?, expires_in_days?}`, `DELETE /:id`); no Vixi credential reaches them.
- **ChatSnapshot v1.** `{ v: 1, title, model?, startedAt?, messages: [{ role: "user"|"assistant", text, at?, tools?: string[] }] }`: the visible conversation as it is at share time. Tool arguments and output, reasoning, system rows and attachments are never included; `tools` names the tools a reply used. Every text is redacted on the agent (`redact_for_egress`: credential shapes, registered vault values, secret-source values, URL credentials) before upload.
- **Share** (API response): `{ id, kind, url, title, mime, size, sessionId, source: "desktop"|"cloud"|"web", state: "active"|"expired"|"revoked", createdAt, expiresAt, revokedAt, opens, lastOpenedAt }`.
- **Storage.** An R2 bucket (`R2_ENDPOINT`, `R2_SHARES_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`), else a directory (`VIXI_SHARES_DIR`, the `vixi-shares` volume). Deleting the account deletes the stored copies.

### App connections (the agent's connector broker)

Upstream's connector client calls these with the same wire shapes it uses for Nous's connector gateway and portal (`tools/connectors/gateway/wire.py`, `tools/connectors/portal/wire.py`); `vixi/backend/connectors.py` points it here. Auth: **instance token** (cloud agent, `VIXI_API_URL`), the desktop's **Bearer** OAuth access token (`vixi-desktop`), or the session cookie. Every route reads only the caller's accounts.

| Method | Path | Purpose |
|---|---|---|
| GET | `/v1/connectors?limit&cursor` | `{ items: [{connector, enabled, connected, connectionStatus?, statusReason?, disabledTools}], nextCursor }`: the apps this deployment has an OAuth client for |
| POST | `/v1/connectors/connections` | `{ connectors, reinitiate, alias?, connectionId?, returnTo?, op?, initiator? }` → `{ results: [{connector, status: active\|initiated\|failed, connectUrl?, connectionId?, alias?, instruction?}], summary }`. `connectUrl` is a one-time 15-minute link `/api/connectors/oauth/start?state=…` |
| GET | `/v1/connectors/accounts/:id` | One account `{connectionId, connector, status: pending\|active\|failed\|expired\|revoked\|inactive, statusReason, label, alias, active, disabled, createdAt, updatedAt}`; 404 `connection_not_found` |
| POST | `/v1/connectors/search` | `{ queries: [{useCase, knownFields?}] }` → `{ results, schemas, connections, nextSteps }` |
| POST | `/v1/connectors/schemas` | `{ tools }` → `{ schemas, notFound, suggestions }` |
| POST | `/v1/connectors/execute` | `{ call: {connector, tool, arguments}, returnTo?, op? }` → `{ result: {connector, tool, data, account} }`; a failure is the code's status with `{code, message, family, connector?, connectUrl?, connectionId?, details?}` (`CONNECTION_REQUIRED`, `CONNECTION_EXPIRED`, `TOOL_NOT_ALLOWED`, `ALIAS_UNKNOWN`, `INVALID_ARGUMENTS`, `PROVIDER_*`, …). `arguments.connector_alias` picks the account. `x-idempotency-key` makes a retry return the first answer |
| GET | `/api/v1/connectors/catalog`, `/api/v1/connectors/catalog/public` | `{ connectors: [{slug, name, description, category, logoUrl}] }` (`/public`: no auth) |
| GET | `/api/v1/connectors/:slug/tools` | `{ connector, toolkitVersion, etag, tools: [{slug, name, description, facet, hints, categories, noAuth, deprecated}] }`, `ETag` / `If-None-Match` → 304 |
| GET | `/api/v1/connectors/accounts` | `{ accounts: [account] }` |
| PATCH / DELETE | `/api/v1/connectors/accounts/:id` | `{ alias }` → account (409 `alias_taken`) / disconnect: revoke at the provider where it allows, delete the tokens → `{connectionId, connector, status: "removed"}` |
| GET / PUT | `/api/v1/connectors/policy` | The user's rules: `{ layers: [{kind: "member", body, revision}], effective }` / `{ scope: "member", connectors? \| disabledConnectors?, tools?: {app: [tool slugs]}, expectedRevision? }` → `{ revision, effective }` (409 `policy_changed`) |
| GET | `/api/internal/connectors/{service}/token[?account=<alias or label>]` | **Instance token or the desktop's Bearer only** (no browser session). A fresh access token for the agent's own tools: `200 { access_token, expires_at?, account }` (`expires_at` in Unix seconds; refreshed by the broker, the refresh token never leaves it). `service`: `google-calendar` (connector `googlecalendar`, needs `calendar`), `google-tasks` (`googletasks`, `tasks`), `gmail` (`gmail.readonly`, met by `gmail.modify`), `google-classroom` (`googleclassroom`, `classroom.courses.readonly` + `classroom.coursework.me.readonly`), `microsoft-calendar` (`outlook`, `Calendars.ReadWrite`), `outlook-mail` (`outlook`, `Mail.Read`, met by `Mail.ReadWrite`), `todoist`. 404 `not_connected` (also every other service: `caldav`, `microsoft-todo`, Canvas), 409 `reconnect_required` (expired grant or a missing scope), 403 `connector_disabled` (the user's rules). Each issue writes an audit event `connector.token` `{service, connectionId, via}` (never the token) |
| GET | `/api/connectors/oauth/start?state=` | Browser: to the provider's consent screen (PKCE where supported) |
| GET | `/api/connectors/oauth/callback` | **Every provider's redirect URI** (`https://app.tavix.dev/api/connectors/oauth/callback`). Ends on `/connections/done`, which opens `vixi://connections/done?op=&status=` when the desktop started the connection |

Provider tokens are sealed with `VIXI_ENCRYPTION_KEY` (AES-256-GCM, bound to the account id) and refreshed under a row lock. OAuth clients come from `CONNECTOR_<GOOGLE|MICROSOFT|GITHUB|NOTION|SLACK|LINEAR|DROPBOX|TODOIST|SPOTIFY>_CLIENT_ID` / `_CLIENT_SECRET` (Google falls back to `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`); an app without both is not offered. `CONNECTORS_MOCK_URL` (development) offers a Mock App backed by `vixi/cloud/deploy/mock-oauth`. `/connections` lists the connected apps on the account site.

### Connector tokens: the agent side

The planner's calendar, task and mail tools (`vixi/plugins/bundled/vixi_planner/connectors.py`) call `/api/internal/connectors/{service}/token` above with `Authorization: Bearer {VIXI_INSTANCE_TOKEN}` (`VIXI_API_URL`), for `google-calendar`, `google-tasks`, `gmail`, `microsoft-calendar`, `outlook-mail` and `todoist`, and cache the token until a minute before `expires_at`.

- 404 or 409: the planner falls back to the user's own sign-in (`vixi auth add vixi-planner:google` / `vixi-planner:microsoft`) or its plugin settings (CalDAV, Todoist, Microsoft To Do through Graph). Any other status (403 `connector_disabled` included) counts as unavailable for a minute, and the next source is tried.
- Tokens are sent only to `www.googleapis.com`, `gmail.googleapis.com`, `graph.microsoft.com`, `api.todoist.com` and the user's own CalDAV URL.
- In-process alternative: agent code can put a credential source first with `connectors.register_source(...)` (same answer shape as `Credential`).

## Paired computers (desktop → cloud agent)

The owner's cloud agent runs terminal, file and computer-use calls on the owner's computer through upstream's device bridge (`device="user"`; `vixi/docs/computer-relay.md` § Paired computers). Nothing here is Vixi wire protocol except the list.

- **Transport and auth.** The desktop's saved Vixi Cloud connection (kind `remote`, `authMode: oauth`): browser sign-in at `https://<slug>.agents.tavix.dev/auth/login?provider=vixi` (owner only), `POST /api/auth/ws-ticket` with the session cookies, then `wss://<slug>.agents.tavix.dev/api/ws` with the ticket. The edge must pass WebSocket upgrades on `/api/ws`.
- **Declaration.** Upstream JSON-RPC on that socket: `client.capabilities {server_requests: true}`, then, when the answer has `device_bridge: true`, `client.capabilities {device: UserDeviceDescriptor}` ("Execution on this computer" Ask or Always), `{device: {device_id, mode: "off"}}` while Off. Server→client requests `device.authorize`, `device.exec`, `device.cancel`, `device.release` go to the declaring connection only (`tui_gateway/contracts/liveness.py`, `apps/shared/src/user-device.ts`).
- **List.** `GET /api/plugins/vixi-cloud/machines` (dashboard session, or the remote connection's credential through the desktop's `hermes:api`) → `{ machines: [{ device_id, name, os?, os_version?, arch?, app_version?, computer_use?, shell_available?, execution: "ask"|"always"|"off", online, last_seen }] }`: online first, then by `last_seen` (ISO 8601 UTC); at most 20. Never carries the home directory, user name or working directory. `DELETE /api/plugins/vixi-cloud/machines/:device_id` forgets an offline one (409 while online, 404 unknown).
- **Offline.** A `device="user"` call while the computer is not connected returns the tool error "The user's computer is not connected right now: the Vixi app with "Execution on this computer" turned on must be open and connected to this chat…", with no request sent.

## Computer relay (desktop → cloud agent)

Lets the owner's cloud agent use their signed-in Chrome (and, from `python -m vixi.relay --computer` or older desktops, their screen), from the Vixi desktop app, per sharing session (`vixi/docs/computer-relay.md`). The desktop card offers Chrome only; commands, files and the screen go through Paired computers above.

- The desktop connects **out** to `wss://<slug>.agents.tavix.dev/api/plugins/vixi-cloud/relay` (WebSocket; nothing listens on the user's machine) with `Authorization: Bearer <vixi-desktop access token>`. The agent calls `GET {VIXI_API_URL}/api/me` with that token and admits it only when `id == VIXI_OWNER_SUB`; it re-checks every 5 minutes, and the desktop sends a fresh token (`{"t":"auth","token":…}`) every 4 minutes. The edge must pass WebSocket upgrades on this path.
- Frames are JSON text, `{"t": kind, …}`, protocol `v: 1`. Desktop first: `hello {v, device, client, capabilities: {browser, computer}, computer_mode}`; agent: `welcome {v, session}`. Then `http`/`http_res` (CDP discovery, `/json…` only), `ws_open`/`ws_opened`/`ws_msg`/`ws_close`/`ws_closed` (DevTools sockets, `/devtools/…` only), `computer`/`computer_res` (one computer-use backend call), `bye {reason}` (sharing stopped).
- Close codes: `4401` token rejected or not the owner, `4403` relay off on this agent, `4409` replaced by a newer connection, `4400` protocol error, `1013` accounts service unreachable (retry).
- Desktop backend (local, never a cloud agent): `GET /api/vixi/relay` (status; also the indicator's heartbeat: unread for 2 minutes, sharing stops), `POST /api/vixi/relay/start` `{browser, computer, dry_run}`, `POST /api/vixi/relay/stop`. Errors come as `{ok: false, error: {code, message}}`: `not_here`, `nothing_shared`, `no_agent`, `agent_starting`, `no_chrome`, `no_driver`.

## Organizations

An account belongs to at most one organization (team), managed at `/org` on the accounts host. Roles: `owner`, `admin`, `member`; owners and admins manage people, guardrails, team skills, single sign-on and billing, and read the activity log. A member's own agent stays private: admins see the organization's policy and the audit log, never conversations, files or memory.

- **Better Auth** (`/api/auth/*`, session cookie): the `organization` plugin (`/organization/create`, `invite-member`, `accept-invitation`, `reject-invitation`, `cancel-invitation`, `remove-member`, `update-member-role`, `leave`, `delete`) and the `sso` plugin (`/sso/register` requires `organizationId` and an admin of it; `/sso/request-domain-verification`, `/sso/verify-domain`, `/sso/delete-provider`, `/sign-in/sso`, OIDC callback `/sso/callback/<providerId>`, SAML ACS `/sso/saml2/sp/acs/<providerId>`, SP metadata `/sso/saml2/sp/metadata?providerId=`). Invitation links are `https://app.tavix.dev/invite/<id>` (7 days).
- **Domain verification.** A provider works only after its domain is proven: TXT record `_vixi-sso-<providerId>.<domain>` whose value is the token from `request-domain-verification`. Signing in through a verified provider with an address on that domain joins its organization as a member and marks the email verified.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/org/policy` | Member. `{ policy: { allowedModels: string[], approvalFloor: ""\|"smart"\|"manual", disabledToolsets: string[] } }`; 404 `no_organization` outside one |
| PUT | `/api/org/policy` | Admin. Same body → the stored policy; every member's agent converges |
| GET | `/api/org/skills` | Member. `{ skills: [{ id, name, description, body, updatedAt }] }` |
| POST | `/api/org/skills` | Admin. `{ name (a-z0-9 and -), description (one line), body }` → 201 |
| PUT, DELETE | `/api/org/skills/:id` | Admin. Replace or remove (204) |
| GET | `/api/org/audit` | Admin. `?before=<ISO time>&limit=≤200` → `{ events: [{ id, action, actor: {id,email,name}\|null, data, createdAt }] }`, newest first |
| POST | `/api/org/billing/checkout` | Admin. `{ interval: "month"\|"year" }` → `{ url }` (Stripe Checkout, one seat per member); 503 `billing_disabled` without Stripe keys |
| POST | `/api/org/billing/portal` | Admin. → `{ url }` |

**Agent contract.** A member's cloud agent container gets `VIXI_ORG_POLICY` (JSON `{ org, approvalFloor, disabledToolsets, skillsDir }`) and the organization's team skills volume read-only at `/opt/vixi/team` (skills in `/opt/vixi/team/skills/<name>/SKILL.md`). At start, `configure.py` lists `skillsDir` in `skills.external_dirs` and `policy.py` (root) writes upstream's managed scope `/etc/hermes/config.yaml`: `approvals.mode` raised to the floor and `agent.disabled_toolsets` = the member's own list plus the organization's; the agent cannot change either. `allowedModels` narrows the plan's models in `VIXI_MODELS` and in the member's LiteLLM key. A changed policy recreates the container (a sleeping one stays asleep) and is logged as `agent.policy_applied`.

**Team plan.** One Stripe subscription per organization at the `vixi_team_monthly`/`vixi_team_yearly` price, quantity = member count (prorated on every join and leave). While it is `active`, `trialing` or `past_due`, every member's plan is `team`.

## Phone approvals

When an agent the user owns blocks on a human (upstream's `on_human_input_request`: a dangerous-command approval or a `clarify` question) and nobody is watching that session, the `vixi-cloud` plugin asks the owner's phones. The agent's approval mode (upstream's `approvals.mode`: `manual`, `smart`, `off`) decides whether it asks at all; the phone only answers what upstream would have shown, and an approval from the phone is upstream's `once`, never `session` or `always`.

- **Agent auth.** A cloud agent sends its instance token (`Bearer vxi_…`). A desktop-local agent signed in to the same account (the `vixi` provider's grant) sends the user's desktop access token plus `X-Vixi-Agent-Id` (a stable random id it keeps in its home, 8-64 of `A-Za-z0-9_-`) and `X-Vixi-Agent-Name` (shown on the phone, e.g. "Mia's MacBook"). Answers go only to the agent that asked.
- **Ask.** `POST /api/internal/approvals { requestId, kind: "approval"|"question", title, body, detail?, choices?, risk: "normal"|"high", complete, ttlSeconds? (30-3600, default 600), url? }`. `risk` is `high` when smart mode's reviewer flagged the command and the owner is overriding it, or a plugin asked with `ctx.request_consent(high_risk=True)` (a payment, a store change). `body` is the redacted command or question; the server keeps 4000 characters, and a cut body counts as `complete: false`. Idempotent per (agent, `requestId`): a retry returns the stored request (200) without notifying again; a new one answers 201. `view` = `{ id, kind, title, body, detail, choices, risk, complete, agent: { kind, label }, url, status, createdAt, expiresAt }`; `status` is `pending`, `approved`, `denied`, `answered`, `expired` or `settled`.
- **Push.** Every registered device gets its own single-use `actionToken` (`vat_…`; only its SHA-256 is stored). APNs: `aps.category` is the action category, `apns-collapse-id: approval-<id>`, `thread-id: vixi-approvals`, `interruption-level: time-sensitive`, `badge` = requests waiting; beside `aps`: `vixi: "approval"`, `approvalId`, `actionToken`, `kind`, `risk`, `expiresAt`, `category`, `url?`. FCM: a **data-only** message (so the app draws the buttons) whose `data` also holds `title`, `body`, `actionCategory`, `interruption`, `collapseId` and `badge`. With `FCM_ACTIONABLE=0` on the server, Android gets an ordinary notification message instead (tap opens the review screen; no buttons, no background withdraw). Action categories: `VIXI_APPROVAL` (Approve, unlock required · Deny), `VIXI_APPROVAL_REVIEW` (Review, opens the app · Deny), `VIXI_QUESTION` (Reply with text, unlock required · Open). When a request closes, every device gets a background push (APNs `content-available`, FCM data) `vixi: "approval_closed", approvalId` with the new `badge`; the app withdraws that notification.
- **Answer.** Approve from a notification only when `risk` is `normal` and the notification shows the whole command (`complete` and at most 240 characters): upstream's own rule is that a card which cannot show the whole command may only deny. Otherwise Approve opens the app, which shows the whole request and approves after a one-second hold and Face ID / fingerprint, sending `confirmed: true` (required for `high`). Deny is allowed anywhere; a question takes Reply (`text`) or Deny (skip). The first answer wins (409 `already_resolved` after it, 410 `expired` after `expiresAt`); a spent or foreign token is 401 `invalid_action_token`; a refused route is 403 `open_app` or `confirmation_required`. Answers, requests and settlements are audit events (`approval.requested`, `approval.resolved`, `approval.settled`).
- **Relay.** The agent long-polls `GET /api/internal/approvals/decisions?wait=25` while it has requests out → `{ decisions: [{ id, requestId, kind, choice: "once"|"deny"|"reply"|"skip", text }] }`, each handed over once; it applies the answer to the waiting prompt and reports `POST /api/internal/approvals/:id/settle { outcome: "applied"|"resolved_elsewhere"|"timeout"|"cancelled"|"stale"|"error" }`. A request still pending when settled (answered on the desktop or the web app, or timed out) closes on the phones.
- **Quiet hours** never hold anything back: ordinary notifications arrive silently, approvals keep `time-sensitive` unless `includeApprovals`.

## Deep links

- URL scheme `vixi://`.
- `vixi://open?url=<https agent url>` opens a page in the desktop or mobile app.
- `vixi://connections/done?op=&status=success|failed` (desktop; `vixi-dev://` in a dev build): an app connection started from the desktop finished in the browser.
- Universal / App Links on `app.tavix.dev`: `/open/*`. `/open/<path>` opens `<path>` on the user's agent; `/open?url=<agent url>` is the same as `vixi://open`. `app.tavix.dev` serves `/.well-known/apple-app-site-association` (`applinks` for `<TEAM_ID>.dev.tavix.vixi`, path `/open/*`; team id from `APPLE_TEAM_ID`) and `/.well-known/assetlinks.json` (package `dev.tavix.vixi`, release signing certificate SHA-256 from `ANDROID_CERT_SHA256`); each is 404 until its variable is set. The Android release key (`.github/workflows/vixi-android.yml`, repository secrets `VIXI_ANDROID_*`) has `ANDROID_CERT_SHA256=A7:B7:CF:4B:E4:82:95:22:C9:BE:3D:0A:CA:69:1D:2F:A5:96:F2:00:00:FE:6D:8C:D0:12:63:10:03:49:C6:AE`. In a browser without the app, `/open/<path>` signs the user in if needed and redirects to that path on their agent, and `/open?url=` redirects only to an agent URL on this deployment.
- Mobile only:
  - `vixi://share?text=&url=&title=` starts a new chat with that content. Files shared from the iOS share extension or an Android share intent travel natively, not in the link (`vixi://share?inbox=<id>` only wakes the app).
  - `vixi://new` opens a new chat; `vixi://ask?text=` opens a new chat and sends `text` (Siri "Ask Vixi").
  - `vixi://scan` opens the document scanner and attaches the scan (PDF) to a new chat.
  - `vixi://remind?title=&body=&place=&lat=&lon=&radius=&when=arrive|leave` asks the owner to confirm a location reminder, which then lives only on the device (geofence → local notification). `place` (an address or name, geocoded on the device) or `lat`+`lon` is required; `radius` is metres (100–5000, default 200); `when` defaults to `arrive`. The agent sends it as a push `url` (category `location_reminder`, `vixi_cloud` tool `vixi_location_reminder`).
  - `vixi://settings` opens the app settings; `vixi://auth/callback` is the OIDC redirect.
  - `vixi://approvals` lists what needs the user and `vixi://approvals/<id>` opens one request to review ("Phone approvals").

## In-app purchases

The iOS and Android apps sell the same paid plans as Stripe, through StoreKit 2 and Google Play Billing, and the accounts service reconciles them into the same entitlement (`planForUser`: the highest entitled plan across Stripe and the stores wins).

- Product ids are the Stripe lookup keys, in both stores: `vixi_plus_monthly`, `vixi_plus_yearly`, `vixi_pro_monthly`, `vixi_pro_yearly` (one App Store subscription group "Vixi"; on Play one subscription per id with one auto-renewing base plan).
- Each user has a stable `accountToken` (a UUID). The app passes it as StoreKit's `appAccountToken` and Play's `obfuscatedAccountId`; the server only links a purchase to the user whose token it carries (or, for a known original transaction / purchase token, to the user it is already linked to).
- Off by default. The owner turns a store on once its products exist: `VIXI_IAP_APPLE=true` (with `APPLE_BUNDLE_ID`, default `dev.tavix.vixi`) and `VIXI_IAP_GOOGLE=true` (with `GOOGLE_PLAY_PACKAGE_NAME`, default `dev.tavix.vixi`, `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, `GOOGLE_PLAY_RTDN_AUDIENCE`). All four store endpoints answer 503 (`store_disabled`) while their store is off.
- Purchase endpoints answer `{ plan }` (200) with the plan after storing; 400 `invalid_transaction` / `wrong_app` (Apple), `invalid_purchase` / `product_mismatch` (Google), `unknown_product` (both) for a purchase that is not a verifiable Vixi subscription (the app should still finish it); 403 `purchase_belongs_to_another_account` when it is linked to, or carries the token of, another account (or carries no token and is not linked yet).
- Store subscription statuses use Stripe's words for the entitled ones (`active`, `trialing`, `past_due` = billing grace period); the rest (`expired`, `revoked`, `billing_retry`, `on_hold`, `paused`, `pending`, `canceled`, `replaced`) grant nothing, and no store plan outlives its paid (or grace) period even if a notification is lost.
- Store rules: "inside the apps" means the user agent contains `VixiApp` (the WebView) or the request carries the cookie `vixi_client=app`. Any accounts page opened with `?client=vixi-app` (the in-app browser, e.g. `/account?client=vixi-app`) sets that cookie (Path=/, HttpOnly, SameSite=Lax, Secure in production, 30 days). Inside the apps the accounts pages never show Stripe checkout, the billing portal or any link to buy elsewhere (the billing page shows the plan and "Plans are available in the Vixi app's settings."), and `POST /api/billing/checkout` and `/api/billing/portal` answer 403 `in_app`. A user already billed by Stripe sees their plan in the app but no purchase; a user billed by a store manages it in that store, and the web billing page says so instead of offering Stripe checkout (`POST /api/billing/checkout` answers 409 `already_subscribed`).

## Brand

`vixi/brand/tokens.json` and `vixi/brand/logo/*.svg` are the only sources for names, colours, fonts and logos. Do not restate hex values without reading them from there, or record where they came from.
