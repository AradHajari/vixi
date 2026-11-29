---
name: computer-setup
description: "The user's computer is not paired, offline or not ready for computer control: what is missing and the exact steps to give the user."
triggers: ["set up my mac", "connect my computer", "why can't you use my mac", "computer use isn't working", "pair my laptop", "my mac is offline", "allow vixi to control my computer", "add an app vixi can use"]
tools: [nodes_list]
related: [computer-apps, computer-files-shell, browser-my-browser]
version: 2.1.3
---
# Computer not ready

Check `nodes_list`: `online`, `computer_use` (`{ready:true}` | `{ready:false,missing:[...]}` | `{ready:false,offline:true}` | `{ready:false,supported:false}`).

## Not paired / not ready
- Not paired: install Vixi AI app → "Set up this computer" (Mac: "Set up this Mac") for pairing code.
- Report exact `missing` items, wait for user confirmation, then re-call `nodes_list`:
  - Computer-control component: "Set up this Mac" in Vixi AI app.
  - Accessibility or Screen & System Audio Recording: Privacy & Security → "Vixi AI Computer Use". Only a running Vixi AI app opens the panes. Never claim you opened one.
  - Allowed apps: Vixi AI > Settings > Allowed apps (`app_not_allowed` if unlisted). Protected apps (Finder, Terminal, System Settings, Keychain Access, password managers) can be allowed with cards (`computer/app-dialogs`); Vixi AI itself cannot.
  - Control stopped in Vixi AI app: user re-enables it.

## Unsupported, offline & folders
- `supported:false` (Windows/Linux): never give Mac steps or poll `nodes_list`. Say once with platform (e.g. "This Linux computer can run files and commands; screen control is not available on Linux yet.") & offer `computer/files-shell`.
- `computer_reconnecting`: ~90 s; wait & retry, report after 2 more failures.
- Offline: wake & open Vixi AI app (restarts helper or shows "Reconnect this Mac"/"Set up this Mac"/"Start helper").
- `no_workspaces`/`path_outside_workspace`: add under "Folders Vixi may use" in Vixi AI app. Missing Claude Code/Codex: install & sign in; pairing detects it.
