#!/bin/sh
# Check the shipped capability tree (docs/skills-tree-spec.md): strict frontmatter, size caps, unique names, valid
# `related` links (skills.lint), then the finder's quality and speed on the tuning eval set (tests/skill_find_eval.py:
# exit 1 under 90 % top-1 / 98 % top-3). Run from anywhere: lint-skills.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
plugin="$here/../../python/hermes_cloud/hermes_cloud/hermes_plugin"
python3 - "$plugin" "$here/rootfs/opt/hermes-cloud/skills" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
import skills
problems = skills.lint(__import__("pathlib").Path(sys.argv[2]))
print("\n".join(problems) or "capability tree: lint ok")
sys.exit(1 if problems else 0)
PY
python3 "$here/tests/skill_find_eval.py" >/dev/null && echo "skill finder: eval ok"
