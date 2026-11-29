---
name: browser-cloud
description: "Vixi's own cloud browser (no user logins): browse sites, click and fill forms, scrape lists, take screenshots, download files."
triggers: ["go to this website", "fill out this form online", "find the price on their site", "take a screenshot of the page", "scrape all the products", "download the pdf from", "book a table on the website", "check if the site is up", "open this website", "go to the site and", "check the website", "leave the tab open for me", "let me click around", "I want to try it myself", "keep the page open"]
tools: [browser_exec, browser_handoff]
related: [browser-sign-in, browser-my-browser, browser-research, files-share, payments-pay]
version: 2.2.0
---
# Cloud browser (`browser_exec`)

Cloud browser without user logins (for user accounts/tabs use `browser/my-browser`).

## Helpers
`code` is Python with helpers pre-imported (`print(...)` output). Start with `# <step label>` (≤60 chars).
- Navigate: `new_tab(url)` (first), `goto_url(url)`, `wait_for_load()`, `ensure_real_tab()`.
- Read: `page_info()`, `js("document.title")` (wrap blocks in `js("(() => {...})()")`), `capture_screenshot()`, `cdp("Accessibility.getFullAXTree")["nodes"]` (filter — huge).
- Act: `fill_input(selector, text)` (inputs/React/`<select>`), `click(selector_or_text)`, `click_at_xy(x, y)`, `drag(x1, y1, x2, y2)` — check returned `ok`/`value_after`/`dom_changed`.

## State & scale
Browser, `$BH_AGENT_WORKSPACE`, Python vars/functions, and `agent_helpers.py` persist per `session` (named `session` isolates). `timeout_s`: default 300, max 1800.
- One step per call; use site filters/sort; try 2 alternate routes before declaring missing; verify via fresh screenshot.
- Bulk scraping: append batches to a JSON or CSV file in the workspace, then count/dedupe/sort in Python. Downloads land in workspace (`files/share`).

## Handoff & guardrails
- Tabs live ~10 min post-turn. To keep open or let user act: `browser_handoff {message}` and end turn (≤30 min until `"Done with the page."`; claim open only if ok).
- Login/2FA/CAPTCHA: `browser/sign-in`. Pay: `request_payment` (`payments/pay`). Buy/book/send/post: confirm first unless Auto allows.
