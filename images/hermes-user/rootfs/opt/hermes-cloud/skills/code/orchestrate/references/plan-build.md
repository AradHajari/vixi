# Plan, then build

Use for work that spans many files or agents. Skip for anything small.

1. Read AGENTS.md/CLAUDE.md, the README top, and the project memory. `search_files` and `code_outline` to find the area.
2. Write `PLAN.md`: goal in one line, numbered steps (each names its files), the exact command that proves it (`pytest -q`, `npm test`, `./run.sh`), risks. Mirror the steps in `todo_list`.
3. Show the plan in 5 lines or fewer and go, unless a step is destructive, costs money, or the goal is ambiguous: then ask once.
4. Split only where the parts touch different files. Each part's brief carries: goal, files it may touch, files it must not, the check, the branch name. Name the order of merging.
5. Delegate with `worktree: true` per part, in one turn so they run side by side. Do not poll: each card returns when its agent ends.
6. Tick the plan as parts land. A part that fails its check goes back to the same agent once with the failing output; after that do it yourself.
7. Finish with the whole check run on the merged result.
