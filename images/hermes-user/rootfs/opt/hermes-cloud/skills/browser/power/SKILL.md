---
name: browser-power
description: "In the user's browser, faster and finer: set form fields by ref, find an element by description, batch steps, key combos, zoom, wheel scroll, record a GIF."
triggers: ["fill this form", "tick the checkbox", "pick the option", "find the search box", "select multiple options", "triple click", "hold cmd and click", "press the key 5 times", "zoom into the screenshot", "record a gif of this", "upload this screenshot", "resize the window", "read just the article"]
tools: [user_browser_form_input, user_browser_find, user_browser_batch, user_browser_click, user_browser_press, user_browser_scroll, user_browser_screenshot, user_browser_text, user_browser_snapshot, user_browser_record, user_browser_upload, user_browser_window, user_browser_evaluate]
related: [browser-my-browser, browser-my-browser-inspect]
version: 1.0.0
---
# Power actions (`user_browser_*`)

Same rules as `browser/my-browser`.

- Forms: `_form_input {ref,value}` sets text/number/date (`2026-11-23`), `<select>` (value/label or list), checkbox/switch (`true`/`false`), radio (value/label); fires input+change without submitting.
- Find: `_find {query:"blue Sign in button"}` ranks by name/role/placeholder/id (fallback: snapshot `filter:"interactive"`, `depth`, or scroll); `{text}` = Ctrl+F.
- Batch: `_batch {steps:[{tool:"click",ref:"e3"},{tool:"form_input",ref:"e5",value:"x"},{tool:"screenshot"}]}` (≤15; `stop_on_error:false` continues; returns final screenshot). Approval/refused step halts with `stopped` — run alone, then send `remaining`.
- Input: `_click {clicks:3}` (paragraph), `modifiers:["cmd"]` (new tab); `_press {key:"Meta+a Backspace",repeat:5}`; `_scroll {x,y,direction,amount}` (1 tick = 100 px).
- Inspect: `_screenshot {clip:{x,y,width,height}}` or `{region:[x0,y0,x1,y1]}` (zoom), `{scale:0.5}`; `_text {main:true}` (article only); `_evaluate` allows top-level `await` (`return` for multi-statement).
- Upload screenshot: `_upload {x,y|ref,files:[{screenshot:true}]}`.
- GIF: `_record {action:"start"}` → act → `{action:"export"}` → `share_file` (Safari needs visible tab).
- Windows/groups: `_window {action:"resize",tab,width,height}`; tabs join "Vixi" group (`_open {group:"..."}`, `_tab_action {action:"group",tab,tabs,title}`; labels only in Safari/Vixi Chrome). On `hover_css_only`, click trigger.
