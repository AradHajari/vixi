# Checkpoints and rewind

- Before a big change in a folder with no git, take a checkpoint (the project's checkpoint action, or copy to `.vixi-checkpoints/`); never `git init` unasked. In git, commit a clean checkpoint on a branch.
- Rewind to before a change: git `git restore` or `git reset --hard <sha>` only after asking when work would be lost; the Files changed card Undo reverts one turn (code/undo).
- Edit from here: the user picks an earlier message; continue from that state, treat later changes as discarded, and re-verify.
- A delegated agent that went wrong: remove its worktree (`git worktree remove --force`) and branch; nothing else is touched.
