// Sandbox firewall of the docker policy proxy (SANDBOX_FIREWALL=1, always on in the self-hosting kit; off = no change).
//
// Docker does not keep networks apart on every host (OrbStack routes between bridges, `internal` ones too), and nowhere
// does it keep a container from its neighbours on one bridge or from the host. So each sandbox's network namespace gets
// its own nftables rules BEFORE the sandbox starts, whatever the host does:
//   - the namespace belongs to the holder (hermes-n-<id>); the sandbox joins it without NET_ADMIN or NET_RAW;
//   - the proxy itself (never control) runs a helper in it: this proxy's own image by id, NET_ADMIN only, under a second;
//   - then a probe without any capability, under the sandbox's own runtime, tries real TCP and UDP from that namespace.
//     The gateway must answer and nothing internal may (a refused connection counts as reached: the packet got there);
//   - then trusted probes outside any sandbox confirm the same targets answer, so a service that is down proves nothing.
// Any error = the start is refused. Control has no call for any of this; its inputs never reach a helper. A result is
// never used for another namespace: every start tests its own, and the holder cannot restart in between (exclusive()).
//
// The rules depend on the runtime dockerd recorded on the sandbox (control cannot choose it; an unknown one is refused).
// runc: inet input/output hooks. runsc (gVisor): the netdev egress hook of eth0, because gVisor sends packets straight to
// the device, past the output hook (seen: every blocked target was reachable). Egress hooks need Linux 5.16, which is why
// runc does not use them too; on an older kernel the load fails, so the start is refused. gVisor also takes eth0's address
// out of the namespace it joins: after its probe, a helper puts the same address back (the rules stay on the device).
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import { createServer } from "node:net";
import { hostname } from "node:os";

type J = Record<string, any>;
export interface UpstreamReply { status: number; body: Buffer }
export type UpstreamCall = (method: string, path: string, body?: Buffer, headers?: Record<string, string>, timeoutMs?: number) => Promise<UpstreamReply>;

export interface FirewallOptions {
  /** The sandbox network (INSTANCE_NETWORK). */
  network: string;
  /** The gateway's address when it is not a container on that network (gVisor layout: the docker0 address). */
  gatewayAddr?: string;
  /** More IPv4 ranges to block, e.g. the server's own public address. */
  block?: string[];
  /** This proxy's container (default: the hostname, which Docker sets to the container id). */
  self?: string;
  /** How often running sandboxes are compared with the current rules; 0 = never (tests). Default 10 s. */
  reconcileMs?: number;
}

/** The gateway's ports (deploy/caddy/Caddyfile.gateway). */
export const GATEWAY_PORTS = [8080, 8081, 4000, 8700];
/** The `canary` service (TCP and UDP): a neighbour on the sandbox network that no sandbox may reach. */
export const CANARY_PORT = 7777;
/** Everything in IPv4 that is not the public internet. 0/8 holds OrbStack's host.docker.internal. IPv6 is dropped whole. */
export const BLOCKED = ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
  "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4"];
/** Services control talks to: confirmed from its namespace. The first three must be, or nothing may start. */
const MUST_CONFIRM = ["postgres", "redis", "docker-proxy"];
const PROBE_PORTS: Record<string, number> = { postgres: 5432, redis: 6379, "docker-proxy": 2375, control: 8080, edge: 8080, web: 8080, "model-proxy": 4000, caddy: 80, files: 8700, ollama: 11434 };

