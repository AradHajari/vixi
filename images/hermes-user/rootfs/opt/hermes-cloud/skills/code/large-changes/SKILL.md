---
name: code-large-changes
description: "Refactors, renames, migrations and features across many files: map every use, plan per file, codemods, incremental checks, sub-agents, git checkpoints."
triggers: ["refactor the whole project", "rename this across the codebase", "migrate from javascript to typescript", "upgrade to react 19", "move these files into a new folder", "change every file that uses", "split this module", "convert all the class components", "review the whole codebase", "audit this repo"]
tools: [search_files, todo_list, delegate_task, terminal, patch]
related: [code-workflow, code-precise-edits, code-projects-git, craft-planning]
version: 1.0.3
---
# Large changes

## Map & plan
- Find every reference via `search_files {pattern: "oldName", output_mode: "files_only"}` and `"count"` (imports, re-exports, strings, tests, docs, config). Start from clean `git status`.
- Write a `todo_list` in dependency order: types/interfaces → implementations → callers → tests. If touching >10 files or altering behaviour, share a 2-line plan first.

## Edit & checkpoint
- **Mechanical edits:** use a script/codemod (`sed -i`, Python, `npx jscodeshift`, ts-morph, `ruff --fix`, `@next/codemod`, `types-react-codemod`), then inspect `git diff --stat` + sample diffs.
- **Judgement edits:** `patch` per file (`code/precise-edits`).
- Run a fast check after each group (`tsc --noEmit`, `python -m compileall -q .`, `cargo check`, affected tests) and commit each green step (recent turns also undo via `file_changes`).

## Fan-out, review & finish
- **Parallel edits:** update shared files (types, config, router) yourself first; fan out disjoint modules via `delegate_task` (`craft/planning`) with owned-file boundaries, new API, check command, and "report changed files". Inspect combined diff + run full suite once.
- **Codebase review (read-only):** 1 `delegate_task`, 3–5 helpers on disjoint areas returning `file:line`, severity, fix → merge ranked list + note uncovered areas.
- **Finish:** re-search for leftover old names, run full typecheck + tests once, report changed file/call-site counts.
