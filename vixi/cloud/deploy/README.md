# Vixi Cloud deployment

One Docker host runs everything: the accounts service (`app.<domain>`), the provisioner, LiteLLM
(`models.<domain>`), Traefik with Sablier, Postgres, and one agent container per user
(`<slug>.agents.<domain>`). Infrastructure notes for Hetzner are in [INFRA.md](INFRA.md).

```
                 :443 ─► Traefik ─┬─ app.<domain>            ─► accounts-web ──► Postgres (vixi)
                                  ├─ models.<domain>/v1/...  ─► LiteLLM ───────► Postgres (litellm)
                                  └─ <slug>.agents.<domain>  ─► Sablier plugin ─► agent container
 provisioner ── Docker socket ──► agent containers, volumes, LiteLLM virtual keys, restic backups
```

| Service | Image | Notes |
|---|---|---|
| `postgres` | `postgres:16.16-alpine` | Databases `vixi` and `litellm`, separate roles |
| `migrate` | `vixi/accounts` | Runs once per `up`: migrations and the OIDC clients |
| `accounts-web` | `vixi/accounts` | Next.js; read-only root filesystem, no capabilities |
| `provisioner` | `vixi/accounts` | pg-boss worker; the only service with write access to the Docker socket besides Sablier |
| `litellm` | `ghcr.io/berriai/litellm-database:v1.110.4` | Only `/v1/(chat/completions|completions|models|embeddings|responses|messages)` is public |
| `traefik` | `traefik:v3.8.0` | Sablier plugin `v1.6.0`; wildcard TLS via Cloudflare DNS |
| `sablier` | `sablierapp/sablier:1.22.1` | Stops idle agents, wakes them on the next request, `vixi` theme |
| `agent-firewall` | `vixi/agent-firewall` (alpine 3.22 + iptables) | Agents cannot reach each other (below) |
| `monitor` | `vixi/monitor` (`vixi/cloud/monitor`, Node, no dependencies) | Uptime checks, history, alerts, `https://<domain>/status.json` ([Monitoring](#monitoring)) |
| agents | `vixi/agent` | Built from upstream's Dockerfile plus `vixi/cloud/images/agent` |

Networks: `vixi-edge` (Traefik, Sablier, web, provisioner), `vixi-db` (internal: Postgres and the
services that own data), `vixi-agents` (bridge interface `vixi-agents0`: Traefik at `172.30.0.2`,
LiteLLM at `172.30.0.3`, agents). Agents cannot reach Postgres, the accounts service, Sablier or
the Docker socket; they cannot reach each other or the host itself. They reach the internet,
LiteLLM and the edge.

### Agents cannot reach each other

`agent-firewall` (a small host-network container with `NET_ADMIN`) keeps one jump first in
Docker's `DOCKER-USER` chain for traffic that stays on `vixi-agents0`, into a `VIXI-AGENTS` chain:

| On the agents bridge | |
|---|---|
| replies (established, related) | allowed |
| from or to Traefik `172.30.0.2` | allowed (routing in, OIDC calls out) |
| to LiteLLM `172.30.0.3:4000` | allowed |
| anything else, i.e. agent to agent | dropped |

A second chain, `VIXI-AGENTS-INPUT`, is jumped to first from `INPUT` for traffic arriving from
`vixi-agents0` and addressed to the host itself (the gateway `172.30.0.1`, or any other host
address): replies to host-initiated connections are allowed, everything else is dropped. Agents
need nothing from the host. Docker's DNS server is `127.0.0.11` inside each container's own network
namespace, and agents reach the issuer and the model URL at Traefik's bridge address
(`app.<domain>` and `models.<domain>` are mapped to `172.30.0.2` in every agent), never through a
published port on the host.

Traffic that leaves the bridge (DNS upstreams, the internet) is not touched. The provisioner waits for the
firewall to be healthy before it starts. Why this design:

- Docker's `enable_icc=false` is all-or-nothing on a bridge: it would also cut Traefik and LiteLLM
  off from the agents, which would then need host-network Traefik and a published model port.
- One network per user would need Traefik and LiteLLM to join thousands of networks, and it still
  relies on Docker's iptables isolation rules between bridges.
- `DOCKER-USER` is the chain Docker reserves for operators: it is evaluated before Docker's own
  rules and never flushed by Docker. The rules sit in their own chain, are replaced atomically, and
  are re-applied every 15 s, so a firewall reload, a Docker restart or a reboot heals itself. If the
  container stops, the rules stay in the kernel.

Requirements: Docker's iptables firewall backend (the default; `iptables-nft` or legacy are both
detected) and `net.bridge.bridge-nf-call-iptables=1` (see INFRA.md). The firewall refuses to start,
and so does the provisioner, if either is missing. Checked in the e2e test: agent A cannot open
B:9120 and B cannot open A:9120, while Traefik reaches both, and agents still reach the edge,
LiteLLM (with their key) and the internet. Also checked: an agent cannot connect to a listener
on the host (bound to `0.0.0.0`) through the agents gateway or any other host address, while the
same listener answers a container on another network, and the agent's DNS and egress still work.

## Install (production)

On a fresh Ubuntu 24.04 host with Docker Engine and the compose plugin (see INFRA.md):

```sh
git clone <this repository> /opt/vixi && cd /opt/vixi/vixi/cloud/deploy
cp .env.example .env && chmod 600 .env && $EDITOR .env     # production values; see below
docker compose --profile build build                       # upstream base image, then vixi/agent
docker compose build migrate                               # vixi/accounts
docker compose up -d
docker compose logs -f migrate accounts-web provisioner
```

DNS (Cloudflare): `A` records for `app`, `models` and `*.agents` pointing at the host (proxy off,
so TLS terminates at Traefik). Traefik gets one certificate for `<domain>`, `*.<domain>` and
`*.agents.<domain>` through the DNS challenge, using `CF_DNS_API_TOKEN` (Zone:DNS:Edit on that zone).

Stripe, once per Stripe account: `cd ../accounts && STRIPE_SECRET_KEY=... pnpm stripe:setup`
creates the Plus and Pro products with CAD monthly and yearly prices (lookup keys
`vixi_<plan>_<interval>`). Add a webhook endpoint for `https://app.<domain>/api/stripe/webhook`
with the events printed by the script, and put its signing secret in `STRIPE_WEBHOOK_SECRET`.

### In-app purchases

The iOS and Android apps sell the same plans through the App Store and Google Play
(CONTRACT.md "In-app purchases"). Each store stays off (`/api/me/store` reports it `false`, its
endpoints answer 503) until its products exist and its switch is `true`. Product ids, in both
stores: `vixi_plus_monthly`, `vixi_plus_yearly`, `vixi_pro_monthly`, `vixi_pro_yearly`.

App Store (App Store Connect, app `dev.tavix.vixi`):

1. Subscriptions → create the subscription group **Vixi** and the four auto-renewable
   subscriptions with the ids above (Plus below Pro in the group's level order; a 1-month free
   trial as the introductory offer if wanted), with prices and review screenshots.
2. App Information → App Store Server Notifications: **Version 2**, Production URL and Sandbox URL
   both `https://app.<domain>/api/billing/apple/notifications`. "Request a Test Notification"
   should then log `apple: test notification received`.
3. Set `VIXI_IAP_APPLE=true` (and `APPLE_BUNDLE_ID` if it is not `dev.tavix.vixi`), then
   `docker compose up -d accounts-web`.

Payloads are verified against Apple Root CA - G3 (pinned); no App Store Connect API key is needed.
Sandbox and TestFlight purchases are accepted and stored with `environment = 'Sandbox'` (App
Review buys in the sandbox against production); sandbox subscriptions renew in minutes and stop
after a few renewals, so they expire on their own.

Google Play (Play Console, app `dev.tavix.vixi`):

1. Monetize → Subscriptions → create the four subscriptions with the ids above, each with one
   auto-renewing base plan (and a free-trial offer if wanted), and activate them.
2. Google Cloud (the project linked to Play Console): create a service account and a JSON key;
   enable the Google Play Android Developer API. Play Console → Users and permissions → invite the
   service account's email with **View financial data, orders and cancellation survey responses**
   and **Manage orders and subscriptions**. Put the key (one line) in
   `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`.
3. Pub/Sub: create a topic (e.g. `vixi-play-rtdn`), grant
   `google-play-developer-notifications@system.gserviceaccount.com` the Pub/Sub Publisher role on
   it, and create a **push** subscription to `https://app.<domain>/api/billing/google/rtdn` with
   **authentication enabled** (a service account of your choice) and an **audience** you choose,
   e.g. `https://app.<domain>/api/billing/google/rtdn`; put the same value in
   `GOOGLE_PLAY_RTDN_AUDIENCE`. Play Console → Monetization setup → Real-time developer
   notifications: the topic `projects/<project>/topics/vixi-play-rtdn`; "Send test notification"
   should then log `google: test notification received`.
4. Set `VIXI_IAP_GOOGLE=true` (and `GOOGLE_PLAY_PACKAGE_NAME` if it is not `dev.tavix.vixi`), then
   `docker compose up -d accounts-web`. The service refuses to start if the key or audience is
   missing while the switch is on.

Purchases by license testers are stored with `environment = 'Sandbox'`. A purchase that names no
Vixi account is not acknowledged, so Google refunds it after three days. Deleting a Vixi account
does not cancel a store subscription (only the store can); the account page says so.

## Environment

Everything is in `.env` (git-ignored); `.env.example` documents each variable. Required:
`VIXI_DOMAIN`, `VIXI_BASE_URL`, `VIXI_AGENTS_ORIGIN`, `POSTGRES_PASSWORD`, `LITELLM_DB_PASSWORD`,
`BETTER_AUTH_SECRET`, `VIXI_ENCRYPTION_KEY`, `LITELLM_MASTER_KEY`, `LITELLM_SALT_KEY`. Production
also needs `ANTHROPIC_API_KEY` (and `GEMINI_API_KEY` for Gemini), `RESEND_API_KEY`, `ACME_EMAIL`,
`CF_DNS_API_TOKEN`, Stripe keys and the restic settings. Everything optional is off when empty:
Google and Apple sign-in, push (APNs, FCM), Universal and App Links, backups.

Secrets never leave the host: the LiteLLM master key is only in LiteLLM, the accounts service and
the provisioner. Agents get their owner's virtual key (budget and models from the plan) and an
instance token; desktops get the same virtual key through `POST /api/me/model-access`.

Never change `VIXI_ENCRYPTION_KEY` or `LITELLM_SALT_KEY` after launch: stored keys become unreadable.

### Agent isolation

Each agent has its own volume, a memory, CPU and PID limit, all capabilities dropped except the
few the upstream image needs to drop privileges, `no-new-privileges`, no published ports, and only
the `vixi-agents` network. For a stronger boundary, install gVisor and set
`VIXI_AGENT_RUNTIME=runsc`:

```sh
# https://gvisor.dev/docs/user_guide/install/
sudo apt-get install -y runsc && sudo runsc install && sudo systemctl restart docker
```

## Backups

With `RESTIC_REPOSITORY` (Cloudflare R2: `s3:https://<account>.r2.cloudflarestorage.com/<bucket>/agents`),
`RESTIC_PASSWORD`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` set, the provisioner backs up every
agent volume nightly (`VIXI_BACKUP_CRON`, default `17 3 * * *`) with `restic/restic:0.18.1`, tagged by
slug, and keeps 7 daily and 4 weekly snapshots. Deleting an account forgets that agent's snapshots.

Restore an agent: stop it (`docker stop vixi-agent-<slug>`), then
`docker run --rm -v vixi-agent-<slug>:/data -e RESTIC_REPOSITORY -e RESTIC_PASSWORD -e AWS_ACCESS_KEY_ID -e AWS_SECRET_ACCESS_KEY restic/restic:0.18.1 restore latest --tag <slug> --target /`.

### Postgres

`backup/` holds a host script and systemd timers for Postgres (it is not in the agents repository):

- `vixi-pg-backup.timer` (daily 03:15 UTC, up to 10 min random delay) runs
  `/usr/local/sbin/vixi-pg-backup`: `pg_dumpall --globals-only` (roles), `pg_dump -Fc` of every
  database, and a `manifest.json` with the table count per database and the row counts of the core
  tables (`vixi.user`, `vixi.account`, `vixi.instance`) taken before and after the dumps. restic
  (same image, `RESTIC_PASSWORD` and R2 keys as the agents) encrypts them into a sibling repository:
  the agents repository's last path part replaced by `vixi-postgres`, created on first run. Keeps
  7 daily, 4 weekly and 6 monthly snapshots (`forget --prune`).
- `vixi-pg-restore-test.timer` (Sundays 04:30 UTC) restores the latest snapshot into a throwaway
  `postgres` container (same image, no network, 1 GB/1 CPU), restores every dump with
  `--exit-on-error`, checks the table counts and core row counts against the manifest, and removes
  the container.

Install or update on the host (as root), then run both once:

```sh
cd /opt/vixi/vixi/cloud/deploy && backup/install.sh
systemctl start vixi-pg-backup.service && systemctl start vixi-pg-restore-test.service
journalctl -t vixi-pg-backup -n 5        # one line per run; status also in /var/lib/vixi-pg-backup/
```

Settings are read from `.env`; `/etc/vixi/pg-backup.env` (see `backup/pg-backup.env.example`)
overrides them. A failure exits non-zero (the unit shows in `systemctl --failed`), logs to the
journal at `err`, and, when `ALERTS_ENV` names a file with `TELEGRAM_BOT_TOKEN`/`TELEGRAM_CHAT_ID`
or `ALERT_WEBHOOK_URL`, sends an alert (and an "ok again" after the next success).
`vixi-pg-backup --test-alert` checks the channels.

Restore by hand (pick a snapshot with `restic snapshots --tag vixi-postgres`):

```sh
restic restore <snapshot> --target /var/tmp/pg-restore          # same env as above, repo …/vixi-postgres
d=/var/tmp/pg-restore/backup/dump
docker compose exec -T postgres psql -U vixi -d postgres < $d/globals.sql   # roles; "already exists" is fine
docker compose cp $d/vixi.dump postgres:/var/tmp/vixi.dump
docker compose exec -T postgres pg_restore -U vixi -d vixi --clean --if-exists /var/tmp/vixi.dump
```

(stop `accounts-web`, `provisioner` and `litellm` first; repeat for `litellm`). Keep the `.env`
file in a password manager: without `RESTIC_PASSWORD` the backups cannot be decrypted, and without
`VIXI_ENCRYPTION_KEY` the model keys in a restored database cannot be read (they can be re-minted:
the provisioner does that by itself when a key is unreadable).

## Monitoring

`monitor` (`vixi/cloud/monitor`) checks the service the way users reach it, keeps the history and
alerts. Every `MONITOR_INTERVAL_S` (60 s):

| Check | What | Up / degraded / down |
|---|---|---|
| `site` | `GET https://<domain>/` | 2xx; slower than 3 s is degraded |
| `app` | `GET https://app.<domain>/api/health` (accounts web and its database) | same |
| `models` | `GET https://models.<domain>/v1/models` without a key | LiteLLM's `401`: the public model route reaches the proxy. LiteLLM's own health routes are not public, and the monitor holds no model key |
| `website-app`, `website-models` | `https://<domain>/healthz` and `/models/healthz`, the probes the original website's status page reads | only with `MONITOR_WEBSITE_HEALTH=true`, once that website and its routes are deployed |
| `canary` | `GET <MONITOR_CANARY_URL>` every 45 min (`MONITOR_CANARY_INTERVAL_S`, longer than the 30 min idle timeout so the agent is asleep each time), through the real edge: a sleeping agent gets Sablier's waiting page until it is up | its JSON health answer within 60 s; slower is degraded; none within 120 s is down. Not checked while unset |
| `cert-<host>` | TLS certificate of every https host above, hourly | more than 14 days left; less is degraded; expired is down |
| `disk` | used space of `/data`, the monitor's named volume, which lives on Docker's data filesystem with the agent volumes and images (`MONITOR_DISK_PATHS` for more) | below 85 %, 85–95 % degraded, above down |
| `memory` | host memory in use, `/proc/meminfo` (a container sees the host's) | below 90 %, 90–97 % degraded, above down |

A check changes state after `MONITOR_FAIL_THRESHOLD` (2) failed rounds in a row, so one dropped
request neither alerts nor shows on the status page. Then it alerts once, again if the severity
changes or every `MONITOR_REALERT_HOURS` (6) while it stays bad, and sends an "ok again" on recovery.
Results, incidents and alert state are in SQLite on the `vixi-monitor` volume, so a restart keeps
them; results and closed incidents older than `MONITOR_RETENTION_DAYS` (30) are pruned.

Alerts use the host's alert hook, the same file and messages as the Postgres backup alerts: in
production `compose.hetzner.yaml` mounts `/etc/hermes/alerts.env` read-only (compose fails if it is
missing) and the monitor reads it on each alert, so editing it needs no restart. Keys:
`TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` (Telegram message `FAILED: <host> vixi <check> DOWN: <detail>`
/ `OK: … ok again: …`) and/or `ALERT_WEBHOOK_URL` (+ `ALERT_WEBHOOK_TOKEN` as Bearer) receiving
`{"probe":"uptime-<check>","kind":"down"|"recovered","detail":"…"}`. Without the file nothing is sent
and the log says so.

The public feed is `https://<domain>/status.json` (Traefik routes only that path on the apex, so it
sits beside whatever serves the site; `Access-Control-Allow-Origin: *`, cached 30 s):

```json
{ "version": 1, "generatedAt": "…", "status": "up|degraded|down",
  "checks": [{ "id": "app", "name": "Sign-in & account", "group": "service|infra", "status": "up",
               "latencyMs": 42, "checkedAt": "…", "since": "…",
               "uptime24h": 100, "uptime7d": 99.95, "uptime30d": 99.98, "detail": "HTTP 200" }],
  "incidents": [{ "check": "app", "name": "…", "status": "down", "startedAt": "…", "endedAt": null }] }
```

`detail` and incidents are public for service checks only; certificates, disk and memory show their
status alone, and the overall status counts a failing infrastructure check as degraded at most.
`/status/full.json` (every detail) has no route: `docker compose exec monitor node -e
"fetch('http://127.0.0.1:8080/status/full.json').then(r=>r.text()).then(console.log)"`. The website's
existing `/healthz` and `/models/healthz` probes are untouched.

Canary: create an ordinary account for it (for example `canary@tavix.dev`), open its agent once,
then set `MONITOR_CANARY_URL=https://<its slug>.agents.<domain>/api/health` in `.env` and
`docker compose up -d monitor`. Its agent sleeps between checks like any other, so each check is a
real wake.

Tests: `cd ../monitor && npm test` (rules, alerts, store, feed; no stack needed) and, on the local
stack, `cd ../accounts && pnpm exec playwright test e2e/monitor.spec.ts`: the feed through the edge,
a stopped target going down and back with webhook and Telegram alerts (to a test double, through
`dev-monitor/alerts.env`), history across a monitor restart, the dev certificate's expiry, and the
canary waking a stopped agent.

## Admin console

`https://app.<domain>/admin` is the operator console, in the accounts service:

- **Health**: database, LiteLLM, Sablier and the provisioner (and Docker through it), job queue
  depths, users per plan, agents per status.
- **Users**: search by email, name, user id or agent slug; plan, verified, joined, agent and its
  status, model spend today.
- **Instances**: every agent; one agent's container state, CPU, memory, network, process count, the
  last 100–1000 log lines, and **Wake**, **Sleep** and **Restart**.
- **Plans**: the catalog as in effect (`VIXI_PLAN_DAILY_USD` and `VIXI_PLAN_MODELS` applied) with
  users per plan.
- **Model spend**: LiteLLM spend per user key, today (since the 00:00 UTC budget reset) and in
  total.
- **Diagnostics**: reports users sent, each at `/admin/diagnostics/<id>` (the `viewUrl` the
  upload API returns) with the bundle's files rendered and a download link.
- **Audit**: audit events, filtered by user (email or id) and action prefix.

Access: set `VIXI_ADMIN_EMAILS` in `.env` to the exact account emails allowed in, comma-separated,
then `docker compose up -d accounts-web`. The account must have a verified email. Anyone else,
signed in, gets a 404 (pages and `/api/admin/*`); signed out, the sign-in page. Empty (the default)
lets nobody in.

Every wake, sleep and restart, and every diagnostics view or download, writes an `audit_event`
(`admin.instance.*`, `admin.diagnostics.*`) against the user it touched, with the admin's id and
email in `data`. Admin actions are `POST`s that must come from the console's own origin.

Docker operations go through the provisioner's ops API (`src/provisioner/ops-api.ts`) on
`provisioner:8090`: internal networks only (no published port, no Traefik labels), authorized by a
bearer derived from `VIXI_ENCRYPTION_KEY` (nothing new to configure), and it acts only on containers
labelled `vixi.managed=true` and named `vixi-agent-*`. The web service still has no Docker socket.
**Wake** goes through Sablier exactly like a visit; **Sleep** stops the container, and Sablier leaves
it stopped until the next visit or wake.

Tests: `pnpm vitest run --project unit tests/unit/admin.test.ts tests/unit/ops-api.test.ts
tests/unit/usage-meter.test.ts`, `TEST_DATABASE_URL=… pnpm vitest run --project integration
tests/integration/admin.test.ts`, and on the local stack (with `VIXI_ADMIN_EMAILS=admin-e2e@example.com`
in `.env`, and diagnostics storage configured for the last test) `pnpm exec playwright test
e2e/admin.spec.ts`.

The signed-in home page also shows each user their **allowance meter**: today's model spend against
the plan's daily allowance, read from LiteLLM with the user's own key, and when it resets (00:00
UTC). If LiteLLM is unreachable it says usage isn't available; the allowance still applies.

## Services in place of Nous's

Upstream's clients call three Nous services; in Vixi the same clients (unchanged UI and flows) call the accounts
service instead (`VIXI_SWITCHES` `'vixi'` in `vixi/backend/switches.py` and `vixi/desktop/services.ts`; endpoints in
vixi/CONTRACT.md "Vixi API").

- **Telegram "Create with QR"** (`/v1/telegram/pairings`, `src/lib/telegram-pairing.ts`). The apps and `vixi
  gateway setup` show a QR code for `t.me/newbot/<manager>/<suggested name>`; the person creates the bot in
  Telegram, Telegram sends a `managed_bot` update to `/api/telegram/webhook`, and the install that started the
  pairing polls and receives the new bot's token, fetched from Telegram (`getManagedBotToken`) at that moment.
  Vixi stores no token; pairings are swept a day after they end. Set `TELEGRAM_MANAGER_BOT_TOKEN` to a bot with
  **Bot Management Mode** on (@BotFather → the bot → Bot Settings); the webhook is registered on every start of
  accounts-web. Unset, the apps fall back to the BotFather token form.
- **Diagnostics** (`/api/diagnostics/*`, `src/lib/diagnostics.ts`). "Send diagnostics" in the desktop, `vixi
  debug share --vixi` and `/debug vixi upload` send the client-redacted bundle, authenticated as the cloud agent
  (instance token) or the signed-in account (OAuth bearer), to the private `R2_DIAGNOSTICS_BUCKET`. Staff read
  it at `/admin/diagnostics/<id>`; the hourly `maintenance.sweep` job deletes reports and objects after 30 days,
  and with the account. At most 20 a day per account, 32 MiB each.
- **Usage stats** (`/v1/telemetry`, `src/lib/telemetry.ts`). Opt-in only ("Share with Vixi"); the apps send one
  package a day. The service keeps daily totals per metric and dimension set (no install id) and package ids for
  30 days to drop resends. Nothing to configure.

Tests: `TEST_DATABASE_URL=… pnpm vitest run --project integration tests/integration/ops-services.test.ts`, and on
the local stack (agent image built from this checkout) `pnpm exec playwright test e2e/ops-services.spec.ts`: an
agent's own Python client pairs a bot through `telegram-mock`, uploads a diagnostics bundle to `dev-s3`, and sends
a stats package (compose.dev.yaml runs both stand-ins).

## Upgrade

```sh
cd /opt/vixi && git pull
cd vixi/cloud/deploy
docker compose --profile build build        # new upstream base and agent image
docker compose build migrate                # new accounts image
docker compose up -d                        # migrate runs first; web and worker restart
```

The provisioner gives each agent a config hash label. When the image or settings change, the next
sync or the five-minute reconcile recreates the container on the same volume; a sleeping agent is
recreated stopped and picks up the new image when it wakes. Pinned third-party images (Postgres,
LiteLLM, Traefik, the Sablier plugin, Sablier, restic) change only when this file changes them.
Postgres major upgrades need a dump and restore.

The production host (`hermes-worker-1`, `compose.hetzner.yaml`) is a plain folder updated from the release
tarball, not a git checkout: [RELEASE-0.25.0.md](RELEASE-0.25.0.md) is the full, ordered procedure.

## Local development (this Mac)

Upstream's OIDC provider refuses `http` issuers outside loopback, so local dev uses https on
`*.localhost:8443` with a private CA that agents trust (browsers in tests ignore it):

```sh
cd vixi/cloud/deploy
cp .env.example .env            # fill the secrets (openssl rand ...); the domain values are already for dev
./scripts/dev-ca.sh             # dev-ca/ (git-ignored); writes VIXI_AGENT_CA_BUNDLE_HOST_PATH into .env
docker compose --profile build build && docker compose build migrate
docker compose -f compose.yaml -f compose.dev.yaml up -d
open https://app.localhost:8443
```

Mail goes to the log: `docker compose logs -f accounts-web | grep "console mailer"`. LiteLLM runs
`litellm/config.mock.yaml`: every model answers with a canned reply, so no provider key is needed.

End-to-end test (real containers, real OIDC; set `VIXI_AGENT_SESSION_DURATION=1m` in `.env` first so
the sleep step is quick):

```sh
cd ../accounts && pnpm e2e
```

Tear down: `docker compose -f compose.yaml -f compose.dev.yaml down` (add `-v` to drop the
databases). Agent containers and volumes belong to the provisioner: delete the accounts in the app,
or remove `vixi-agent-<slug>` containers and volumes by name.

## Teams and organizations

`/org` on the accounts host: create a team, invite by email, set roles, guardrails (models,
approval floor, toolsets turned off), team skills, single sign-on (OIDC or SAML) and the Team plan,
and read the activity log. The API and agent contract are in `vixi/CONTRACT.md` § Organizations.

What it needs:

- **Nothing** for teams, invitations, guardrails, team skills and the activity log.
- **Team plan:** the Stripe keys, then `pnpm stripe:setup` in `accounts` (creates the
  `vixi_team_monthly` and `vixi_team_yearly` per-seat prices). Without keys the Team plan section
  says it is unavailable and members keep their own plans.
- **Single sign-on:** the organization's admin connects their IdP on `/org` and adds the TXT record
  shown there; the IdP's redirect URI (OIDC) or ACS URL (SAML) is shown beside the provider. Set
  `VIXI_SSO_TRUSTED_ORIGINS` only for an IdP on a private address, and `VIXI_DNS_RESOLVER` only if
  the host's resolver can't see the organization's public DNS.
- **Directory sync (SCIM 2.0):** nothing to configure on the server (migration `0008_scim.sql`). The
  organization's admin creates a token in the SCIM section on `/org` (shown once, valid a year) and enters, in
  the IdP's SCIM app: base URL `https://app.<domain>/api/auth/scim/v2` (production
  `https://app.tavix.dev/api/auth/scim/v2`), authentication *Bearer token* with that token. Users and groups
  the IdP pushes join or leave the organization.
- `VIXI_ALLOWED_EMAILS`, when set, also limits who can join through an invitation or SSO.

The provisioner writes each organization's skills to a `vixi-org-<id>-skills` volume (a one-shot
container of the agent image, no network) before an agent mounts it, and again on every change
(queue `org.team-skills`); a deleted organization's volume is removed once no agent mounts it.

