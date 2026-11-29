# vixi-node

The Vixi AI computer connector (Python package `hermes_node`; the command is `vixi-node`, and `hermes-node`
stays installed as a legacy alias for installs from before 2026-10). It pairs a computer (macOS or Linux) with your Vixi and lets your
Vixi run tools there: shell commands and file access **only inside folders you allow**
(workspaces), plus your own Claude Code / Codex CLIs (HANDOFF B5, B8, B9; protocol: HNP over the
edge `hands` channel, see `docs/API.md`).

## Install

Python 3.11 or newer.

```sh
# from a checkout
uv tool install ./python/hermes_node        # or: pipx install ./python/hermes_node
# from a wheel / release URL
uv tool install "https://…/hermes_node-0.1.1-py3-none-any.whl"
```

Linux with a systemd user service: `python/hermes_node/installers/linux/install.sh` (see below).

## Use

```sh
vixi-node login [--api https://api.tavix.dev] [--name "Alex's MacBook"] [--keychain]   # --api: saved URL, $VIXI_API_URL, else prod
#   Approve in the Hermes app: Settings → Add a computer → code ABCD-1234
#   … waits until you approve, then stores the device tokens.
vixi-node workspaces add ~/dev/my-repo     # folders Vixi may touch (repeatable)
vixi-node workspaces list
vixi-node workspaces remove ~/dev/my-repo  # add/remove apply to a running node at once, no restart
vixi-node run                              # connect and serve (Ctrl-C to stop)
vixi-node login --json                     # the same as JSON lines: {"event":"code","code":…,"url":…}, {"event":"approved","deviceId":…}, {"event":"error","code":…,"message":…}
vixi-node login --force                    # pair again on a paired computer (signs the current connection out first)
vixi-node status [--json]                  # pairing, connection, workspaces, Claude Code / Codex detection (--json: `link`, see below)
vixi-node doctor [--json]                  # why is it not connecting? DNS, TLS, clock, token, WebSocket, the local helper, last 50 log lines
vixi-node --log-file ~/vixi-node.log run   # log to a file, rotated at 5 MB with 3 old files kept (or $VIXI_NODE_LOG)
vixi-node policy --require-local-approval on   # ask on this computer's terminal before every command
vixi-node logout                           # revoke this computer and forget its tokens
vixi-node chat "summarise ~/dev/my-repo"   # start a session from here (origin = this computer), follow it live
vixi-node chat --session api_123 "and now?"  # send into / follow an existing session (no message: just follow)
vixi-node stop api_123                     # stop that session's running turn (or pass a run_… id)
```

`chat` creates the session through the edge with this node's device token, pins its origin to this computer
(`{kind:"node", deviceId, name, os}`), then follows the session stream: the answer on stdout, tools/approvals on
stderr. Ctrl-C detaches and the run keeps going (watch, approve or stop it from any device); `chat --stop` makes
Ctrl-C stop it instead. Exit status: 0 completed, 1 failed, 4 stopped, 130 detached.

Exit codes: `0` ok (also `run` after a revocation, so a supervisor does not respawn it; `revoked.json` in the home says so),
`1` failed, `2` not paired / bad usage / the pairing code expired, `3` `refresh`: this computer was removed, `4` `logout`: signed
out here but Vixi could not be reached (`chat`: the run was stopped), `5` `run`: another `vixi-node` already runs for this home,
`6` `login`: this home is already paired (use `--force`), `130` interrupted.

`login` on a home that is already paired does not pair again (that left a second device for the same computer in the
account): it says so and exits 6. `login --force` signs the current connection out first, then pairs. A home marked revoked
(`revoked.json`) pairs again with plain `login`.

`doctor` prints one `PASS` / `FAIL` line per step (`paired`, `api.dns`, `api.tls`, `edge.dns`, `edge.tls`, `clock`, `token`,
`websocket`, `local_socket`), the connection state and the last 50 log lines; `--json` gives `{ok, checks[], link, log}`.
It exits 0 only when every step passed. It only reads, except that an expired access token is refreshed as `run` would.

Files live in the node home, directory mode 0700. The home is `--home`, else `$HERMES_NODE_HOME`, else
`%APPDATA%\Vixi\node` on Windows, else on macOS the Vixi AI app's folder `~/Library/Application Support/Tavix/node` when
the app paired this Mac there and `~/.hermes-node` is not paired, else `~/.hermes-node/`. So `vixi-node chat` / `status`
in a terminal find the computer the app paired; no folder is ever moved or deleted.

