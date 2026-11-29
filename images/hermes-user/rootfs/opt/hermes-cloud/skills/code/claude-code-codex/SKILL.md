---
name: code-claude-code-codex
description: "Only when the user explicitly asks for their own Claude Code or Codex: run it on their paired computer with node_run. Otherwise code yourself."
triggers: ["use claude code for this", "run codex on my repo", "ask claude code to fix it", "use my claude code", "codex exec", "let claude code do it on my laptop"]
tools: [nodes_list, node_run, node_write_file, node_read_file]
related: [computer-files-shell, code-workflow, computer-setup]
version: 1.0.2
---
# The user's Claude Code or Codex (opt-in)

Prefer `code_delegate` (`code/orchestrate`), which enforces project agent switches and renders a card; launching disabled agents via shell is refused. Use this fallback only when explicitly asked for their local Claude Code/Codex (otherwise code yourself in `code/workflow`).

## Steps
1. `nodes_list`: find an online computer with `claude`/`codex` and the project in its workspaces. If offline/missing, say so in 1 line (`computer/setup`) and offer to code in the cloud.
2. Save long briefs (goal, files, constraints, check, "report what you changed") via `node_write_file` to `.vixi-task.md`.
3. `node_run {command, cwd: "<project>", timeout_s: 1800}` (max 3600):
   - Claude Code: `claude -p "$(cat .vixi-task.md)" --permission-mode acceptEdits`
   - Codex: `codex exec --full-auto "$(cat .vixi-task.md)"`
   Short prompts fit inline in escaped single quotes. Timeout auto-backgrounds and notifies on exit—never re-run.
4. Verify via `node_run` (`git status --short && git diff --stat`, tests) + `node_read_file` on key files; remove `.vixi-task.md`. Other local ops: `computer/files-shell`.
