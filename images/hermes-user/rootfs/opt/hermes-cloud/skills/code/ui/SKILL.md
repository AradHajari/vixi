---
name: code-ui
description: "Web UI work: build or change pages and apps (React, Vite, Next, HTML), run the dev server, check it in the cloud browser, mobile widths, accessibility."
triggers: ["build me a website", "make a landing page", "change the button color", "the layout is broken on mobile", "make a react app", "show me what it looks like", "build a dashboard page", "fix the css", "add dark mode to the app", "make the ui look nicer"]
tools: [terminal, browser_exec, vision_analyze, browser_handoff, share_file, archive]
related: [code-run-preview, code-stacks, browser-cloud, files-share]
version: 1.0.2
---
# UI work

Always inspect built UI in the cloud browser and review screenshots.

## Scaffold
- Vite: `cd ~/workspaces && npm create vite@latest todo-app -- --template react-ts && cd todo-app && npm install`.
- Next.js: `npx create-next-app@latest app --ts --app --eslint --use-npm --yes`. Single-page tool: standalone `index.html`.
- Pass non-interactive flags (`--yes`, `--template`) so prompts never hang.

## Run, inspect & deliver
1. Start dev server in background: `terminal {command: "npm run dev -- --host 127.0.0.1 --port 5173", background: true, notify: ["Local:", "ready"]}` (`code/run-preview`).
2. `browser_exec`: `new_tab("http://localhost:5173")`, `wait_for_load()`, `capture_screenshot()`. Check layout, overflow, error overlays; `js(...)` checks console/DOM; `vision_analyze` zooms in.
3. Mobile: `cdp("Emulation.setDeviceMetricsOverride", width=390, height=844, deviceScaleFactor=2, mobile=True)`, screenshot, then `cdp("Emulation.clearDeviceMetricsOverride")` + wide desktop check.
4. Click buttons/submit forms and screenshot results (HMR updates live without restarting).
- Reuse project design tokens/components; check a11y (semantics, alt, focus, contrast, keyboard), loading/empty/error states, long text, and dark mode.
- User can't open localhost: leave tab open, call `browser_handoff` to interact, `share_file` screenshots, or zip `dist/` (`npm run build` + `archive`). Expo/RN: web target (`code/stacks`).
