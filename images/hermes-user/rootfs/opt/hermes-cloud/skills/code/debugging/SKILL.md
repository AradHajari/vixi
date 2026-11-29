---
name: code-debugging
description: "A bug, exception, failing test or wrong output in code: reproduce, read the real error, narrow it down, failing test first, fix the root cause, check siblings."
triggers: ["my code throws an error", "this test is failing", "why does this return undefined", "here is the stack trace", "it crashes when", "the build fails", "debug this code", "TypeError in my script", "wrong output from my function", "it worked yesterday and now it doesn't"]
tools: [terminal, read_file, search_files, code_outline, patch]
related: [code-workflow, fix-loop, code-docs, code-projects-git]
version: 1.0.2
---
# Debugging

1. **Reproduce:** run the failing command/test or build a minimal repro—no fix is proven without one.
2. **Read the real error:** start at the topmost project frame, not library internals. Search logs with `search_files {pattern: "ERROR|Traceback", path: "app.log", context: 15}`. UI bugs: check dev-server output + browser console (`code/ui`). API errors: check installed source/types (`code/docs`).
3. **Isolate:** test 1 hypothesis at a time with cheap probes (print, `python -c`, assert); remove probes after. Regressions: `git log --oneline -15`, `git diff HEAD~3 -- path`, `git bisect run <cmd>`. Check env (versions, env vars, cwd, `.next`/`__pycache__`/`dist` caches).
4. **Failing test first:** write a test that reproduces the bug and watch it fail.
5. **Fix root cause:** fix where state/data breaks, never mask with blanket `try/except`, sleeps, or retries.
6. **Verify & sweep:** pass the test + nearby suite, then fix sibling call sites / copy-pasted logic.

Report cause (`path:line`), fix, and proof. After ~3 evidence-backed attempts with no progress, stop and report findings, ruled-out causes, and next steps.
