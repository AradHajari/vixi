# Vixi rebuild plan (started 2026-12-05)

Owner's brief: start over from the latest upstream Hermes Agent. Keep its UI/UX. Vixi adds its brand (name, logo, colours, fonts) and the features upstream does not have, or where ours is proven better. Every kept feature is rewritten from scratch with no code copied from the old `hermes-cloud` monorepo, which is a feature checklist only. Ship for every OS.

## Baseline

- This repo is upstream `NousResearch/hermes-agent` at canary `canary.20261209T001517Z-v1.0.0` (`98dab3df45`, merged 2026-12-09), the newest build that passed upstream's full release gate; it is newer than upstream's `v1.0.0` stable tag. Earlier base: `canary.20261205T064525Z-v0.23.6`. The `upstream` remote tracks it.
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
| Rewind / branch, session search | Upstream sessions | Use upstream. Open: rewinding does not roll back `vixi_scoped` memory facts, wakes or background processes from cut turns |
| Automations, cron, Today | Routines, cron, inbox | Use upstream |
| Personal agents, swarm | Agents, delegation, profiles | Use upstream |
| Files, artifacts, workspace, live preview | Library, right sidebar, previews | Use upstream |
| Code workbench (git, diff, terminal) | Right sidebar Git review and terminal | Use upstream |
| Voice, dictation, wake word | `speech/` | Use upstream |
| Computer use | `plugins/computer_use/cua` | Use upstream, on the owner's computer too (`device="user"`) |
| Cloud browser, live view | `browser/` and cloud backends, Bot Screen (live view, takeover) | Use upstream Bot Screen; enabling it in the agent image needs a capacity check (about 4 GB per awake agent; `vixi/cloud/deploy/RELEASE-0.25.0.md`) |
| Messaging (WhatsApp, Telegram, Slack, Teams, email) | Platforms | Use upstream |
| Connections (OAuth apps), vault | Capabilities → Connectors, MCP, vault | Use upstream; Vixi-hosted OAuth apps are P4 |
| Memory v2 | Memory providers | Use upstream unless ours is shown to be better (eval in P4) |
| Accounts, billing, plans, usage | None | P1 rewrite |
| One cloud agent per user, wake/sleep, backups | None (Nous-only Hermes Cloud) | P1 rewrite |
| Model proxy and budgets | None | P1 (LiteLLM) |
| Self-host installer | Docker compose for the single agent | P1 rewrite (whole stack) |
| Mobile app, push, biometric approve | None | P2 rewrite |
| Paired computers ("hands" mesh) | "Execution on this computer" (`device="user"`: terminal, files, computer use), machines and presence | Use upstream, over the Vixi Cloud connection. Vixi adds copy and the paired-computers list (`GET /api/plugins/vixi-cloud/machines`, Vixi Cloud card). `vixi/docs/computer-relay.md` § Paired computers |
| Your own Chrome (extension) | Real-browser profile (`browser.use_real_profile`) on the computer | Covered without an extension: upstream real-profile browsing; the cloud agent reaches the owner's Chrome through the Vixi relay (Chrome only) |
| Agent payments (mandates, passkey approval, ledger) | None | Built: `vixi/plugins/bundled/vixi_payments`, off by default (limits, per-purchase approval, ledger page, Duffel flights; see `vixi/docs/specialised-features.md`) |
| Shopify store ops | None | Built: `vixi/plugins/bundled/vixi_shopify`, off by default (token / client-credentials connection; hosted OAuth install waits for connectors) |
| Work / Teams (orgs, spaces, SSO, DLP, audit) | Bot Mode, hosted rooms; no orgs | Vixi Cloud has it: organizations, roles, invitations, OIDC and SAML SSO on DNS-verified domains, audit log, policy pinned through upstream's managed config scope, read-only team skills, per-seat Team plan (`vixi/cloud/deploy/README.md` § Teams and organizations). SCIM: built (official Better Auth SCIM plugin; directory sync on the Team page, rotating tokens, owners protected, one-org rule kept). DLP: built, `vixi/plugins/bundled/vixi_dlp`, off by default (redacts or blocks secrets, terms, cards, IBAN, SSN, SIN in provider and auxiliary requests and in tool calls; local hit log, `/dlp`); org-pinned DLP settings are a follow-up. Not built: chats shared across members (needs a design) |
| Education | None | Built: `vixi/plugins/bundled/vixi_study`, off by default (student side; teacher grading not carried) |
| Media finder (legal films, music, books) | Web/browser/file tools, Library previews | Not carried; reasons in `vixi/docs/specialised-features.md` |
| Files service (office, OCR, STT/TTS) | Office read/edit/create, PDF, TTS, ffmpeg | Use upstream. Open: LibreOffice/OCR in the cloud image, desktop office previews, file transcription tool, safe archive extraction |
| Admin console, uptime | None | P1/P5 rewrite (minimal) |
| Browser extension store listing, phone capture links, share links | Partial | Share links built; extension not needed (see Your own Chrome). Open: phone capture links |
