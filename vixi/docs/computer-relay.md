# Computer relay: the cloud agent uses the owner's computer

The owner's Vixi Cloud agent (one container per user, `<slug>.agents.tavix.dev`) can drive the owner's
real, signed-in Chrome and, through computer use, their desktop. It only does so while the owner shares,
from the Vixi desktop app, for that session. Wire contract: `vixi/CONTRACT.md` § Computer relay. User
page: `vixi/site/messages/en/docs.json` → Vixi Cloud → "Let it use your computer".

## Pieces

| Where | File | Job |
|---|---|---|
| Desktop backend | `vixi/relay/desktop.py` | `RELAY`: start (checks first: not a cloud agent, something chosen, an agent, a Chrome, a driver), stop, status, the dead-man switch |
| Desktop backend | `vixi/relay/client.py` | `RelayClient`: one outbound WebSocket on its own thread; reconnects (2 s → 60 s); serves CDP discovery, DevTools sockets and computer calls against this machine; keeps the activity list the indicator shows |
| Desktop backend | `vixi/plugins/model_providers/vixi/routes.py` | `GET /api/vixi/relay`, `POST /api/vixi/relay/start`, `POST /api/vixi/relay/stop` |
| Desktop app | `apps/desktop/src/vixi/computer-relay.tsx` | The consent card (Settings → Gateways → Vixi Cloud → Your computer) and the bar with Stop, mounted in the app shell |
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
