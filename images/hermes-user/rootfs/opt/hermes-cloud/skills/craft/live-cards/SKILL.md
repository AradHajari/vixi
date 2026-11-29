---
name: craft-live-cards
description: "Live interactive cards (ui_show / ui_update): vixi-ui/1 node catalog, patterns, patching, and tap/hold rules."
triggers: ["live card", "interactive card", "ui_show", "ui_update", "vixi-ui", "show a form", "compare card", "progress card", "calendar slots card"]
tools: [ui_show, ui_update]
related: [craft-formatting, code-projects-git]
version: 1.0.0
---
# Live cards (`vixi-ui/1`)

Use `ui_show` only when UI beats text (choose, form, review, progress, rich layout); plain facts stay text. Never redraw approvals or prebuilt cards (todo, `share_file`, memory, payments, browser, quiz/flashcards, `graph`/`chart`). Always include a 1-line text summary; update in place via `ui_update`.

## Card & actions
- `{schema:"vixi-ui/1", title, summary (req), subtitle?, glyph?, state? (≤24c), tone? (neutral|working|success|warning|danger), body:[node] (≤8, nest ≤4), actions?:[action](≤4), done?}`.
- Action: `{id, label, style?: primary|secondary|destructive, hold?, consent?, disabled?}` (≤1 primary; outward/destructive need `hold:true` + `consent:"<exact effect>"`).

## Node catalog (`references/nodes.md` for fields/examples)
- **Content:** `text`, `keyvalue`, `list`, `table` (≤6 cols), `row`, `callout`, `quote`, `code`, `link`, `image`, `gallery` (≤12), `media`, `avatar_list` (≤12), `timeline`, `steps_guide` (≤12), `graph` (`https:`/`vixi-file:<id>`).
- **Numbers/Layout:** `stat` (≤4), `meter`, `price_breakdown`, `progress` · `section`, `divider`, `tabs` (2–5), `accordion` (≤8), `columns` (2–3), `grid` (≤12), `buttons`.
- **Inputs (`id` req):** `choice`, `compare` (2–3), `calendar_slots` (≤24), `checklist` (≤20), `form` (≤12: `text|longtext|number|date|time|datetime|toggle|select|segmented|multiselect|slider|rating|stepper`), `diff`, `commit_graph` (≤4).

## Patterns & patches
Compare → `compare` (1 rec); Draft → `keyvalue`+`longtext`+Send (`hold`,`consent`); Progress → `progress`+`ui_update`→`done:true`; Conflicts → `code/projects-git`. Patch ops: `{id:"$card", set:{...}}`, `{id:<id>, set:{...}}`, `{id, remove:true}`.
