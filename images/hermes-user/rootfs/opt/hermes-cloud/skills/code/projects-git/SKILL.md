---
name: code-projects-git
description: "Project folders and git on your cloud computer: new projects, commits as history, cloning repos, GitHub with the user's consent, handing code back."
triggers: ["start a new project", "clone my repo", "commit the changes", "push it to github", "create a branch", "show the git log", "download the code", "push my branch", "give me the project as a zip", "init a git repo"]
tools: [github_git, terminal, share_file, connected_api]
related: [code-workflow, code-undo, accounts-code-hosting, files-share]
version: 1.0.3
---
# Projects and git

## Layout & commits
- One folder per project in `~/workspaces/<short-name>` (reuse existing via `ls ~/workspaces`; no loose files in `~`/`/tmp`).
- New project: `git init -b main`, `.gitignore` (`node_modules`, `.venv`, `dist`, `build`, `.env`, `*.log`), short README, initial commit, and current `AGENTS.md` (stack, run/test/build, conventions, decisions).
- Commit green checkpoints (`git config user.name "Vixi" && git config user.email "vixi@localhost"` if unset). Confirm before rewriting pushed history, deleting branches, or `reset --hard`/`clean -fd` over others' work.
- Secrets live in gitignored `.env`/env vars—never code/commits/logs/chat; don't read `.env` unasked; scan `git diff --cached` first.
- Merge conflicts: live card recipe in `skill_find(path="code/projects-git", file="references/merge-conflicts.md")`.

## GitHub (`github_git`) & export
Terminal git has no GitHub auth—use `github_git` for clone/pull/fetch/push (never ask for tokens).
- Public: `git clone --depth 1 https://github.com/owner/repo`. Private: `github_git {action: "clone", repo: "owner/name"}` → `~/workspaces/<name>`. On `not_connected`/`needs_access`, say 1 line, end turn, retry on `[connection github]`.
- Push only when asked: `git switch -c vixi/<slug>`, commit, `github_git {action: "push", path, set_upstream: true}`.
- PR: `connected_api` `POST /repos/{owner}/{repo}/pulls`. New repo: confirm name/visibility → `POST /user/repos {name, private: true}` → add remote → push. Issues/reviews: `accounts/code-hosting`.
- Export clean zip: `git archive -o ~/workspaces/app.zip HEAD` → `share_file`.
