---
name: browser-my-browser-inspect
description: "In the user's browser: hover tooltips, HTML of a section, console errors, network calls, dialogs, emulation, PDF, big apps like Teams."
triggers: ["console errors", "show me the html of", "what is the tooltip", "hover over the menu", "which requests failed", "network tab", "view source", "summarise yesterday's meeting in teams", "read my outlook calendar", "emulate an iphone", "save this page as pdf"]
tools: [user_browser_hover, user_browser_dom, user_browser_find, user_browser_console, user_browser_errors, user_browser_network, user_browser_storage, user_browser_dialog, user_browser_emulate, user_browser_pdf, user_browser_downloads, user_browser_window, user_browser_tab_action, user_browser_wait]
related: [browser-my-browser, files-share]
version: 1.0.4
---
# Inspect & big apps (`user_browser_*`)

Same rules as `browser/my-browser`; read-only except `dialog`, `window`, `tab_action`.

- Hover: `_hover {ref}` reports opened tooltips/menus; snapshot to act.
- DOM/find: `_dom {selector,mode}` (`outer_html`,`inner_html`,`inner_text`,`attributes`,`computed_style`,`box`,`selection`,`source`); `_find {text}` = Ctrl+F.
- Console/network: `_console {level:"error",pattern,reload?}`, `_errors` (console + failed requests), `_network {url_contains|status:"4xx"|failed_only}` then `{request_id,body:true}`, `_storage` (storage + cookie names).
- Dialogs: on `dialog_open`, `_dialog {action:"accept"|"dismiss",text?}` (accept only if asked).
- Emulate: `_emulate {device:"iphone-15"|"pixel-8"|"ipad",color_scheme,network}`, reload; `{reset:true}` after.
- Output/windows: `_pdf` saves to workspace; `_downloads` lists Downloads items (follow its `read` line); `_window`/`_tab_action` only if user asked.

## Safari differences
Synthetic hover (CSS `:hover` menus don't open). Console/network capture begins on first Vixi use (`reload` refused). Dialogs auto-dismiss (`dialogs_handled`) — pre-call `_dialog {action:"accept"}` before click. Emulation sets size/UA/language/location only. `pdf`, `downloads`, pin/mute/move/group → `not_allowed`.

## Big apps (Teams, Outlook, Gmail, Slack)
Reuse tab, `_wait {network_idle:true}`, snapshot, step section-by-section; scroll list ref to `at_end`. Stop on sign-in/MFA/consent. Click Join/Send/React/Record/Delete/Buy only on explicit ask.
