# Vixi Cloud on Hetzner: infrastructure notes

Nothing here is automated yet; this is the intended shape for the first production host.

## Host

- **Server:** one dedicated or cloud server to start, sized by agents awake at once, not
  signed-up users (Sablier stops idle agents). A good start is a CCX33 (8 dedicated vCPU, 32 GB) or
  an AX42 dedicated box. An awake agent uses about 0.3 to 1 GB; the default limit is 2 GB and 1 CPU
  (`VIXI_AGENT_MEMORY_MB`, `VIXI_AGENT_CPUS`). Region: Falkenstein or Nuremberg for EU users,
  Ashburn or Hillsboro for North America.
- **OS:** Ubuntu 24.04 LTS, unattended-upgrades on, Docker Engine from Docker's apt repository with
  the compose plugin. cgroup v2 (default on 24.04).
- **Disk:** agent volumes live in Docker's data root. Put `/var/lib/docker` on the local NVMe, or on a
  Hetzner Volume if the server is a cloud instance that may be resized. Watch free space: every
  user has a volume even while their agent sleeps.
- **gVisor (recommended):** install `runsc`, register it with Docker, set `VIXI_AGENT_RUNTIME=runsc`.
- **Bridge filtering (required, for agent isolation):** keep Docker's default iptables firewall
  backend (not the experimental nftables one), and make bridge traffic pass through iptables:

  ```sh
  echo br_netfilter | sudo tee /etc/modules-load.d/br_netfilter.conf
  echo 'net.bridge.bridge-nf-call-iptables = 1' | sudo tee /etc/sysctl.d/99-vixi-bridge.conf
  sudo modprobe br_netfilter && sudo sysctl --system
  ```

  `agent-firewall` checks both and refuses to start otherwise. It keeps one jump first in
  `DOCKER-USER` (agent to agent) and one first in `INPUT` (agent to host). Host firewall tools that
  rewrite `INPUT` (ufw, firewalld reloads, `iptables-restore` of a saved rule set) are fine: the
  jumps come back within 15 s. Don't flush these chains by hand, because that leaves a gap of up to
  15 s.

## Network and firewall

- Hetzner Cloud Firewall (or nftables): inbound TCP 22 (from your IPs only), 80 and 443. Nothing
  else: Postgres, LiteLLM, Sablier and agents have no published ports.
- SSH: keys only, no root login, `fail2ban` optional.
- Docker publishes 80/443 through its own iptables rules, which bypass `ufw`; use the Hetzner
  firewall, not ufw, as the outer wall.
- IPv6: give the host an AAAA for `app`, `models` and `*.agents` too, or none at all.

## DNS and TLS (Cloudflare)

- Records (proxy **off**, DNS only): `app`, `models`, `*.agents` → the server's IPv4 (and IPv6).
- Traefik obtains one Let's Encrypt certificate for `<domain>`, `*.<domain>` and
  `*.agents.<domain>` with the DNS-01 challenge. Create an API token limited to *Zone → DNS → Edit*
  on that zone and set `CF_DNS_API_TOKEN`; it is the only Cloudflare credential on the host.
- Keep the marketing site (`tavix.dev`, `www`) wherever `vixi/site` is hosted.

## Storage and backups

- **Cloudflare R2** bucket (for example `vixi-backups`, location hint near the server) with an R2
  API token scoped to that bucket (Object Read & Write). Restic writes agent snapshots under
  `agents/`; add a lifecycle rule only if restic's own pruning is not enough.
- **Postgres dump:** daily `pg_dump` of every database, restic-encrypted to R2 under
  `vixi-postgres/`, restore-tested weekly by systemd timers (`backup/`, see README.md).
- **Hetzner snapshots/backups** of the server are a cheap extra layer, not a substitute: they are
  crash-consistent and live in the same provider.

## Secrets

- `.env` (mode 600, owned by root) holds every secret. Keep a copy in the team password manager.
- Provider keys: Anthropic and Google keys with spend limits set at the provider as a backstop to
  LiteLLM's per-user budgets.

## Mail

- Resend: verify the sending domain (SPF, DKIM, DMARC records in Cloudflare) and create an API key
  with sending access only.

## Monitoring (first steps)

- Uptime checks on `https://app.<domain>/api/health` and `https://models.<domain>/v1/models` (expect 401).
- `docker compose logs` shipped somewhere searchable; Traefik access logs drop headers by default.
- Disk and memory alerts on the host; LiteLLM spend per day from its database.

## Scaling later

One host keeps the design simple: the provisioner talks to the local Docker socket. Beyond one
host, run agents on worker hosts (each with its own provisioner bound to a host id, Traefik routes by
label through a shared provider, e.g. Redis or Consul) and move Postgres to a managed or dedicated
instance. Nothing in the API or the agents' configuration has to change for that.
