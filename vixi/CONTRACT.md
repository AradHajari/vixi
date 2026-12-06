# Vixi interfaces between workstreams

Every Vixi piece builds against this file. If you change an interface, change it here in the same commit.

## Hosts (production; staging prefixes the first label with `staging-`)

| Host | Served by | What |
|---|---|---|
| `tavix.dev`, `www.tavix.dev` | `vixi/site` | Marketing site, pricing, downloads, docs, legal |
| `app.tavix.dev` | `vixi/cloud/accounts` | Sign in/up, account, billing, devices, OIDC issuer, Vixi API. "Open Vixi" sends the user to their agent |
| `<slug>.agents.tavix.dev` | One agent container per user, via the edge | Upstream gateway with the webapp enabled. Its UI is the Vixi web app |
| `models.tavix.dev` | `vixi/cloud` LiteLLM | Public OpenAI-compatible endpoint (`/v1`), virtual keys only; the master key is never exposed. Cloud agents use the internal address |
| internal only | `vixi/cloud` LiteLLM | | Same proxy on the internal network | Model proxy. Agents reach it on the internal network with a per-user virtual key |

Local dev uses `*.localhost`: `app.localhost`, `<slug>.agents.localhost`, with the edge on port 8080.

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
  | `OPENAI_BASE_URL`-style model config | Points at LiteLLM with the user's virtual key; exact keys are set by the image's config |

- The desktop app adds a user's cloud agent as an upstream "remote gateway" connection, `https://<slug>.agents.tavix.dev`, using sign-in mode. It finds the URL with `GET https://app.tavix.dev/api/me/agent` (session or bearer). Response: `{ url, status: "running"|"sleeping"|"provisioning"|"none", plan }`.

## Vixi API (on `app.tavix.dev`)

Session cookie, or a `Bearer` OAuth access token from the issuer, unless marked otherwise.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/me` | `{ id, email, name, plan, createdAt }` |
| GET | `/api/me/agent` | See above. Creates the instance on first call when the plan allows |
| POST | `/api/me/agent/wake` | Wake a sleeping instance; returns when it is ready, or 202 with `Retry-After` |
| POST | `/api/me/model-access` | **Bearer OAuth access token** (public client `vixi-desktop`, PKCE, loopback redirect `http://127.0.0.1:<port>/callback`). Returns `{ baseUrl, apiKey, models: [{id, label, tier}], plan, allowance }`: the user's LiteLLM virtual key and the public, OpenAI-compatible proxy URL, so a *local* desktop agent can use Vixi models through the `vixi` model-provider plugin. Idempotent: returns the same key until it is rotated |
| POST | `/api/me/model-access/rotate` | Bearer. Revokes the key and returns a new one |
| POST | `/api/push/register` | `{ platform: "ios"\|"android"\|"web", token, deviceName }` → `{ id }` |
| DELETE | `/api/push/register/:id` | Unregister a device |
| POST | `/api/internal/push` | **Instance token auth.** `{ title, body, url?, category? }`; sends to the owner's devices |
| GET | `/api/internal/usage` | **Instance token auth.** Plan allowance and spend for the owner |
| POST | `/api/stripe/webhook` | Stripe signature auth |

## Deep links

- URL scheme `vixi://`.
- `vixi://open?url=<https agent url>` opens a page in the desktop or mobile app.
- Universal / App Links on `app.tavix.dev`: `/open/*`.

## Brand

`vixi/brand/tokens.json` and `vixi/brand/logo/*.svg` are the only sources for names, colours, fonts and logos. Do not restate hex values without reading them from there, or record where they came from.
