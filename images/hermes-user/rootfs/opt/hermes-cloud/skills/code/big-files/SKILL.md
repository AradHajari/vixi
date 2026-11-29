---
name: code-big-files
description: "Large source files, generated or minified code, huge logs, JSON or CSV: outline first, search with context, read line ranges, summarise with scripts."
triggers: ["this file is huge", "a 5000 line file", "find where this function is defined", "search the codebase for", "where is this used", "pull the errors out of the huge log", "the json is too big", "minified bundle", "giant csv file"]
tools: [code_outline, search_files, read_file, terminal]
related: [code-workflow, code-precise-edits, code-data-scripts]
version: 1.0.2
---
# Big files

Locate first and read only needed ranges—never read whole large files.

## Source code
- `code_outline {path, symbol?}` gives line ranges (e.g. `Cart.total`), then `read_file {path, offset, limit}` on that slice.
- `search_files {pattern, path, file_glob, context: 3}` finds usages; use `output_mode: "count"` or `"files_only"` for noisy terms.
- `read_file` caps at 2,000 lines / ~100K chars (`next_offset` only when needed). Repo maps: `search_files {pattern: "*.ts", target: "files"}`, `tree -L 2 -I node_modules`, `ctags -R -x . | rg Name`.
- Skip `node_modules`, `.venv`, `dist`, `build`, `.next`, lockfiles, `*.min.js`, sourcemaps, and generated code (edit source + re-run generator).

## Minified, logs, data & edits
- **Minified:** `rg -o '.{80}needle.{80}' file`, `head -c 2000 file`, or prettify to scratch (`npx prettier --parser babel f.min.js > /tmp/f.js`).
- **Logs:** `rg -c ERROR app.log`, `tail -n 200 app.log` (no piping to head/tail), `search_files {pattern: "ERROR|Exception|Traceback", path: "app.log", context: 2}`.
- **JSON:** `jq 'keys'`, `jq '.items | length'`, `jq '.items[0]'`. **CSV/Excel:** pandas (`code/data-scripts`).
- **Writing:** use `patch` on existing big files (never full `write_file`). For big new files, write a skeleton with `write_file` then `patch` sections.