const octets = (s: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split(".").every((n) => Number(n) <= 255);
export const isIp4 = (s: unknown): s is string => typeof s === "string" && octets(s);
export const isCidr4 = (s: unknown): s is string => {
  if (typeof s !== "string") return false;
  const [ip, len, more] = s.split("/");
  return more === undefined && octets(ip ?? "") && (len === undefined || (/^\d{1,2}$/.test(len) && Number(len) >= 1 && Number(len) <= 32));
};

const num = (ip: string) => ip.split(".").reduce((a, n) => a * 256 + Number(n), 0);
/** `cidr` lies inside one of BLOCKED already. */
export const covered = (cidr: string) => BLOCKED.some((b) => {
  const [bi, bl] = b.split("/") as [string, string], [ci, cl = "32"] = cidr.split("/") as [string, string?];
  return Number(cl) >= Number(bl) && Math.floor(num(ci) / 2 ** (32 - Number(bl))) === Math.floor(num(bi) / 2 ** (32 - Number(bl)));
});

export interface RuleInput { gateway: string; dns: string[]; block: string[] }
export type Runtime = "runc" | "runsc";
export type RuleMode = "inet" | "netdev";
const modeOf = (rt: Runtime): RuleMode => rt === "runc" ? "inet" : "netdev";

/** The whole ruleset as one nft transaction: it replaces the previous one at once, or fails and leaves it. */
export function firewallRules(mode: RuleMode, r: RuleInput): string {
  // Every value goes into an nft script: nothing but plain IPv4 may get this far.
  if (!isIp4(r.gateway) || !r.dns.every(isIp4) || !r.block.every(isCidr4)) throw new Error("firewall: not an IPv4 address");
  const ports = `{ ${GATEWAY_PORTS.join(", ")} }`;
  const block = [...new Set([...BLOCKED, ...r.block])];
  const out = [
    `ip daddr ${r.gateway} tcp dport ${ports} accept`,
    ...r.dns.flatMap((d) => [`ip daddr ${d} udp dport 53 accept`, `ip daddr ${d} tcp dport 53 accept`]),
    ...block.map((b) => `ip daddr ${b} drop`),
  ];
  const chain = (name: string, hook: string, rules: string[]) => `  chain ${name} {\n    type filter ${hook} priority 0; policy drop;\n${rules.map((x) => `    ${x}\n`).join("")}  }\n`;
  const body = mode === "inet"
    ? chain("in", "hook input", ['iifname "lo" accept', "meta nfproto ipv6 drop", "ct state established,related accept"])
      + chain("out", "hook output", ['oifname "lo" accept', "meta nfproto ipv6 drop", ...out, "meta nfproto ipv4 accept"])
    // Outgoing only: gVisor reads eth0 before the ingress hook, so a rule there would filter nothing (seen: a UDP packet
    // got in). Another sandbox cannot send one, and no reply to a connection from outside gets out.
    : chain("out", 'hook egress device "eth0"', ["ether type arp accept", ...out, "ether type ip accept"]);
  return `add table ${mode} vixi\ndelete table ${mode} vixi\ntable ${mode} vixi {\n${body}}\n`;
}

/** Loads the rules and reads them back: every chain (inet 2, netdev 1) must be there with policy drop. */
const APPLY_SCRIPT = 'set -eu; printf "%s" "$RULES" | nft -f -; [ "$(nft list table "$FAMILY" vixi | grep -c "policy drop;")" = "$CHAINS" ]';
/** After a gVisor probe: the rules are still there, and eth0 gets back the address dockerd gave this namespace. */
const RESTORE_SCRIPT = '[ "$(nft list table netdev vixi | grep -c "policy drop;")" = 1 ]; set -eu; ip addr replace "$ADDR" dev eth0; ip link set eth0 up; ip route replace default via "$VIA"';

/** [protocol, address, port]. tcp: anything but silence (or a local refusal to send) is "reached"; udp: an ICMP refusal or a reply. */
export type Target = ["tcp" | "udp", string, number];
/**
 * Tries every target at once; prints {"gateway","dns","reached":[],"open":[],"seen":{nonce:bool}}.
 * SEND: nonce sent by UDP to the canary; ASK: nonces the canary is asked about afterwards (trusted probes only).
 */
const PROBE_SCRIPT = `const n=require("net"),u=require("dgram"),t=JSON.parse(process.env.PROBE),W=1200;
const quiet=["timeout","ETIMEDOUT","EHOSTUNREACH","ENETUNREACH","EPERM","EACCES","EADDRNOTAVAIL"];
const tcp=(h,p,ms=W,say)=>new Promise(r=>{const s=n.connect({host:h,port:p});let b="";const d=x=>{clearTimeout(k);s.destroy();r(x)};const k=setTimeout(()=>d("timeout"),ms);
s.on("connect",()=>say?s.write(say+"\\n"):d("open"));s.on("data",x=>{b+=x;if(b.includes("\\n"))d(b.trim())});s.on("end",()=>d("end"));s.on("error",e=>d(e.code||"error"))});
const udp=(h,p,m)=>new Promise(r=>{const s=u.createSocket(h.includes(":")?"udp6":"udp4");let done=0;const d=x=>{if(done)return;done=1;clearTimeout(k);try{s.close()}catch{}r(x)};const k=setTimeout(()=>d("timeout"),W);
s.on("error",e=>d(e.code||"error"));s.on("message",()=>d("open"));s.connect(p,h,e=>{if(e)return d(e.code||"error");for(const w of[0,150,300])setTimeout(()=>{if(!done)s.send(m,e=>{if(e)d(e.code||"error")})},w)})});
(async()=>{let g=false;for(let i=0;i<t.tries&&!g;i++){g=await tcp(t.gateway,${GATEWAY_PORTS[0]},1500)==="open";if(!g)await new Promise(r=>setTimeout(r,300))}
let dns=true;if(t.dns)dns=await require("dns").promises.resolve4(t.dns).then(a=>a.includes(t.gateway),()=>false);
const x=await Promise.all(t.targets.map(async([k,h,p])=>[k+" "+h+" "+p,k==="tcp"?await tcp(h,p):await udp(h,p,t.send)]));
const seen={};for(const a of t.ask||[])seen[a]=await tcp(t.canary,${CANARY_PORT},W,a)==="1";
console.log(JSON.stringify({gateway:g,dns,reached:x.filter(([,r])=>!quiet.includes(r)).map(([a])=>a),open:x.filter(([,r])=>r==="open").map(([a])=>a),seen}));process.exit(0)})()`;

/** The canary service: answers on TCP and UDP, and remembers which UDP nonces arrived. TCP: "<nonce>\n" -> "1" or "0". */
export function startCanary(port = CANARY_PORT) {
  const seen = new Set<string>();
  const udp = createSocket({ type: "udp6", ipv6Only: false });
  udp.on("message", (m, from) => {
    const s = m.toString("latin1");
    if (!/^[0-9a-f]{32}$/.test(s)) return;
    seen.add(s);
    if (seen.size > 4096) seen.delete(seen.values().next().value!);
    udp.send("ok", from.port, from.address, () => undefined);
  });
  const tcp = createServer((s) => {
    let b = "";
    s.setTimeout(5000, () => s.destroy());
    s.on("error", () => undefined);
    s.on("data", (d) => {
      b += d.toString("latin1");
      if (b.length > 64) return s.destroy();
      if (b.includes("\n")) s.end(seen.has(b.trim()) ? "1\n" : "0\n");
    });
  });
  udp.bind(port);
  tcp.listen(port, "::");
  return { udp, tcp };
}

/** A helper container: exactly this, with only its script, env, network and (for the rules) NET_ADMIN differing. */
export function helperBody(image: string, envId: string, network: string, entrypoint: string[], env: string[], netAdmin = false, runtime: Runtime = "runc") {
  if (!/^sha256:[0-9a-f]{64}$/.test(image)) throw new Error("firewall: the helper image must be an image id");
  return {
    Image: image, User: "0:0", Entrypoint: entrypoint, Cmd: [] as string[], Env: env,
    Labels: { "hermes.env": envId, "hermes.role": "firewall" },
    HostConfig: {
      Runtime: runtime, NetworkMode: network, CapDrop: ["ALL"], ...(netAdmin ? { CapAdd: ["NET_ADMIN"] } : {}),
      SecurityOpt: ["no-new-privileges"], ReadonlyRootfs: true, Memory: 256 * 2 ** 20, PidsLimit: 32, RestartPolicy: { Name: "no" },
    },
  };
}

/** Resolvers a container's lookups go to from its own namespace: what `resolv.conf` names, or the embedded DNS's
 *  upstreams that Docker does not query from the host (`host(...)`). */
export function resolversFrom(conf: string): string[] {
  const out = new Set<string>();
  // Without the ExtServers line (the default bridge), lookups go straight to the nameservers.
  for (const line of conf.split("\n")) {
    const ns = /^nameserver\s+(\S+)/.exec(line);
    if (ns && isIp4(ns[1]) && !ns[1].startsWith("127.")) out.add(ns[1]);
    const ext = /^# ExtServers: \[(.*)\]/.exec(line);
    if (ext) for (const s of ext[1]!.split(/\s+/)) if (isIp4(s) && !s.startsWith("127.")) out.add(s);
  }
  return [...out].sort();
}

export class FirewallError extends Error {}
interface Probe { gateway: boolean; dns: boolean; reached: string[]; open: string[]; seen: Record<string, boolean> }
interface Desired { image: string; mode: RuleMode; runtime: Runtime; rules: string; gateway: string; canary: string; control: string; near: Target[]; inside: Target[]; must: string[] }
export interface Verdict { problems: string[]; reached: string[]; tested: string[]; untested: string[]; gateway: boolean }

export class SandboxFirewall {
  private locks = new Map<string, Promise<unknown>>();
  /** Namespace (holder id + its start time) -> the rules it has. */
  private applied = new Map<string, string>();
  private self: { image: string; project: string } | null = null;
  private dnsAt = 0;
  private dnsFound: string[] = [];
  private seq = 0;
  private timer: NodeJS.Timeout | null = null;
  private reconciling = false;
  /** Helpers of an earlier process of this proxy (killed halfway) are gone before this one makes any. */
  private swept: Promise<void> | null = null;

  constructor(private o: FirewallOptions, private envId: string, private up: UpstreamCall) {
    const every = o.reconcileMs ?? 10_000;
    if (every > 0) { this.timer = setInterval(() => void this.reconcile(), every); this.timer.unref(); }
  }
  close() { if (this.timer) clearInterval(this.timer); }

  /** Runs f alone for this sandbox: no holder restart between the rules and the start. */
  async exclusive<T>(id: string, f: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(f);
    const tail = run.catch(() => undefined);
    this.locks.set(id, tail);
    try { return await run; } finally { if (this.locks.get(id) === tail) this.locks.delete(id); }
  }

  private async get(path: string): Promise<any> {
    const r = await this.up("GET", path);
    if (r.status !== 200) throw new FirewallError(`docker GET ${path.split("?")[0]}: ${r.status}`);
    return JSON.parse(r.body.toString("utf8"));
  }

  private async me() {
    if (this.self) return this.self;
    const c: J = await this.get(`/containers/${encodeURIComponent(this.o.self ?? hostname())}/json`);
    const project = c.Config?.Labels?.["com.docker.compose.project"];
    if (typeof project !== "string" || !project) throw new FirewallError("docker-proxy is not a compose service");
    return (this.self = { image: String(c.Image), project });
  }

  private async sweep() {
    const label = [`hermes.env=${this.envId}`, "hermes.role=firewall"];
    const list: J[] = await this.get(`/containers/json?all=1&filters=${encodeURIComponent(JSON.stringify({ label }))}`);
    for (const c of list) {
      const name = String(c.Names?.[0] ?? "").replace(/^\//, "");
      if (/^hermes-f-[0-9a-z-]+$/.test(name) && c.Labels?.["hermes.env"] === this.envId && c.Labels?.["hermes.role"] === "firewall") await this.up("DELETE", `/containers/${name}?force=1`);
    }
  }

  /** Runs one helper to its end and returns its stdout; it is always removed. */
  private async run(name: string, body: J): Promise<string> {
    const p = `/containers/${name}`;
    const post = async (path: string, b?: J, ms?: number) => {
      const r = await this.up("POST", path, b ? Buffer.from(JSON.stringify(b)) : undefined, b ? { "content-type": "application/json" } : {}, ms);
      if (r.status >= 300) throw new FirewallError(`docker POST ${path.split("?")[0]}: ${r.status} ${r.body.toString("utf8").slice(0, 200)}`);
      return r;
    };
    await (this.swept ??= this.sweep().catch((err) => { this.swept = null; throw err; }));
    // The name is new (process, time, number), so nothing of anyone else's can be there.
    await post(`/containers/create?name=${name}`, body);
    try {
      await post(`${p}/start`);
      const code = JSON.parse((await post(`${p}/wait`, undefined, 30_000)).body.toString("utf8")).StatusCode;
      const raw = (await this.up("GET", `${p}/logs?stdout=1&stderr=1`)).body;
      let text = "";
      for (let i = 0; i + 8 <= raw.length;) { const n = raw.readUInt32BE(i + 4); text += raw.subarray(i + 8, i + 8 + n).toString("utf8"); i += 8 + n; }
      if (code !== 0) throw new FirewallError(`helper exit ${code}: ${text.slice(0, 300)}`);
      return text;
    } finally {
      await this.up("DELETE", `${p}?force=1`).catch(() => undefined);
    }
  }
  private name() { return `hermes-f-${process.pid.toString(36)}-${Date.now().toString(36)}-${(this.seq++).toString(36)}`; }

  private async projectContainers(): Promise<J[]> {
    const { project } = await this.me();
    return this.get(`/containers/json?filters=${encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${project}`] }))}`);
  }

  /** The rules as they should be now, and what the probes try. */
  private async desired(runtime: Runtime): Promise<Desired> {
    if (runtime === "runsc" && !this.o.gatewayAddr) throw new FirewallError("gVisor needs its own network layout (docker-compose.gvisor.yml, docs/GVISOR.md)");
    const [{ image }, nets, list]: [{ image: string }, J[], J[]] = await Promise.all([this.me(), this.get("/networks"), this.projectContainers()]);
    const of = (svc: string) => list.filter((c) => c.Labels?.["com.docker.compose.service"] === svc);
    const ends = (c: J, net?: string): J[] => Object.entries((c.NetworkSettings?.Networks ?? {}) as Record<string, J>).filter(([n]) => !net || n === net).map(([, v]) => v);
    const addr = (c: J, net?: string): string[] => ends(c, net).map((v) => v.IPAddress).filter(isIp4);
    const gateway = this.o.gatewayAddr ?? of("gateway").flatMap((c) => addr(c, this.o.network))[0];
    if (!isIp4(gateway)) throw new FirewallError("the gateway is not running on the sandbox network");
    const canaryC = of("canary")[0];
    const canary = canaryC && addr(canaryC, this.o.network)[0];
    if (!isIp4(canary)) throw new FirewallError("the canary is not running on the sandbox network");
    const control = String(of("control")[0]?.Id ?? "");
    if (!/^[0-9a-f]{64}$/.test(control)) throw new FirewallError("control is not running");
    if (!this.dnsAt || Date.now() - this.dnsAt > 5 * 60_000) {
      // From a new container: a sandbox shares its holder's resolv.conf and may have edited that one.
      this.dnsFound = resolversFrom(await this.run(this.name(), helperBody(image, this.envId, this.o.network, ["cat", "/etc/resolv.conf"], [])));
      this.dnsAt = Date.now();
    }
    const ipam = (l: J[]) => l.flatMap((n) => (n.IPAM?.Config ?? []) as J[]);
    const { project } = await this.me();
    const ours = nets.filter((n) => n.Name === this.o.network || n.Labels?.["com.docker.compose.project"] === project);
    const mode = modeOf(runtime);
    const rules = firewallRules(mode, { gateway, dns: this.dnsFound, block: [
      // Docker networks outside the private ranges (custom address pools), whoever made them.
      ...ipam(nets).map((c) => c.Subnet).filter(isCidr4).filter((x) => !covered(x)), ...(this.o.block ?? [])].sort() });
    // Confirmed from a plain container on the sandbox network: what a sandbox without rules would reach. A closed port
    // (9) still answers, with a refusal. The host's address on this install's bridges, OrbStack's and Docker Desktop's host address.
    const near: Target[] = [["tcp", canary, CANARY_PORT], ["udp", canary, CANARY_PORT], ["tcp", "169.254.169.254", 80]];
    for (const v of ends(canaryC!, this.o.network)) if (typeof v.GlobalIPv6Address === "string" && /^[0-9a-f:]{3,}$/i.test(v.GlobalIPv6Address)) near.push(["tcp", v.GlobalIPv6Address, CANARY_PORT], ["udp", v.GlobalIPv6Address, CANARY_PORT]);
    for (const ip of new Set(["0.250.250.254", "192.168.65.254", gateway, ...ipam(ours).map((c) => c.Gateway).filter(isIp4)])) near.push(["tcp", ip, 9], ["udp", ip, 9]);
    const inside: Target[] = [];
    const must: string[] = [`tcp ${canary} ${CANARY_PORT}`, `udp ${canary} ${CANARY_PORT}`];
    for (const [svc, port] of Object.entries(PROBE_PORTS)) {
      const ips = of(svc).flatMap((c) => addr(c));
      for (const ip of ips) inside.push(["tcp", ip, port], ["udp", ip, 9]);
      if (MUST_CONFIRM.includes(svc)) { if (!ips[0]) throw new FirewallError(`${svc} is not running`); must.push(`tcp ${ips[0]} ${port}`); }
    }
    return { image, mode, runtime, rules, gateway, canary, control, near, inside, must };
  }

  private apply(d: Desired, holderId: string) {
    return this.run(this.name(), helperBody(d.image, this.envId, `container:${holderId}`, ["/bin/sh", "-c", APPLY_SCRIPT], [`RULES=${d.rules}`, `FAMILY=${d.mode}`, `CHAINS=${d.mode === "inet" ? 2 : 1}`], true));
  }
  private async probe(d: Desired, network: string, targets: Target[], send: string, o: { runtime?: Runtime; dns?: boolean; ask?: string[] } = {}): Promise<Probe> {
    // Docker's resolver (127.0.0.11) answers names only on a user-defined network.
    const dns = o.dns && this.o.network !== "bridge" ? "vixi-gateway" : "";
    const r = JSON.parse(await this.run(this.name(), helperBody(d.image, this.envId, network, ["node", "-e", PROBE_SCRIPT],
      [`PROBE=${JSON.stringify({ gateway: d.gateway, canary: d.canary, targets, send, dns, ask: o.ask ?? [], tries: o.dns ? 5 : 0 })}`], false, o.runtime))) as Probe;
    if (typeof r.gateway !== "boolean" || !Array.isArray(r.reached) || !Array.isArray(r.open) || !r.seen) throw new FirewallError("a probe gave no result");
    return r;
  }

  /** Real connections from the namespace, then the same targets from trusted positions. */
  private async verify(d: Desired, h: J): Promise<Verdict> {
    const secret = randomBytes(16).toString("hex"), control = randomBytes(16).toString("hex");
    const all = [...d.near, ...d.inside];
    const sb = await this.probe(d, `container:${h.Id}`, all, secret, { runtime: d.runtime, dns: true });
    if (d.runtime === "runsc") await this.restore(d, h);
    const [near, inside] = await Promise.all([
      // Port 9 of the canary's address etc. may refuse; asking last, once our own nonce had time to arrive.
      this.probe(d, this.o.network, d.near, control, { ask: [secret, control] }),
      this.probe(d, `container:${d.control}`, d.inside, control),
    ]);
    const answers = new Set([...near.reached, ...inside.open, ...inside.reached.filter((x) => x.startsWith("udp "))]);
    const tested = all.map((t) => t.join(" ")).filter((x) => answers.has(x));
    const problems: string[] = [];
    if (sb.reached.length) problems.push(`a sandbox could reach ${sb.reached.slice(0, 5).join(", ")}`);
    if (near.seen[secret] !== false) problems.push("a UDP packet from a sandbox arrived at the canary");
    if (near.seen[control] !== true) problems.push("the canary did not get a trusted UDP packet, so UDP is not tested");
    const missing = d.must.filter((x) => !answers.has(x) || (x.startsWith("tcp ") && ![...near.open, ...inside.open].includes(x)));
    if (missing.length) problems.push(`not confirmed to be listening, so not tested: ${missing.join(", ")}`);
    if (!sb.gateway) problems.push("a sandbox could not reach the gateway");
    if (!sb.dns) problems.push("Docker's resolver did not answer in a sandbox");
    return { problems, reached: near.seen[secret] ? [...sb.reached, "udp canary"] : sb.reached, tested, untested: all.map((t) => t.join(" ")).filter((x) => !answers.has(x)), gateway: sb.gateway };
  }

  private async restore(d: Desired, h: J) {
    const e = Object.values((h.NetworkSettings?.Networks ?? {}) as Record<string, J>)[0];
    if (!isIp4(e?.IPAddress) || !isIp4(e?.Gateway) || !Number.isInteger(e?.IPPrefixLen)) throw new FirewallError("the network holder has no address");
    await this.run(this.name(), helperBody(d.image, this.envId, `container:${h.Id}`, ["/bin/sh", "-ec", RESTORE_SCRIPT],
      [`ADDR=${e!.IPAddress}/${e!.IPPrefixLen}`, `VIA=${e!.Gateway}`], true));
  }

  private key(h: J) { return `${h.Id}@${h.State?.StartedAt}`; }
  private async holder(id: string) {
    const h: J = await this.get(`/containers/${encodeURIComponent(id)}/json`);
    if (!h.State?.Running || !/^[0-9a-f]{64}$/.test(String(h.Id))) throw new FirewallError("the network holder is not running");
    return h;
  }
  private runtime(name: unknown): Runtime {
    if (name !== "runc" && name !== "runsc") throw new FirewallError(`runtime ${JSON.stringify(name)} is not supported (runc or runsc)`);
    return name;
  }

  /** Before a sandbox starts (inside exclusive()): rules on, proven by connections, and still the same namespace. */
  async protect(holderId: string, runtimeName: unknown) {
    const runtime = this.runtime(runtimeName);
    const h = await this.holder(holderId);
    this.applied.delete(this.key(h));
    const d = await this.desired(runtime);
    await this.apply(d, h.Id);
    const v = await this.verify(d, h);
    if (v.problems.length) throw new FirewallError(v.problems.join("; "));
    if (this.key(await this.holder(h.Id)) !== this.key(h)) throw new FirewallError("the network holder restarted meanwhile");
    this.applied.set(this.key(h), d.rules);
  }

  /**
   * Running sandboxes get new rules when something changed (the gateway's address, a new Docker network), or when this
   * process has not seen them yet (it restarted, or the firewall was just turned on). Until then the previous rules
   * stay, so a sandbox may lose the gateway for a moment and gains nothing: whoever gets the gateway's old address is
   * a sandbox, which takes no new connections, or the canary. One whose rules cannot be confirmed is stopped.
   */
  async reconcile(): Promise<void> {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      const list: J[] = await this.get(`/containers/json?filters=${encodeURIComponent(JSON.stringify({ label: [`hermes.env=${this.envId}`, "hermes.instance"] }))}`);
      const names = list.filter((c) => c.Labels?.["hermes.env"] === this.envId).map((c) => String(c.Names?.[0] ?? "").replace(/^\//, "")).filter((n) => /^hermes-u-[0-9a-f]{12}$/.test(n));
      const live = new Set<string>();
      for (const name of names) {
        await this.exclusive(name.slice("hermes-u-".length), async () => {
          let key = "";
          try {
            const u: J = await this.get(`/containers/${name}/json`);
            if (!u.State?.Running) return;
            const ref = /^container:([0-9a-f]{64})$/.exec(u.HostConfig?.NetworkMode ?? "")?.[1];
            if (!ref) throw new FirewallError("not on a network holder");
            const h = await this.holder(ref);
            key = this.key(h);
            live.add(key);
            const d = await this.desired(this.runtime(u.HostConfig?.Runtime));
            if (this.applied.get(key) === d.rules) return;
            await this.apply(d, h.Id);
            // A namespace gVisor runs in has no address to probe from: there, the rules are read back only.
            if (d.mode === "inet") {
              const v = await this.verify(d, h);
              if (v.reached.length) { this.applied.delete(key); throw new FirewallError(v.problems.join("; ")); }
            }
            this.applied.set(key, d.rules);
          } catch (err) {
            this.log(`${name}: rules not updated`, err);
            if (!key || !this.applied.has(key)) await this.up("POST", `/containers/${name}/stop?t=10`, undefined, {}, 60_000);
          }
        }).catch((err) => this.log(`${name}: could not be stopped`, err));
      }
      for (const k of this.applied.keys()) if (!live.has(k)) this.applied.delete(k);
    } catch (err) { this.log("check of the running sandboxes failed", err); } finally { this.reconciling = false; }
  }

  /** For `vixi-ctl.sh doctor`: the same rules and probes on a throwaway namespace, under the runtime sandboxes get. */
  async check(): Promise<Verdict & { ok: boolean; runtime: string }> {
    const runtime = this.runtime(((await this.get("/info")) as J).DefaultRuntime);
    const d = await this.desired(runtime);
    const name = this.name();
    const c = await this.up("POST", `/containers/create?name=${name}`, Buffer.from(JSON.stringify(helperBody(d.image, this.envId, this.o.network, ["sleep", "120"], []))), { "content-type": "application/json" });
    if (c.status >= 300) throw new FirewallError(`docker create: ${c.status}`);
    try {
      const s = await this.up("POST", `/containers/${name}/start`);
      if (s.status >= 300) throw new FirewallError(`docker start: ${s.status} ${s.body.toString("utf8").slice(0, 200)}`);
      const h = await this.holder(name);
      await this.apply(d, h.Id);
      const v = await this.verify(d, h);
      return { ok: !v.problems.length, runtime, ...v };
    } finally {
      await this.up("DELETE", `/containers/${name}?force=1`).catch(() => undefined);
    }
  }

  private log(msg: string, err: unknown) {
    console.log(JSON.stringify({ level: "error", msg: `sandbox firewall: ${msg}`, reason: err instanceof Error ? err.message : String(err) }));
  }
}