| File | Mode | Contents |
|---|---|---|
| `key` | 0600 | Ed25519 device key seed (base64url). With `login --keychain` on macOS it lives in the Keychain instead (service `hermes-node`, account `device-key`). |
| `tokens.json` | 0600 | device id, access token, refresh token (rotated on every refresh) |
| `config.json` | 0600 | api/edge URLs, name, node id, workspaces, policy |
| `node.lock` | 0600 | held by the running `vixi-node run` (one per home); says `{pid, started, version, log}` |
| `refresh.lock` | 0600 | held for the moment of a token refresh, so two processes never refresh with the same token |
| `link.json` | 0600 | the running node's connection state (below); written on every change, at most once a second |
| `revoked.json` | 0600 | this computer was removed from the account; pairing deletes it |

`link.json` (and `link` in `status --json`): `{"state":"connected|connecting|backoff|revoked|stopped","since":<unix>,
"registered":bool,"instance_status":str|null,"last_close_code":int|null,"last_error":str|null,"next_retry_s":number|null,
"token_seconds_left":number}`. `status` checks it against `node.lock`: a node that crashed reads as `stopped`.

## How it works

- **Pairing:** `POST /v1/nodes/pair/start {name, os, publicKey}` → code; the user approves it in the
  app (`POST /v1/nodes/pair/approve`); `POST /v1/nodes/pair/poll` delivers the tokens once.
- **Tokens:** access tokens last 15 min. The node refreshes ~90 s before expiry with
  `POST /v1/auth/refresh {deviceId, refreshToken, ts, sig}`, `sig = base64url(Ed25519("refresh:<deviceId>:<ts>"))`
  (same bytes as `@hermes/client`). A 401 on refresh, or edge close code `4003`, means the device was
  revoked: `run` stops and leaves `revoked.json`. Everything else (no network, control down, a proxy answering, a clock that
  is off) is retried with a backoff and never ends the node or its open socket. A refresh takes `refresh.lock`, reads the
  token store again inside it (another process, e.g. `vixi-node chat`, may just have refreshed: its tokens are used) and
  writes the new tokens to the store before using them. Expiry comes from the refresh answer (`expiresIn`, else the server's
  `Date`), not from this computer's clock, and unforced refresh attempts are at least 30 s apart.
- **Re-auth in band:** after every refresh while a socket is open the node sends `{ch:"auth",kind:"token",body:{token}}`,
  so the edge moves the socket's expiry instead of closing it. An older edge answers with an error frame, which is
  ignored: the socket then closes with `4004` at the old expiry and the node reconnects at once.
- **Edge:** `wss://<edge>/v1/connect` with the token in `Sec-WebSocket-Protocol: bearer, <token>`
  (not in the URL, so it never lands in proxy logs). Frames are `{ch:"hands", kind:"rpc", body:<JSON-RPC>}`.
  The node stays under the edge's 50 frames/s limit (output is coalesced every 100 ms / 32 KB). One bounded outbox per
  socket: answers, registration, heartbeats and approvals go first; live output (`tool.stream`) goes when nothing else
  waits, is merged per call while it queues, and the oldest of it is skipped when more than 2 MB piles up (the result
  still has the output). Frames are real UTF-8 (no `\uXXXX` inflation) and measured in bytes: a tool result over 900 KB
  is replaced by the error `too_large` ("read a smaller range"), never sent (the edge closes a socket for a frame over 1 MiB).
- **Reconnect:** backoff 1 s doubling to 30 s with jitter; it resets only after a session stayed registered for 30 s.
  A 401 at the upgrade gets one immediate retry with a fresh token, then the backoff. Close `1008` (rate limit), `1009`
  (too big) and HTTP 429 wait at least 5 s. The heartbeat loop compares the wall clock with the monotonic clock every 5 s:
  a jump over 30 s means the computer slept, and the node reconnects at once instead of waiting for a ping to time out.
- **Calls survive a short disconnect:** when the socket drops, running tools keep going for 45 s (`computer.*` calls stop
  at once: nobody is watching). A result that finishes meanwhile is kept (at most 32, for 120 s) and sent after the next
  `node.register` answer as `tool.result{call_id, rpc_id, result | error}`; a call still running answers its original
  request as usual. `node.register` says `resume: true` and lists the running (and still owed) `calls`. With no registered
  socket after 45 s everything still running is cancelled. `tool.invoke` is idempotent by `call_id`: a repeat of a running
  or recently finished call gets that call's result and never runs twice.
