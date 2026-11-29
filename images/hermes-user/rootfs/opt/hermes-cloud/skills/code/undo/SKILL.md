---
name: code-undo
description: "Undo or redo your recent code and file changes: file_changes for the chat's last 5 messages with changes (cascade, redo), git for older history."
triggers: ["undo that", "revert your last change", "put the file back", "undo the changes you made", "redo it", "go back to how the code was", "restore the previous version of the code", "you broke it, revert"]
tools: [file_changes]
related: [code-projects-git, code-precise-edits, fix-loop]
version: 1.0.2
---
# Undo and redo

Each turn editing files records a snapshot (Files changed card with Undo); only the chat's last 5 records are kept. Covers `~/workspaces` (excluding `.git`, `node_modules`, `.venv`, `dist`, `build`, `.next`, caches, >5 MB) plus any `write_file`/`patch` target.

## `file_changes`
- `{action: "list"}` (oldest-first: `id`, `userText`, `files` +/- counts, `state`); `{action: "diff", id, path}` shows one diff.
- `{action: "undo", id?}` reverts that record (default: latest applied) and deletes files it created; `{action: "redo", id?}` re-applies.
- `conflict`: later records (`later`) touched the same files—list them and retry with `cascade: true` after yes.
- `changed_since`: external edits occurred—name files and use `force: true` only after confirmation. `not_found`: outside 5-record window → use git.

## Handling requests
- "Undo that" → `{action: "undo"}` (no `id`), report reverted files. Specific revert → match via `list`. Partial revert → `patch`. Current in-progress turn → `patch` or git.
- Restart/rebuild dependent servers/builds after reverting. If user tapped Undo/Redo on the card, re-read the files listed on the next turn before editing.
- **Older history (git):** `git restore --source <sha> -- path` (file), `git revert <sha>` (commit). Confirm before `reset --hard`/rewrites; never discard others' uncommitted work.
