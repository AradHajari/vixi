// A host without swarm (self-hosting): the instance network, data volume deletion, missing containers and the image rule.
import { spawnSync } from "node:child_process";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkHolderContainer, checkUserContainer, createDockerProxy, Denied, type ProxyOptions } from "../src/docker-proxy";
import { ContainerDriver, type ContainerDriverOptions } from "../src/drivers/container";
import { FakeEngine } from "./fake-container-engine";

const ENV = "e355a44bd202848b", OTHER = "6b5e9fafc0a751a9", TOKEN = "t0ken";
const IMG = "ghcr.io/x/vixi-user:v1", JOB = "docker:27-cli";
const ID = "0d08b2e13923", NAME = `hermes-u-${ID}`, HOLDER = `hermes-n-${ID}`, VOL = `hermes-user-${ID}`;
const NO_SWARM = 'This node is not a swarm manager. Use "docker swarm init" or "docker swarm join" to connect this node to swarm and try again.';
const popts: ProxyOptions = { socketPath: "", envId: ENV, token: TOKEN, constraint: "", imageRe: /^ghcr\.io\/x\/vixi-user:v1$/, jobImage: JOB };
const spec = (env: Record<string, string> = {}) => ({ userId: "u-1", instanceId: "i-1", serviceName: NAME, volumeName: VOL, image: IMG, env: { HERMES_INSTANCE_ID: "i-1", HERMES_INSTANCE_TOKEN: "a".repeat(43), ...env } });