- **Limits:** at most 8 terminal, 16 file, 8 browser, 16 computer and 4 screen calls at once; one more is answered with
  the error `busy`. `screen.frame` captures once for all viewers asking at the same moment and reuses a frame for 300 ms.
- **HNP:** on connect, and whenever presence says the instance is `running`, the node sends
  `node.register{node_id, name, os, caps[], workspaces[], version, coders, policy, calls[], resume}`. With no instance
  tunnel the edge answers `-32003 instance_unavailable`; the node waits for presence `running` and
  registers again; any other failed register is retried after 2, 4 and 8 s. `node.heartbeat{node_id, running, calls[]}`
  every 30 s.
- **One node per home:** `run` holds `node.lock`. A second `run` on the same home waits 10 s (a restart in progress),
  then exits 5 with a clear message; it never takes the first one's control socket.
- **Logs:** every runtime event is logged (connect, close code, backoff, register, `calls_abandoned`, `error` with the
  ids of the calls that were running). When stderr is already a file (launchd `StandardErrorPath`) or `--log-file` /
  `$VIXI_NODE_LOG` names one, the node writes it through a rotating handler (5 MB, 3 old files).
- **Methods served:** `tool.invoke{call_id, tool, args, cwd, env_allow[], timeout_s, stream, session_id?, agent_id?}`
  (`session_id` / `agent_id` / `call_id` are carried into `approval.request` and the local approval entry, so the
  approval shows in the chat that asked) →
  response `{call_id, ok, result, truncated}` (also sent as a `tool.result` notification when the
  invoke was a notification), `tool.stream{call_id, stream, chunk}` notifications while it runs,
  `tool.cancel{call_id}`, `policy.get`, `coder.detect`, `node.info`, `node.ping`.

### Tools

| Tool | Args | Result |
|---|---|---|
| `terminal` | `command` (sh -c), optional `stdin`, `env`; `cwd`, `timeout_s` (default 600, max 3600), `env_allow[]` on the invoke | `{exit_code, stdout, stderr, timed_out, cancelled, duration_ms, cwd}`; output capped at 256 KB per stream in the result (`truncated`), streamed live up to 8 MB |
| `file.read` | `path`, `offset`, `length` (≤ 512 KB), `encoding` `auto`/`utf-8`/`base64` | `{path, size, offset, bytes, encoding, content, eof}` |
| `file.write` | `path`, `content`, `encoding`, `append`, `mkdirs` (≤ 5 MB) | `{path, bytes, appended}` |
| `file.list` | `path`, `recursive`, `max_depth`, `max_entries`, `hidden` | `{path, entries:[{path, type, size, mtime}]}` (symlinks are listed, never followed) |
| `coder.detect` | – | `{claude_code, codex, caps}` |

Tool failures come back as `ok:false, result:{error:{code, message}}` with codes such as
`path_outside_workspace`, `no_workspaces`, `not_found`, `denied_locally`, `unknown_tool`.

**Confinement:** every path (and the terminal `cwd`) is resolved with `realpath` and must land inside
an allowed workspace: `..` escapes, absolute paths elsewhere and symlinks pointing out are rejected;
files are opened with `O_NOFOLLOW`. Commands get a minimal environment (PATH, HOME, LANG, …) plus
only the names listed in `env_allow`. Each command runs in its own process group; cancel and timeout
kill the whole group (SIGTERM, then SIGKILL after 2 s), and leftover background children are
stopped when the command exits.

**Coders (B9):** `claude` and `codex` are looked up on PATH; login state comes from
`claude auth status` (JSON `loggedIn`, `authMethod`) and `codex login status`. Only those coarse facts
are reported; raw CLI output (which can include emails or tokens) never leaves the machine.
A coder that is installed **and** signed in is advertised as cap `coder.claude_code` / `coder.codex`.

## Safari (macOS)

Hermes can also use **Safari on this Mac**, signed in as you (docs/BROWSER.md). It is off by default:

```sh
vixi-node browser enable safari   # saves `browsers: ["safari"]` in config.json, then checks the settings below
vixi-node browser status          # what is on, what still needs fixing (add --json for scripts)
vixi-node browser disable safari
```

Restart `vixi-node run` after enabling or disabling. When on, `node.register` adds the caps `browser`,
`browser.safari` and the node serves the `browser.*` tools of docs/BROWSER.md (`tabs`, `open`, `close`, `activate`,
`navigate`, `snapshot`, `text`, `click`, `type`, `press`, `select`, `scroll`, `hover`, `drag`, `upload`, `find`, `dom`,
`storage`, `console`, `errors`, `network`, `dialog`, `window`, `emulate`, `screenshot`, `evaluate`, `wait`; the table in
docs/BROWSER.md lists what Safari cannot do) through `osascript` (JXA). Tab ids are `"<windowId>:<tabIndex>"` (they shift when tabs are closed or moved, so
take them fresh from `browser.tabs`). Vixi sees it as "Safari" in the app and in `user_browser_*` tools.