### How to verify

```sh
cd vixi/cloud/accounts
# Postgres 16 for the tests (any disposable database):
docker run -d --name vixi-orgs-test-pg -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=test -p 127.0.0.1:55871:5432 postgres:16
export TEST_DATABASE_URL=postgres://test:test@127.0.0.1:55871/test
# Organizations, invitations, roles, guardrails into the agent spec and model key, team skills,
# seats, the Team webhook, account deletion, OIDC SSO via the mock IdP over real HTTP and DNS:
pnpm vitest run tests/integration/orgs.test.ts tests/integration/orgs-saml.test.ts
# The policy and team skills inside a real agent container (build the agent image first):
docker build -f vixi/cloud/images/agent/Dockerfile -t vixi/agent:dev ../../..
pnpm vitest run --project docker tests/docker/org-agent-docker.test.ts
# policy.py against upstream's config loader, inside the agent image:
docker run --rm --entrypoint /opt/hermes/.venv/bin/python3 -v "$PWD/../images/agent:/opt/vixi-src:ro" \
  vixi/agent:dev /opt/vixi-src/tests/test_policy.py
```

End to end on the local stack, with the mock IdP (`compose.sso-dev.yaml`: OIDC issuer
`http://localhost:9400`, client `vixi-test-client` / `vixi-test-secret`, TXT records answered by
its DNS server):

```sh
docker compose -f compose.yaml -f compose.dev.yaml -f compose.sso-dev.yaml up -d
cd ../accounts && pnpm e2e e2e/orgs.spec.ts
```

It creates a team, invites and accepts, sets guardrails and a team skill and checks them inside the
member's agent container with upstream's own loaders, connects the mock IdP, verifies the domain,
signs in with SSO, and reads the activity log.

## Known gaps

- Teams: no chats shared between members (upstream's Bot Mode and hosted
  rooms belong to one owner's agent). A sleeping member's agent picks up a new policy when it next
  wakes.

- An agent may still be able to open another agent's *public* URL (`*.agents.<domain>` resolves to
  the host's public IP, which Docker forwards to Traefik for published ports), like anyone on the
  internet. That agent then requires its own owner's sign-in, so nothing is exposed. Whether the
  path works depends on Docker's userland proxy setting; nothing in Vixi relies on it.
- `VIXI_INSTANCE_TOKEN` and the model key are in the agent's environment, so the owner can read them
  from the agent's terminal. Both are scoped to that owner (their own push and usage; their own
  model budget), so this is by design, not a leak across users.
- APNs and FCM need real credentials to be exercised end to end; tests cover them with fakes.
