#!/bin/sh
# Keeps agent containers from reaching each other on the shared agents bridge.
#
# All agents share one Docker bridge (interface $BRIDGE). Docker's own inter-container switch
# (icc) is all-or-nothing: off, it would also cut Traefik and LiteLLM off from the agents. So we
# filter traffic that stays on that bridge in DOCKER-USER, the chain Docker reserves for the
# operator and never flushes, which it evaluates before its own rules:
#
#   bridge -> bridge, established/related           allowed (replies)
#   from or to the edge ($EDGE_IP)                    allowed (routing in, OIDC calls out)
#   to the model proxy ($LITELLM_IP:$LITELLM_PORT)    allowed
#   anything else bridge -> bridge                    dropped (agent <-> agent)
#
# Traffic leaving the bridge (DNS, the internet) is untouched. The rules live in their own chain,
# VIXI-AGENTS, replaced atomically; a single jump to it is kept first in DOCKER-USER. The loop
# re-applies them, so a firewall reload, a Docker restart or a reboot heals within $INTERVAL s.
set -eu

BRIDGE="${VIXI_AGENTS_BRIDGE:-vixi-agents0}"
EDGE_IP="${VIXI_EDGE_IP:-172.30.0.2}"
LITELLM_IP="${VIXI_LITELLM_IP:-172.30.0.3}"
LITELLM_PORT="${VIXI_LITELLM_PORT:-4000}"
INTERVAL="${VIXI_FIREWALL_INTERVAL:-15}"
CHAIN=VIXI-AGENTS

log() { echo "[vixi-agent-firewall] $*"; }

# Use the iptables flavour (nft or legacy) that holds Docker's chains on this host.
pick_iptables() {
  for ipt in iptables-nft iptables-legacy; do
    if command -v "$ipt" >/dev/null 2>&1 && "$ipt" -w -S DOCKER-USER >/dev/null 2>&1; then
      echo "$ipt"
      return 0
    fi
  done
  return 1
}

rules() {
  cat <<EOF
*filter
:$CHAIN - [0:0]
-A $CHAIN -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN
-A $CHAIN -s $EDGE_IP -j RETURN
-A $CHAIN -d $EDGE_IP -j RETURN
-A $CHAIN -d $LITELLM_IP -p tcp --dport $LITELLM_PORT -j RETURN
-A $CHAIN -j DROP
COMMIT
EOF
}

apply() {
  ipt="$1"
  # Declaring the chain in a --noflush restore empties and refills just that chain, atomically.
  rules | "${ipt}-restore" -w --noflush
  jump="-i $BRIDGE -o $BRIDGE -j $CHAIN"
  first=$("$ipt" -w -S DOCKER-USER | sed -n 2p)
  if [ "$first" != "-A DOCKER-USER $jump" ]; then
    # shellcheck disable=SC2086
    while "$ipt" -w -D DOCKER-USER $jump 2>/dev/null; do :; done
    # shellcheck disable=SC2086
    "$ipt" -w -I DOCKER-USER 1 $jump
    log "rules (re)installed with $ipt for bridge $BRIDGE (edge $EDGE_IP, model proxy $LITELLM_IP:$LITELLM_PORT)"
  fi
}

check_bridge_netfilter() {
  v=$(cat /proc/sys/net/bridge/bridge-nf-call-iptables 2>/dev/null || echo missing)
  if [ "$v" != 1 ]; then
    log "FATAL: net.bridge.bridge-nf-call-iptables is '$v'; traffic between containers on one bridge"
    log "       bypasses iptables. Load br_netfilter and set the sysctl to 1 on the host (see INFRA.md)."
    exit 1
  fi
}

check_bridge_netfilter
ipt=$(pick_iptables) || { log "FATAL: no DOCKER-USER chain found (Docker with the iptables firewall backend is required)"; exit 1; }
if [ "${1:-}" = "--check" ]; then
  "$ipt" -w -S DOCKER-USER | sed -n 2p | grep -q -- "-j $CHAIN" && "$ipt" -w -S "$CHAIN" | grep -q -- "-j DROP"
  exit $?
fi
trap 'log "stopping (rules stay in place)"; exit 0' TERM INT
while :; do
  apply "$ipt"
  sleep "$INTERVAL" &
  wait $!
done
