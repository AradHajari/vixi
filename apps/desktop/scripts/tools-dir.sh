#!/bin/sh
# the tools folder beside the repo (pinned cua-driver, python, uv), from any checkout or worktree of the repo; VIXI_TOOLS overrides.
if [ -n "${VIXI_TOOLS:-}" ]; then echo "$VIXI_TOOLS"; exit 0; fi
common=$(cd "$(dirname "$0")" && git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || common=
d=${common:+$(dirname "$(dirname "$common")")/tools}
[ -n "$d" ] && [ -d "$d" ] || d="$HOME/.hermes/tools"
echo "$d"
