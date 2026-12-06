#!/bin/sh
# Run the proof on the Linux build host (docker context worker1; CTX=orbstack runs it on the laptop) and remove the image afterwards.
#   python/hermes_node/scripts/xplat-linux-proof/run.sh          # node end to end: every line starts with ##
set -eu
here=$(cd "$(dirname "$0")" && pwd); ctx=$(mktemp -d)
cp "$here/Dockerfile" "$here/probe.py" "$here/e2e.py" "$here/desktop.sh" "$ctx/"
rsync -a --exclude .venv --exclude __pycache__ --exclude .pytest_cache --exclude tests "$here/../../" "$ctx/hermes_node/"
docker --context "${CTX:-worker1}" build -q -t vixi-xplat-proof:tmp "$ctx" >/dev/null
docker --context "${CTX:-worker1}" run --rm --memory 1g --cpus 1 -e PROBE="${PROBE:-0}" vixi-xplat-proof:tmp || true
docker --context "${CTX:-worker1}" rmi vixi-xplat-proof:tmp >/dev/null
rm -rf "$ctx"
