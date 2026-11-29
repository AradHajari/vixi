// W3.3 DockerDriver against a fake Docker Engine API served on a unix socket.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { demuxDockerLogs, DockerDriver, envIdFromDatabaseUrl, HOLDER_RESERVE_BYTES, mapTaskState, matchesConstraint, PLAIN_LIST_TTL_MS } from "../src/drivers/docker";

interface Req { method: string; url: string; headers: IncomingMessage["headers"]; body: any }
const reqs: Req[] = [];
let services: Record<string, { ID: string; Version: { Index: number }; Spec: any }> = {};
let server: Server;
let dir: string;
let driver: DockerDriver;
const DIGEST = "sha256:" + "ab".repeat(32);
const registryCalls: Array<{ url: string; init: RequestInit }> = [];
let registryDigest: string | null = null;
const fakeRegistry = (async (url: string, init: RequestInit) => {
  registryCalls.push({ url, init });
  return registryDigest ? new Response(null, { status: 200, headers: { "docker-content-digest": registryDigest } }) : new Response(null, { status: 404 });
}) as unknown as typeof fetch;
const AUTH = Buffer.from(JSON.stringify({ username: "u", password: "p", serveraddress: "registry.203-0-113-10.example.net" })).toString("base64");

function frame(stream: number, s: string) {
  const b = Buffer.from(s);
  const h = Buffer.alloc(8);
  h[0] = stream;
  h.writeUInt32BE(b.length, 4);
  return Buffer.concat([h, b]);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "dock-"));
  const sock = join(dir, "docker.sock");
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : null;
      reqs.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      const send = (code: number, obj: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
      const url = new URL(req.url!, "http://x");
      let m: RegExpMatchArray | null;
      if (req.method === "POST" && url.pathname === "/services/create") {
        services[body.Name] = { ID: `id-${body.Name}`, Version: { Index: 1 }, Spec: body };
        return send(201, { ID: `id-${body.Name}` });
      }
      if (req.method === "GET" && url.pathname === "/services") {
        const want: string[] = JSON.parse(url.searchParams.get("filters") ?? "{}").label ?? [];
        return send(200, Object.values(services).filter((sv) => want.every((l) => { const [k, v] = l.split("="); return sv.Spec.Labels?.[k!] === v; })));
      }
      if ((m = url.pathname.match(/^\/services\/([^/]+)$/))) {
        const name = decodeURIComponent(m[1]!);
        const svc = services[name] ?? Object.values(services).find((s) => s.ID === name);
        if (!svc) return send(404, { message: "service not found" });
        if (req.method === "GET") return send(200, svc);
        if (req.method === "DELETE") { delete services[svc.Spec.Name]; return send(200, {}); }
      }
      if (req.method === "POST" && (m = url.pathname.match(/^\/services\/([^/]+)\/update$/))) {
        const svc = Object.values(services).find((s) => s.ID === decodeURIComponent(m![1]!))!;
        if (Number(url.searchParams.get("version")) !== svc.Version.Index) return send(400, { message: "update out of sequence" });
        svc.Spec = body;
        svc.Version.Index++;
        return send(200, { Warnings: [] });
      }
      if (url.pathname === "/tasks") {
        return send(200, [
          { ID: "t1", NodeID: "n1", DesiredState: "shutdown", CreatedAt: "2026-10-15T10:00:00Z", Status: { State: "shutdown" } },
          { ID: "t2", NodeID: "n1", DesiredState: "running", CreatedAt: "2026-10-15T11:00:00Z", Status: { State: "running" } },
        ]);
      }
      if (url.pathname === "/nodes/n1") return send(200, { Description: { Hostname: "worker-1" } });
      if ((m = url.pathname.match(/^\/services\/([^/]+)\/logs$/))) {
        res.writeHead(200, { "content-type": "application/vnd.docker.multiplexed-stream" });
        return res.end(Buffer.concat([frame(1, "line one\nline "), frame(2, "two\n")]));
      }
      send(404, { message: "no route" });
    });
  });
  await new Promise<void>((r) => server.listen(sock, r));
  driver = new DockerDriver({ socketPath: sock, constraint: "node.labels.role==worker", memoryBytes: 1536 * 1024 * 1024, nanoCpus: 2e9, registryAuthB64: AUTH, fetch: fakeRegistry });
});
afterAll(async () => {
  await driver.close();
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true });
});

