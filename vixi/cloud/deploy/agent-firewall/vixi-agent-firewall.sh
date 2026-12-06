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
# Agents must not reach the host itself either (sshd, anything bound to 0.0.0.0 or to the bridge
# gateway): packets from the bridge addressed to the host go through INPUT, not FORWARD, so a
# second chain, VIXI-AGENTS-INPUT, is jumped to first from INPUT for `-i $BRIDGE`:
#
#   established/related (replies to host-initiated connections)   allowed
#   anything else from an agent to the host                        dropped
#
# Agents need nothing from the host: Docker's DNS server is 127.0.0.11 inside each container's
# own network namespace, and the edge and the issuer are reached at Traefik's bridge address
# (extra hosts), not through a published port.
#
# Traffic leaving the bridge (DNS upstreams, the internet) is untouched. Each chain is replaced
# atomically and a single jump to it is kept first in its parent chain. The loop re-applies them,
# so a firewall reload, a Docker restart or a reboot heals within $INTERVAL s.
set -eu

BRIDGE="${VIXI_AGENTS_BRIDGE:-vixi-agents0}"
EDGE_IP="${VIXI_EDGE_IP:-172.30.0.2}"
LITELLM_IP="${VIXI_LITELLM_IP:-172.30.0.3}"
LITELLM_PORT="${VIXI_LITELLM_PORT:-4000}"
INTERVAL="${VIXI_FIREWALL_INTERVAL:-15}"
CHAIN=VIXI-AGENTS
INPUT_CHAIN=VIXI-AGENTS-INPUT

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
:$INPUT_CHAIN - [0:0]
-A $INPUT_CHAIN -m conntrack --ctstate RELATED,ESTABLISHED -j RETURN
-A $INPUT_CHAIN -j DROP
COMMIT
EOF
}

# Keep exactly one `-j target` jump, first in `parent`, for the given match.
ensure_first() {
  ipt="$1" parent="$2" target="$3"
  shift 3
  first=$("$ipt" -w -S "$parent" | sed -n 2p)
  if [ "$first" != "-A $parent $* -j $target" ]; then
    while "$ipt" -w -D "$parent" "$@" -j "$target" 2>/dev/null; do :; done
    "$ipt" -w -I "$parent" 1 "$@" -j "$target"
    log "jump to $target (re)installed first in $parent with $ipt"
  fi
}

apply() {
  ipt="$1"
  # Declaring the chain in a --noflush restore empties and refills just that chain, atomically.
  rules | "${ipt}-restore" -w --noflush
  ensure_first "$ipt" DOCKER-USER "$CHAIN" -i "$BRIDGE" -o "$BRIDGE"
  ensure_first "$ipt" INPUT "$INPUT_CHAIN" -i "$BRIDGE"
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
  "$ipt" -w -S DOCKER-USER | sed -n 2p | grep -q -- "-j $CHAIN\$" \
    && "$ipt" -w -S "$CHAIN" | grep -q -- "-j DROP" \
    && "$ipt" -w -S INPUT | sed -n 2p | grep -q -- "-j $INPUT_CHAIN\$" \
    && "$ipt" -w -S "$INPUT_CHAIN" | grep -q -- "-j DROP"
  exit $?
fi
trap 'log "stopping (rules stay in place)"; exit 0' TERM INT
while :; do
  apply "$ipt"
  sleep "$INTERVAL" &
  wait $!
done
