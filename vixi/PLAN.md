# Vixi rebuild plan (started 2026-12-05)

Owner's brief: start over from the latest upstream Hermes Agent. Keep its UI/UX. Vixi adds its brand (name, logo, colours, fonts) and the features upstream does not have, or where ours is proven better. Every kept feature is rewritten from scratch with no code copied from the old `hermes-cloud` monorepo, which is a feature checklist only. Ship for every OS.

## Baseline

- This repo is upstream `NousResearch/hermes-agent` at canary `canary.20261205T064525Z-v0.23.6`, the newest build that passed upstream's full release gate. It includes the "Portal" desktop redesign. The `upstream` remote tracks it.
- **Rule:** upstream files are edited only where no extension point exists. Every such edit is listed in `vixi/UPSTREAM-EDITS.md` with the reason, so a merge from upstream stays a short, reviewable diff.
- Everything Vixi lives under `vixi/`:

| Path | What |
|---|---|
| `vixi/brand/` | Logo sources, colour and font tokens, icon generation |
| `vixi/desktop/` | The `vixi` desktop identity, theme, brand-string build transform, assets |
| `vixi/web/` | Brand layer for upstream's legacy web dashboard (`hermes dashboard`): Vite plugin, theme, faces, visible-copy guard |
| `vixi/plugins/` | Hermes plugins, Python and desktop SDK: owner-only cloud sign-in, Vixi persona and defaults, Vixi-only tools and pages |
| `vixi/cloud/` | The hosted service: accounts, billing, provisioning, edge, model proxy, deploy |
| `vixi/mobile/` | iOS/Android app |
| `vixi/site/` | Marketing site, keeping the original Vixi landing look |

## Architecture

- **Agent:** stock upstream gateway and agent. The Vixi plugins handle identity, defaults and extra tools. There is no patch layer: the old 58 patches are not carried. Upstream has since fixed or redesigned most of what they addressed, and anything still missing is re-proposed as a plugin.
- **Desktop app (macOS, Windows, Linux):** upstream Electron app with a `vixi` product identity: name "Vixi", Vixi app id, icons, theme, in-app logo and user-visible copy. Copy is rebranded by a build-time transform that edits only string literals and JSX text, so upstream sources stay untouched. Nous-account surfaces (Portal sign-in, Nous billing, Nous cloud discovery, plugin catalog origin, terms bar) become Vixi equivalents or are hidden.
- **Web app:** the same renderer as upstream's "webapp", served by each user's own gateway.
- **Vixi Cloud:** one agent container per user. Each one is reachable at its own HTTPS host and gated by OIDC sign-in, the same pattern Nous uses for Hermes Cloud.

  | Piece | Choice |
  |---|---|
  | Identity provider | Accounts service on Better Auth: email/password, magic code, passkeys, Google and Apple, OIDC provider |
  | Gateway sign-in | Owner-only provider registered through `register_dashboard_auth_provider`. It reuses upstream's OIDC flow and also requires that the subject is the instance owner |
  | Billing | Stripe subscriptions, through Better Auth's Stripe plugin plus webhooks |
  | Provisioning | Docker API driven from a Postgres job queue (pg-boss). Instances sleep when idle and wake on request through Traefik and Sablier, both proven open source, so no custom edge |
  | Model access | LiteLLM with one virtual key and budget per user |
  | Backups | restic to R2 |
  | Self-host | One compose file that runs the same stack on a single box |

- **Mobile (iOS, Android):** a native shell around the user's web app. It adds push notifications, biometric approval, the share sheet and deep links. Phone-control features come later as native plugins.

## Phases

Each phase ends shipped and verified.