const spec = {
  userId: "u-1", instanceId: "i-1", serviceName: "hermes-u-abc", volumeName: "hermes-user-abc",
  image: "registry.203-0-113-10.example.net/hermes-user:v1", env: { HERMES_INSTANCE_TOKEN: "tok1", HERMES_INSTANCE_ID: "i-1" },
};

describe("DockerDriver", () => {
  it("create posts a swarm service spec with limits, placement, volume, no network, registry auth", async () => {
    reqs.length = 0; services = {};
    await driver.create(spec);
    const create = reqs.find((r) => r.url.endsWith("/services/create"))!;
    expect(create.headers["x-registry-auth"]).toBe(AUTH);
    const s = create.body;
    expect(s.Name).toBe("hermes-u-abc");
    expect(s.Mode).toEqual({ Replicated: { Replicas: 1 } });
    expect(s.TaskTemplate.Networks).toBeUndefined();
    expect(s.TaskTemplate.Placement).toEqual({ Constraints: ["node.labels.role==worker"] });
    expect(s.TaskTemplate.Resources.Limits).toEqual({ MemoryBytes: 1610612736, NanoCPUs: 2e9, Pids: 4096 });   // security audit 2026-11-11
    expect(s.TaskTemplate.ContainerSpec.Privileges).toEqual({ NoNewPrivileges: true });
    expect(s.TaskTemplate.ContainerSpec.CapabilityDrop).toEqual(["ALL"]);   // Gateways #4: root keeps only what boot needs
    expect(s.TaskTemplate.ContainerSpec.CapabilityAdd).toEqual(["CAP_CHOWN", "CAP_DAC_OVERRIDE", "CAP_FOWNER", "CAP_KILL", "CAP_SETGID", "CAP_SETUID"]);
    expect(s.TaskTemplate.RestartPolicy.Condition).toBe("on-failure");
    expect(s.TaskTemplate.ContainerSpec.StopGracePeriod).toBe(75e9);   // inside it the image's s6 waits 70 s + 5 s
    expect(s.TaskTemplate.ContainerSpec.Image).toBe(spec.image);
    expect(s.TaskTemplate.ContainerSpec.Mounts).toEqual([expect.objectContaining({ Type: "volume", Source: "hermes-user-abc", Target: "/opt/data" })]);
    expect(s.TaskTemplate.ContainerSpec.Env).toEqual(["HERMES_INSTANCE_TOKEN=tok1", "HERMES_INSTANCE_ID=i-1"]);
  });

  it("start rotates env via service update (with version + registry auth) and scales to 1; stop scales to 0", async () => {
    reqs.length = 0;
    await driver.stop("hermes-u-abc");
    expect(services["hermes-u-abc"]!.Spec.Mode.Replicated.Replicas).toBe(0);
    await driver.start("hermes-u-abc", { HERMES_INSTANCE_TOKEN: "tok2" });
    const upd = reqs.filter((r) => r.url.includes("/update?version="));
    expect(upd).toHaveLength(2);
    expect(upd.every((r) => r.headers["x-registry-auth"] === AUTH)).toBe(true);
    const s = services["hermes-u-abc"]!.Spec;
    expect(s.Mode.Replicated.Replicas).toBe(1);
    expect(s.TaskTemplate.ContainerSpec.Env).toEqual(["HERMES_INSTANCE_TOKEN=tok2", "HERMES_INSTANCE_ID=i-1"]);
    expect(s.TaskTemplate.ContainerSpec.CapabilityDrop).toEqual(["ALL"]);   // services made before the drop get it on wake
  });

  it("start gives a service made with the old 30 s stop budget the 75 s one", async () => {
    services["hermes-u-abc"]!.Spec.TaskTemplate.ContainerSpec.StopGracePeriod = 30e9;
    await driver.start("hermes-u-abc", {});
    expect(services["hermes-u-abc"]!.Spec.TaskTemplate.ContainerSpec.StopGracePeriod).toBe(75e9);
  });

  it("mounts the browser + devtools volumes read-only; start adds missing ones and swaps renamed (older) sources", async () => {
    const sock = join(dir, "docker.sock");
    const mk = (b: string, d: string) => new DockerDriver({ socketPath: sock, constraint: "x", memoryBytes: 1, nanoCpus: 1, browserVolume: b, devtoolsVolume: d, fetch: fakeRegistry });
    const d1 = mk("hermes-browser-old", "hermes-devtools-old");
    expect(d1.serviceSpec(spec).TaskTemplate.ContainerSpec.Mounts.slice(1)).toEqual([
      { Type: "volume", Source: "hermes-browser-old", Target: "/opt/browser", ReadOnly: true },
      { Type: "volume", Source: "hermes-devtools-old", Target: "/opt/devtools", ReadOnly: true },
    ]);
    const mounts = () => services["hermes-u-abc"]!.Spec.TaskTemplate.ContainerSpec.Mounts as { Source: string; Target: string }[];
    services["hermes-u-abc"]!.Spec.TaskTemplate.ContainerSpec.Mounts = [{ Type: "volume", Source: "hermes-user-abc", Target: "/opt/data" }];
    await d1.start("hermes-u-abc", {});
    expect(mounts().map((m) => `${m.Target}=${m.Source}`)).toEqual(["/opt/data=hermes-user-abc", "/opt/browser=hermes-browser-old", "/opt/devtools=hermes-devtools-old"]);
    const d2 = mk("hermes-browser-new", "hermes-devtools-new");
    await d2.start("hermes-u-abc", {});
    expect(mounts().map((m) => `${m.Target}=${m.Source}`)).toEqual(["/opt/data=hermes-user-abc", "/opt/browser=hermes-browser-new", "/opt/devtools=hermes-devtools-new"]);
    expect(mounts().slice(1).every((m) => (m as { ReadOnly?: boolean }).ReadOnly)).toBe(true);
    await d1.close(); await d2.close();
  });

  it("create on an existing service updates instead of failing", async () => {
    reqs.length = 0;
    await driver.create({ ...spec, env: { ...spec.env, HERMES_INSTANCE_TOKEN: "tok3" } });
    expect(reqs.some((r) => r.url.endsWith("/services/create"))).toBe(false);
    expect(services["hermes-u-abc"]!.Spec.TaskTemplate.ContainerSpec.Env[0]).toBe("HERMES_INSTANCE_TOKEN=tok3");
  });

  it("status reads tasks and resolves node hostnames; logs are demuxed", async () => {
    expect(await driver.status("hermes-u-abc")).toMatchObject({ state: "running", node: "worker-1", image: spec.image });
    expect(await driver.status("hermes-u-missing")).toEqual({ state: "missing", node: null, image: null });
    expect(await driver.logs("hermes-u-abc", 50)).toEqual(["line one", "line two"]);
    expect(reqs.at(-1)!.url).toContain("tail=50");
  });

  it("destroy removes the service (volume untouched) and is idempotent", async () => {
    await driver.destroy("hermes-u-abc");
    await driver.destroy("hermes-u-abc");
    expect(services["hermes-u-abc"]).toBeUndefined();
    await expect(driver.start("hermes-u-abc", {})).rejects.toThrow();
  });

  it("labels services with the environment id; listOwned returns only this environment's; start claims a pre-label service", async () => {
    services = {};
    const mk = (envId?: string) => new DockerDriver({ socketPath: join(dir, "docker.sock"), constraint: "x", memoryBytes: 1, nanoCpus: 1, envId });
    const prod = mk("envprod"), stg = mk("envstg"), legacy = mk();
    await prod.create({ ...spec, serviceName: "hermes-u-aaaaaaaaaaaa", instanceId: "11111111-1111-1111-1111-111111111111" });
    await stg.create({ ...spec, serviceName: "hermes-u-bbbbbbbbbbbb", instanceId: "22222222-2222-2222-2222-222222222222" });
    await legacy.create({ ...spec, serviceName: "hermes-u-cccccccccccc", instanceId: "33333333-3333-3333-3333-333333333333" });
    expect(services["hermes-u-aaaaaaaaaaaa"]!.Spec.Labels["hermes.env"]).toBe("envprod");
    expect(services["hermes-u-cccccccccccc"]!.Spec.Labels["hermes.env"]).toBeUndefined();
    expect((await prod.listOwned())!.map((x) => x.name)).toEqual(["hermes-u-aaaaaaaaaaaa"]);
    expect((await stg.listOwned())![0]).toMatchObject({ name: "hermes-u-bbbbbbbbbbbb", instanceId: "22222222-2222-2222-2222-222222222222", volume: spec.volumeName, replicas: 1 });
    expect(await legacy.listOwned()).toBeNull(); // no env id: cannot prove ownership, sweeps nothing
    await stg.start("hermes-u-cccccccccccc", {}); // woken by a row of staging: staging claims it
    expect((await stg.listOwned())!.map((x) => x.name).sort()).toEqual(["hermes-u-bbbbbbbbbbbb", "hermes-u-cccccccccccc"]);
    expect(envIdFromDatabaseUrl("postgres://u:p@db:5432/hermes")).not.toBe(envIdFromDatabaseUrl("postgres://u:p@db:5432/hermes_staging"));
    expect(envIdFromDatabaseUrl("postgres://a:p@db:5432/hermes")).toBe(envIdFromDatabaseUrl("postgres://b:q@db:5432/hermes"));
    await Promise.all([prod.close(), stg.close(), legacy.close()]);
  });

  it("pins moving tags to the registry digest on create and start (so a woken instance gets the new image)", async () => {
    services = {}; registryCalls.length = 0; registryDigest = DIGEST;
    const d2 = new DockerDriver({ socketPath: join(dir, "docker.sock"), constraint: "x", memoryBytes: 1, nanoCpus: 1, registryAuthB64: AUTH, fetch: fakeRegistry });
    await d2.create({ ...spec, image: "registry.203-0-113-10.example.net/hermes-user:latest" });
    expect(services["hermes-u-abc"]!.Spec.TaskTemplate.ContainerSpec.Image).toBe(`registry.203-0-113-10.example.net/hermes-user:latest@${DIGEST}`);
    expect(registryCalls[0]!.url).toBe("https://registry.203-0-113-10.example.net/v2/hermes-user/manifests/latest");
    expect((registryCalls[0]!.init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("u:p").toString("base64")}`);
    const next = "sha256:" + "cd".repeat(32);
    registryDigest = next;
    await new DockerDriver({ socketPath: join(dir, "docker.sock"), constraint: "x", memoryBytes: 1, nanoCpus: 1, registryAuthB64: AUTH, fetch: fakeRegistry })
      .start("hermes-u-abc", {}, "registry.203-0-113-10.example.net/hermes-user:latest");
    expect(services["hermes-u-abc"]!.Spec.TaskTemplate.ContainerSpec.Image).toBe(`registry.203-0-113-10.example.net/hermes-user:latest@${next}`);
    registryDigest = null; // registry down or tag missing: keep the tag, still start
    expect(await new DockerDriver({ socketPath: "x", constraint: "x", memoryBytes: 1, nanoCpus: 1, fetch: fakeRegistry }).pinImage("registry.203-0-113-10.example.net/hermes-user:main")).toBe("registry.203-0-113-10.example.net/hermes-user:main");
    await d2.destroy("hermes-u-abc");
    await d2.close();
  });

  it("capacity counts only instance tasks on nodes with the worker label (platform services never eat instance RAM)", async () => {
    const GB = 1024 ** 3;
    const sock = join(dir, "cap.sock");
    const inst = (id: string, node: string, state: string) => ({ ID: id, NodeID: node, Status: { State: state }, Spec: { Resources: { Reservations: { MemoryBytes: GB }, Limits: { MemoryBytes: 1.5 * GB } }, ContainerSpec: { Labels: { "hermes.managed": "control", "hermes.instance": `i-${id}` } } } });
    let nodes: unknown[] = [];
    let tasks: unknown[] = [];
    const srv = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(req.url!.startsWith("/nodes") ? nodes : tasks));
    }).listen(sock);
    await new Promise((r) => srv.once("listening", r));
    const d = new DockerDriver({ socketPath: sock, constraint: "node.labels.role==worker", memoryBytes: 1, nanoCpus: 1 });
    try {
      // Two nodes: platform on the manager, instances on the worker.
      nodes = [
        { ID: "mgr", Spec: { Role: "manager", Availability: "active", Labels: { role: "manager", platform: "true" } }, Status: { State: "ready" }, Description: { Resources: { MemoryBytes: 8 * GB } } },
        { ID: "w1", Spec: { Role: "worker", Availability: "active", Labels: { role: "worker" } }, Status: { State: "ready" }, Description: { Resources: { MemoryBytes: 16 * GB } } },
      ];
      tasks = [
        { ID: "a", NodeID: "mgr", Status: { State: "running" }, Spec: { Resources: { Limits: { MemoryBytes: 4 * GB } } } },
        inst("c", "w1", "running"), inst("d", "w1", "pending"), inst("e", "w1", "failed"),
        { ID: "j", NodeID: "w1", Status: { State: "running" }, Spec: { ContainerSpec: { Labels: {} } } }, // a job: holds nothing
      ];
      let cap = await d.capacity();
      expect(cap).toMatchObject({ totalBytes: 16 * GB, reservedBytes: GB });
      expect(cap!.holders).toEqual([{ instanceId: "i-c", state: "running", bytes: GB }]);
      // One box: the only node is the swarm manager, carries the worker label and runs the platform too.
      nodes = [{ ID: "box", Spec: { Role: "manager", Availability: "active", Labels: { role: "worker", platform: "true" } }, Status: { State: "ready" }, Description: { Resources: { MemoryBytes: 16 * GB } } }];
      tasks = [{ ID: "p", NodeID: "box", Status: { State: "running" }, Spec: { Resources: { Limits: { MemoryBytes: 2.5 * GB } } } }, inst("c", "box", "running")];
      cap = await d.capacity();
      expect(cap).toMatchObject({ totalBytes: 16 * GB, reservedBytes: GB });
    } finally { await d.close(); srv.close(); }
  });

  it("capacity lists plain containers (another environment's instances and holders) at most once per PLAIN_LIST_TTL_MS, off the admission path", async () => {
    const GB = 1024 ** 3;
    const sock = join(dir, "cap-plain.sock");
    const node = { ID: "box", Spec: { Role: "manager", Availability: "active", Labels: { role: "worker" } }, Status: { State: "ready" }, Description: { Resources: { MemoryBytes: 16 * GB } } };
    const task = { ID: "t", NodeID: "box", Status: { State: "running" }, Spec: { Resources: { Reservations: { MemoryBytes: GB } }, ContainerSpec: { Labels: { "hermes.instance": "i-swarm" } } } };
    let plain: unknown[] = [
      { State: "running", Labels: { "hermes.instance": "i-plain", "hermes.reserve": String(GB) } },
      { State: "running", Labels: { "hermes.instance": "i-plain", "hermes.role": "netns" } },
      { State: "running", Labels: { "hermes.instance": "i-swarm", "com.docker.swarm.task.id": "t" } }, // the swarm task's container: counted from /tasks
    ];
    let listings = 0;
    const srv = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url!.startsWith("/containers/json")) { listings++; return res.end(JSON.stringify(plain)); }
      res.end(JSON.stringify(req.url!.startsWith("/nodes") ? [node] : [task]));
    }).listen(sock);
    await new Promise((r) => srv.once("listening", r));
    const d = new DockerDriver({ socketPath: sock, constraint: "node.labels.role==worker", memoryBytes: 1, nanoCpus: 1 });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const want = { totalBytes: 16 * GB, reservedBytes: 2 * GB + HOLDER_RESERVE_BYTES };
      expect(await d.capacity()).toMatchObject(want);
      expect((await d.capacity())!.holders).toEqual([
        { instanceId: "i-swarm", state: "running", bytes: GB },
        { instanceId: "i-plain", state: "running", bytes: GB },
        { instanceId: "", state: "running", bytes: HOLDER_RESERVE_BYTES }, // a holder never marks its instance placed
      ]);
      for (let i = 0; i < 20; i++) await d.capacity(); // a wake burst: /nodes + /tasks only
      expect(listings).toBe(1);
      // Stale: answered from the cache at once, refreshed in the background for the next call.
      plain = [];
      vi.setSystemTime(Date.now() + PLAIN_LIST_TTL_MS);
      expect(await d.capacity()).toMatchObject(want);
      await vi.waitFor(() => expect(listings).toBe(2));
      await vi.waitFor(async () => expect(await d.capacity()).toMatchObject({ reservedBytes: GB }));
      expect(listings).toBe(2);
    } finally { vi.useRealTimers(); await d.close(); srv.close(); }
  });

  it("matches single swarm constraints against node specs", () => {
    expect(matchesConstraint({ Role: "manager", Labels: { role: "worker" } }, "node.labels.role==worker")).toBe(true);
    expect(matchesConstraint({ Role: "worker", Labels: { role: "manager" } }, "node.labels.role==worker")).toBe(false);
    expect(matchesConstraint({ Role: "worker" }, "node.role==worker")).toBe(true);
    expect(matchesConstraint({ Role: "manager" }, "node.role == worker")).toBe(false);
  });

  it("maps task states", () => {
    expect(mapTaskState("running", "running", 1)).toBe("running");
    expect(mapTaskState("preparing", "running", 1)).toBe("starting");
    expect(mapTaskState("failed", "running", 1)).toBe("failed");
    expect(mapTaskState("shutdown", "shutdown", 0)).toBe("stopped");
    expect(mapTaskState("running", "shutdown", 0)).toBe("stopping"); // still flushing after SIGTERM
    expect(mapTaskState("complete", "shutdown", 0)).toBe("stopped");
    expect(demuxDockerLogs(Buffer.from("plain\ntext\n"))).toEqual(["plain", "text"]);
  });
});

describe("DockerDriver.removeVolume", () => {
  const mk = (taskStates: string[][]) => {
    const calls: string[] = [];
    let round = 0;
    const d = new DockerDriver({ socketPath: "/nonexistent", constraint: "x", memoryBytes: 1, nanoCpus: 1, registryAuthB64: "c2VjcmV0" });
    (d as any).call = async (method: string, path: string, body?: any, auth?: boolean) => {
      if (auth) calls.push("AUTH");
      calls.push(`${method} ${path.split("?")[0]}${body?.Mode ? ` ${JSON.stringify(body.Mode)} ${body.TaskTemplate.ContainerSpec.Env}` : ""}`);
      if (path.startsWith("/tasks")) return { json: (taskStates[Math.min(round++, taskStates.length - 1)] ?? []).map((st) => ({ ID: "t", Status: { State: st, Err: st === "failed" ? "task: non-zero exit (3)" : undefined } })) };
      return { json: {} };
    };
    return { d, calls };
  };
  it("runs a global purge job on the workers, waits, and always removes the job service", async () => {
    const { d, calls } = mk([["running", "running"], ["complete", "complete"]]);
    await d.removeVolume("hermes-user-abc123def456", { pollMs: 1 });
    expect(calls[0]).toContain('POST /services/create {"GlobalJob":{}} VOL=hermes-user-abc123def456');
    expect(calls.at(-1)).toMatch(/^DELETE \/services\/purge-hermes-user-abc123def456-0/);
  });
  it("retries while the volume is still in use, then throws when it never goes", async () => {
    const { d, calls } = mk([["failed"]]);
    await expect(d.removeVolume("hermes-user-abc123def456", { pollMs: 1, attempts: 3 })).rejects.toThrow(/volume is in use/);
    // MEM-H2: a volume a container still has mounted is never wiped under it (and never reported as purged): rm only.
    expect(calls.filter((c) => c.startsWith("POST /services/create"))).toHaveLength(3);
    expect(calls.filter((c) => c.startsWith("DELETE /services/purge-"))).toHaveLength(3);
  });
  it("never sends the private registry's credentials with the public purge image (Docker Hub rejects them: 'No such image')", async () => {
    const { d, calls } = mk([["complete"]]);
    await d.removeVolume("hermes-user-abc123def456", { pollMs: 1 });
    expect(calls).not.toContain("AUTH");
  });
  it("falls back to wiping the volume through a mount when the docker socket is unreachable (gVisor workers)", async () => {
    const bodies: any[] = [];
    const d = new DockerDriver({ socketPath: "/nonexistent", constraint: "x", memoryBytes: 1, nanoCpus: 1 });
    (d as any).call = async (_m: string, path: string, body?: any) => {
      if (body?.Mode) bodies.push(body);
      if (path.startsWith("/tasks")) {
        const wipe = bodies.at(-1).TaskTemplate.ContainerSpec.Command[2].startsWith("find");
        return { json: [{ ID: "t", Status: wipe ? { State: "complete" } : { State: "failed", Err: "task: non-zero exit (1)" } }] };
      }
      return { json: {} };
    };
    await d.removeVolume("hermes-user-abc123def456", { pollMs: 1 });
    expect(bodies).toHaveLength(2);
    expect(bodies[0].TaskTemplate.ContainerSpec.Command[2]).toContain('*"in use"*) exit 3');
    expect(bodies[1].TaskTemplate.ContainerSpec.Mounts[0]).toMatchObject({ Type: "volume", Source: "hermes-user-abc123def456", Target: "/vol" });
    expect(bodies[1].TaskTemplate.ContainerSpec.Command[2]).toMatch(/^find \/vol -mindepth 1 -delete .*ls -A \/vol/); // wipes, then checks it stayed empty
  });
  it("MEM-H2: a wipe that does not leave the volume empty (something still writes to it) is a failure, not a purge", async () => {
    const d = new DockerDriver({ socketPath: "/nonexistent", constraint: "x", memoryBytes: 1, nanoCpus: 1 });
    let creates = 0, wipe = false;
    (d as any).call = async (_m: string, path: string, body?: any) => {
      if (body?.Mode) { creates++; wipe = body.TaskTemplate.ContainerSpec.Command[2].startsWith("find"); }
      if (path.startsWith("/tasks")) return { json: [{ ID: "t", Status: { State: "failed", Err: `task: non-zero exit (${wipe ? 5 : 1})` } }] };
      return { json: {} };
    };
    await expect(d.removeVolume("hermes-user-abc123def456", { pollMs: 1, attempts: 2 })).rejects.toThrow(/could not remove volume.*wipe: task: non-zero exit \(5\)/);
    expect(creates).toBe(4);
  });
  it("never touches a volume that is not a per-user instance volume", async () => {
    const { d, calls } = mk([["complete"]]);
    await expect(d.removeVolume("hermes-browser-v3")).rejects.toThrow(/refusing/);
    await expect(d.removeVolume("../x")).rejects.toThrow(/refusing/);
    expect(calls).toHaveLength(0);
  });
});

describe("DockerDriver.listOwnedVolumes", () => {
  const mk = (envId: string | undefined, logLines: string[], state = "complete") => {
    const bodies: any[] = [];
    const calls: string[] = [];
    const d = new DockerDriver({ socketPath: "/nonexistent", constraint: "x", memoryBytes: 1, nanoCpus: 1, envId });
    (d as any).call = async (method: string, path: string, body?: any) => {
      calls.push(`${method} ${path.split("?")[0]}`);
      if (body?.Mode) bodies.push(body);
      if (path.startsWith("/tasks")) return { json: [{ ID: "t", Status: { State: state, Err: state === "failed" ? "task: non-zero exit (1)" : undefined } }], raw: Buffer.alloc(0) };
      if (path.includes("/logs")) return { json: null, raw: Buffer.from(logLines.join("\n") + "\n") };
      return { json: {}, raw: Buffer.alloc(0) };
    };
    return { d, bodies, calls };
  };
  it("lists the workers' per-user volumes through a read-only job, leaving out the other environment's", async () => {
    const { d, bodies, calls } = mk("5a90000000000000", [
      "V hermes-user-aaaaaaaaaaaa", "V hermes-user-bbbbbbbbbbbb", "V hermes-user-cccccccccccc", "V hermes-browser-v3", "junk",
      "L hermes-user-aaaaaaaaaaaa 5a90000000000000", "L hermes-user-bbbbbbbbbbbb 0123456789abcdef",
    ]);
    expect(await d.listOwnedVolumes({ pollMs: 1 })).toEqual([
      { name: "hermes-user-aaaaaaaaaaaa", labelled: true },   // this environment's label
      { name: "hermes-user-cccccccccccc", labelled: false },  // label unreadable: listed, ownership still to be proven
    ]);                                                       // bbbb: another environment's, never listed
    expect(bodies[0].Mode).toEqual({ GlobalJob: {} });
    expect(bodies[0].TaskTemplate.ContainerSpec.Mounts).toEqual([{ Type: "bind", Source: "/var/lib/docker/volumes", Target: "/vols", ReadOnly: true }]);
    expect(calls.at(-1)).toMatch(/^DELETE \/services\/hermes-volumes-/);
  });
  it("lists nothing without an environment id, and throws when the job fails (nothing is swept)", async () => {
    expect(await mk(undefined, ["V hermes-user-aaaaaaaaaaaa"]).d.listOwnedVolumes({ pollMs: 1 })).toBeNull();
    await expect(mk("5a90000000000000", [], "failed").d.listOwnedVolumes({ pollMs: 1 })).rejects.toThrow(/could not list volumes/);
  });
});