const engine = new FakeEngine();
const servers: Server[] = [];
const closers: Array<() => Promise<void>> = [];
let base: string, hosted: string;
async function serve(o: Partial<ProxyOptions>) {
  const s = createDockerProxy({ ...popts, socketPath: engine.sock, ...o });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  servers.push(s);
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
beforeAll(async () => {
  await engine.listen();
  base = await serve({ network: "vixi-sandbox" });
  hosted = await serve({ constraint: "node.labels.role==worker" });
});
afterAll(async () => {
  for (const c of closers) await c();
  for (const s of servers) { s.closeAllConnections(); await new Promise((r) => s.close(r)); }
  await engine.close();
});
beforeEach(() => engine.reset());

function drv(url = base, extra: Partial<ContainerDriverOptions> = {}) {
  const d = new ContainerDriver({ socketPath: url.replace("http://", `http://:${TOKEN}@`), memoryBytes: 2 ** 30, reserveBytes: 2 ** 30, nanoCpus: 1e9, envId: ENV,
    fetch: (async () => new Response(null, { status: 404 })) as unknown as typeof fetch, ...extra });
  closers.push(() => d.close());
  return d;
}
const del = (name: string, url = base) => fetch(`${url}/volumes/${name}`, { method: "DELETE", headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.status);
const denied = (f: () => unknown) => { try { f(); return false; } catch (e) { return e instanceof Denied; } };

describe("instance network", () => {
  const holder = (network?: string): any => drv(base, { network }).holderBody(spec());
  it("puts the holder on INSTANCE_NETWORK, the default bridge when unset", async () => {
    expect(holder().HostConfig.NetworkMode).toBe("bridge");
    await drv(base, { network: "vixi-sandbox" }).create(spec());
    expect(engine.containers.get(HOLDER)!.body.HostConfig.NetworkMode).toBe("vixi-sandbox");
  });
  it("the proxy allows exactly its own network", () => {
    for (const [own, asked, ok] of [
      [undefined, "bridge", true], ["bridge", "bridge", true], ["vixi-sandbox", "vixi-sandbox", true],
      ["vixi-sandbox", "bridge", false], ["vixi-sandbox", "vixi-internal", false], ["vixi-sandbox", "host", false],
      [undefined, "vixi-sandbox", false], [undefined, "host", false], ["vixi-sandbox", `container:${NAME}`, false],
    ] as const) expect(denied(() => checkHolderContainer(holder(asked), HOLDER, { ...popts, network: own })), `${own} <- ${asked}`).toBe(!ok);
    const unset = holder("vixi-sandbox");
    delete unset.HostConfig.NetworkMode;
    expect(denied(() => checkHolderContainer(unset, HOLDER, { ...popts, network: "vixi-sandbox" }))).toBe(true);
  });
});

describe("data volumes", () => {
  it("removes its own, waits while it is in use, and takes a missing one as done", async () => {
    engine.volumes.set(VOL, { Name: VOL, Labels: { "hermes.env": ENV } });
    engine.volumeBusy = 2;
    await drv().removeVolume(VOL, { pollMs: 1 });
    expect(engine.volumes.size).toBe(0);
    await drv().removeVolume(VOL, { pollMs: 1 });
    await expect(drv().removeVolume("postgres-data")).rejects.toThrow(/refusing/);
  });
  it("the proxy refuses another deployment's, unlabelled and other volumes, and any parameter", async () => {
    const put = (name: string, Labels: object | null) => engine.volumes.set(name, { Name: name, Labels });
    put(VOL, { "hermes.env": OTHER }); put("hermes-user-aaaaaaaaaaaa", null); put("postgres-data", { "hermes.env": ENV }); put("hermes-user-bbbbbbbbbbbb", { "hermes.env": ENV });
    for (const v of [VOL, "hermes-user-aaaaaaaaaaaa", "postgres-data", "hermes-user-bbbbbbbbbbbb?force=1", "hermes-user-..%2Fx"]) expect(await del(v), v).toBe(403);
    expect(engine.calledWith("DELETE", /volumes/)).toHaveLength(0);
    expect(await del("hermes-user-bbbbbbbbbbbb")).toBe(204);
  });
  it("stays closed on a swarm host's proxy", async () => {
    engine.volumes.set(VOL, { Name: VOL, Labels: { "hermes.env": ENV } });
    expect(await del(VOL, hosted)).toBe(403);
    expect(engine.volumes.size).toBe(1);
  });
});

describe("a missing container", () => {
  const missing = { state: "missing", node: null, image: null };
  it("is missing, with no constraint or with one on a host that has no swarm", async () => {
    engine.noSwarm = NO_SWARM;
    expect(await drv().status(NAME)).toEqual(missing);
    expect(await drv(hosted, { constraint: "node.labels.role==worker" }).status(NAME)).toEqual(missing);
    expect(await drv(engine.sock, { constraint: "node.labels.role==worker", socketPath: engine.sock }).status(NAME)).toEqual(missing);
    expect(engine.calledWith("GET", /^\/services\//)).toHaveLength(2); // both really got the 503
  });
  it("is an error while a swarm has no leader: the service may be running", async () => {
    engine.noSwarm = "The swarm does not have a leader.";
    await expect(drv(hosted, { constraint: "node.labels.role==worker" }).status(NAME)).rejects.toThrow();
  });
});

describe("images and limits", () => {
  it("docker-proxy without USER_IMAGE_RE refuses every image", async () => {
    const none = { ...popts, imageRe: /(?!)/ };
    for (const Image of [IMG, "alpine", ""]) expect(denied(() => checkUserContainer({ ...(drv().userBody(spec()) as any), Image }, NAME, none)), Image).toBe(true);
    const src = (await import("node:fs")).readFileSync(new URL("../src/docker-proxy-main.ts", import.meta.url), "utf8");
    expect(src).toContain("env.USER_IMAGE_RE ? new RegExp(env.USER_IMAGE_RE) : /(?!)/");
    expect(src).not.toMatch(/example\.net|159-69/);
  });
  it("INSTANCE_NETWORK=host stops docker-proxy at start", () => {
    const r = spawnSync("npx", ["tsx", "src/docker-proxy-main.ts"], { cwd: new URL("..", import.meta.url), env: { ...process.env, ENV_ID: ENV, PROXY_TOKEN: TOKEN, INSTANCE_NETWORK: "host", PORT: "0" }, timeout: 30_000, encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("INSTANCE_NETWORK");
  });
  it("takes a raised process limit only with ALLOW_NPROC_LIMIT", () => {
    const body: any = drv().userBody(spec({ HERMES_NPROC_LIMIT: "4096" }));
    expect(denied(() => checkUserContainer(body, NAME, popts))).toBe(true);
    expect(denied(() => checkUserContainer(body, NAME, { ...popts, allowNprocLimit: true }))).toBe(false);
  });
});
