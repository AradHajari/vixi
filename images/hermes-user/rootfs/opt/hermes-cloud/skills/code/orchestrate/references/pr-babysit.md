# PR babysit

When the user asks to watch a PR until it is green.
1. `gh pr view N --json statusCheckRollup,reviewDecision,mergeable` and `gh pr checks N`.
2. A failing check: read its log (`gh run view --log-failed`), fix on the PR branch (yourself or delegate with a worktree on that branch), run the same check locally, push only when the user allowed pushing.
3. Review comments: answer or fix each, one commit per concern; never resolve a thread you did not address.
4. Conflicts: rebase or merge the base in (code/projects-git), rerun checks.
5. Stop and report when green, when blocked on a human, or after 3 fix rounds. Never merge or force-push unless the user said to.
For repeating checks, use an automation instead of waiting in the chat.
