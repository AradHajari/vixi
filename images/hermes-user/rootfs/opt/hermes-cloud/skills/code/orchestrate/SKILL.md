---
name: code-orchestrate
description: "Choose who codes: you, the user's Claude Code or Codex, or agents in parallel worktrees; plan, review, merge. Honors project agent switches."
triggers: ["use claude code for this", "run codex on my repo", "split this across agents", "have agents work in parallel", "refactor the whole repo", "review this PR", "babysit my PR", "plan this then build it", "rewind to before that change", "which agent should do this", "delegate this coding task"]
tools: [code_delegate, code_run, nodes_list, node_run, todo_list, terminal]
related: [code-workflow, code-claude-code-codex, code-projects-git, code-undo, craft-verify]
version: 1.1.0
---
# Orchestrate coding work

Match ceremony to size:
- **Small** (question, snippet, 1-file fix, script, data, command): do it yourself (`code/workflow`); quote run output; no plan/worktree.
- **Bounded (<10 files):** yourself—or `code_delegate` if user named an agent or project default ≠ Vixi.
- **Deep refactor/migration/long run (any length: no timeout):** plan, then ONE `code_delegate` (Claude Code: multi-file reasoning; Codex: fast patches/tests; Gemini CLI: big context). It runs in the background; you are woken with its report or its question (`code/claude-code-codex`).
- **Independent parts (UI+API+tests, N repos):** parallel `code_delegate` calls (one per part, same reply) with `worktree: true` and disjoint files; merge when all are woken back.

## Hard rules
- Project agent switches are law: on disabled-agent refusal, pick an allowed agent or code yourself; never bypass via `node_run claude ...`. Default to project agent/model.
- Delegate only if computer is online (`nodes_list`) with that agent; else say so in 1 line and code yourself.
- Announcing a handoff = making the `code_delegate` call in that reply. Never end a turn on "handing it off now" without it.
- Every delegation takes a 1-line `why` (card shows agent, why, cost/"not reported", result, worktree). Non-git folders: never force `git init`; checkpoint (`code/undo`) and split by disjoint files.

## Big-work loop
1. **Plan:** `PLAN.md` (goal, steps, proving check) → `references/plan-build.md`.
2. **Build:** brief = goal, owned files, constraints, check, "report what you changed".
3. **Verify & merge:** inspect diffs, run check, merge one branch at a time re-checking each (conflicts: `code/projects-git`), clean up worktrees, report outcome/who/checks/unverified.

Refs (`skill_find(path="code/orchestrate", file=...)`): `references/plan-build.md`, `references/review.md`, `references/pr-babysit.md`, `references/checkpoints.md`.
