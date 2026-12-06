#!/bin/sh
# Install the Vixi AI computer connector (vixi-node) for the current user and set up a systemd *user* service.
# A re-run replaces the service older versions set up (hermes-node.service) with vixi-node.service and starts it again
# when the old one existed or this computer is already paired. Releases before 0.1.1 only ship the `hermes-node` command.
#
#   HERMES_NODE_WHEEL_URL=https://…/hermes_node-0.1.0-py3-none-any.whl sh install.sh
#   HERMES_NODE_SOURCE=/path/to/python/hermes_node sh install.sh
#   sh install.sh          # default: the GitHub release wheel for HERMES_NODE_VERSION
#
# Env:
#   HERMES_NODE_WHEEL_URL  wheel URL (highest priority)
#   HERMES_NODE_SOURCE     local path or pip spec (e.g. git+https://github.com/<org>/hermes-cloud#subdirectory=python/hermes_node)
#   HERMES_NODE_VERSION    release version for the default URL (default 0.1.0)
#   HERMES_NODE_REPO       GitHub repo for the default URL (default AradHajari/hermes-cloud)
#   HERMES_NODE_NO_SERVICE=1  skip the systemd unit
set -eu

VERSION="${HERMES_NODE_VERSION:-0.1.0}"
REPO="${HERMES_NODE_REPO:-AradHajari/hermes-cloud}"
SPEC="${HERMES_NODE_WHEEL_URL:-${HERMES_NODE_SOURCE:-https://github.com/${REPO}/releases/download/node-v${VERSION}/hermes_node-${VERSION}-py3-none-any.whl}}"

say() { printf '%s\n' "Vixi AI install: $*"; }
die() { printf '%s\n' "Vixi AI install: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] && say "warning: installing as root; the node will run as root. Prefer a normal user."

if command -v uv >/dev/null 2>&1; then
  say "installing with uv tool from ${SPEC}"
  uv tool install --force --python ">=3.11" "${SPEC}"
elif command -v pipx >/dev/null 2>&1; then
  say "installing with pipx from ${SPEC}"
  pipx install --force "${SPEC}"
else
  say "uv not found; installing uv for this user (https://astral.sh/uv)"
  command -v curl >/dev/null 2>&1 || die "need curl (or install uv/pipx yourself)"
  curl -LsSf https://astral.sh/uv/install.sh | sh
  PATH="${HOME}/.local/bin:${PATH}"; export PATH
  uv tool install --force --python ">=3.11" "${SPEC}"
fi

# The 0.1.0 release wheel only has the hermes-node entry point; 0.1.1 and later have both.
BIN="$(command -v vixi-node || command -v hermes-node || true)"
[ -n "${BIN}" ] || BIN="${HOME}/.local/bin/vixi-node"
[ -x "${BIN}" ] || BIN="${HOME}/.local/bin/hermes-node"
[ -x "${BIN}" ] || die "vixi-node not found after install (is ~/.local/bin on PATH?)"
NAME="$(basename "${BIN}")"   # vixi-node, or hermes-node for a 0.1.0 install
say "installed $("${BIN}" --version)"

PAIRED=0
"${BIN}" status 2>/dev/null | grep -Eq '^ *paired: +yes' && PAIRED=1 || true
RESTART=${PAIRED}
STARTED=0

if [ "${HERMES_NODE_NO_SERVICE:-0}" != "1" ] && command -v systemctl >/dev/null 2>&1; then
  UNIT_DIR="${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user"
  mkdir -p "${UNIT_DIR}"
  if [ -f "${UNIT_DIR}/hermes-node.service" ]; then
    systemctl --user disable --now hermes-node.service >/dev/null 2>&1 || true
    rm -f "${UNIT_DIR}/hermes-node.service"
    RESTART=1
  fi
  cat > "${UNIT_DIR}/vixi-node.service" <<EOF
[Unit]
Description=Vixi AI computer connector
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${BIN} run
Restart=on-failure
RestartSec=5
# exit 3 = device revoked: do not restart until you run 'vixi-node login' again. Not paired or revoked at start: run
# waits idle for 'vixi-node login' (VIXI_NODE_SUPERVISED) instead of exiting.
RestartPreventExitStatus=3 2
Environment=PYTHONUNBUFFERED=1
Environment=VIXI_NODE_SUPERVISED=1
NoNewPrivileges=true

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload 2>/dev/null || say "note: could not reach the user systemd instance (no session bus?)"
  say "systemd user unit written to ${UNIT_DIR}/vixi-node.service"
  if [ "${RESTART}" = 1 ]; then
    if systemctl --user enable --now vixi-node 2>/dev/null && systemctl --user restart vixi-node 2>/dev/null; then
      STARTED=1; say "vixi-node is running again (and starts at login)"
    else
      say "note: could not start vixi-node; run: systemctl --user enable --now vixi-node"
    fi
  fi
fi

if [ "${STARTED}" = 1 ]; then
  [ "${PAIRED}" = 1 ] || say "next: ${NAME} login   (approve the code in the Vixi AI app)"
  exit 0
fi

if [ "${PAIRED}" = 1 ]; then
  if [ "${HERMES_NODE_NO_SERVICE:-0}" != "1" ] && command -v systemctl >/dev/null 2>&1; then
    say "already paired; start it with: systemctl --user enable --now vixi-node"
  else
    say "already paired; start it with: ${BIN} run"
  fi
  exit 0
fi

cat <<EOF

Next:
  ${NAME} login                                # add --api <url> for a self-hosted server
  ${NAME} workspaces add ~/code
  systemctl --user enable --now vixi-node        # start now and at login
  loginctl enable-linger "\$USER"                 # optional: keep running while logged out
EOF