| Phase | Scope |
|---|---|
| P0 Brand | Repo, brand layer, desktop builds for all three OSes, branded web app. Unit, lint and e2e suites green |
| P1 Cloud | Accounts, billing, provisioning, edge, model proxy, agent image, owner-only sign-in, self-host compose. End-to-end test: sign up → instance → chat in the web app and the desktop app |
| P2 Mobile | iOS and Android shell, push, biometrics. Store-ready builds |
| P3 Site | Marketing site rebuilt with the original look, pricing, downloads, docs |
| P4 Vixi-only features | Rewritten as plugins in priority order. For each one, first check whether upstream already covers it; if so, use upstream's. See the checklist below |
| P5 Release | Signed and notarized installers and update feeds, staging then production cutover on Hetzner, public repo |

## Feature checklist (old Vixi → new)

| Old Vixi feature | Upstream coverage | Plan |
|---|---|---|
| Chat, streaming, tools, steer, stop, attachments, model menu, approvals | Full (desktop/webapp) | Use upstream |
| Rewind / branch, session search | Upstream sessions | Use upstream; check gaps |
| Automations, cron, Today | Routines, cron, inbox | Use upstream |
| Personal agents, swarm | Agents, delegation, profiles | Use upstream |
| Files, artifacts, workspace, live preview | Library, right sidebar, previews | Use upstream |
| Code workbench (git, diff, terminal) | Right sidebar Git review and terminal | Use upstream |
| Voice, dictation, wake word | `speech/` | Use upstream |
| Computer use | `plugins/computer_use/cua` | Use upstream |
| Cloud browser, live view | `browser/` and cloud backends, bot screen | Use upstream; add a Vixi cloud backend if needed |
| Messaging (WhatsApp, Telegram, Slack, Teams, email) | Platforms | Use upstream |
| Connections (OAuth apps), vault | Capabilities → Connectors, MCP, vault | Use upstream; Vixi-hosted OAuth apps are P4 |
| Memory v2 | Memory providers | Use upstream unless ours is shown to be better (eval in P4) |
| Accounts, billing, plans, usage | None | P1 rewrite |
| One cloud agent per user, wake/sleep, backups | None (Nous-only Hermes Cloud) | P1 rewrite |
| Model proxy and budgets | None | P1 (LiteLLM) |
| Self-host installer | Docker compose for the single agent | P1 rewrite (whole stack) |
| Mobile app, push, biometric approve | None | P2 rewrite |
| Paired computers ("hands" mesh) | Multi-gateway desktop; local plus cloud side by side | P4: let the cloud agent call the paired desktop as a tool host |
| Your own Chrome (extension) | Real-browser profile on the desktop | P4: check whether the real-browser profile covers it; otherwise rewrite the extension |
| Agent payments (mandates, passkey approval, ledger) | None | Built: `vixi/plugins/bundled/vixi_payments`, off by default (limits, per-purchase approval, ledger page, Duffel flights; see `vixi/docs/specialised-features.md`) |
| Shopify store ops | None | Built: `vixi/plugins/bundled/vixi_shopify`, off by default (token / client-credentials connection; hosted OAuth install waits for connectors) |
| Work / Teams (orgs, spaces, SSO, DLP, audit) | Bot Mode, hosted rooms; no orgs | Vixi Cloud has it: organizations, roles, invitations, OIDC and SAML SSO on DNS-verified domains, audit log, policy pinned through upstream's managed config scope, read-only team skills, per-seat Team plan (`vixi/cloud/deploy/README.md` § Teams and organizations). Not built: SCIM, chats shared across members (upstream Bot Mode and rooms belong to one owner), DLP |
| Education | None | Built: `vixi/plugins/bundled/vixi_study`, off by default (student side; teacher grading not carried) |
| Media finder (legal films, music, books) | Web/browser/file tools, Library previews | Not carried; reasons in `vixi/docs/specialised-features.md` |
| Files service (office, OCR, STT/TTS) | Skills and tools partly | P4: fill gaps only |
| Admin console, uptime | None | P1/P5 rewrite (minimal) |
| Browser extension store listing, phone capture links, share links | Partial | P4 |
