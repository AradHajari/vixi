---
name: code-data-scripts
description: "One-off scripts and data work in code: analyse CSV or Excel with pandas, transform or batch-rename files, scrape to a file; execute_code or a script file."
triggers: ["analyse this csv with python", "write a script to rename my files", "merge these excel files with python", "clean up this data with pandas", "quick calculation in python", "convert this json to csv", "scrape this into a csv", "plot this data with matplotlib", "pivot table in pandas"]
tools: [execute_code, terminal, write_file, share_file]
related: [code-big-files, files-create, files-share, code-workflow]
version: 1.0.2
---
# Data and one-off scripts

## `execute_code` vs script file
- **`execute_code` (Python):** calculations, exploration, or one-off transforms where output is the answer (variables persist across calls; load files once).
- **Script (`write_file` + `terminal`):** when the user wants the script, recurring/local runs, CLI args, packages, or non-Python languages. Put in `~/workspaces/<name>/`, run, and share.

## Data, charts & batch ops
- Print aggregates + sample rows, never whole frames (`read_excel(path, sheet_name=None)` loads all sheets). Quote executed numbers and note exclusions (blanks, duplicates, bad dates).
- Share cleaned CSV/xlsx via `share_file`; styled outputs use `spreadsheet_create`/`document_create` (`files/create`).
- Charts + styling/export follow-ups stay ```chart blocks (`craft/formatting`); `chart_create`/matplotlib/plotly only when an image file or code is asked (diagrams use mermaid).
- **Many files:** dry-run sample (old → new) first, keep originals unless told otherwise, report counts (renamed/skipped + reasons).
- **Packages & scraping:** use a `uv` venv (`code/stacks`); verify imports. Static HTML: `requests` + BeautifulSoup; JS sites: `browser/cloud`.
