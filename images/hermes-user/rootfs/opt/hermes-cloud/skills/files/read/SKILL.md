---
name: files-read
description: "Read and see any file: attachments, PDFs, Office files, spreadsheets, images, video frames, archives, 3D models; look again at an earlier attachment."
triggers: ["what does this pdf say", "read the attached file", "look at the screenshot i sent", "summarize this document", "what's on page 3", "compare it to the image i sent earlier", "open this spreadsheet", "what's in this zip", "summarize this pdf", "what does the attachment say", "read this document", "look at this photo", "transcribe this audio"]
tools: [file_inspect]
related: [files-create, files-share, computer-files-shell]
version: 2.0.2
---
# Read & see files

Attachments arrive in `<attachments>` (`name | type | path | hermes-file:<id>`): images appear on that turn, docs get a short preview. Call `file_inspect` for full content and visuals—never guess.

## `file_inspect {path, pages?, render?, max_chars?, max_images?}`
- Accepts attachment path, `hermes-file:<id>`, or workspace path.
- **Text:** PDFs (scanned pages OCR'd), Word, ODT, RTF, EPUB, Excel/CSV/ODS (formulas), PowerPoint (notes), email, code, JSON, XML, SQLite, archives, fonts, 3D stats, and audio/video speech transcripts (first 10 min/call).
- **Images (≤8):** photos, PDF pages, video keyframes, 3D views, and slides/doc pages with `render: true`.
- **Long files:** page via `pages` (`"1-5"`, `"12"`); default 60,000 chars (`max_chars` ≤100,000).

## Earlier attachments & other sources
- Attachments show only on their send turn but stay on disk: call `file_inspect` again when revisiting, and at every check when comparing/redrawing/matching an image.
- User's computer: `node_read_file` / `node_put_file` (`computer/files-shell`). Web/online PDF: `web_extract` (`browser/research`).
