---
name: code-precise-edits
description: "Editing code exactly: patch with a small unique anchor, multi-file V4A patches, write_file for new files, keeping style, checking the edited region."
triggers: ["change this line", "edit the function", "rename this variable in the file", "replace the text in the file", "the patch failed", "update the config file", "insert a new function", "edit several files at once"]
tools: [patch, write_file, read_file]
related: [code-workflow, code-big-files, code-large-changes, code-undo]
version: 1.0.2
---
# Precise edits

## `patch` (default)
- Copy changed lines + 1–2 unique neighbouring lines from a fresh read (no `LINE|` prefix). `replace_all: true` replaces all; `new_string: ""` deletes.
- Batch independent patches to one file in the same turn; fix reported new syntax errors immediately. Prefer `patch` over `sed -i`/`echo >` (scripts only for bulk mechanical edits: `code/large-changes`).
- **On failure** ("no match" / "N matches"): re-read the region and retry with a fresh, longer anchor—never resend the same patch. After 2 failures on one region, rewrite the enclosing function or small file via `write_file`.

## Multi-file V4A patch
`patch {mode: "patch", patch: "..."}` for one atomic multi-file edit:
```
*** Begin Patch
*** Update File: src/api.ts
@@ export function getUser @@
-  return fetch(url)
+  return fetch(url, { headers })
*** Add File: src/headers.ts
+export const headers = { Accept: "application/json" };
*** Delete File: src/old.ts
*** End Patch
```
Context starts with space, removals `-`, additions `+`; anchor hunks with `@@ line @@`. `*** Move File: a -> b` renames; `Add File` fails if present.

## `write_file` & scope
For new files or whole small rewrites. Refuses overwrites without a current full read or if changed on disk (read, merge, retry). `verified: true` confirms disk write—don't re-read. Never reformat/reorder/rename outside scope.
