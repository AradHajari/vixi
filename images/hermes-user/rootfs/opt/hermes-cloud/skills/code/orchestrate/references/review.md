# Review guide

For "review this", a delegate's diff, or a PR.
1. Get the diff: `git diff base...branch` (or `gh pr diff N`); stat first, then each file.
2. Does it do what the task asked, and only that? Flag stray files, formatting churn, deleted tests.
3. Read for: wrong logic and edge cases, error paths, secrets or keys, unsafe shell or SQL, API or schema breaks, missing tests.
4. Run it: tests, type check, lint, the script on real input. Quote the output.
5. Report as a short list ordered by severity: `path:line`, what is wrong, the fix. Say "no issues found" only after steps 2 to 4. Offer to apply the fixes.
Inline comments become composer chips in the app; keep each comment one issue.