macOS / Safari settings it needs (the status command checks each one; nothing is changed for you):

| Setting | Needed for | How |
|---|---|---|
| Automation: control Safari | everything | macOS asks once ("… wants to control Safari"); later: System Settings → Privacy & Security → Automation |
| Allow JavaScript from Apple Events | reading pages, click/type/…, back/forward, evaluate | Safari → Settings → Advanced → turn on "Show features for web developers", then Developer tab → "Allow JavaScript from Apple Events" |
| Screen & System Audio Recording | screenshots | System Settings → Privacy & Security → Screen & System Audio Recording → the app running vixi-node |

Without the JavaScript setting the page tools return `not_allowed` with those instructions; listing tabs and windows,
activating and closing tabs still work. Page tools run the shared page script
`src/hermes_node/tools/page_agent.js` (a verbatim copy of `apps/browser-extension/src/page/agent.js`; a test keeps
them identical) with `do JavaScript`. Screenshots use `screencapture -l <window id>` of the tab's window (a hidden
tab is brought to the front of its window for the capture, then the previous tab is restored), converted to JPEG
with `sips` (≤ 700 KB base64); `full_page` is not supported. Typing and clicking are synthetic DOM events (no
OS-level input), so a few sites that require trusted events may ignore them.

Manual check against the real Safari: `.venv/bin/python scripts/safari_smoke.py` (read-only) or `--act` (opens,
operates and closes an example.com tab).

## Linux service

```sh
HERMES_NODE_WHEEL_URL=https://…/hermes_node-0.1.1-py3-none-any.whl \
  sh python/hermes_node/installers/linux/install.sh
vixi-node login
vixi-node workspaces add ~/code
systemctl --user enable --now vixi-node
journalctl --user -u vixi-node -f
```

Without `HERMES_NODE_WHEEL_URL` the script installs from `HERMES_NODE_SOURCE` (a local path or a
`git+https://…#subdirectory=python/hermes_node` spec). It prefers `uv tool`, falls back to `pipx`.
Run `loginctl enable-linger $USER` to keep the node running while you are logged out.

## Shell confinement

`terminal` commands can only read and write the allowed folders (plus temp space and system/toolchain folders such as
`/usr`, `~/.cargo`, `~/.nvm`). macOS uses a Seatbelt sandbox, Linux uses Landlock (bubblewrap as a fallback); results
carry `confinement: "os"`. On macOS a command fails with `sandbox_unavailable` rather than run unconfined. Consequence:
`git push` over ssh from the shell cannot see `~/.ssh` keys. Developers can set `policy.terminal_confinement` to `"off"`
in `config.json` by hand. Commands that name an outside path are refused up front with `path_outside_workspace`.

## Windows

Same commands. Home is `%APPDATA%\Vixi\node` (the desktop app uses the same folder); its ACL is restricted to the
user on first use (`icacls /inheritance:r`), and tokens/key are files there (no Keychain). `terminal` runs `cmd.exe /c`
by default, PowerShell with `args.shell: "powershell"` or `HERMES_NODE_SHELL=powershell`; each command gets its own
process group (CREATE_NEW_PROCESS_GROUP) and timeout/cancel ends the whole tree (`taskkill /T /F`). Windows has no OS
sandbox for shell commands: a command starts inside the allowed folder and obvious outside paths are refused, but a
program can still reach other files, and results say `confinement: "checked"`. For strict folder scope use the file
tools. The local
control API is loopback TCP (`node.endpoint`) guarded by `control.token`. The desktop installer bundles the official
embeddable Python with this package (`node\python.exe -I -m hermes_node`, plus `node\vixi-node.cmd` for a terminal);
built from Linux by `apps/desktop/scripts/linux/Dockerfile.windows`.

## Tests

```sh
cd python/hermes_node
uv venv -p 3.12 .venv && uv pip install -p .venv/bin/python -e '.[test]'
.venv/bin/pytest -q
```

The tests use a fake control plane (`httpx.MockTransport`) and a fake edge (a local `websockets`
server). `tests/test_keys.py` holds a cross-check vector produced by `@hermes/client`
(`evals/node/vector.ts`): seed 32×0x07 → public key `6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw`.
