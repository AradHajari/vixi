---
name: accounts-overview
description: "A task needs one of the user's accounts: see what is connected, which tool uses it, how connected_api works, and what to do when an app is not connected."
triggers: ["is my gmail connected", "which accounts do you have", "connect my calendar", "can you access my slack", "not connected", "set up the integration", "connect an app", "do you support", reconnect, "what apps are connected", "what can you access", "connect my account", "which services are linked"]
tools: [connectors, connected_api]
related: [accounts-custom-api, accounts-more-apps, accounts-storage, messaging-sending, browser-sign-in]
version: 2.2.3
---
# Connected accounts

Source of truth: `connectors` (Vixi Connections), not `manage_connections`.

## Inspect
`connectors(action="list")` → `connected` (`state`,`account`,`tool`,`ask_first`,`setup_guide`) + `not_connected`; `action="status",id=...` checks one. `tool` is `connected_api` except dedicated tools (`whatsapp_*`,`shopify_*`,`user_browser_*`,`node_*`).

## Connect, repair & scopes
When a Connect/Reconnect/Allow button shows: 1 line, end turn, resume on `[connection <id>] …`. Keys go in secure sheet, never chat.
- `not_connected`/`401`/`missing_scope`: if result carries `connect`, button is shown; else `connectors(action="connect",id=...,reason=...)`.
- `needs_access`: accounts start read-only; Allow button is shown — retry same call after `[connection <id>]`. Pre-request via `connectors(action="connect",id=...,access=<cap>)` (`ask_first` lists off scopes). On decline, continue without it.
- "Try again" → re-call tool. "Connections changed" overrides prior state.
- Unsupported app: `connectors(action="request",id="<service>",reason=...)`; offer `accounts/custom-api` or `browser/sign-in`.

## `connected_api`
`path`: relative or full https URL on provider hosts; `headers`: only `xero-tenant-id`; `account`: custom API or Atlassian site. Follow `hint`/`guide` on errors. Truncates at 60,000 chars (text only). Reads & small reversible asks run directly; messages: `messaging/sending`; other writes confirm unless Auto allows.
