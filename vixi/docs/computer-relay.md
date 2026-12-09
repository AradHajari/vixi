# The cloud agent uses the owner's computer

The owner's Vixi Cloud agent (one container per user, `<slug>.agents.tavix.dev`) can act on the owner's
own Mac, Windows or Linux computer through the Vixi desktop app. Two paths do this, split by what upstream
Hermes covers:

| What | Path | Why |
|---|---|---|
| Commands, files (`terminal`, `read_file`, `write_file`, `patch`, `search_files`) and the screen (`computer_use`) | **Upstream's paired computer** ("Execution on this computer", `device="user"`): below | Upstream has it (`gateway/user_device_bridge.py`, `tools/user_device/`, `terminal_backends/device.py`, `tools/computer_use/cua_backend_device.py`, the desktop's consent card and Settings row). Vixi adds only copy, the paired-computers list and tests |
| The owner's real, signed-in Chrome (browser tools over CDP) | **The Vixi relay**: the rest of this page | Upstream's device bridge has no browser tools, and its real-profile browsing (`browser.use_real_profile`) drives a profile on the machine the agent runs on, which for a cloud agent is the container |

## Paired computers (upstream's device bridge)

- **Pairing.** The desktop app's Settings ▸ Machines ▸ Your computer has upstream's "Execution on this
  computer" (Off by default, Ask every time, Always allow). The Vixi Cloud card saves the agent as an
  ordinary remote connection (`cloud-panel.tsx`), and upstream offers the declaration to every connection
  that reaches another machine, so turning the setting on pairs this computer with the cloud agent. On each
  connection the app sends `client.capabilities {device}` (`apps/shared/src/json-rpc-channel.ts`); the
  agent answers `device_bridge: true` and records it on that connection.
- **Auth.** Nothing Vixi-specific: the remote connection signs in with the agent's `vixi` OIDC provider
  (owner only, `auth.py`), mints a ws-ticket (`POST /api/auth/ws-ticket`) and opens `/api/ws` with it.
  The ticket's identity is what lets upstream accept a device declaration on that socket.
- **Authorize.** Each `device="user"` call sends `device.authorize` to the declaring connection alone.
  In Ask mode the app shows upstream's consent card ("Run on your computer?": Allow once, Allow for this
  chat, Deny); Electron main mints the grant and refuses `device.exec` without one.
- **Offline.** A disconnected (or Off) computer answers at once, before any request goes out, with the
  tool error "The user's computer is not connected right now: the Vixi app with "Execution on this
  computer" turned on must be open…", which the model relays. The brand layer renames upstream's
  "Hermes Desktop app" in these errors, the parameter description and the prompt block
  (`vixi/UPSTREAM-EDITS.md`).
- **Machines.** `vixi/plugins/vixi_cloud/machines.py` reads upstream's per-connection declarations every
  15 s and keeps each computer it saw in `$HERMES_HOME/vixi/paired-computers.json`;
  `GET /api/plugins/vixi-cloud/machines` lists them, online or last seen (`vixi/CONTRACT.md` § Paired
  computers). The Vixi Cloud card shows the list (`paired-computers.tsx`) with upstream's settings rows
  and pills. The agent's own machine row in the sidebar is upstream's (the saved connection).
- **Verify.** `HERMES_RUN_E2E=1 scripts/run_tests.sh vixi/plugins/vixi_cloud/tests/test_paired_computer_e2e.py`
  runs a gateway configured like the cloud agent with a stand-in issuer and model, and checks: a
  stranger is refused; the declaration is accepted and the computer is online; a terminal call and a
  read_file call each raise a consent request and run on the "owner's computer"; after the app
  disconnects, the same chat's next call gets the Vixi "not connected" error with no request sent, and
  the computer is listed offline with its last-seen time. Unit: `vixi/plugins/vixi_cloud/tests/test_vixi_machines.py`;
  renderer: `pnpm exec vitest run src/vixi/paired-computers.test.tsx src/vixi/cloud-panel.test.tsx`.

## The Vixi relay (the owner's Chrome)

The relay shares the owner's real, signed-in Chrome with the cloud agent while the owner shares, from the
Vixi desktop app, for that session. It can also carry computer use (the `computer` capability below);
the desktop card no longer offers it, because upstream's paired computer covers the screen with per-action
consent, but `python -m vixi.relay --computer` and older desktops still use it, and the agent's
`vixi-computer` provider still serves it.

