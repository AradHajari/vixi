---
name: files-create
description: "Make files: PDF, Word, slides, Excel with formulas and charts, chart images, zips, pictures, spoken audio; convert between formats."
triggers: ["make a pdf of", "turn this into a word doc", "create a spreadsheet", "make slides about", "chart these numbers", "convert this to pdf", "zip these files", "read this out as audio", "make a powerpoint", "make a presentation", "slide deck", "make an excel", "make a word document", "create a chart", "make a pdf", "generate an image"]
tools: [document_create, spreadsheet_create, chart_create, file_convert, archive, image_generate, speech_create]
related: [files-share, files-read, files-edit, browser-research]
version: 2.1.2
---
# Create & convert files

Saves to `workspaces/outputs/` by default (no approval); deliver paths via `files/share`. Existing Office edits → `files/edit`.

## Tools
- `document_create`: pdf/docx/html/odt/epub/pptx/md; pptx starts slides on `# ` or `---` ("N slides" = exactly N sections; add empty `# Title` for cover).
- `spreadsheet_create`: xlsx/ods/csv with `=` formulas + charts; quote returned formula `value`s.
- `chart_create {type, labels, series: [{name, values}], title?, x_label?, y_label?, stacked?}`: bar/barh/line/area/pie/scatter (PNG/svg/pdf/jpg).
- `file_convert {path, to}`: Office/ODF ↔ PDF, MD/HTML → docx/pdf/epub, PDF → images/text, HEIC/AVIF/SVG, csv/xlsx/json, audio/video, 3D meshes.
- `archive {action: create|extract|list, path?, files?}`: zip, tar.gz, 7z; extracts rar.
- `image_generate` (picture from prompt) · `speech_create {text, format?}` (mp3/wav/ogg/m4a, offline English).

## Rules
- Charts in reports: `chart_create` first, embed `![caption](path)`. Source files: `file_inspect` first.
- Verify output against returned `slides`, `slide_titles`, `pages`, `outline`, and formula `value`s (`file_inspect {render: true}` checks layout).
- LibreOffice, pandoc, ffmpeg, and tesseract are absent in terminal. On `unavailable`/`busy`, say so in 1 line and retry shortly.
