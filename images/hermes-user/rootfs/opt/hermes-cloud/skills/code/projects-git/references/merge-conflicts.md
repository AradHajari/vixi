# Merge conflicts as a card

On the branch `git merge <base>`; on conflict read `git log --oneline --graph -n 20 <base> <branch>` and `git diff --name-only --diff-filter=U` and the files, then ui_show one card (glyph github, state Conflict, tone warning): a commit_graph (a lane per branch, the merge commit pending) plus one diff node per conflicting file (one hunk per <<<<<<< block: ours = HEAD, theirs = the other side), actions Resolve (primary) and Merge (destructive, hold, consent "Merge <branch> into <base> in <repo>", disabled).
- On Resolve: ui_update → Resolving, write each hunk exactly as chosen (ours, theirs, both = ours then theirs, edit = the given lines), git add + git commit, ui_update → Resolved with Merge enabled.
- On Merge: ui_update → Merging, run the merge (`git checkout <base> && git merge --no-ff <branch>`, or `gh pr merge`), then ui_update → Merged, done: true.

