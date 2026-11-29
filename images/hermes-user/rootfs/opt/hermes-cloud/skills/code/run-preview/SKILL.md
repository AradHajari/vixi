---
name: code-run-preview
description: "Running code on your cloud computer: installs, dev servers and ports, long builds and tests in the background with notify, CI-style checks, stopping processes."
triggers: ["run the app", "start the dev server", "install the dependencies", "run the tests", "npm install fails", "the port is already in use", "build the project", "run it in the background", "stop the server", "is the build still running"]
tools: [terminal, process_manage]
related: [code-ui, code-stacks, code-workflow, schedule-long-tasks]
version: 1.0.2
---
# Run and preview

## Foreground vs background
- Short commands (<45s): `terminal {command, timeout}` (default 75s, max 600s); use `background=true` up front for slower builds/tests; timeouts auto-background—never re-run.
- Long builds/installs/tests: `background: true, notify: true` (never sleep/poll). Dev servers: `background: true, notify: ["Local:", "listening on", "Uvicorn running"]`.
- `process_manage {action, session_id}`: `list`, `log`, `kill`, or `wait` (`pattern`) only when blocked.

## Installs
- Match lockfile (`npm ci`, `pnpm install --frozen-lockfile`, `uv sync`); quiet flags `--no-fund --no-audit --loglevel=error`, `pip install -q`.
- User-space CLIs: `npm i -g`, `uv tool install`, `pip install` (no sudo/apt).
- Failure: inspect the *first* error (`2>&1 | rg -n -m 5 "ERR|error"`). Bundled `gcc`/`g++` build native modules; if a system lib is missing, use a prebuilt/pure alternative and note it.

## Servers, checks & cleanup
- Explicit host/port (`--host 127.0.0.1 --port 5173`, `PORT=3000`). Port taken (`lsof` absent): `process_manage list` or `pgrep -af node`, stop your old server or switch ports.
- Probe `curl -sS -o /dev/null -w "%{http_code}" localhost:3000`, then view in cloud browser (`code/ui`; user can't open localhost).
- Read CI/check scripts from `package.json` or `.github/workflows/*.yml`; run full suite once before handoff. Kill servers/watchers you started when done (unless asked to keep running).
