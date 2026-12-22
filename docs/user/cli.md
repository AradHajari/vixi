# CLI reference (`vixi`)

The `vixi` command runs and manages Vixi servers, background services, remote access, threads, workflows, and diagnostics. Run `t3 --help` or `vixi <command> --help` for full flags.

See [Install Vixi](./install.md#command-line) for installation (`curl -fsSL https://tavix.dev/install.sh | sh`, `irm https://tavix.dev/install.ps1 | iex`, or `vixi`).

## Running and connecting

| Command                    | Description                                                                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `t3 [path]` / `vixi start` | Start a foreground server and open the web app (optionally in a project directory).                                                |
| `vixi serve`               | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                       |
| `t3 app [path]`            | Open a directory as a project/thread in the running desktop app.                                                                   |
| `vixi up`                  | Interactive setup for remote access (Vixi Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `vixi connect`             | Manage Vixi Connect (`vixi connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).                   |
| `vixi status`              | Show how other devices can reach this host (`--json`).                                                                             |
| `vixi pair`                | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                      |

## Background service and updates

| Command                 | Description                                                                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vixi service`          | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `vixi update [version]` | Update `vixi` and the service (`--channel nightly`, `--allow-downgrade`, `--yes`).                                                                  |
| `vixi install`          | Install this version as the `vixi` command. To install the background service, run `vixi service install`.                                          |
| `vixi uninstall`        | Remove the launcher, background service, and downloaded versions (keeps `~/.vixi/userdata` and `service.env`).                                      |

## Threads, projects, and workflows

| Command         | Description                                                                                                                                                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vixi thread`   | Script threads on the host (`start`, `send`, `show`, `configure`, `list`; supports `--wait`, `--json`, `--worktree`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-vixi-thread). |
| `vixi project`  | Manage projects on the host (e.g. `vixi project add <path> --track <folder>`).                                                                                                                                               |
| `vixi workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                                       |

## Environments, auth, themes, and policy

| Command            | Description                                                                                                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vixi environment` | Name this environment on every device (`vixi environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `vixi auth`        | Manage pairing codes, sessions, and Vixi Connect device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                                |
| `vixi theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                     |
| `t3 policy`        | Validate, inspect, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`).                                               |

## Diagnostics and maintenance

| Command              | Description                                                                                                |
| -------------------- | ---------------------------------------------------------------------------------------------------------- |
| `vixi doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `vixi browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `vixi browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `vixi trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `vixi triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the T3 triage playbook.                    |
| `vixi feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
