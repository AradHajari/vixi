# Security model of a self-hosted install

Every user gets a sandbox: a container where the agent runs commands. Treat code in a sandbox as untrusted.

## What the kit sets up

| Network | Who is on it | Purpose |
|---|---|---|
| `front` | caddy, web, control, edge, gateway | Public traffic. Only Caddy publishes ports (on 127.0.0.1 unless you set a domain). |
| `data` | postgres, redis, control, edge, model-proxy | Internal, no internet. |
| `docker` | control, docker-proxy | Internal. Control never mounts the Docker socket. |
| `files` | files, gateway | Internal, no internet. |
| `app` | control, edge, model-proxy, ollama, gateway | Service to service, and outbound internet. |
| `sandbox` | sandboxes, gateway, canary | The only network of a sandbox. |

Docker does not keep these networks apart everywhere. OrbStack routes between them, `internal` ones included. Nowhere
does Docker alone keep a container from its neighbours or from the host. So the kit does not rely on it.

## The sandbox firewall

Every sandbox has its own nftables rules, in its own network namespace. They are set and tested before anything in the
sandbox runs, at every start and every wake. The kit always turns this on.

**Allowed:** the gateway's four ports (8080, 8081, 4000, 8700), Docker's DNS, and the public IPv4 internet. The gateway
forwards a short list of routes (`caddy/Caddyfile.gateway`), and each one still needs the sandbox's own credentials.

**Blocked, for TCP, UDP and everything else:** all private, shared, link-local, loopback, multicast and reserved IPv4
ranges, Docker networks outside them, and all IPv6. That covers the install's own services, other sandboxes, the host's
private addresses, `host.docker.internal`, your local network and cloud metadata (169.254.169.254).

**How it works.** `docker-proxy` does all of this itself. Control has no call for it.
1. A helper sets the rules: this install's own control image, by id, with only `NET_ADMIN`, in that one namespace, for
   about a second. A sandbox never has `NET_ADMIN` or `NET_RAW`, so it cannot change the rules.
2. A container without any capability, under the sandbox's own runtime, tries real TCP and UDP connections from that
   namespace. The gateway must answer. Nothing else may, and a refused connection counts as reached.
3. Trusted containers outside any sandbox try the same targets. A target that does not answer them is not counted as
   tested. Postgres, Redis, docker-proxy and the `canary` service (a neighbour of every sandbox, over TCP and UDP) must
   answer, or the sandbox does not start. The canary records the UDP packets it gets, so one that gets no reply counts too.

If any step fails, the sandbox does not start, and the reason is in `./vixi-ctl.sh logs docker-proxy`. A result is never
used for another namespace. `./vixi-ctl.sh doctor` runs the same test on a throwaway namespace and lists what it could not
test.

`docker-proxy` compares running sandboxes with the current rules every 10 seconds. If the gateway's address changes, they
lose the gateway until then (4 seconds in our test) and gain nothing. If `docker-proxy` restarts, it sets the rules again
on every running sandbox, and stops one whose rules it cannot confirm (within 16 seconds in our tests). The rules are in
the sandbox's namespace, so flushing the host's firewall does not touch them. Someone with root on the host can still
remove them, and `docker-proxy` notices only when it next sets them.

| | runc (the default) | gVisor |
|---|---|---|
| Rules | input and output | outgoing only, at the network device |
| Needs | nftables in the kernel | nftables and Linux 5.16 or newer |
| DNS | Docker's resolver (127.0.0.11) | port 53 of exactly the resolvers Docker gives a new container |

With gVisor, rules at the input and output hooks filter nothing, because gVisor uses the network device directly. Its
incoming packets cannot be filtered there either. Another container on the default bridge that has no such rules can send
a UDP packet into a sandbox (TCP connections fail, because replies cannot leave). A sandbox cannot send one. Run nothing
else on that bridge. Any other runtime is refused. If Docker's own DNS settings (`dns` in `daemon.json`) name a private
resolver, port 53 of exactly that address is allowed with runc too.

**What we tested:** real installs with chat, a tool call, DNS, internet access and a sleep and wake, on OrbStack 2.2.5
(runc) and on Docker Engine 29.10.1 on Debian 13 (runc and gVisor). The Debian machine ran on OrbStack's kernel, and
gVisor ran with `--ignore-cgroups`. We flushed the host firewall and restarted Docker on the Debian machine with runc only.
**Not tested:** Docker Desktop, other kernels, x86-64, iptables-legacy, ufw and firewalld, rootless Docker, networks with
IPv6 turned on, and restoring a gVisor checkpoint. The test before each start runs on those too, so a sandbox it finds
open does not start.

`docker-proxy` holds the Docker socket, so it is the most sensitive container. It accepts only control's token, only
this install's sandboxes and only the sandbox image. Its network is shared only with control.

## What the firewall does not cover

- **Sending data out.** A sandbox can reach the whole public internet, so code in it can send out anything it can read.
  DNS lookups can carry data too.
- **The server's own public address.** It is part of the public internet, so services listening on it can be reached like
  any other. Add it to `.env`, then run `./vixi-ctl.sh up`: `SANDBOX_BLOCK=203.0.113.10/32` (a comma list of IPv4 ranges).
- **Kernel exploits**, unless you use gVisor ([GVISOR.md](GVISOR.md)).

So, before you let people you do not fully trust use your server:

1. Run Vixi on its own machine, with nothing else on it.
2. Give that machine no cloud role, or require metadata tokens with a hop limit of 1 (IMDSv2 on AWS).
3. Limit what listens on its public address, and set `SANDBOX_BLOCK`.
4. Use gVisor.
5. Run `./vixi-ctl.sh doctor` after you install, upgrade, or change Docker or the kernel.

## HTTPS

Without a domain, Vixi listens on 127.0.0.1 only. Do not open the port to a network without HTTPS: passwords and tokens
would travel unencrypted. Use `--domain`, or `--public-url` behind your own HTTPS proxy. Behind your own proxy, set
`VIXI_TRUSTED_PROXIES` in `.env` to the address Caddy sees it connect from (often the Docker network's gateway), so that
rate limits and login records use the visitor's address.

Besides the app, Caddy serves `/llm/`: the model routes of the gateway (port 4000 above), for computers that run the agent
with `vixi-node`. Every call needs a user's own model key; LiteLLM's admin API is not reachable there.
