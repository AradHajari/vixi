# Tiny host-network helper that keeps agents from reaching each other (see the script).
FROM alpine:3.22
RUN apk add --no-cache iptables iptables-legacy
COPY --chmod=0755 vixi-agent-firewall.sh /usr/local/bin/vixi-agent-firewall
ENTRYPOINT ["/usr/local/bin/vixi-agent-firewall"]
