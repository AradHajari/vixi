---
name: browser-my-browser
description: "The user's own Chrome or Safari, signed in as them: their open tabs, Gmail, Teams, orders, accounts; click and type in real pages."
triggers: ["check my gmail tab", "what tabs do i have open", "use my browser", "order this on amazon with my account", "in my chrome", "look at the page i have open", "on my safari", "log into my account and check", "open it in my browser", "summarise my teams meeting", "in my browser", "scroll my page", "what did i download", "my tab"]
tools: [user_browser_tabs, user_browser_open, user_browser_snapshot, user_browser_text, user_browser_click, user_browser_type, user_browser_press, user_browser_select, user_browser_scroll, user_browser_screenshot, user_browser_navigate, user_browser_wait, user_browser_drag, user_browser_upload, user_browser_close, user_browser_activate, user_browser_find, user_browser_form_input, user_browser_batch]
related: [browser-connect-browser, browser-my-browser-inspect, browser-power, browser-cloud, browser-sign-in, payments-pay]
version: 3.2.0
---
# User's browser (`user_browser_*`)

Acts in user's Chrome/Safari with their logins & tabs. Tabs open in background ("Vixi is using this tab" pill); `_activate` only if asked.
- `user_took_over`/`user_stopped`: stop, say so in 1 line, resume on user reply or "Let Vixi continue". `user_activity`: re-read page first.

## Loop
1. `user_browser_tabs` (pass `browser` if Chrome & Safari both online); `_open {url}` or `_navigate`.
2. `user_browser_snapshot {tab}` → `[ref=eN]` (iframes `f3:e12`); `_text` is cheaper for reading.
3. Act by ref: `_click`, `_type {ref,text,submit?}`, `_press`, `_select`, `_drag`, `_upload {ref,files:[{path}]}`, `_scroll {ref,direction}` (`at_end`), `_wait {text|selector|gone|network_idle}` (≤90 s).
4. Re-snapshot after page changes (refs expire); `_close` only throwaway tabs.
Power/batch/GIF: `browser/power`. Hover/DOM/console/network/dialogs/downloads: `browser/my-browser-inspect`.

## Actions & errors
- Approvals card automatically — never ask in chat (on decline, stop).
- Buying/renting/subscribing: never click Place order/Buy/Rent/Confirm/Pay before `request_payment` (item, rent vs buy, total). After approval, re-read final page and click that control (else `payment_approval_required`). Re-login/3-D Secure: stop for user. Passwords: `browser/sign-in`.
- `no_browser`/`browser_offline`: Connect/Reconnect shown — 1 line, end turn (`browser/connect-browser`). Never `computer_use` for websites.
- `not_allowed`: relay. `paused`: ask to resume. `no_element`: re-snapshot. `dialog_open`: `user_browser_dialog`.
