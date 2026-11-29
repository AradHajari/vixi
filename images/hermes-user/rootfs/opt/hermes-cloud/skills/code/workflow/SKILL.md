---
name: code-workflow
description: "Any coding task on your cloud computer: build, change or fix code, scripts and apps. The loop: understand, plan, read, edit with tools, check, report."
triggers: ["build me an app", "write a script that", "add a feature to my project", "add a button to my app", "fix this bug in my code", "refactor this function", "write a function that", "code this for me", "implement this", "change the code so", "write tests for", "should I rewrite or patch this"]
tools: [todo_list, read_file, search_files, code_outline, patch, write_file, terminal]
related: [code-precise-edits, code-run-preview, code-debugging, code-projects-git, craft-verify]
version: 1.0.3
---
# Coding workflow

Cloud computer (`node`, `pnpm`, `python`, `uv`, `gcc`, `git`, `rg`, headless browser) rooted at `~/workspaces`. Multi-agent or local Claude Code/Codex → `code/orchestrate`.

## Loop
1. **Scope:** ask only if a wrong guess wastes real work; else pick a default and state it.
2. **Plan (3+ steps):** write `PLAN.md` (goal, checkboxes, proving check), mirror in `todo_list`, check off progress (state lives in files + `git log`).
3. **Read first:** `AGENTS.md`/`CLAUDE.md` + README top, then `search_files`, `code_outline`, ranged `read_file` (`code/big-files`). Batch reads; check unfamiliar APIs (`code/docs`).
4. **Edit via tools:** `patch` / `write_file` (`code/precise-edits`), never dump code in chat; stay scoped and match conventions.
5. **Verify live:** run real checks (tests, `tsc --noEmit`, browser flow, `curl`, real input, prod-like config); background long runs (`code/run-preview`); quote output.
6. **Report:** outcome first, `path:line`, checks run, unverified items; `share_file` outputs (`code/undo`).

## Rules
- Minimal design; delete dead code. Know the proving command before coding; add a regression test per bug fix.
- Quiet flags (`-q`), `rg` filters (no piping to head/tail); re-read only after failed patches.
- Fix root causes + siblings (`code/debugging`); rewrite broken designs instead of stacking guards. Stop after ~3 failed attempts on one error. Commit checkpoints; push only when asked (`code/projects-git`).
