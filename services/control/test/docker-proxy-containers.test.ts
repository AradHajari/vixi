// Docker policy proxy, plain instance containers (ContainerDriver, docs/runbooks/hibernate.md): the driver's whole
// hibernate/restore cycle works through it; every widening of an instance or holder body, any other exec, checkpoint
// name or container, and every route on another environment's containers is refused (403) before it reaches dockerd.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkHibernateExec, checkHolderContainer, checkUserContainer, createDockerProxy, Denied, type ProxyOptions } from "../src/docker-proxy";
import { ContainerDriver, epochTag, HIBERNATE_CMD, specFingerprint } from "../src/drivers/container";
import { JOB_IMAGE, RM_SCRIPT } from "../src/drivers/docker";
import { FakeEngine } from "./fake-container-engine";

const MiB = 2 ** 20, GiB = 2 ** 30;
const ENV = "e355a44bd202848b", OTHER = "6b5e9fafc0a751a9", TOKEN = "t0ken";
const IMG = "registry.203-0-113-10.example.net/hermes-user:staging";
const JOB_PIN = "docker:27-cli@sha256:" + "cd".repeat(32);
const ID = "0d08b2e13923", NAME = `hermes-u-${ID}`, HOLDER = `hermes-n-${ID}`;
const O = "hermes-u-ffffffffffff", OH = "hermes-n-ffffffffffff"; // another environment's instance and holder
const T1 = "a".repeat(43), T2 = "b".repeat(43);
const imageRe = /^registry\.203-0-113-10\.example\.net\/hermes-user(:[\w][\w.-]{0,127})?(@sha256:[0-9a-f]{64})?$/;
const popts: ProxyOptions = { socketPath: "", envId: ENV, token: TOKEN, constraint: "node.labels.role==worker", imageRe, jobImage: JOB_PIN };
const noRegistry = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch;
const spec = (env: Record<string, string> = {}, id = ID) => ({ userId: "u-1", instanceId: "i-1", serviceName: `hermes-u-${id}`, volumeName: `hermes-user-${id}`, image: IMG,
  env: { HERMES_INSTANCE_ID: "i-1", HERMES_MODEL_KEY: "sk-one", HERMES_RESUME_INTERRUPTED: "1", HERMES_INSTANCE_TOKEN: T1, ...env } });
const PREPARE = { AttachStdout: true, AttachStderr: true, Tty: false, User: "root", Cmd: [HIBERNATE_CMD, "prepare"], Env: [] };

let engine: FakeEngine, proxy: Server, base: string;
const drivers: ContainerDriver[] = [];
beforeAll(async () => {
  engine = new FakeEngine();
  await engine.listen();
  proxy = createDockerProxy({ ...popts, socketPath: engine.sock });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});
afterAll(async () => { proxy.closeAllConnections(); await new Promise((r) => proxy.close(r)); await engine.close(); });
beforeEach(() => engine.reset());
afterEach(async () => { await Promise.all(drivers.splice(0).map((d) => d.close())); });

const drv = (envId = ENV, extra: Partial<ConstructorParameters<typeof ContainerDriver>[0]> = {}) => {
  const d = new ContainerDriver({ socketPath: base.replace("http://", `http://:${TOKEN}@`), memoryBytes: 1536 * MiB, reserveBytes: GiB, nanoCpus: 2e9, envId, fetch: noRegistry,
    browserVolume: "hermes-browser-c156-ab0.39.1", hibernate: { enabled: true, diskBudgetBytes: 20 * GiB, maxAgeMs: 86_400_000, epoch: "1" }, ...extra });
  drivers.push(d);
  return d;
};
async function settle(d: ContainerDriver, name = NAME) {
  const i = d as unknown as { pending: Map<string, Promise<void>>; pruning: Promise<unknown> | null };
  await i.pending.get(name);
  await i.pruning;
}
const call = (method: string, path: string, body?: unknown, token = TOKEN) =>
  fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const status = (method: string, path: string, body?: unknown) => call(method, path, body).then((r) => r.status);
const filters = (f: unknown) => `filters=${encodeURIComponent(JSON.stringify(f))}`;
/** The instance body ContainerDriver sends (with its hermes.spec label). */
const userBody = (d = drv(), s = spec()): any => { const b = structuredClone(d.userBody(s)) as any; b.Labels["hermes.spec"] = specFingerprint(b); return b; };
const holderBody = (d = drv(), s = spec()): any => { const b = structuredClone(d.holderBody(s)) as any; b.Labels["hermes.spec"] = specFingerprint(b); return b; };
const denied = (f: () => unknown) => { try { f(); return null; } catch (e) { return e instanceof Denied ? e.status : e; } };

