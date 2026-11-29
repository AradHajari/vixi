// Docker policy proxy: DockerDriver works through it end to end; everything outside the policy is refused.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDockerProxy } from "../src/docker-proxy";
import { DockerDriver, LIST_SCRIPT, RM_SCRIPT } from "../src/drivers/docker";

const ENV = "e355a44bd202848b", OTHER = "6b5e9fafc0a751a9", TOKEN = "t0ken";
const IMG = "registry.203-0-113-10.example.net/hermes-user:staging";
const JOB_PIN = "docker:27-cli@sha256:" + "cd".repeat(32);
let services: Record<string, { ID: string; Version: { Index: number }; Spec: any }> = {};
const seen: Array<{ method: string; url: string; body: any }> = [];
let docker: Server, proxy: Server, dir: string, base: string;
const okFetch = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "dproxy-"));
  const sock = join(dir, "docker.sock");
  docker = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : null;
      seen.push({ method: req.method!, url: req.url!, body });
      const send = (code: number, obj: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
      const url = new URL(req.url!, "http://x");
      let m: RegExpMatchArray | null;
      if (req.method === "POST" && url.pathname === "/services/create") {
        services[body.Name] = { ID: `id-${body.Name}`, Version: { Index: 1 }, Spec: body };
        return send(201, { ID: `id-${body.Name}` });
      }
      if (req.method === "GET" && url.pathname === "/services") return send(200, Object.values(services));
      if ((m = url.pathname.match(/^\/services\/([^/]+)\/logs$/))) { res.writeHead(200, { "content-type": "text/plain" }); return res.end("V hermes-user-abcdef123456\n"); }
      if ((m = url.pathname.match(/^\/services\/([^/]+)$/))) {
        const name = decodeURIComponent(m[1]!);
        const svc = services[name] ?? Object.values(services).find((s) => s.ID === name);
        if (!svc) return send(404, { message: "service not found" });
        if (req.method === "GET") return send(200, svc);
        if (req.method === "DELETE") { delete services[svc.Spec.Name]; return send(200, {}); }
      }
      if (req.method === "POST" && (m = url.pathname.match(/^\/services\/([^/]+)\/update$/))) {
        const svc = Object.values(services).find((s) => s.ID === decodeURIComponent(m![1]!))!;
        svc.Spec = body; svc.Version.Index++;
        return send(200, { Warnings: [] });
      }
      if (url.pathname === "/tasks") {
        const f = JSON.parse(url.searchParams.get("filters") ?? "{}");
        if (f.service) return send(200, [{ ID: "j1", NodeID: "n1", DesiredState: "shutdown", CreatedAt: "2026-11-15T10:00:00Z", Status: { State: "complete" } }]);
        return send(200, [{ ID: "t1", NodeID: "n1", DesiredState: "running", CreatedAt: "2026-11-15T10:00:00Z", Status: { State: "running" },
          Spec: { ContainerSpec: { Env: ["HERMES_INSTANCE_TOKEN=secret"], Labels: { "hermes.instance": "i1", "hermes.user": "u" } }, Resources: { Reservations: { MemoryBytes: 5 } } } }]);
      }
      if (url.pathname === "/nodes") return send(200, [{ ID: "n1", Spec: { Role: "worker", Availability: "active", Labels: { role: "worker" } }, Status: { State: "ready" }, Description: { Hostname: "w1", Resources: { MemoryBytes: 100 }, TLSInfo: { TrustRoot: "x" } } }]);
      if (url.pathname === "/nodes/n1") return send(200, { ID: "n1", Description: { Hostname: "worker-1" } });
      send(200, { reached: req.url });
    });
  });
  await new Promise<void>((r) => docker.listen(sock, r));
  proxy = createDockerProxy({ socketPath: sock, envId: ENV, token: TOKEN, constraint: "node.labels.role==worker", imageRe: /^registry\.203-0-113-10\.example\.net\/hermes-user(:[\w][\w.-]{0,127})?(@sha256:[0-9a-f]{64})?$/, jobImage: JOB_PIN });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});
