---
name: computer-apps
description: "Operate apps on the user's computer (Mac; Windows or Linux where supported): read the window, click and type, batch steps, sheets, dialogs."
triggers: ["open calculator and compute", "save this textedit doc", "fill in the form in the app on my mac", "click the button in", "use the app on my laptop", "export it from the app", "change the setting in the app", "do it on my computer", "control my mac", "click on", "type into the app", "use excel on my mac"]
tools: [computer_use, nodes_list]
related: [computer-app-dialogs, computer-setup, computer-files-shell, browser-my-browser, files-read]
version: 3.1.0
---
# Operate apps (`computer_use`)

Check `nodes_list`; if `computer_use.ready` is false, see `computer/setup`.

## Desktops
- **User's desktop (default)**: background on any Space; user keeps focus/mouse/keyboard.
- **Own desktop** (`open_desktop`): isolated desktop with apps & shared folders (Mac: `/Volumes/My Shared Files/<folder>`). Use on `needs_own_desktop`/`user_busy`/`other_space`, canvas, or foreground-only apps; pass `desktop:<id>` every call, `close_desktop` after. Helpers: separate windows (`window_busy`) or `open_desktop {fresh:true}`.

## Loop
1. `launch_app {bundle_id}` or `list_windows` → `pid`, `window_id`.
2. `get_window_state {pid,window_id}` → screenshot + `element_token`s (verify visually before claiming done; `screenshot {region,scale}`).
3. Act with fresh tokens: `click` (`double_click`/`triple_click`/`right_click`/`middle_click`; `modifiers:"cmd+shift"` = hand-off; `action:"show_menu"`), `set_value`, `type_text`, `key {keys:"cmd+shift+s",repeat}`, `hold_key`, `scroll {direction,amount,x,y}`, `drag {from_x,from_y,to_x,to_y}`/`path`, `mouse_down`/`mouse_up`/`mouse_move`, `invoke_menu {pid,path}` (loose labels). x/y only without tokens.
4. `batch {steps:[{action,args}]}` (≤25; `on_error:"continue"`, `look:false`).
Also: `quit_app`, `hide_app {pid}`, `window {op|x,y,width,height}`, `open {path,bundle_id}` (hand-off), `clipboard_read`/`clipboard_write` (always confirm), `export_image`, `record {on}`.

## Guardrails
1 line before, result after. `secret_field`: user types (type passwords only in Auto when allowed & given). Never use for websites (`browser/my-browser`).