describe("docker policy proxy: plain instance containers", () => {
  it("lets ContainerDriver boot, hibernate, restore, sleep, read status/logs/listing/capacity and destroy its own containers", async () => {
    const d = drv();
    expect(await d.create(spec())).toEqual({ mode: "cold", fallback: "new" });
    expect(engine.containers.get(HOLDER)!.body.Image).toBe(JOB_PIN); // the holder runs the pinned job image
    expect(engine.containers.get(NAME)!.body.Image).toBe(IMG);
    expect(engine.calledWith("GET", /^\/images\/docker:27-cli@sha256:[0-9a-f]{64}\/json$/)).toHaveLength(1);

    await d.stop(NAME, { hibernate: true });
    await settle(d);
    expect(engine.containers.get(NAME)!.checkpoints).toHaveLength(1);
    expect((await d.hibernateStats()).sleeps).toEqual({ hibernated: 1, stopped: 0, skipped: {} });
    expect((await d.hibernateStats()).snapshots).toMatchObject({ count: 1, estBytes: 300 * MiB });

    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toMatchObject({ mode: "restore" });
    const [resume] = engine.calledWith("POST", new RegExp(`^/containers/${NAME}/exec$`)).slice(-1);
    expect(resume!.body.Env).toEqual([`HERMES_INSTANCE_TOKEN=${T2}`]);
    expect(engine.containers.get(NAME)!.checkpoints).toEqual([]);

    expect(await d.status(NAME)).toEqual({ state: "running", node: "box-1", image: IMG });
    expect(await d.logs(NAME, 10)).toEqual(["line one", "line two"]);
    expect((await d.listOwned())!.map((s) => s.name)).toEqual([NAME]);
    // The running holder counts too (16 MiB, no instance id); the proxy's stripped listing keeps hermes.role for that.
    expect(await d.capacity()).toEqual({ totalBytes: 64 * GiB, reservedBytes: GiB + 16 * MiB,
      holders: expect.arrayContaining([{ instanceId: "i-1", state: "running", bytes: GiB }, { instanceId: "", state: "running", bytes: 16 * MiB }]) });

    await d.stop(NAME);
    await settle(d);
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T1 }, IMG, { cold: true })).toEqual({ mode: "cold", fallback: "asked_cold" });
    await d.destroy(NAME);
    expect(engine.containers.size).toBe(0);
  });

  it("pulls only the user image (registry auth passed on) and the job image, which it pins", async () => {
    engine.missingImages.add(IMG);
    engine.missingImages.add(JOB_PIN);
    const auth = Buffer.from(JSON.stringify({ username: "u", password: "p" })).toString("base64");
    await drv(ENV, { registryAuthB64: auth }).create(spec());
    const pulls = engine.calledWith("POST", /^\/images\/create\?/);
    expect(pulls.map((p) => p.url).sort()).toEqual([
      `/images/create?fromImage=docker&tag=${encodeURIComponent(`sha256:${"cd".repeat(32)}`)}`,
      `/images/create?fromImage=${encodeURIComponent("registry.203-0-113-10.example.net/hermes-user")}&tag=staging`,
    ].sort());
    expect(pulls.find((p) => p.query.get("fromImage") !== "docker")!.headers["x-registry-auth"]).toBe(auth);
    engine.calls.length = 0;
    for (const q of ["fromImage=alpine&tag=latest", "fromImage=docker&tag=dind", `fromImage=${encodeURIComponent("registry.203-0-113-10.example.net/other")}&tag=x`, "fromSrc=-&repo=x", "fromImage=docker&tag=27-cli&platform=linux%2Farm64"]) {
      expect(await status("POST", `/images/create?${q}`), q).toBe(403);
    }
    expect(await status("GET", `/images/${IMG}/json`)).toBe(200);
    expect(await status("GET", `/images/${JOB_IMAGE}/json`)).toBe(200);
    for (const ref of ["alpine", "docker:dind", "registry.203-0-113-10.example.net/hermes-user:x/../../evil"]) expect(await status("GET", `/images/${ref}/json`), ref).toBe(403);
    expect(engine.calledWith("POST", /images\/create/)).toHaveLength(0);
    expect(await (await call("GET", `/images/${IMG}/json`)).json()).toEqual({ Id: expect.any(String), RepoTags: [IMG], RepoDigests: expect.any(Array) }); // stripped
  });

  it("passes the instance body ContainerDriver makes and refuses every widening of it", async () => {
    const d = drv();
    const create = (b: unknown, name = NAME) => status("POST", `/containers/create?name=${name}`, b);
    const bad = (f: (b: any) => void, name = NAME) => { const b = userBody(d); f(b); return create(b, name); };
    expect(await create(userBody(d))).toBe(201);
    engine.reset();
    const cases: Array<[string, (b: any) => void]> = [
      ["Runtime runc (no gVisor)", (b) => { b.HostConfig.Runtime = "runc"; }],
      ["Runtime runsc", (b) => { b.HostConfig.Runtime = "runsc"; }],
      ["Privileged", (b) => { b.HostConfig.Privileged = true; }],
      ["host network", (b) => { b.HostConfig.NetworkMode = "host"; }],
      ["bridge network", (b) => { b.HostConfig.NetworkMode = "bridge"; }],
      ["another instance's holder", (b) => { b.HostConfig.NetworkMode = `container:${OH}`; }],
      ["another container's netns", (b) => { b.HostConfig.NetworkMode = "container:dokploy-postgres"; }],
      ["bind mount", (b) => { b.HostConfig.Mounts.push({ Type: "bind", Source: "/", Target: "/host" }); }],
      ["Binds", (b) => { b.HostConfig.Binds = ["/:/host"]; }],
      ["volume driver bind", (b) => { b.HostConfig.Mounts[0].VolumeOptions.DriverConfig = { Name: "local", Options: { type: "none", o: "bind", device: "/" } }; }],
      ["another user's volume", (b) => { b.HostConfig.Mounts[0].Source = "hermes-user-ffffffffffff"; }],
      ["writable shared volume", (b) => { b.HostConfig.Mounts[1].ReadOnly = false; }],
      ["CAP_SYS_ADMIN", (b) => { b.HostConfig.CapAdd = [...b.HostConfig.CapAdd, "CAP_SYS_ADMIN"]; }],
      ["SYS_ADMIN", (b) => { b.HostConfig.CapAdd = ["SYS_ADMIN"]; }],
      ["no CapDrop", (b) => { delete b.HostConfig.CapDrop; }],
      ["seccomp unconfined", (b) => { b.HostConfig.SecurityOpt = ["no-new-privileges", "seccomp=unconfined"]; }],
      ["apparmor unconfined", (b) => { b.HostConfig.SecurityOpt = ["apparmor=unconfined"]; }],
      ["no no-new-privileges", (b) => { b.HostConfig.SecurityOpt = []; }],
      ["another environment's label", (b) => { b.Labels["hermes.env"] = OTHER; }],
      ["no environment label", (b) => { delete b.Labels["hermes.env"]; }],
      ["unmanaged", (b) => { b.Labels["hermes.managed"] = "someone"; }],
      ["extra label", (b) => { b.Labels["com.docker.compose.project"] = "x"; }],
      ["holder role on an instance", (b) => { b.Labels["hermes.role"] = "netns"; }],
      ["envkeys not a name list", (b) => { b.Labels["hermes.envkeys"] = "A,B;id"; }],
      ["VIXI_RUNTIME", (b) => { b.Env.push("VIXI_RUNTIME=runc"); }],
      ["HERMES_NPROC_LIMIT", (b) => { b.Env.push("HERMES_NPROC_LIMIT=0"); }],
      ["RestartPolicy always", (b) => { b.HostConfig.RestartPolicy = { Name: "always" }; }],
      ["RestartPolicy unless-stopped", (b) => { b.HostConfig.RestartPolicy = { Name: "unless-stopped" }; }],
      ["published port", (b) => { b.HostConfig.PortBindings = { "22/tcp": [{ HostPort: "2222" }] }; }],
      ["device", (b) => { b.HostConfig.Devices = [{ PathOnHost: "/dev/kvm", PathInContainer: "/dev/kvm" }]; }],
      ["host pid", (b) => { b.HostConfig.PidMode = "host"; }],
      ["extra hosts", (b) => { b.HostConfig.ExtraHosts = ["registry:10.0.0.1"]; }],
      ["Entrypoint", (b) => { b.Entrypoint = ["sh"]; }],
      ["User", (b) => { b.User = "0"; }],
      ["image", (b) => { b.Image = "alpine"; }],
      ["no memory limit", (b) => { b.HostConfig.Memory = 0; }],
      ["no pids limit", (b) => { delete b.HostConfig.PidsLimit; }],
      ["StopTimeout", (b) => { b.StopTimeout = 3600; }],
    ];
    for (const [what, f] of cases) expect(await bad(f), what).toBe(403);
    expect(await bad(() => undefined, "hermes-u-ffffffffffff"), "another instance's name (its own holder and volume do not match)").toBe(403);
    expect(await bad(() => undefined, "dokploy"), "not an instance name").toBe(403);
    expect(await status("POST", `/containers/create?name=${NAME}&platform=linux`, userBody(d))).toBe(403);
    expect(engine.calledWith("POST", /^\/containers\/create/)).toHaveLength(0);
    // The same rules as functions (the reasons).
    expect(denied(() => checkUserContainer(userBody(d), NAME, popts))).toBeNull();
    expect(String((() => { try { const b = userBody(d); b.HostConfig.Runtime = "runc"; checkUserContainer(b, NAME, popts); } catch (e) { return (e as Error).message; } })())).toMatch(/HostConfig\.Runtime is not allowed/);
  });

  it("passes the holder body (rewritten to the pinned job image) and refuses anything but `sleep infinity` under runc", async () => {
    const d = drv(ENV, { extraHosts: ["10.0.0.5 models.internal api.internal", "fd00::1 v6.internal"] });
    const create = (b: unknown, name = HOLDER) => status("POST", `/containers/create?name=${name}`, b);
    const hb = holderBody(d);
    expect(hb.HostConfig.ExtraHosts).toEqual(["models.internal:10.0.0.5", "api.internal:10.0.0.5", "v6.internal:fd00::1"]);
    expect(await create(hb)).toBe(201);
    const [sent] = engine.calledWith("POST", /^\/containers\/create\?name=hermes-n-/);
    expect(sent!.body).toEqual({ ...hb, Image: JOB_PIN });
    engine.reset();
    const bad = (f: (b: any) => void, name = HOLDER) => { const b = holderBody(d); f(b); return create(b, name); };
    const cases: Array<[string, (b: any) => void]> = [
      ["no runtime (gVisor)", (b) => { delete b.HostConfig.Runtime; }],
      ["runsc", (b) => { b.HostConfig.Runtime = "runsc"; }],
      ["host network", (b) => { b.HostConfig.NetworkMode = "host"; }],
      ["another netns", (b) => { b.HostConfig.NetworkMode = `container:${NAME}`; }],
      ["a shell", (b) => { b.Cmd = ["-c", "nc -l -p 22 -e sh"]; b.Entrypoint = ["sh"]; }],
      ["another command", (b) => { b.Cmd = ["3600"]; }],
      ["another image", (b) => { b.Image = "alpine"; }],
      ["the user image", (b) => { b.Image = IMG; }],
      ["Privileged", (b) => { b.HostConfig.Privileged = true; }],
      ["mounts", (b) => { b.HostConfig.Mounts = [{ Type: "bind", Source: "/", Target: "/host" }]; }],
      ["writable rootfs", (b) => { b.HostConfig.ReadonlyRootfs = false; }],
      ["caps", (b) => { b.HostConfig.CapAdd = ["NET_ADMIN"]; }],
      ["big memory", (b) => { b.HostConfig.Memory = GiB; }],
      ["many pids", (b) => { b.HostConfig.PidsLimit = 4096; }],
      ["bad extra host", (b) => { b.HostConfig.ExtraHosts = ["evil host:1.2.3.4"]; }],
      ["restart always", (b) => { b.HostConfig.RestartPolicy = { Name: "always" }; }],
      ["no role label", (b) => { delete b.Labels["hermes.role"]; }],
      ["another environment", (b) => { b.Labels["hermes.env"] = OTHER; }],
      ["Env", (b) => { b.Env = ["A=1"]; }],
      ["SIGTERM", (b) => { b.StopSignal = "SIGTERM"; }],
    ];
    for (const [what, f] of cases) expect(await bad(f), what).toBe(403);
    expect(await create(holderBody(d), NAME), "a holder under an instance name").toBe(403);
    expect(await create(userBody(d), HOLDER), "an instance under a holder name").toBe(403);
    expect(engine.calledWith("POST", /^\/containers\/create/)).toHaveLength(0);
    expect(denied(() => checkHolderContainer(holderBody(d), HOLDER, popts))).toBeNull();
    expect(checkHolderContainer(holderBody(d), HOLDER, popts).Image).toBe(JOB_PIN);
  });

  it("execs: only `vixi-hibernate prepare|resume` as root in an instance container; only exec ids it created can be started or read", async () => {
    await drv().create(spec());
    engine.calls.length = 0;
    const exec = (b: unknown, name = NAME) => call("POST", `/containers/${name}/exec`, b);
    const r = await exec(PREPARE);
    expect(r.status).toBe(201);
    const { Id } = (await r.json()) as { Id: string };
    expect((await call("POST", `/exec/${Id}/start`, { Detach: false, Tty: false })).status).toBe(200);
    expect(await (await call("GET", `/exec/${Id}/json`)).json()).toEqual({ ExitCode: 0, Running: false }); // stripped
    expect((await exec({ ...PREPARE, Cmd: [HIBERNATE_CMD, "resume"], Env: [`HERMES_INSTANCE_TOKEN=${T2}`] })).status).toBe(201);
    expect((await exec({ ...PREPARE, Cmd: [HIBERNATE_CMD, "prepare", "--no-backup"] })).status).toBe(201);
    const resume = (Env: unknown) => ({ ...PREPARE, Cmd: [HIBERNATE_CMD, "resume"], Env });
    const refused: Array<[string, object, string?]> = [
      ["a shell", { ...PREPARE, Cmd: ["sh", "-c", "id"] }],
      ["the helper with extra args", { ...PREPARE, Cmd: [HIBERNATE_CMD, "prepare", ";", "id"] }],
      ["another helper verb", { ...PREPARE, Cmd: [HIBERNATE_CMD, "shell"] }],
      ["the helper by another path", { ...PREPARE, Cmd: ["/tmp/vixi-hibernate", "prepare"] }],
      ["not root", { ...PREPARE, User: "hermes" }],
      ["no user (the image's)", { ...PREPARE, User: undefined }],
      ["a tty", { ...PREPARE, Tty: true }],
      ["Privileged", { ...PREPARE, Privileged: true }],
      ["WorkingDir", { ...PREPARE, WorkingDir: "/" }],
      ["prepare with env", { ...PREPARE, Env: ["LD_PRELOAD=/tmp/x.so"] }],
      ["resume without a token", resume([])],
      ["resume with a second variable", resume([`HERMES_INSTANCE_TOKEN=${T2}`, "LD_PRELOAD=/tmp/x.so"])],
      ["resume with another variable", resume([`LD_PRELOAD=${T2}`])],
      ["resume token with a newline", resume([`HERMES_INSTANCE_TOKEN=${T2}\nPATH=/tmp`])],
      ["resume token too short", resume(["HERMES_INSTANCE_TOKEN=short"])],
      ["in a holder", PREPARE, HOLDER],
    ];
    for (const [what, b, name] of refused) expect((await exec(b, name)).status, what).toBe(403);
    // Exec ids nobody asked the proxy for (made upstream by someone else, or made up).
    const foreign = "f".repeat(64);
    engine.execs.set(foreign, { container: NAME, body: { Cmd: ["sh"] }, exitCode: 0 });
    expect(await status("POST", `/exec/${foreign}/start`, { Detach: false })).toBe(403);
    expect(await status("GET", `/exec/${foreign}/json`)).toBe(403);
    expect(await status("POST", "/exec/not-an-id/start", {})).toBe(403);
    expect(await status("POST", `/exec/${Id}/resize?h=1&w=1`, {})).toBe(403);
    // A known exec still cannot get a tty or other options.
    expect(await status("POST", `/exec/${Id}/start`, { Detach: false, Tty: true })).toBe(403);
    expect(await status("POST", `/exec/${Id}/start`, { Detach: false, ConsoleSize: [1, 1] })).toBe(403);
    const execCreates = engine.calledWith("POST", /\/exec$/);
    expect(execCreates.map((c) => c.body.Cmd[1])).toEqual(["prepare", "resume", "prepare"]);
    expect(engine.calledWith("POST", /^\/exec\//).map((c) => c.path)).toEqual([`/exec/${Id}/start`]);
    expect(engine.calledWith("POST", /^\/exec\//)[0]!.body).toEqual({ Detach: false, Tty: false });
    // The rules as a function.
    expect(denied(() => checkHibernateExec(PREPARE))).toBeNull();
    expect(denied(() => checkHibernateExec(resume([`HERMES_INSTANCE_TOKEN=${T1}`])))).toBeNull();
    expect(denied(() => checkHibernateExec({ ...PREPARE, Cmd: "vixi-hibernate prepare" }))).toBe(403);
  });

  it("checkpoints: vx- names with Exit only, never a CheckpointDir, instance containers only", async () => {
    await drv().create(spec());
    engine.calls.length = 0;
    const ck = `vx-${epochTag("1")}-${Date.now().toString(36)}-300`;
    const cpc = (b: unknown, name = NAME) => status("POST", `/containers/${name}/checkpoints`, b);
    for (const [what, b] of [
      ["not a vx- name", { CheckpointID: "mine", Exit: true }],
      ["a path", { CheckpointID: `../${ck}`, Exit: true }],
      ["leave running", { CheckpointID: ck, Exit: false }],
      ["no Exit", { CheckpointID: ck }],
      ["a CheckpointDir", { CheckpointID: ck, Exit: true, CheckpointDir: "/var/lib/docker/volumes/hermes-user-ffffffffffff/_data" }],
    ] as const) expect(await cpc(b), what).toBe(403);
    expect(await cpc({ CheckpointID: ck, Exit: true }, HOLDER), "a holder").toBe(403);
    expect(engine.calledWith("POST", /checkpoints/)).toHaveLength(0);
    expect(await cpc({ CheckpointID: ck, Exit: true })).toBe(201);
    expect(engine.containers.get(NAME)!.checkpoints).toEqual([ck]);
    expect(await (await call("GET", `/containers/${NAME}/checkpoints`)).json()).toEqual([{ Name: ck }]);
    expect(await status("GET", `/containers/${HOLDER}/checkpoints`)).toBe(403);
    expect(await status("DELETE", `/containers/${NAME}/checkpoints/evil`)).toBe(403);
    expect(await status("DELETE", `/containers/${HOLDER}/checkpoints/${ck}`)).toBe(403);
    for (const q of ["checkpoint=evil", "checkpoint=", `checkpoint=${ck}&checkpoint-dir=%2Ftmp`, `checkpoint=${encodeURIComponent(`${ck}/../x`)}`]) {
      expect(await status("POST", `/containers/${NAME}/start?${q}`), q).toBe(403);
    }
    expect(await status("POST", `/containers/${HOLDER}/start?checkpoint=${ck}`)).toBe(403);
    expect(engine.calledWith("POST", /\/start/)).toHaveLength(0);
    expect(await status("POST", `/containers/${NAME}/start?checkpoint=${ck}`)).toBe(204);
    expect(await status("DELETE", `/containers/${NAME}/checkpoints/${ck}`)).toBe(204);
  });

  it("stop, restart, delete and logs keep to the driver's parameters", async () => {
    await drv().create(spec());
    engine.calls.length = 0;
    expect(await status("POST", `/containers/${NAME}/restart?t=0`)).toBe(403); // only holders are restarted
    for (const t of ["76", "-1", "abc", "1.5"]) expect(await status("POST", `/containers/${NAME}/stop?t=${t}`), t).toBe(403);
    expect(await status("POST", `/containers/${NAME}/stop?t=10&signal=SIGKILL`)).toBe(403);
    expect(await status("DELETE", `/containers/${NAME}?force=1&v=1`)).toBe(403); // never its anonymous volumes
    expect(await status("POST", `/containers/${NAME}/kill`)).toBe(403);
    expect(await status("POST", `/containers/${NAME}/update`, { Memory: 0 })).toBe(403);
    expect(await status("POST", `/containers/${NAME}/attach?stream=1`)).toBe(403);
    expect(await status("GET", `/containers/${NAME}/archive?path=/opt/data`)).toBe(403);
    expect(engine.log().every((l) => l.endsWith("/json"))).toBe(true); // only ownership inspects reached dockerd
    expect(await status("POST", `/containers/${HOLDER}/restart?t=0`)).toBe(204);
    expect(await status("POST", `/containers/${NAME}/stop`)).toBe(204);
    expect(engine.log().at(-1)).toBe(`POST /containers/${NAME}/stop?t=75`); // an instance's default: the 75 s flush
    expect((await call("GET", `/containers/${NAME}/logs?stdout=1&stderr=1&tail=5&follow=1&since=0`)).status).toBe(200);
    expect(engine.log().at(-1)).toBe(`GET /containers/${NAME}/logs?stdout=1&stderr=1&tail=5`); // no follow (a hung request)
    expect(await status("DELETE", `/containers/${NAME}?force=yes`)).toBe(204);
    expect(engine.log().at(-1)).toBe(`DELETE /containers/${NAME}?force=0`);
  });

  it("refuses every route on another environment's containers (and on non-instance containers); nothing but the inspect reaches dockerd", async () => {
    const ck = `vx-${epochTag("1")}-${Date.now().toString(36)}-300`;
    engine.add(O, { env: OTHER, running: true, checkpoints: [ck] });
    engine.add(OH, { env: OTHER, holder: true, running: true });
    engine.add("hermes-u-eeeeeeeeeeee", { env: "", running: true }); // a pre-label container: ownership unproven
    engine.add("dokploy-postgres", { running: true }); // this environment's label, but not an instance container
    engine.calls.length = 0;
    const id = engine.containers.get(O)!.Id;
    const routes: Array<[string, string, unknown?]> = [
      ["GET", `/containers/${O}/json`], ["GET", `/containers/${id}/json`], ["GET", `/containers/${id.slice(0, 12)}/json`],
      ["DELETE", `/containers/${O}?force=1`], ["POST", `/containers/${O}/start`], ["POST", `/containers/${O}/start?checkpoint=${ck}`],
      ["POST", `/containers/${O}/stop?t=0`], ["POST", `/containers/${OH}/restart?t=0`], ["POST", `/containers/${OH}/stop?t=0`], ["DELETE", `/containers/${OH}?force=1`],
      ["GET", `/containers/${O}/logs?stdout=1&tail=5`], ["GET", `/containers/${O}/stats?stream=false&one-shot=true`],
      ["GET", `/containers/${O}/checkpoints`], ["POST", `/containers/${O}/checkpoints`, { CheckpointID: ck, Exit: true }], ["DELETE", `/containers/${O}/checkpoints/${ck}`],
      ["POST", `/containers/${O}/exec`, PREPARE],
      ["GET", "/containers/hermes-u-eeeeeeeeeeee/json"], ["POST", "/containers/hermes-u-eeeeeeeeeeee/stop?t=0"],
      ["GET", "/containers/dokploy-postgres/json"], ["POST", "/containers/dokploy-postgres/stop?t=0"], ["GET", "/containers/dokploy-postgres/logs?stdout=1"],
    ];
    for (const [m, p, b] of routes) expect(await status(m, p, b), `${m} ${p}`).toBe(403);
    expect(engine.calls.every((c) => c.method === "GET" && /^\/containers\/[^/]+\/json$/.test(c.path))).toBe(true);
    expect(engine.containers.get(O)!.State.Running).toBe(true);
    expect(engine.containers.get(O)!.checkpoints).toEqual([ck]);
    // The driver of this environment gets the 403 too, never a pass-through.
    const d = drv();
    await expect(d.stop(O)).rejects.toThrow(/403/);
    await expect(d.destroy(O)).rejects.toThrow(/403/);
    await expect(d.start(O, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).rejects.toThrow(/403/);
    expect(engine.containers.has(O) && engine.containers.has(OH)).toBe(true);
    // A missing container is a 404 (the driver's DriverNotFound).
    expect(await status("GET", "/containers/hermes-u-123412341234/json")).toBe(404);
  });

  it("a purge job is refused for the volume of another environment's plain instance container", async () => {
    const job = (vol: string) => ({
      Name: `purge-${vol}-0`, Labels: { "hermes.purge": vol }, Mode: { GlobalJob: {} },
      TaskTemplate: { ContainerSpec: { Image: JOB_IMAGE, Command: ["sh", "-c", RM_SCRIPT], Env: [`VOL=${vol}`], Mounts: [{ Type: "bind", Source: "/var/run/docker.sock", Target: "/var/run/docker.sock" }] },
        RestartPolicy: { Condition: "none" }, Placement: { Constraints: ["node.labels.role==worker"] } },
    });
    engine.add("hermes-u-abcdef123456", { env: OTHER });
    expect(await status("POST", "/services/create", job("hermes-user-abcdef123456"))).toBe(403);
    engine.add("hermes-u-abcdef654321", { env: ENV });
    expect(await status("POST", "/services/create", job("hermes-user-abcdef654321"))).toBe(201);
    expect(await status("POST", "/services/create", job("hermes-user-123456abcdef"))).toBe(201); // nobody's container
    expect([...engine.services.keys()]).toEqual(["purge-hermes-user-abcdef654321-0", "purge-hermes-user-123456abcdef-0"]);
  });

  it("container listings must filter on this environment (or on hermes.instance alone) and come back stripped", async () => {
    engine.add(NAME, { running: true });
    engine.add(HOLDER, { running: true, holder: true });
    engine.add(O, { env: OTHER, running: true, reserve: GiB, instance: "i-o", user: "secret-user" });
    engine.add("dokploy-postgres", { running: true });
    engine.add("hermes-u-cccccccccccc.1.task", { running: true, instance: "i-c", labels: { "com.docker.swarm.task.id": "t-1", "com.docker.swarm.service.name": "hermes-u-cccccccccccc" } });
    const list = (q: string) => call("GET", `/containers/json${q}`);
    for (const q of ["", `?${filters({})}`, `?${filters({ label: ["hermes.managed=control"] })}`, `?${filters({ label: [`hermes.env=${OTHER}`] })}`,
      `?${filters({ label: `hermes.env=${ENV}` })}`, `?${filters({ label: [`hermes.env=${ENV}`], name: ["x"] })}`, `?all=1&size=1&${filters({ label: [`hermes.env=${ENV}`] })}`,
      `?${filters({ label: ["hermes.instance", "hermes.user=u-1"] })}`, `?limit=1&${filters({ label: ["hermes.instance"] })}`]) {
      expect((await list(q)).status, q).toBe(403);
    }
    engine.ignoreFilters = true; // even if dockerd answered with more, only this environment's instance containers come back
    const own = (await (await list(`?all=1&${filters({ label: ["hermes.managed=control", `hermes.env=${ENV}`], status: ["exited"] })}`)).json()) as any[];
    expect(own.map((c) => c.Names[0]).sort()).toEqual([`/${HOLDER}`, `/${NAME}`]);
    for (const c of own) {
      expect(Object.keys(c).sort()).toEqual(["Created", "Id", "Labels", "Mounts", "Names", "State", "Status"]);
      for (const mt of c.Mounts) expect(Object.keys(mt).sort()).toEqual(["Destination", "Name"]);
    }
    const cap = (await (await list(`?${filters({ label: ["hermes.instance"] })}`)).json()) as any[];
    expect(cap).toHaveLength(5);
    for (const c of cap) {
      expect(Object.keys(c).sort()).toEqual(["Id", "Labels", "State"]);
      for (const k of Object.keys(c.Labels)) expect(["hermes.instance", "hermes.env", "hermes.role", "hermes.reserve", "com.docker.swarm.task.id"]).toContain(k);
    }
    expect(JSON.stringify(cap)).not.toMatch(/secret-user|hermes-u-|dokploy|hermes\.spec|envkeys|com\.docker\.swarm\.service\.name/);
    expect(cap.find((c) => c.Labels["hermes.instance"] === "i-o").Labels).toEqual({ "hermes.instance": "i-o", "hermes.env": OTHER, "hermes.reserve": String(GiB) });
    expect(cap.find((c) => c.Labels["hermes.instance"] === "i-c").Labels["com.docker.swarm.task.id"]).toBe("1");
  });

  it("stats are stripped to the memory usage, instance containers only; /info to what the driver reads", async () => {
    engine.add(NAME, { running: true });
    engine.add(HOLDER, { running: true, holder: true });
    expect(await (await call("GET", `/containers/${NAME}/stats?stream=false&one-shot=true`)).json()).toEqual({ memory_stats: { usage: 300 * MiB } });
    expect((await call("GET", `/containers/${NAME}/stats?stream=true`)).status).toBe(200);
    expect(engine.log().at(-1)).toBe(`GET /containers/${NAME}/stats?stream=false&one-shot=true`); // never a stream
    expect(await status("GET", `/containers/${HOLDER}/stats?stream=false&one-shot=true`)).toBe(403);
    const info = await (await call("GET", "/info")).json();
    expect(info).toEqual({ Name: "box-1", MemTotal: 64 * GiB, NCPU: 8, ServerVersion: "27.3.1", ExperimentalBuild: true, DefaultRuntime: "vixi", Runtimes: ["runc", "vixi"] });
    expect((await call("GET", "/info", undefined, "wrong")).status).toBe(401);
  });

  // BUG (src/docker-proxy.ts:403-410, and the user-service path at 325-341): a user container (or service) create checks the
  // body but not who owns the data volume it mounts. Container and service names are separate namespaces in Docker, so
  // while another environment runs `hermes-u-<id>` as a swarm SERVICE (or after its dormant sweep / destroy removed its
  // container but kept the volume), this environment can create a plain container `hermes-u-<id>` that mounts
  // `hermes-user-<id>` (dockerd reuses an existing named volume, ignoring VolumeOptions) and runs on that user's data.
  // Fix: before forwarding, refuse when `GET /volumes/hermes-user-<id>` carries another hermes.env label, or when
  // `/services/hermes-u-<id>` or `/containers/hermes-u-<id>` (the other kind) belongs to another environment (the purge
  // path already does the last two). Flip to `it` once fixed.
  it("refuses an instance container on a data volume another environment owns", async () => {
    engine.services.set(O, { ID: "id-o", Spec: { Name: O, Labels: { "hermes.env": OTHER, "hermes.managed": "control" } } });
    engine.volumes.set("hermes-user-ffffffffffff", { Name: "hermes-user-ffffffffffff", Driver: "local", Labels: { "hermes.env": OTHER, "hermes.managed": "control" } });
    expect(await status("POST", `/containers/create?name=${O}`, userBody(drv(), spec({}, "ffffffffffff")))).toBe(403);
  });

  it("one environment cannot make another environment's holder (squatting `hermes-n-<id>` would fail every wake of that person); the owner still can", async () => {
    // Two proxies on the one box: this file's (ENV, "staging") and the other environment's (OTHER, "prod").
    const prodProxy = createDockerProxy({ ...popts, envId: OTHER, socketPath: engine.sock });
    await new Promise<void>((r) => prodProxy.listen(0, "127.0.0.1", r));
    const prodBase = `http://:${TOKEN}@127.0.0.1:${(prodProxy.address() as AddressInfo).port}`;
    try {
      const vol = `hermes-user-${ID}`;
      const squat = () => status("POST", `/containers/create?name=${HOLDER}`, holderBody());
      const owners: Array<[string, () => void]> = [
        ["prod's data volume", () => { engine.volumes.set(vol, { Name: vol, Driver: "local", Labels: { "hermes.env": OTHER, "hermes.managed": "control" } }); }],
        ["prod's swarm service (a swarm-era person, no holder yet)", () => { engine.addService(NAME, { env: OTHER, replicas: 0 }); }],
        ["prod's instance container", () => { engine.add(NAME, { env: OTHER }); }],
      ];
      for (const [what, own] of owners) {
        engine.reset();
        own();
        expect(await squat(), what).toBe(403);
        expect(engine.containers.has(HOLDER), what).toBe(false);
        expect(engine.calledWith("POST", /^\/containers\/create/), what).toHaveLength(0);
      }
      // Prod boots that person through its own proxy: holder and instance, labelled prod.
      engine.reset();
      owners[0]![1]();
      const prod = drv(OTHER, { socketPath: prodBase });
      expect(await prod.create(spec())).toEqual({ mode: "cold", fallback: "new" });
      expect(engine.containers.get(HOLDER)!.body.Labels["hermes.env"]).toBe(OTHER);
      expect(engine.containers.get(NAME)!.State.Running).toBe(true);
      // An id nobody owns (or this environment's own) is still fine for staging.
      engine.reset();
      expect(await squat()).toBe(201);
      engine.reset();
      engine.volumes.set(vol, { Name: vol, Driver: "local", Labels: { "hermes.env": ENV, "hermes.managed": "control" } });
      expect(await squat()).toBe(201);
    } finally {
      prodProxy.closeAllConnections();
      await new Promise((r) => prodProxy.close(r));
    }
  });

  it("refuses a user service on a data volume another environment's container or volume owns", async () => {
    const { DockerDriver } = await import("../src/drivers/docker");
    const svc = new DockerDriver({ socketPath: "/dev/null", constraint: "node.labels.role==worker", memoryBytes: 1024 ** 3, nanoCpus: 1e9, envId: ENV })
      .serviceSpec({ ...spec({}, "ffffffffffff"), image: IMG });
    engine.volumes.set("hermes-user-ffffffffffff", { Name: "hermes-user-ffffffffffff", Driver: "local", Labels: { "hermes.env": OTHER, "hermes.managed": "control" } });
    expect(await status("POST", "/services/create", svc)).toBe(403);
    engine.volumes.delete("hermes-user-ffffffffffff");
    expect(await status("POST", "/services/create", svc)).toBe(201);
  });
});