afterAll(async () => { proxy.close(); docker.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { services = {}; seen.length = 0; });

const drv = (envId = ENV, token = TOKEN) => new DockerDriver({ socketPath: base.replace("http://", `http://:${token}@`), constraint: "node.labels.role==worker", memoryBytes: 1, nanoCpus: 1, envId, fetch: okFetch, browserVolume: "hermes-browser-c156-ab0.39.1" });
const spec = (id = "0d08b2e13923") => ({ userId: "u1", instanceId: "i1", serviceName: `hermes-u-${id}`, volumeName: `hermes-user-${id}`, image: IMG, env: { A: "1" } });
const call = (method: string, path: string, body?: unknown, token = TOKEN) =>
  fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

describe("docker policy proxy", () => {
  it("lets DockerDriver create, wake, sleep, read status/logs/capacity and destroy its own services", async () => {
    const d = drv();
    await d.create(spec());
    expect(services["hermes-u-0d08b2e13923"]!.Spec.Labels["hermes.env"]).toBe(ENV);
    await d.stop("hermes-u-0d08b2e13923");
    await d.start("hermes-u-0d08b2e13923", { B: "2" }, IMG);
    expect((await d.status("hermes-u-0d08b2e13923")).node).toBe("worker-1");
    expect(await d.logs("hermes-u-0d08b2e13923", 10)).toEqual(["V hermes-user-abcdef123456"]);
    expect((await d.listOwned())!.map((s) => s.name)).toEqual(["hermes-u-0d08b2e13923"]);
    const cap = await d.capacity();
    expect(cap).toMatchObject({ totalBytes: 100, reservedBytes: 5, holders: [{ instanceId: "i1" }] });
    await d.destroy("hermes-u-0d08b2e13923");
    expect(services).toEqual({});
  });

  it("strips task env and node details from listings", async () => {
    const tasks = await (await call("GET", `/tasks?filters=${encodeURIComponent(JSON.stringify({ "desired-state": ["running"] }))}`)).json();
    expect(JSON.stringify(tasks)).not.toContain("secret");
    expect(JSON.stringify(tasks)).not.toContain("hermes.user");
    expect(JSON.stringify(await (await call("GET", "/v1.43/nodes")).json())).not.toContain("TrustRoot");
  });

  it("runs the purge and volume-list jobs on the pinned image with the env label", async () => {
    const d = drv();
    await d.removeVolume("hermes-user-abcdef123456", { attempts: 1, pollMs: 1 });
    const job = seen.find((r) => r.url === "/services/create")!.body;
    expect(job.TaskTemplate.ContainerSpec.Image).toBe(JOB_PIN);
    expect(job.Labels).toEqual({ "hermes.purge": "hermes-user-abcdef123456", "hermes.env": ENV });
    expect(seen.some((r) => r.method === "DELETE")).toBe(true);
    expect(await d.listOwnedVolumes({ pollMs: 1 })).toEqual([{ name: "hermes-user-abcdef123456", labelled: false }]);
    seen.length = 0;
    await d.volumeUsage(["hermes-user-abcdef123456"], { pollMs: 1 }).catch(() => null);
    expect(seen.find((r) => r.url === "/services/create")!.body.TaskTemplate.ContainerSpec.Env).toEqual(["VOLS=hermes-user-abcdef123456"]);
  });

  it("refuses another environment's services and volumes", async () => {
    await drv(OTHER).create(spec("aaaaaaaaaaaa")).catch((e) => expect(String(e)).toMatch(/403/));
    services["hermes-u-bbbbbbbbbbbb"] = { ID: "id-b", Version: { Index: 1 }, Spec: { Name: "hermes-u-bbbbbbbbbbbb", Labels: { "hermes.env": OTHER, "hermes.managed": "control" }, TaskTemplate: { ContainerSpec: { Image: IMG } } } };
    const d = drv();
    await expect(d.stop("hermes-u-bbbbbbbbbbbb")).rejects.toThrow(/403/);
    await expect(d.destroy("hermes-u-bbbbbbbbbbbb")).rejects.toThrow(/403/);
    await expect(d.logs("hermes-u-bbbbbbbbbbbb", 5)).rejects.toThrow(/403/);
    await expect(d.removeVolume("hermes-user-bbbbbbbbbbbb", { attempts: 1, pollMs: 1 })).rejects.toThrow(/another environment/);
    expect((await call("GET", `/services?filters=${encodeURIComponent(JSON.stringify({ label: ["hermes.managed=control"] }))}`)).status).toBe(403);
    expect(services["hermes-u-bbbbbbbbbbbb"]).toBeDefined();
  });

  it("refuses dangerous service specs", async () => {
    const good = drv().serviceSpec({ ...spec(), image: IMG });
    const bad = (f: (s: any) => void) => { const s = structuredClone(good) as any; f(s); return call("POST", "/services/create", s).then((r) => r.status); };
    expect(await call("POST", "/services/create", good).then((r) => r.status)).toBe(201);
    expect(await bad((s) => { s.TaskTemplate.ContainerSpec.Image = "alpine"; })).toBe(403);
    expect(await bad((s) => { s.TaskTemplate.ContainerSpec.Mounts.push({ Type: "bind", Source: "/", Target: "/host" }); })).toBe(403);
    expect(await bad((s) => { s.TaskTemplate.ContainerSpec.Mounts[0].VolumeOptions.DriverConfig = { Name: "local", Options: { type: "none", o: "bind", device: "/" } }; })).toBe(403);
    expect(await bad((s) => { s.TaskTemplate.ContainerSpec.Mounts[0].Source = "hermes-user-ffffffffffff"; })).toBe(403);
    expect(await bad((s) => { s.TaskTemplate.ContainerSpec.CapabilityAdd = ["CAP_SYS_ADMIN"]; })).toBe(403);
    expect(await bad((s) => { s.TaskTemplate.ContainerSpec.CapabilityAdd = [...s.TaskTemplate.ContainerSpec.CapabilityAdd, "CAP_NET_ADMIN"]; })).toBe(403);
    expect(await bad((s) => { s.TaskTemplate.ContainerSpec.Secrets = [{ SecretID: "x" }]; })).toBe(403);
    expect(await bad((s) => { s.TaskTemplate.Networks = [{ Target: "dokploy-network" }]; })).toBe(403);
    expect(await bad((s) => { s.TaskTemplate.Placement.Constraints = ["node.role==manager"]; })).toBe(403);
    expect(await bad((s) => { s.EndpointSpec.Ports = [{ TargetPort: 22, PublishedPort: 2222 }]; })).toBe(403);
    expect(await bad((s) => { s.Name = "dokploy"; })).toBe(403);
    expect(await bad((s) => { s.Labels["hermes.env"] = OTHER; })).toBe(403);
    expect(await bad((s) => { s.TaskTemplate.ContainerSpec.Privileges = { NoNewPrivileges: false }; })).toBe(403);
    expect(await bad((s) => { s.TaskTemplate.ContainerSpec.Env = [...(s.TaskTemplate.ContainerSpec.Env ?? []), "VIXI_RUNTIME=runc"]; })).toBe(403);
    expect(await bad((s) => { s.TaskTemplate.ContainerSpec.Env = [...(s.TaskTemplate.ContainerSpec.Env ?? []), "HERMES_NPROC_LIMIT=0"]; })).toBe(403);
    const job = (script: string, mounts: unknown[], name = "purge-hermes-user-abcdef123456-0", where = "node.role==worker") => call("POST", "/services/create", {
      Name: name, Labels: { "hermes.purge": "hermes-user-abcdef123456" }, Mode: { GlobalJob: {} },
      TaskTemplate: { ContainerSpec: { Image: "docker:27-cli", Command: ["sh", "-c", script], Env: ["VOL=hermes-user-abcdef123456"], Mounts: mounts }, RestartPolicy: { Condition: "none" }, Placement: { Constraints: [where] } },
    }).then((r) => r.status);
    const sock = [{ Type: "bind", Source: "/var/run/docker.sock", Target: "/var/run/docker.sock" }];
    expect(await job(RM_SCRIPT, sock)).toBe(201);
    expect(await job(RM_SCRIPT, sock, undefined, "node.labels.role==worker")).toBe(201); // one box: the worker label
    expect(await job(RM_SCRIPT, sock, undefined, "node.labels.platform==true")).toBe(403);
    expect(await job("docker run --privileged -v /:/h alpine", sock)).toBe(403);
    expect(await job(RM_SCRIPT, [{ Type: "bind", Source: "/", Target: "/var/run/docker.sock" }])).toBe(403);
    expect(await job(LIST_SCRIPT, sock, "hermes-volumes-x")).toBe(403);
  });

  it("refuses everything outside the policy and calls without the token", async () => {
    for (const [m, p] of [["POST", "/containers/create"], ["GET", "/containers/json"], ["POST", "/exec/x/start"], ["GET", "/secrets"], ["POST", "/swarm/update"],
      ["POST", "/nodes/n1/update"], ["GET", "/images/json"], ["POST", "/volumes/create"], ["GET", "/system/df"], ["POST", "/build"], ["GET", "/services/dokploy"]] as const) {
      expect([403, 404], `${m} ${p}`).toContain((await call(m, p, m === "POST" ? {} : undefined)).status);
    }
    expect(seen.filter((r) => !r.url.startsWith("/services/dokploy"))).toEqual([]);
    expect((await call("GET", "/_ping", undefined, "wrong")).status).toBe(401);
    await expect(drv(ENV, "nope").listOwned()).rejects.toThrow(/401/);
  });
});
