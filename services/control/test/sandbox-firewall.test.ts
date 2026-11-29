// The self-hosting kit's sandbox firewall: rules per runtime, what a helper may be, and docker-proxy refusing every start
// it cannot prove (wakes, restores, new namespaces, two starts at once).
import type { Server } from "node:http";
import { createConnection, type AddressInfo } from "node:net";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkUserContainer, createDockerProxy, Denied, type ProxyOptions } from "../src/docker-proxy";
import { ContainerDriver } from "../src/drivers/container";
import { BLOCKED, covered, firewallRules, helperBody, isCidr4, isIp4, resolversFrom, SandboxFirewall, startCanary } from "../src/sandbox-firewall";
import { FakeEngine } from "./fake-container-engine";

const ENV = "e355a44bd202848b", TOKEN = "t0ken", IMG = "ghcr.io/x/vixi-user:v1", SELF = `sha256:${"a".repeat(64)}`;
const ID = "0d08b2e13923", NAME = `hermes-u-${ID}`, HOLDER = `hermes-n-${ID}`, NET = "vixi_sandbox";
const CONTROL = "c".repeat(64);
const popts: ProxyOptions = { socketPath: "", envId: ENV, token: TOKEN, constraint: "", imageRe: /^ghcr\.io\/x\/vixi-user:v1$/, jobImage: "docker:27-cli", network: NET };
const fw = { network: NET, self: "self-proxy", reconcileMs: 0 };
const spec = (env: Record<string, string> = {}) => ({ userId: "u-1", instanceId: "i-1", serviceName: NAME, volumeName: `hermes-user-${ID}`, image: IMG, env: { HERMES_INSTANCE_TOKEN: "a".repeat(43), ...env } });

