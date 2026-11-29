---
name: computer-app-dialogs
description: "Operating apps on the user's computer when something is in the way: sheets, Save panels, alerts, second windows, approvals, and each computer_use error."
triggers: ["save dialog on my mac", "the save panel", "a popup appeared in the app", "computer use error", "needs own desktop", "the click did nothing", "approve the click on my mac", "the app is asking me something"]
tools: [computer_use]
related: [computer-apps, computer-setup]
version: 1.1.0
---
# Dialogs, approvals & errors (`computer_use`)

Extends `computer/apps` when sheets, approvals, or errors interrupt.

## Sheets & panels
Modals/alerts/sheets have own `window_id` (flagged `modal`/`new_windows`). Call `list_windows` and target the sheet's id.
- Save sheet: `set_value` filename (full path works), `set_value` Where pop-up, click Save, check `sheet_closed` (false → answer follow-up like Replace?; may trigger 1 s `handoff`).
- Open panel: `key {keys:"cmd+shift+g"}`, `type_text` path, `key {keys:"return"}`.
- `bring_to_front`/`focus_window`: Vixi's own desktop only.

## Approvals & errors
Call directly (never ask in chat). Routine steps card once/app in Ask/Smart (`denied_locally` → stop). Risky actions (quit/close/delete/send/pay/install) & protected apps (Finder, Terminal) always card unless Auto allows.
- Keypads (Calculator, PIN): `type_text "391+218="` instead of clicking.
- `use_browser_tools` → `user_browser_*`. `no_window_control` → `window {x,y,width,height}` or `key`.
- `no_change` / 2nd identical failure: switch route (token/menu/shortcut/`read_text`/own desktop) per hint; never repeat failing call.
- `computer_reconnecting` → `wait` (`computer/setup` if persistent).
- `needs_own_desktop`/`other_space`/`user_busy`: nothing sent — `open_desktop` & redo (or retry later for `user_busy`).
- `no_room_for_desktop`: low RAM/disk — continue in background or inform user.
- `handoff`+`user_interrupted` or `not_frontmost` (own desktop): re-read window first (retry once for `not_frontmost`).
