---
name: files-edit
description: "Change an existing Word, PowerPoint or Excel file in place, keeping its look: replace text, add or remove slides, rows, sheets, paragraphs, set cells."
triggers: ["edit this word document", "change the date in this docx", "change a cell in my excel file", "add a row to the excel", "delete slide 3", "insert a slide into my existing deck", "replace the company name in my pptx", "fix the typo in the contract", "rename the sheet", "update the numbers in this xlsx", "remove the second paragraph", "edit my powerpoint file", "fill in this template"]
tools: [office_edit, file_inspect]
related: [files-create, files-read, files-share]
version: 1.0.1
---
# Edit an existing Office file

Use `office_edit` to preserve fonts, layout, and branding (new files: `files/create`; legacy `.doc`/`.ppt`/`.xls`: `file_convert` first).

## Flow
1. `file_inspect` first (1-based: slide 3, paragraph 2, table 1, Excel row 5).
2. Send one atomic `office_edit {path, operations: [{op, ...}]}` in order (any bad op aborts all).
3. Verify `replaced` (0 = unmatched), `slide_titles`, `outline`, and formula `value`s; deliver via `files/share`.

## Operations
- **Word:** `replace {find, replace}` (headers/footers/tables too), `set_cell {table, row, col, text}`, `insert_paragraph {text, after|before: n}` or `{text, anchor, position: before|after}`, `append_paragraph {text, style?}`, `delete_paragraph {paragraph|containing}`, `add_table_row`, `delete_table_row`.
- **PowerPoint:** `replace {find, replace, notes?}`, `add_slide {title, bullets, after?, layout?, notes?}`, `duplicate_slide`, `delete_slide`, `move_slide {slide, to}`, `set_notes`.
- **Excel:** `set_cells {sheet?, cells}`, `append_rows` (inherits style), `insert_rows {before, rows}`, `delete_rows {row, count?}`, `add_sheet`, `delete_sheet`, `rename_sheet {sheet, name}`, `replace`. Row ops shift formulas/merges/ranges and store values.

## Saving
Edits workspace files in place; copies attachments to `workspaces/outputs/`. Pass `output_path` to keep original. If pivots/shapes would drop, tool refuses—confirm, then retry with `allow_loss: true` + new `output_path`.