const engine = new FakeEngine();
const servers: Server[] = [], drivers: ContainerDriver[] = [];
let base: string, gv: string;
async function serve(o: Partial<ProxyOptions>) {
  const s = createDockerProxy({ ...popts, socketPath: engine.sock, ...o });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
beforeAll(async () => {
  await engine.listen();
  base = await serve({ firewall: fw });
  gv = await serve({ network: "bridge", firewall: { ...fw, network: "bridge", gatewayAddr: "172.17.0.1" } });
});
afterAll(async () => {
  for (const d of drivers) await d.close();
  for (const s of servers) { s.closeAllConnections(); await new Promise((r) => s.close(r)); }
  await engine.close();
});
const drv = (url = base, network = NET) => {
  const d = new ContainerDriver({ socketPath: url.replace("http://", `http://:${TOKEN}@`), memoryBytes: 2 ** 30, nanoCpus: 1e9, envId: ENV, network,
    hibernate: { enabled: true, diskBudgetBytes: 2 ** 40, maxAgeMs: 1e9, epoch: "1" }, fetch: (async () => new Response(null, { status: 404 })) as unknown as typeof fetch });
  drivers.push(d);
  return d;
};

type Body = any;
let helpers: Body[];
/** What each probe answers; a test changes one thing. */
let world: { sandboxReached: string[]; gateway: boolean; dns: boolean; udpArrived: boolean; udpControl: boolean; down: string[]; apply: number; onSandboxProbe?: () => void };
const envOf = (b: Body, k: string) => (b.Env as string[]).find((e) => e.startsWith(`${k}=`))?.slice(k.length + 1);
const kind = (b: Body) => b.Entrypoint[0] === "cat" ? "resolv" : envOf(b, "RULES") ? "apply" : envOf(b, "ADDR") ? "restore" : !envOf(b, "PROBE") ? "other"
  : b.HostConfig.NetworkMode === `container:${CONTROL}` ? "inside" : b.HostConfig.NetworkMode.startsWith("container:") ? "sandbox" : "near";
beforeEach(() => {
  engine.reset();
  engine.info.DefaultRuntime = "runc";
  helpers = [];
  world = { sandboxReached: [], gateway: true, dns: true, udpArrived: false, udpControl: true, down: [], apply: 0 };
  const svc = (name: string, Id: string, nets: Record<string, string>) => ({ Id, Labels: { "com.docker.compose.service": name }, NetworkSettings: { Networks: Object.fromEntries(Object.entries(nets).map(([n, IPAddress]) => [n, { IPAddress }])) } });
  engine.compose = [
    svc("gateway", "1".repeat(64), { [NET]: "172.30.0.2", vixi_app: "172.31.0.2" }), svc("canary", "2".repeat(64), { [NET]: "172.30.0.3", bridge: "172.17.0.3" }),
    svc("control", CONTROL, { vixi_app: "172.31.0.3" }), svc("postgres", "4".repeat(64), { vixi_data: "172.29.0.2" }),
    svc("redis", "5".repeat(64), { vixi_data: "172.29.0.3" }), svc("docker-proxy", "6".repeat(64), { vixi_docker: "172.28.0.2" }),
  ];
  engine.networks = [{ Name: NET, IPAM: { Config: [{ Subnet: "172.30.0.0/16", Gateway: "172.30.0.1" }] } }, { Name: "elsewhere", IPAM: { Config: [{ Subnet: "25.1.0.0/16", Gateway: "25.1.0.1" }] } }];
  engine.helper = (b) => {
    helpers.push(b);
    const k = kind(b);
    if (k === "resolv") return { code: 0, out: "nameserver 127.0.0.11\n# ExtServers: [host(192.168.1.1)]\n" };
    if (k === "apply") return { code: world.apply, out: world.apply ? "nft: not supported" : "" };
    if (k === "restore" || k === "other") return { code: 0, out: "" };
    const p = JSON.parse(envOf(b, "PROBE")!);
    const all: string[] = p.targets.map((t: unknown[]) => t.join(" ")).filter((t: string) => !world.down.some((d) => t.includes(d)));
    if (k === "sandbox") { world.onSandboxProbe?.(); return { code: 0, out: JSON.stringify({ gateway: world.gateway, dns: world.dns, reached: world.sandboxReached, open: [], seen: {} }) }; }
    const seen = Object.fromEntries((p.ask as string[]).map((n) => [n, n === p.send ? world.udpControl : world.udpArrived]));
    return { code: 0, out: JSON.stringify({ gateway: false, dns: true, reached: all, open: all, seen }) };
  };
});
const running = () => engine.containers.get(NAME)?.State.Running ?? false;
const kinds = () => helpers.map(kind).filter((k) => k !== "resolv");

describe("rules", () => {
  const r = { gateway: "172.30.0.2", dns: [], block: [] };
  it("deny by default, allow the gateway's four ports only, and drop every private range and IPv6", () => {
    for (const mode of ["inet", "netdev"] as const) {
      const t = firewallRules(mode, r);
      expect(t.match(/policy drop;/g)).toHaveLength(mode === "inet" ? 2 : 1);
      expect(t).not.toContain("policy accept");
      for (const b of BLOCKED) expect(t).toContain(`ip daddr ${b} drop`);
      const out = t.slice(t.indexOf("chain out"));
      expect(out).toContain("ip daddr 172.30.0.2 tcp dport { 8080, 8081, 4000, 8700 } accept");
      expect(out).not.toContain("dport 53");
      expect(out.indexOf("10.0.0.0/8 drop")).toBeLessThan(out.lastIndexOf(" accept"));
      expect(t.startsWith(`add table ${mode} vixi\ndelete table ${mode} vixi\n`)).toBe(true); // one transaction
    }
    expect(firewallRules("inet", r).match(/nfproto ipv6 drop/g)).toHaveLength(2);
    expect(firewallRules("netdev", r)).not.toMatch(/ip6|ct state/); // only arp and ip are accepted there
    expect(firewallRules("netdev", r)).not.toContain("ingress"); // gVisor reads the device before that hook
  });
  it("allow DNS to exactly the given resolvers", () => {
    const t = firewallRules("netdev", { ...r, dns: ["192.168.1.1"] });
    expect(t.match(/ip daddr \S+ (udp|tcp) dport 53 accept/g)).toEqual(["ip daddr 192.168.1.1 udp dport 53 accept", "ip daddr 192.168.1.1 tcp dport 53 accept"]);
  });
  it("take nothing but plain IPv4 values", () => {
    for (const x of ["1.2.3.4; flush ruleset", "1.2.3", "::1", "256.1.1.1", "", "1.2.3.4\n"]) {
      expect(() => firewallRules("inet", { ...r, gateway: x }), x).toThrow();
      expect(() => firewallRules("inet", { ...r, dns: [x] }), x).toThrow();
      expect(() => firewallRules("inet", { ...r, block: [x] }), x).toThrow();
    }
    expect([isIp4("1.2.3.4"), isCidr4("1.2.3.0/24"), isCidr4("0.0.0.0/0"), isCidr4("1.2.3.0/33"), isCidr4("1.2.3.0/24/1")]).toEqual([true, true, false, false, false]);
    expect([covered("172.30.0.0/16"), covered("25.1.0.0/16"), covered("172.0.0.0/8"), covered("192.168.4.4")]).toEqual([true, false, false, true]);
  });
  it("read resolvers Docker queries from the container, not the ones it queries from the host", () => {
    expect(resolversFrom("nameserver 127.0.0.11\n# ExtServers: [host(192.168.1.1) 10.0.0.53]\n")).toEqual(["10.0.0.53"]);
    expect(resolversFrom("nameserver 0.250.250.200\nnameserver fe80::1\n")).toEqual(["0.250.250.200"]);
  });
});

describe("helpers", () => {
  it("run this proxy's own image by id, under runc, with NET_ADMIN only for the rules", async () => {
    await drv().create(spec());
    expect(running()).toBe(true);
    expect(kinds()).toEqual(expect.arrayContaining(["apply", "sandbox", "near", "inside"]));
    const holder = engine.containers.get(HOLDER)!.Id;
    for (const h of helpers) {
      expect(h.Image).toBe(SELF);
      expect(h.HostConfig).toMatchObject({ Runtime: "runc", CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges"], ReadonlyRootfs: true });
      expect(h.HostConfig.CapAdd).toEqual(kind(h) === "apply" ? ["NET_ADMIN"] : undefined);
      expect(Object.keys(h).sort()).toEqual(["Cmd", "Entrypoint", "Env", "HostConfig", "Image", "Labels", "User"]);
      for (const k of ["Privileged", "Binds", "Mounts", "Devices", "PidMode", "PortBindings"]) expect(h.HostConfig).not.toHaveProperty(k);
      if (kind(h) === "apply") expect(h.HostConfig.NetworkMode).toBe(`container:${holder}`);
    }
    expect([...engine.containers.keys()].filter((n) => n.startsWith("hermes-f-"))).toEqual([]);
    expect(() => helperBody("alpine", ENV, NET, [], [])).toThrow();
  });
  it("cannot be created, changed or reached by control", async () => {
    const body = helperBody(SELF, ENV, `container:${"d".repeat(64)}`, ["sh"], [], true);
    const post = (path: string, b?: unknown) => fetch(base + path, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined }).then((r) => r.status);
    for (const n of ["hermes-f-1", HOLDER, NAME, "x"]) {
      for (const b of [body, { ...body, HostConfig: { ...body.HostConfig, NetworkMode: "host" } }, { ...body, HostConfig: { ...body.HostConfig, CapAdd: ["NET_ADMIN", "SYS_ADMIN"] } },
        { ...body, HostConfig: { ...body.HostConfig, Privileged: true } }, { ...body, Image: "alpine" }]) expect(await post(`/containers/create?name=${n}`, b), n).toBe(403);
    }
    engine.add("hermes-f-abc", { running: true });
    for (const p of ["start", "stop?t=1", "restart?t=1", "exec", "wait"]) expect(await post(`/containers/hermes-f-abc/${p}`, p === "exec" ? { Cmd: ["sh"] } : undefined), p).toBe(403);
    for (const cap of ["NET_ADMIN", "NET_RAW", "SYS_ADMIN"]) {
      const u: Body = structuredClone(drv().userBody(spec()));
      u.HostConfig.CapAdd = [...u.HostConfig.CapAdd, cap];
      expect(() => checkUserContainer(u, NAME, { ...popts, firewall: fw }), cap).toThrow(Denied);
    }
  });
  it("refuses a Docker restart policy and a chosen runtime, and swarm", () => {
    const u: Body = structuredClone(drv().userBody(spec()));
    expect(() => checkUserContainer(u, NAME, { ...popts, firewall: fw })).not.toThrow();
    const rp = { ...u, HostConfig: { ...u.HostConfig, RestartPolicy: { Name: "on-failure", MaximumRetryCount: 3 } } };
    expect(() => checkUserContainer(rp, NAME, popts)).not.toThrow(); // hosted: unchanged
    expect(() => checkUserContainer(rp, NAME, { ...popts, firewall: fw })).toThrow(/RestartPolicy/);
    expect(() => checkUserContainer({ ...u, HostConfig: { ...u.HostConfig, Runtime: "runc" } }, NAME, { ...popts, firewall: fw })).toThrow(/Runtime/);
    expect(() => createDockerProxy({ ...popts, constraint: "node.role==worker", firewall: fw })).toThrow(/swarm/);
  });
});

describe("a start", () => {
  it("without the setting runs no helper", async () => {
    const off = await serve({});
    engine.helper = () => { throw new Error("no helper may run"); };
    await drv(off).create(spec());
    expect(running()).toBe(true);
    expect(engine.calledWith("POST", /hermes-f-|\/wait/)).toHaveLength(0);
  });
  it.each<[string, () => void, RegExp]>([
    ["the rules do not load", () => { world.apply = 1; }, /helper exit 1/],
    ["a blocked target is reached", () => { world.sandboxReached = ["tcp 172.29.0.2 5432"]; }, /could reach tcp 172\.29\.0\.2 5432/],
    ["a UDP packet arrives", () => { world.udpArrived = true; }, /UDP packet from a sandbox arrived/],
    ["the UDP check itself does not work", () => { world.udpControl = false; }, /UDP is not tested/],
    ["the canary is down", () => { world.down = ["172.30.0.3"]; }, /not confirmed to be listening/],
    ["postgres is down", () => { world.down = ["172.29.0.2"]; }, /not confirmed to be listening.*172\.29\.0\.2 5432/],
    ["the gateway does not answer", () => { world.gateway = false; }, /could not reach the gateway/],
    ["DNS does not answer", () => { world.dns = false; }, /resolver/],
    ["the gateway is missing", () => { engine.compose = engine.compose.filter((c) => c.Labels["com.docker.compose.service"] !== "gateway"); }, /gateway is not running/],
    ["the canary is missing", () => { engine.compose = engine.compose.filter((c) => c.Labels["com.docker.compose.service"] !== "canary"); }, /canary is not running/],
    ["the runtime is unknown", () => { engine.info.DefaultRuntime = "kata"; }, /runtime "kata" is not supported/],
    ["gVisor runs without its network layout", () => { engine.info.DefaultRuntime = "runsc"; }, /gVisor needs its own network layout/],
    ["the holder restarts after the probe", () => { world.onSandboxProbe = () => { engine.containers.get(HOLDER)!.State.StartedAt = engine.now(); }; }, /restarted meanwhile/],
  ])("is refused when %s", async (_n, change, why) => {
    change();
    await expect(drv().create(spec())).rejects.toThrow(why);
    expect(running()).toBe(false);
    expect(engine.calledWith("POST", new RegExp(`^/containers/${NAME}/start`))).toHaveLength(0);
    expect([...engine.containers.keys()].filter((n) => n.startsWith("hermes-f-"))).toEqual([]);
  });
  it("is tested again on every wake, restored or cold, in the new namespace", async () => {
    const d = drv();
    const idle = async () => { const i = d as unknown as { pending: Map<string, Promise<void>> }; await i.pending.get(NAME); };
    await d.create(spec());
    await d.stop(NAME, { hibernate: true }); await idle();
    helpers = [];
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: "b".repeat(43) }, IMG)).toMatchObject({ mode: "restore" });
    expect(kinds().sort()).toEqual(["apply", "inside", "near", "sandbox"]);
    const log = engine.log();
    expect(log.lastIndexOf(`POST /containers/${HOLDER}/restart?t=0`)).toBeLessThan(log.map((l) => l.startsWith(`POST /containers/${NAME}/start?checkpoint=`)).lastIndexOf(true));
    await d.stop(NAME); await idle();
    world.sandboxReached = ["tcp 172.30.0.3 7777"];
    await expect(d.start(NAME, {}, IMG, { cold: true })).rejects.toThrow(/could reach/);
    expect(running()).toBe(false);
  });
  it("happens once when two come at the same time; the second never touches the namespace", async () => {
    const d = drv();
    await d.create(spec());
    await d.stop(NAME);
    await (d as unknown as { pending: Map<string, Promise<void>> }).pending.get(NAME);
    helpers = [];
    const go = (p: string) => fetch(`${base}/containers/${p}`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.status);
    expect(await go(`${HOLDER}/restart?t=0`)).toBe(204);
    expect((await Promise.all([go(`${NAME}/start`), go(`${NAME}/start`)])).sort()).toEqual([204, 304]);
    expect(kinds().filter((k) => k === "apply")).toHaveLength(1);
  });
  it("under gVisor probes with gVisor, then puts the address back before the start", async () => {
    engine.info.DefaultRuntime = "runsc";
    await drv(gv, "bridge").create(spec());
    expect(running()).toBe(true);
    expect(kinds().slice(0, 3)).toEqual(["apply", "sandbox", "restore"]);
    const by = (k: string) => helpers.find((h) => kind(h) === k)!;
    expect(by("sandbox").HostConfig.Runtime).toBe("runsc");
    expect(by("sandbox").HostConfig.CapAdd).toBeUndefined();
    expect(by("restore").HostConfig).toMatchObject({ Runtime: "runc", CapAdd: ["NET_ADMIN"], NetworkMode: by("apply").HostConfig.NetworkMode });
    expect(by("restore").Env).toEqual(["ADDR=172.30.0.9/16", "VIA=172.30.0.1"]);
    expect([envOf(by("apply"), "FAMILY"), envOf(by("apply"), "CHAINS")]).toEqual(["netdev", "1"]);
  });
});

