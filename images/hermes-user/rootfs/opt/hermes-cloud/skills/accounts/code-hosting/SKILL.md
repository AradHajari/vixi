---
name: accounts-code-hosting
description: "GitHub or GitLab through connected_api: repos, issues, pull and merge requests, commits, file contents; opening issues, commenting, merging."
triggers: ["my github repos", "open issues in", "pull requests assigned to me", "create a github issue", "comment on the pr", "gitlab merge request", "latest commits on main", "review this pr"]
tools: [connected_api]
related: [accounts-overview, code-projects-git, computer-files-shell]
version: 2.2.2
---
# GitHub (`github`, `api.github.com`)

Edit code in checkout (`code/projects-git`), not API. Starts `github_profile` (public); private repos & writes need `github_repos` (`needs_access`; until on, private repos 404/omit with `note`).

## Read
- `GET /user/repos?sort=updated&per_page=20`, `/repos/{o}/{r}/issues?state=open` (PRs have `pull_request`), `/search/issues?q=is:pr is:open assignee:@me` (or `review-requested:@me`).
- PR: `GET /repos/{o}/{r}/pulls/{n}`, `.../files`, `/commits/{sha}/check-runs`.
- `GET /repos/{o}/{r}/commits?per_page=10`; file (base64): `/contents/{path}?ref=...`.

## Write (confirm text first)
- Issue: `POST /repos/{o}/{r}/issues {"title","body","labels"}`
- Comment: `POST /repos/{o}/{r}/issues/{n}/comments {"body"}`
- Review: `POST /repos/{o}/{r}/pulls/{n}/reviews {"event":"COMMENT","body"}`
- PR: `POST /repos/{o}/{r}/pulls {"title","head","base","body"}`
- Merge (explicit ask only): `PUT /repos/{o}/{r}/pulls/{n}/merge`

## GitLab (`gitlab`, `gitlab.com/api/v4`)
Read/write on from start; `{id}` accepts URL-encoded `group%2Frepo`.
- `GET /projects?membership=true`, `/issues?scope=assigned_to_me`, `/merge_requests?scope=assigned_to_me`, `/projects/{id}/merge_requests/{iid}/changes`.
- `POST /projects/{id}/issues {"title","description"}`, `POST /projects/{id}/merge_requests/{iid}/notes {"body"}`.

## Pitfalls
`404` on visible repo: `github_repos` off or GitHub SSO org needs "Authorize". Search limit ~30/min.
