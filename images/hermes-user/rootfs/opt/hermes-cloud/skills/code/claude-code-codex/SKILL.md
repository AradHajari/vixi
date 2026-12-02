---
name: code-claude-code-codex
description: "The user's own coding agents (Claude Code, Codex, Gemini CLI, OpenCode, Cursor, Antigravity) on their computer: start with code_delegate, follow with code_run."
triggers: ["use claude code for this", "run codex on my repo", "ask claude code to fix it", "use my claude code", "use gemini cli", "let claude code do it on my laptop", "hand it to claude code", "use my subscription"]
tools: [code_delegate, code_run, nodes_list]
related: [code-orchestrate, code-workflow, computer-setup]
version: 2.0.0
---
# The user's coding agents (their own subscription)

Always `code_delegate`, never `claude`/`codex`/`gemini` through `node_run` or the terminal (refused: no login, no card, no approvals).

## Launch
- Say "handing it to Claude Code" only in a reply that makes the `code_delegate` call. The call returns in seconds; the agent then works in the background on the user's computer for as long as it needs (hours are fine: no timeout, it survives the app closing and Vixi restarting).
- `task` = the whole brief: goal, input files (absolute paths on that computer), output file(s), constraints, the check to run, "finish with a short report". `why` = a 3-8 word title.
- One big job → one run. Don't split for speed unless the parts are truly independent; then one call per part on disjoint files (`worktree: true` in a git repo), and merge after.
- After the call: tell the user in one line that it started and what it will deliver, then end your turn (or keep doing other parts). Don't poll.

## While it runs
- You're woken with a `[VIXI WAKE]` when it finishes (a compact report: outcome, time, cost on their plan, files changed) or when it asks you something.
- Its question: answer with `code_run(action="answer", id, text)`. If only the user can decide, ask them first.
- Steer it mid-run: `code_run(action="send", id, text)`. Progress: `code_run(action="status")`. Stop: `code_run(action="stop")`.
- The user asks "how long / is it running?": `code_run(action="status")`, then answer from it.

## After
- Verify before claiming success: read the diff or output file, run the check. Report what changed, where, and what was verified.
- Need detail beyond the report: `code_run(action="log", id)` (paged). Follow-up work on the same files: `code_run(action="send")` continues the same session.

Not connected or switched off: the refusal says what to tell the user (Connections > AI subscriptions). Then do the work yourself.