it("a sandbox from before a move to gVisor wakes without the process limit control stopped sending", async () => {
  const off = await serve({});
  engine.helper = null;
  engine.add(NAME, { body: { Image: IMG, Env: ["HERMES_NPROC_LIMIT=0", "KEPT=1"], Labels: { "hermes.managed": "control", "hermes.env": ENV, "hermes.user": "u-1", "hermes.instance": "i-1", "hermes.envkeys": "HERMES_NPROC_LIMIT,KEPT" }, HostConfig: {} } });
  await drv(off).start(NAME, { HERMES_INSTANCE_TOKEN: "b".repeat(43) }, IMG);
  expect(engine.containers.get(NAME)!.body.Env).toEqual(["HERMES_INSTANCE_TOKEN=" + "b".repeat(43), "KEPT=1"]);
});

describe("running sandboxes", () => {
  const call = async (method: string, path: string, body?: Buffer, headers: Record<string, string> = {}) => {
    const { request } = await import("node:http");
    return new Promise<{ status: number; body: Buffer }>((resolve, reject) => {
      const r = request({ socketPath: engine.sock, method, path, headers }, (res) => { const c: Buffer[] = []; res.on("data", (x) => c.push(x)); res.on("end", () => resolve({ status: res.statusCode!, body: Buffer.concat(c) })); });
      r.on("error", reject); r.end(body);
    });
  };
  const up = async () => {
    await drv().create(spec());
    helpers = [];
    return new SandboxFirewall(fw, ENV, call);
  };
  it("get new rules when the gateway moves, and only then", async () => {
    const f = await up();
    await f.reconcile(); // a new process has seen nothing: it applies and tests
    expect(kinds()).toContain("sandbox");
    helpers = [];
    await f.reconcile();
    expect(kinds()).toEqual([]);
    engine.compose[0]!.NetworkSettings.Networks[NET].IPAddress = "172.30.0.77";
    await f.reconcile();
    const rules = envOf(helpers.find((h) => kind(h) === "apply"), "RULES")!;
    expect(rules).toContain("ip daddr 172.30.0.77 tcp");
    expect(rules).not.toContain("172.30.0.2 ");
    expect(running()).toBe(true);
  });
  it("keep their rules while the gateway is away, and are stopped when nothing is confirmed or something is reached", async () => {
    let f = await up();
    await f.reconcile();
    const gw = engine.compose.shift()!;
    await f.reconcile();
    expect(running()).toBe(true);
    engine.compose.unshift(gw);
    gw.NetworkSettings.Networks[NET].IPAddress = "172.30.0.78";
    world.sandboxReached = ["tcp 172.30.0.3 7777"];
    await f.reconcile();
    expect(running()).toBe(false);
    engine.reset(); engine.info.DefaultRuntime = "runc";
  });
  it("are stopped when a new process cannot set the rules", async () => {
    const f = await up();
    world.apply = 1;
    await f.reconcile();
    expect(running()).toBe(false);
  });
});