No Chrome extension is needed for "your own Chrome": an agent on the computer itself uses upstream's
real-profile browsing (`browser.use_real_profile`: a synced snapshot of the active Chrome profile, logins
included, launched with the real Chrome binary, which also gets past Chrome 136+'s block on debugging the
default profile), and the cloud agent reaches that same Chrome through this relay, which shares whatever
upstream's browser settings point at. An extension would add only driving the very window the owner is
looking at, at the cost of a store listing and a second consent surface. Wire contract: `vixi/CONTRACT.md` § Computer relay. User
page: `vixi/site/messages/en/docs.json` → Vixi Cloud → "Let it use your computer".

## Pieces

| Where | File | Job |
|---|---|---|
| Desktop backend | `vixi/relay/desktop.py` | `RELAY`: start (checks first: not a cloud agent, something chosen, an agent, a Chrome, a driver), stop, status, the dead-man switch |
| Desktop backend | `vixi/relay/client.py` | `RelayClient`: one outbound WebSocket on its own thread; reconnects (2 s → 60 s); serves CDP discovery, DevTools sockets and computer calls against this machine; keeps the activity list the indicator shows |
| Desktop backend | `vixi/plugins/model_providers/vixi/routes.py` | `GET /api/vixi/relay`, `POST /api/vixi/relay/start`, `POST /api/vixi/relay/stop` |
| Desktop app | `apps/desktop/src/vixi/computer-relay.tsx` | The consent card for Chrome (Settings → Gateways → Vixi Cloud → Your computer; it names the "Execution on this computer" mode for the rest) and the bar with Stop, mounted in the app shell |
| Agent | `vixi/plugins/vixi_cloud/dashboard/relay_api.py` | The endpoint, `/api/plugins/vixi-cloud/relay` (a dashboard plugin API route, so the gateway's webapp serves it) |
| Agent | `vixi/relay/hub.py` | `HUB`: owner check, one live connection (a newer one replaces it), the loopback CDP endpoint, computer calls, audit |
| Agent | `vixi/plugins/vixi_computer` | Computer-use provider `vixi-computer` (`computer_use.backend`, set by the image's `configure.py`) |
| Both | `vixi/relay/protocol.py`, `owner.py`, `computer.py`, `audit.py` | Frames and limits, the `/api/me` owner check, backend-call (de)serialization and the dry run, the JSONL audit log |
| Dev | `python -m vixi.relay` | The same client from a terminal (`--account`, or `--agent URL --token-env VAR`; `--browser [--cdp-url]`, `--computer live\|dry-run`) |

## How it reuses upstream

- **Browser.** The hub listens on `127.0.0.1:<random>` in the agent and publishes it with upstream's
  `set_live_cdp_override`, the mechanism behind `/browser connect`. It also closes the profile's browser
  sessions before and after the swap, as `/browser connect` does, and drops cached tool checks. So
  `browser_exec`, `browser_cdp` and `browser_dialog` drive the owner's Chrome unchanged.
  `/json…` discovery and `/devtools/…` sockets go over the relay to the desktop's Chrome. Stopping
  withdraws the override, but only if it is still the relay's own. CDP endpoints are never "local" to
  upstream, so its private-address guard (`browser.allow_private_urls`) applies to the owner's Chrome too.
- **Computer use.** `vixi-computer` is an ordinary `ComputerUseProvider`. Upstream's `computer_use` tool
  keeps everything it does: hard blocks, approvals through `approval.gate` (approve once, for the
  session, always, or deny), the input-target guard and per-session backends. Only the backend's calls
  are forwarded, to upstream's `cua` backend on the owner's desktop. When nothing is shared, the
  provider falls back to `cua` in the container. With no driver there either, it answers
  `computer_not_shared`.
- **Approvals happen in the agent,** where the owner approves in the app they chat in. The desktop runs
  its `cua` backend in `standard` mode and refuses unknown calls or arguments (`ALLOWED_ARGS`).

## Security model

- **No inbound ports.** The desktop dials out over `wss://`, and the agent never connects to the machine.
- **Owner only.** The desktop sends its `vixi-desktop` access token. The agent asks `GET /api/me`
  (accounts applies expiry, revocation and the client allowlist) and requires `id == VIXI_OWNER_SUB`.
  Positive answers are cached for 60 s, keyed by token hash. The agent re-checks every 5 minutes, and
  after 3 failed checks in a row it disconnects. The desktop pushes a fresh token every 4 minutes. A
  bad token closes with 4401, and the desktop then stops instead of retrying.
- **Narrow surface.** Only CDP discovery (`/json…`), DevTools sockets (`/devtools/…`, no `..` or `?`)
  and the computer-use backend methods cross the relay. Frames are capped at 32 MB.
- **Consent per session.** Nothing is shared until Start. Stop is instant: the session is flagged, its
  backend is stopped on another thread, `bye` is sent and the Chrome sockets close. The bar polls status
  every 2 s while sharing. If nothing reads the status for 2 minutes (app quit or hung), sharing stops
  on its own. A finished session never restarts by itself.
- **Audit.** Each side writes `$HERMES_HOME/logs/vixi-relay.jsonl` (mode 0600, rotated at 5 MB):
  `relay.connected`, `relay.refused` (with reason), `relay.disconnected`, `relay.stopped`,
  `browser.stream`, `browser.navigate` (URL) and `computer.action` (summary). Typed text never appears,
  only its length.
- **The model is told.** A static system-prompt section (`vixi.shared-computer`) says the browser tools
  may be the owner's own signed-in Chrome and asks for care. Being static, it never changes mid-session.

### Known limits

- The owner's access token is visible to the agent process, which needs it to verify ownership. It is
  the owner's own agent, and the token is short-lived and only sent to the owner's instance. Hardening
  for later: an audience-bound token (`resource=https://<slug>.agents.tavix.dev`) the agent can verify
  without being able to call the Vixi API.
- The hub lives in the gateway process (which hosts the webapp in-process, the default). Turns run with
  `plugins.isolation: subprocess` or `turn_isolation` would not see it.
- Chrome: the desktop shares the Chrome that upstream's browser settings point at: a connected CDP URL,
  `BROWSER_CDP_URL` or `browser.cdp_url`, or "Use My Real Browser Profile". Chrome 136+ refuses
  remote debugging on the default profile, which is why upstream copies the profile.
- The agent's private-address guard stays on. Pages on the owner's LAN or loopback need
  `browser.allow_private_urls: true` on the agent.
- On the API server surface, upstream leaves `computer_use` out of `hermes-api-server`. The webapp and
  app chat use the CLI toolset, which includes it.

## Toggles

| Toggle | Where | Effect |
|---|---|---|
| `VIXI_COMPUTER_RELAY=off` | Agent container env | Endpoint refuses (4403), no prompt section |
| `computer_use.backend` | Agent `config.yaml` | `configure.py` sets `vixi-computer` when unset or `cua`; another provider is left alone |
| Dry run | `POST /api/vixi/relay/start {"dry_run": true}`, `python -m vixi.relay --computer dry-run` | The desktop answers computer calls with a placeholder screen and touches nothing |

## How to verify

- Unit: `scripts/run_tests.sh vixi/relay/tests/test_relay_units.py`
- Renderer: from `apps/desktop`, `pnpm exec vitest run src/vixi/computer-relay.test.tsx src/vixi/cloud-panel.test.tsx`
- End to end (Docker, a headless Chromium; about 40 s):
  `docker build -f vixi/cloud/images/agent/Dockerfile -t vixi/agent:relay-e2e .`, then
  `HERMES_RUN_E2E=1 scripts/run_tests.sh vixi/relay/tests/test_relay_e2e.py`.
  It starts the real agent image, with stand-ins only for the model and `GET /api/me`, and checks:
  - a rejected token and another account are refused;
  - the agent opens a page that only this machine's loopback serves, in this machine's Chrome, and gets
    its title back;
  - a dry-run capture needs no approval;
  - a denied click never reaches the desktop, and an approved one does;
  - typed text stays out of the audit;
  - Stop withdraws Chrome and the computer at once.
  A sandbox that blocks Chrome's network process makes page loads hang; run it outside such sandboxes.
- By hand against a dev agent: `python -m vixi.relay --account --browser --computer dry-run`, then ask
  the agent to open a page or take a screenshot.