it("a new process first removes the helpers a killed one left, and nothing else", async () => {
  const role = { "hermes.role": "firewall" };
  engine.add("hermes-f-1-old-b", { labels: role });
  engine.add("hermes-f-1-other-b", { env: "6b5e9fafc0a751a9", labels: role });
  engine.add("hermes-f-1-unlabelled-b", {});
  const fresh = await serve({ firewall: fw });
  await drv(fresh).create(spec());
  expect([...engine.containers.keys()].filter((n) => n.startsWith("hermes-f-")).sort()).toEqual(["hermes-f-1-other-b", "hermes-f-1-unlabelled-b"]);
});

it("doctor's check uses a throwaway namespace, says what was tested, and removes it", async () => {
  const get = () => fetch(`${base}/vixi/firewall-check`, { headers: { authorization: `Bearer ${TOKEN}` } });
  world.down = ["169.254.169.254"];
  const r = await (await get()).json() as any;
  expect(r).toMatchObject({ ok: true, runtime: "runc", gateway: true, reached: [] });
  expect(r.tested).toContain("udp 172.30.0.3 7777");
  expect(r.untested).toEqual(["tcp 169.254.169.254 80"]);
  expect(engine.containers.size).toBe(0);
  world.sandboxReached = ["tcp 172.29.0.2 5432"];
  expect(await (await get()).json()).toMatchObject({ ok: false, reached: ["tcp 172.29.0.2 5432"] });
  expect((await fetch(`${base}/vixi/firewall-check`)).status).toBe(401);
});

it("the canary answers on TCP and UDP, and knows which packets arrived", async () => {
  const c = startCanary(0);
  await Promise.all([once(c.udp, "listening"), once(c.tcp, "listening")]);
  const ask = (n: string) => new Promise<string>((r) => { let b = ""; const s = createConnection((c.tcp.address() as AddressInfo).port, "127.0.0.1", () => s.write(`${n}\n`)); s.on("data", (d) => (b += d)); s.on("end", () => r(b.trim())); });
  const n = "ab".repeat(16), u = createSocket("udp4");
  expect(await ask(n)).toBe("0");
  u.send(n, c.udp.address().port, "127.0.0.1");
  await once(u, "message");
  expect(await ask(n)).toBe("1");
  u.close(); c.udp.close(); c.tcp.close();
});
