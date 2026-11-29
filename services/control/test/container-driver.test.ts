// ContainerDriver (INSTANCE_DRIVER=container) against an in-memory Docker Engine (test/fake-container-engine.ts): cold boots
// on a netns holder, the gVisor checkpoint of a hibernating sleep, the single-use restore of the next wake, every fallback
// to a cold boot, snapshot pruning, status, destroy, listing and capacity.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CKPT_RE, ContainerDriver, type ContainerDriverOptions, epochTag, HIBERNATE_CMD, type HibernateOptions, parseCheckpoint, pullParams, RESTART_MAX, specFingerprint, VOLATILE_ENV,
} from "../src/drivers/container";
import { JOB_IMAGE, USER_CAP_ADD } from "../src/drivers/docker";
import { DriverNotFound } from "../src/drivers/types";
import { FakeEngine, IMAGE_ENV } from "./fake-container-engine";

const MiB = 2 ** 20, GiB = 2 ** 30, DAY = 86_400_000;
const ENV = "e355a44bd202848b", OTHER = "6b5e9fafc0a751a9";
const ID = "0d08b2e13923", NAME = `hermes-u-${ID}`, HOLDER = `hermes-n-${ID}`, VOL = `hermes-user-${ID}`;
const IMG = "registry.203-0-113-10.example.net/hermes-user:v1";
// Shaped like randomToken(32): what the orchestrator mints per wake.
const T1 = "a".repeat(43), T2 = "b".repeat(43), T3 = "c".repeat(43);
const BASE_ENV = { HERMES_INSTANCE_ID: "i-1", HERMES_MODEL_KEY: "sk-one", HERMES_RESUME_INTERRUPTED: "1", HERMES_DEFAULT_MODEL: "gemini-3.8-flash" };
const spec = (env: Record<string, string> = {}) => ({ userId: "u-1", instanceId: "i-1", serviceName: NAME, volumeName: VOL, image: IMG, env: { ...BASE_ENV, HERMES_INSTANCE_TOKEN: T1, ...env } });
const AUTH = Buffer.from(JSON.stringify({ username: "u", password: "p", serveraddress: "registry.203-0-113-10.example.net" })).toString("base64");
const noRegistry = (async () => new Response(null, { status: 404 })) as unknown as typeof fetch; // tags stay unpinned

let engine: FakeEngine;
const drivers: ContainerDriver[] = [];
beforeAll(async () => { engine = new FakeEngine(); await engine.listen(); });
afterAll(async () => { await engine.close(); });
beforeEach(() => engine.reset());
afterEach(async () => { await Promise.all(drivers.splice(0).map((d) => d.close())); });

function mk(hib: Partial<HibernateOptions> | null = {}, o: Partial<ContainerDriverOptions> = {}) {
  const d = new ContainerDriver({
    socketPath: engine.sock, memoryBytes: 1536 * MiB, reserveBytes: 1024 * MiB, nanoCpus: 2e9, envId: ENV, fetch: noRegistry, registryAuthB64: AUTH, browserVolume: "hermes-browser-v3",
    hibernate: hib === null ? undefined : { enabled: true, diskBudgetBytes: 20 * GiB, maxAgeMs: DAY, epoch: "1", ...hib }, ...o,
  });
  drivers.push(d);
  return d;
}
/** Waits for the background part of stop() and for the prune a snapshot starts. */
async function settle(d: ContainerDriver, name = NAME) {
  const i = d as unknown as { pending: Map<string, Promise<void>>; pruning: Promise<unknown> | null };
  await i.pending.get(name);
  await i.pruning;
}
const calls = (method: string, re: RegExp) => engine.calledWith(method, re);
const ctr = (name = NAME) => engine.containers.get(name)!;
const pos = (line: string | RegExp) => engine.log().findIndex((l) => (typeof line === "string" ? l === line : line.test(l)));
/** Boots NAME, hibernates it and returns the snapshot's name (calls cleared). */
async function hibernated(d: ContainerDriver) {
  await d.create(spec());
  await d.stop(NAME, { hibernate: true });
  await settle(d);
  expect(ctr().checkpoints).toHaveLength(1);
  engine.calls.length = 0;
  return ctr().checkpoints[0]!;
}

describe("helpers", () => {
  it("specFingerprint ignores the per-wake token, HERMES_RESUME_INTERRUPTED, env order and hermes.spec; anything else changes it", () => {
    expect(VOLATILE_ENV).toEqual(["HERMES_INSTANCE_TOKEN", "HERMES_RESUME_INTERRUPTED"]);
    const d = mk();
    const b = d.userBody(spec());
    const fp = specFingerprint(b);
    expect(fp).toMatch(/^[0-9a-f]{16}$/);
    expect(specFingerprint(d.userBody(spec({ HERMES_INSTANCE_TOKEN: T2, HERMES_RESUME_INTERRUPTED: "0" })))).toBe(fp);
    expect(specFingerprint({ ...b, Env: [...b.Env].reverse() })).toBe(fp);
    expect(specFingerprint({ ...b, Labels: { ...b.Labels, "hermes.spec": "0123456789abcdef" } })).toBe(fp);
    const others = [
      d.userBody(spec({ HERMES_MODEL_KEY: "sk-two" })),
      d.userBody(spec({ HERMES_STATE_IMPORT: "1", HERMES_STATE_IMPORT_GEN: "2" })),
      d.userBody({ ...spec(), image: IMG.replace(":v1", ":v2") }),
      mk({}, { memoryBytes: 2 * GiB }).userBody(spec()),
      mk({}, { browserVolume: "hermes-browser-v4" }).userBody(spec()),
      mk({}, { envId: OTHER }).userBody(spec()),
    ];
    for (const o of others) expect(specFingerprint(o)).not.toBe(fp);
  });

  it("checkpoint names carry the epoch tag, the time (base 36 ms) and the estimated size (MiB)", () => {
    const tag = epochTag("1");
    expect(tag).toMatch(/^[0-9a-f]{8}$/);
    expect(epochTag("1")).toBe(tag);
    expect(epochTag("2")).not.toBe(tag);
    const at = Date.UTC(2026, 10, 19, 12);
    const name = `vx-${tag}-${at.toString(36)}-300`;
    expect(CKPT_RE.test(name)).toBe(true);
    expect(parseCheckpoint(name)).toEqual({ tag, at, bytes: 300 * MiB });
    for (const bad of ["checkpoint1", `vx-${tag}-${at.toString(36)}`, `vx-ZZZZZZZZ-${at.toString(36)}-1`, `vx-${tag}-${at.toString(36)}-1234567`, `vx-${tag}-AB-1`, `vx-${tag}-1-1/../x`]) {
      expect(parseCheckpoint(bad), bad).toBeNull();
    }
  });

  it("pullParams splits a reference into fromImage + tag (a digest wins over the tag)", () => {
    const dig = `sha256:${"a".repeat(64)}`;
    expect(pullParams(`${IMG}@${dig}`)).toEqual({ fromImage: "registry.203-0-113-10.example.net/hermes-user", tag: dig });
    expect(pullParams(IMG)).toEqual({ fromImage: "registry.203-0-113-10.example.net/hermes-user", tag: "v1" });
    expect(pullParams("registry.x.io:5000/hermes-user")).toEqual({ fromImage: "registry.x.io:5000/hermes-user", tag: "latest" });
    expect(pullParams("registry.x.io:5000/hermes-user:main")).toEqual({ fromImage: "registry.x.io:5000/hermes-user", tag: "main" });
    expect(pullParams(JOB_IMAGE)).toEqual({ fromImage: "docker", tag: "27-cli" });
  });
});

describe("cold boot", () => {
  it("create makes the netns holder (runc, bridge, nothing else) and the instance on its netns with the swarm task's limits and labels", async () => {
    const d = mk();
    expect(await d.create(spec())).toEqual({ mode: "cold", fallback: "new" });

    const [hc] = calls("POST", /^\/containers\/create\?name=hermes-n-/);
    expect(hc!.url).toBe(`/containers/create?name=${HOLDER}`);
    const holder = hc!.body;
    expect(holder).toMatchObject({
      Image: JOB_IMAGE, Entrypoint: ["sleep"], Cmd: ["infinity"], StopSignal: "SIGKILL",
      Labels: { "hermes.managed": "control", "hermes.user": "u-1", "hermes.instance": "i-1", "hermes.env": ENV, "hermes.role": "netns" },
      // No restart policy: a dockerd restart or reboot does not bring it back (every start of the instance restarts it).
      HostConfig: { Runtime: "runc", NetworkMode: "bridge", CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges"], ReadonlyRootfs: true, PidsLimit: 8, RestartPolicy: { Name: "no" } },
    });
    expect(holder.HostConfig.Mounts).toBeUndefined();
    expect(holder.HostConfig.Memory).toBeLessThanOrEqual(64 * MiB);
    expect(holder.Labels["hermes.spec"]).toBe(specFingerprint(holder));

    const [ic] = calls("POST", /^\/containers\/create\?name=hermes-u-/);
    expect(ic!.url).toBe(`/containers/create?name=${NAME}`);
    const inst = ic!.body;
    expect(Object.keys(inst.HostConfig)).not.toContain("Runtime"); // the box's default runtime (vixi -> gVisor), like a swarm task
    expect(inst).toMatchObject({ Image: IMG, StopSignal: "SIGTERM", StopTimeout: 75 });
    expect(inst.HostConfig).toEqual({
      NetworkMode: `container:${HOLDER}`,
      Mounts: [
        { Type: "volume", Source: VOL, Target: "/opt/data", VolumeOptions: { Labels: { "hermes.managed": "control", "hermes.user": "u-1", "hermes.instance": "i-1", "hermes.env": ENV } } },
        { Type: "volume", Source: "hermes-browser-v3", Target: "/opt/browser", ReadOnly: true },
      ],
      Memory: 1536 * MiB, MemoryReservation: 1024 * MiB, NanoCpus: 2e9, PidsLimit: 4096, CapDrop: ["ALL"], CapAdd: USER_CAP_ADD, SecurityOpt: ["no-new-privileges"],
      RestartPolicy: { Name: "no" }, // never restarted by Docker: no holder restart, no token handover (a crash wakes cold)
    });
    expect(inst.Labels).toEqual({
      "hermes.managed": "control", "hermes.user": "u-1", "hermes.instance": "i-1", "hermes.env": ENV, "hermes.reserve": String(1024 * MiB),
      "hermes.envkeys": "HERMES_DEFAULT_MODEL,HERMES_INSTANCE_ID,HERMES_MODEL_KEY", // the volatile ones (token, resume flag) are left out
      "hermes.spec": specFingerprint(inst),
    });
    expect(inst.Env).toEqual([`HERMES_DEFAULT_MODEL=gemini-3.8-flash`, "HERMES_INSTANCE_ID=i-1", `HERMES_INSTANCE_TOKEN=${T1}`, "HERMES_MODEL_KEY=sk-one", "HERMES_RESUME_INTERRUPTED=1"]);

    // A fresh netns (holder restarted) before the instance is created on it and started.
    const restart = pos(`POST /containers/${HOLDER}/restart?t=0`);
    expect(restart).toBeGreaterThan(pos(`POST /containers/create?name=${HOLDER}`));
    expect(pos(`POST /containers/create?name=${NAME}`)).toBeGreaterThan(restart);
    expect(pos(`POST /containers/${NAME}/start`)).toBeGreaterThan(pos(`POST /containers/create?name=${NAME}`));
    expect(ctr().State.Running).toBe(true);
    expect(ctr(HOLDER).State.Running).toBe(true);
    expect(calls("POST", /^\/images\/create/)).toHaveLength(0); // both images were present
  });

  it("pulls missing images: the user image with the registry auth, the holder's public image without", async () => {
    engine.missingImages.add(IMG);
    engine.missingImages.add(JOB_IMAGE);
    await mk().create(spec());
    const pulls = calls("POST", /^\/images\/create\?/);
    const user = pulls.find((p) => p.query.get("fromImage") === "registry.203-0-113-10.example.net/hermes-user")!;
    const job = pulls.find((p) => p.query.get("fromImage") === "docker")!;
    expect(user.query.get("tag")).toBe("v1");
    expect(user.headers["x-registry-auth"]).toBe(AUTH);
    expect(job.query.get("tag")).toBe("27-cli");
    expect(job.headers["x-registry-auth"]).toBeUndefined(); // Docker Hub refuses our registry's credentials
    expect(ctr().State.Running).toBe(true);

    engine.reset();
    engine.missingImages.add(IMG);
    engine.pullError = "manifest unknown";
    await expect(mk().create(spec())).rejects.toThrow(/pull .*manifest unknown/);
    expect(engine.containers.has(NAME)).toBe(false);
  });

  it("create on an existing container goes through start (no second container)", async () => {
    const d = mk(null);
    await d.create(spec());
    engine.calls.length = 0;
    expect(await d.create(spec({ HERMES_INSTANCE_TOKEN: T2 }))).toEqual({ mode: "cold", fallback: "disabled" });
    expect(calls("DELETE", new RegExp(`^/containers/${NAME}\\?force=1$`))).toHaveLength(1);
    expect(ctr().body.Env).toContain(`HERMES_INSTANCE_TOKEN=${T2}`);
  });
});

describe("hibernate and restore", () => {
  it("a hibernating sleep runs `vixi-hibernate prepare` as root, checkpoints with Exit and stops the holder; the next start restarts the holder, restores once and re-keys", async () => {
    const d = mk();
    await d.create(spec());
    engine.calls.length = 0;
    await d.stop(NAME, { hibernate: true });
    await settle(d);

    const [prep] = calls("POST", new RegExp(`^/containers/${NAME}/exec$`));
    expect(prep!.body).toEqual({ AttachStdout: true, AttachStderr: true, Tty: false, User: "root", Cmd: [HIBERNATE_CMD, "prepare"], Env: [] });
    const [cp] = calls("POST", new RegExp(`^/containers/${NAME}/checkpoints$`));
    const ck: string = cp!.body.CheckpointID;
    expect(cp!.body).toEqual({ CheckpointID: ck, Exit: true });
    expect(ck).toMatch(CKPT_RE);
    const p = parseCheckpoint(ck)!;
    expect(p.tag).toBe(epochTag("1"));
    expect(p.bytes).toBe(300 * MiB); // the container's memory at checkpoint time (engine.memUsage)
    expect(Math.abs(Date.now() - p.at)).toBeLessThan(60_000);
    expect(pos(`POST /containers/${NAME}/checkpoints`)).toBeGreaterThan(pos(/^POST \/exec\/[0-9a-f]{64}\/start$/)); // prepared first
    expect(calls("POST", new RegExp(`^/containers/${NAME}/stop`))).toHaveLength(0); // the checkpoint (Exit) stopped it
    // The holder stops with the instance: no running holder per sleeping person.
    expect(calls("POST", new RegExp(`^/containers/${HOLDER}/stop\\?t=0$`))).toHaveLength(1);
    expect(calls("POST", /\/restart/)).toHaveLength(0);
    expect(ctr(HOLDER).State.Running).toBe(false);
    expect(ctr().State.Running).toBe(false);
    expect(ctr().checkpoints).toEqual([ck]);
    expect(await d.status(NAME)).toEqual({ state: "stopped", node: null, image: IMG });

    engine.calls.length = 0;
    // A new token and a flipped resume flag are per-wake values: the snapshot still applies.
    const r = await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2, HERMES_RESUME_INTERRUPTED: "0" }, IMG);
    expect(r).toMatchObject({ mode: "restore" });
    expect(r.fallback).toBeUndefined();
    expect(r.restoreMs).toBeGreaterThanOrEqual(0);
    expect(calls("POST", /\/start\?checkpoint=/).map((c) => c.url)).toEqual([`/containers/${NAME}/start?checkpoint=${ck}`]);
    // A fresh netns (the stopped holder restarted) before the restore.
    expect(calls("POST", /\/restart/).map((c) => c.url)).toEqual([`/containers/${HOLDER}/restart?t=0`]);
    expect(pos(/start\?checkpoint=/)).toBeGreaterThan(pos(`POST /containers/${HOLDER}/restart?t=0`));
    expect(ctr(HOLDER).State.Running).toBe(true);
    expect(calls("DELETE", new RegExp(`^/containers/${NAME}/checkpoints/${ck}$`))).toHaveLength(1); // single use
    const [resume] = calls("POST", new RegExp(`^/containers/${NAME}/exec$`));
    expect(resume!.body).toEqual({ AttachStdout: true, AttachStderr: true, Tty: false, User: "root", Cmd: [HIBERNATE_CMD, "resume"], Env: [`HERMES_INSTANCE_TOKEN=${T2}`] });
    expect(pos(/^POST \/containers\/hermes-u-[0-9a-f]{12}\/exec$/)).toBeGreaterThan(pos(/start\?checkpoint=/));
    expect(calls("POST", /^\/containers\/create/)).toHaveLength(0);
    expect(calls("DELETE", new RegExp(`^/containers/${NAME}\\?`))).toHaveLength(0);
    expect(ctr().State.Running).toBe(true);
    expect(ctr().checkpoints).toEqual([]);

    // Used once: a plain sleep and the next wake boot cold.
    await d.stop(NAME);
    await settle(d);
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T3 }, IMG)).toEqual({ mode: "cold", fallback: "no_snapshot" });

    const st = await d.hibernateStats();
    expect(st).toMatchObject({ enabled: true, wakes: { restore: 1, cold: 2, fallback: { new: 1, no_snapshot: 1 } }, sleeps: { hibernated: 1, stopped: 1, skipped: {} } });
    expect(Object.keys(st.latencyMs).sort()).toEqual(["checkpoint", "cold_start", "hibernate", "restore", "restore_start"]);
    expect(st.latencyMs.restore!.n).toBe(1);
  });

  it("restores although inspect mixes the image's ENV into Config.Env, and never copies the image ENV into a re-created container", async () => {
    const d = mk();
    await hibernated(d);
    // What dockerd reports: the image's variables ahead of the container's own (the regression made every restore spec_changed).
    const seen = await (d as unknown as { inspect(n: string): Promise<{ Config: { Env: string[] } }> }).inspect(NAME);
    expect(seen.Config.Env.slice(0, IMAGE_ENV.length)).toEqual(IMAGE_ENV);
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toMatchObject({ mode: "restore" });

    await d.stop(NAME);
    await settle(d);
    engine.calls.length = 0;
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T3, HERMES_MODEL_KEY: "sk-two" }, IMG)).toEqual({ mode: "cold", fallback: "spec_changed" });
    const env: string[] = calls("POST", /^\/containers\/create\?name=hermes-u-/)[0]!.body.Env;
    expect(env.filter((e) => IMAGE_ENV.some((i) => i.split("=")[0] === e.split("=")[0]))).toEqual([]);
    // Variables control stopped sending stay (like the swarm driver's env merge); the new ones win.
    expect(env).toEqual([`HERMES_DEFAULT_MODEL=gemini-3.8-flash`, "HERMES_INSTANCE_ID=i-1", `HERMES_INSTANCE_TOKEN=${T3}`, "HERMES_MODEL_KEY=sk-two"]);
  });

  it("restarts a holder that is not fresh (stopped, or started before the sandbox exited) before the restore; a fresh running one is used as is", async () => {
    const stopped = (h: ReturnType<typeof ctr>) => { h.State.Running = false; h.State.Status = "exited"; };
    // A holder an older control left running after the hibernate: still running, but started before the sandbox exited.
    const early = (h: ReturnType<typeof ctr>) => { Object.assign(h.State, { Running: true, Status: "running", StartedAt: new Date(Date.parse(ctr().State.FinishedAt) - 1000).toISOString() }); };
    for (const stale of [stopped, early]) {
      engine.reset();
      const d = mk();
      await hibernated(d);
      stale(ctr(HOLDER));
      expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toMatchObject({ mode: "restore" });
      const restart = pos(`POST /containers/${HOLDER}/restart?t=0`);
      expect(restart).toBeGreaterThanOrEqual(0);
      expect(pos(/start\?checkpoint=/)).toBeGreaterThan(restart);
    }
    // Restarted after the sandbox exited (an older control did that at sleep): its netns is fresh, no second restart.
    engine.reset();
    const d = mk();
    await hibernated(d);
    Object.assign(ctr(HOLDER).State, { Running: true, Status: "running", StartedAt: new Date(Date.parse(ctr().State.FinishedAt) + 1000).toISOString() });
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toMatchObject({ mode: "restore" });
    expect(calls("POST", /\/restart/)).toHaveLength(0);
  });

  it("token-only env changes keep the snapshot; any other env change, a runner state import or a new image boots cold (spec_changed)", async () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ HERMES_MODEL_KEY: "sk-two" }, IMG],
      [{ HERMES_STATE_IMPORT: "1", HERMES_STATE_IMPORT_GEN: "4" }, IMG], // the computer ran the agent meanwhile: boot imports its state
      [{}, IMG.replace(":v1", ":v2")],
    ];
    for (const [env, image] of cases) {
      engine.reset();
      const d = mk();
      await hibernated(d);
      expect(await d.start(NAME, { ...env, HERMES_INSTANCE_TOKEN: T2 }, image), JSON.stringify(env)).toEqual({ mode: "cold", fallback: "spec_changed" });
      expect(calls("POST", /\/start\?checkpoint=/)).toHaveLength(0);
      expect(calls("DELETE", new RegExp(`^/containers/${NAME}\\?force=1$`))).toHaveLength(1);
      const body = calls("POST", /^\/containers\/create\?name=hermes-u-/)[0]!.body;
      expect(body.Image).toBe(image);
      for (const [k, v] of Object.entries({ ...env, HERMES_INSTANCE_TOKEN: T2 })) expect(body.Env).toContain(`${k}=${v}`);
      expect(ctr().checkpoints).toEqual([]); // the snapshot went with the old container
      expect(ctr().State.Running).toBe(true);
    }
  });

  it("a new HIBERNATE_SNAPSHOT_EPOCH invalidates every snapshot (epoch_changed)", async () => {
    await hibernated(mk({ epoch: "1" }));
    expect(await mk({ epoch: "2" }).start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toEqual({ mode: "cold", fallback: "epoch_changed" });
    expect(calls("POST", /\/start\?checkpoint=/)).toHaveLength(0);
  });

  it("a snapshot older than HIBERNATE_MAX_AGE_MS is not restored (expired)", async () => {
    const d = mk({ maxAgeMs: 60_000 });
    const ck = await hibernated(d);
    const p = parseCheckpoint(ck)!;
    ctr().checkpoints = [`vx-${p.tag}-${(Date.now() - 120_000).toString(36)}-300`];
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toEqual({ mode: "cold", fallback: "expired" });
    expect(calls("POST", /\/start\?checkpoint=/)).toHaveLength(0);
  });

  it("a holder made from another spec is not restored onto (holder_changed); the holder is re-created", async () => {
    const d = mk();
    await hibernated(d);
    ctr(HOLDER).body.Labels["hermes.spec"] = "0000000000000000";
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toEqual({ mode: "cold", fallback: "holder_changed" });
    expect(calls("DELETE", new RegExp(`^/containers/${HOLDER}\\?force=1$`))).toHaveLength(1);
    expect(calls("POST", new RegExp(`^/containers/create\\?name=${HOLDER}$`))).toHaveLength(1);
    expect(ctr(HOLDER).body.Labels["hermes.spec"]).toBe(specFingerprint(d.holderBody(spec())));
  });

  it("a holder whose network was removed (compose down) is made again; any other restart error fails the wake and keeps it", async () => {
    const d = mk();
    await hibernated(d);
    const old = ctr(HOLDER).Id;
    engine.failRestart = { id: old, message: "Cannot restart container: driver failed programming external connectivity" };
    await expect(d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG, { cold: true })).rejects.toThrow("external connectivity");
    expect(ctr(HOLDER).Id).toBe(old);
    await d.create(spec()).catch(() => undefined); // still failing: nothing was started
    expect(engine.containers.has(NAME)).toBe(false);
    engine.failRestart.message = "Cannot restart container: failed to set up container networking: Could not attach to network e01c: rpc error: code = NotFound desc = network e01c not found";
    await d.create(spec({ HERMES_INSTANCE_TOKEN: T2 }));
    expect(ctr(HOLDER).Id).not.toBe(old);
    expect([ctr(HOLDER).State.Running, ctr(NAME).State.Running]).toEqual([true, true]);
  });

  it("a failed restore (engine 500 on start?checkpoint) deletes the snapshot and boots cold", async () => {
    const d = mk();
    const ck = await hibernated(d);
    engine.failCheckpointStart = true;
    const r = await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG);
    expect(r.mode).toBe("cold");
    expect(r.fallback).toMatch(new RegExp(`^restore_failed: docker POST /containers/${NAME}/start: 500 .*bad snapshot`));
    const delCk = pos(`DELETE /containers/${NAME}/checkpoints/${ck}`);
    expect(delCk).toBeGreaterThan(pos(/start\?checkpoint=/));
    expect(pos(`DELETE /containers/${NAME}?force=1`)).toBeGreaterThan(delCk);
    expect(calls("POST", /^\/containers\/create\?name=hermes-u-/)).toHaveLength(1);
    expect(calls("POST", new RegExp(`^/containers/${NAME}/exec$`))).toHaveLength(0); // never re-keyed
    expect(ctr().State.Running).toBe(true);
    expect((await d.hibernateStats()).wakes.fallback).toEqual({ new: 1, restore_failed: 1 });
  });

  it("a restored sidecar that does not take the new token (resume exit 1) is booted cold (rekey_failed)", async () => {
    const d = mk();
    await hibernated(d);
    engine.execExit.resume = 1;
    engine.execOutput.resume = "vixi-hibernate resume: tunnel did not come back\n";
    const r = await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG);
    expect(r.mode).toBe("cold");
    expect(r.fallback).toMatch(/^rekey_failed: exit 1 .*tunnel did not come back/);
    const order = [pos(/start\?checkpoint=/), pos(new RegExp(`^POST /containers/${NAME}/exec$`)), pos(`DELETE /containers/${NAME}?force=1`), pos(`POST /containers/create?name=${NAME}`), pos(`POST /containers/${NAME}/start`)];
    expect(order.every((x) => x >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(ctr().body.Env).toContain(`HERMES_INSTANCE_TOKEN=${T2}`); // the cold boot carries this wake's token
  });

  it("a cold start asked for (restore watchdog, restart) never restores; the snapshot goes with the old container", async () => {
    const d = mk();
    await hibernated(d);
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG, { cold: true })).toEqual({ mode: "cold", fallback: "asked_cold" });
    expect(calls("POST", /\/start\?checkpoint=/)).toHaveLength(0);
    expect(calls("GET", /\/checkpoints$/)).toHaveLength(0);
    expect(ctr().checkpoints).toEqual([]);
  });

  it("start on a missing container is DriverNotFound (the orchestrator creates it)", async () => {
    await expect(mk().start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).rejects.toBeInstanceOf(DriverNotFound);
  });
});

describe("sleep", () => {
  it("prepare exit 3 (busy) is the normal 75 s stop with no snapshot", async () => {
    const d = mk();
    await d.create(spec());
    engine.calls.length = 0;
    engine.execExit.prepare = 3;
    await d.stop(NAME, { hibernate: true });
    await settle(d);
    expect(calls("POST", /\/checkpoints$/)).toHaveLength(0);
    expect(calls("POST", new RegExp(`^/containers/${NAME}/stop\\?t=75$`))).toHaveLength(1);
    expect(calls("POST", new RegExp(`^/containers/${HOLDER}/stop\\?t=0$`))).toHaveLength(1);
    expect(calls("POST", /\/restart/)).toHaveLength(0);
    expect(ctr().State.Running).toBe(false);
    expect((await d.hibernateStats()).sleeps).toEqual({ hibernated: 0, stopped: 1, skipped: { busy: 1 } });
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toEqual({ mode: "cold", fallback: "no_snapshot" });
  });

  it("an image without the helper (prepare exit 127) or a failed checkpoint falls back to the normal stop", async () => {
    const d = mk();
    await d.create(spec());
    engine.execExit.prepare = 127;
    await d.stop(NAME, { hibernate: true });
    await settle(d);
    expect(calls("POST", /\/checkpoints$/)).toHaveLength(0);
    expect(calls("POST", new RegExp(`^/containers/${NAME}/stop\\?t=75$`))).toHaveLength(1);

    await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG);
    engine.calls.length = 0;
    engine.execExit.prepare = 0;
    engine.failCheckpointCreate = true;
    await d.stop(NAME, { hibernate: true });
    await settle(d);
    const [cp] = calls("POST", /\/checkpoints$/);
    expect(calls("DELETE", new RegExp(`^/containers/${NAME}/checkpoints/${cp!.body.CheckpointID}$`))).toHaveLength(1); // a partial one is removed
    expect(calls("POST", new RegExp(`^/containers/${NAME}/stop\\?t=75$`))).toHaveLength(1);
    expect(ctr().State.Running).toBe(false);
    expect((await d.hibernateStats()).sleeps).toEqual({ hibernated: 0, stopped: 2, skipped: { prepare_failed: 1, checkpoint_failed: 1 } });
  });

  it("a plain stop (no hibernate) drops every snapshot the container holds; discardSnapshot does too", async () => {
    const d = mk();
    await d.create(spec());
    const tag = epochTag("1");
    ctr().checkpoints = [`vx-${tag}-${Date.now().toString(36)}-100`, `vx-${tag}-${(Date.now() - 1000).toString(36)}-100`];
    engine.calls.length = 0;
    await d.stop(NAME);
    await settle(d);
    expect(ctr().checkpoints).toEqual([]);
    expect(calls("POST", /\/exec$/)).toHaveLength(0);
    expect(calls("POST", new RegExp(`^/containers/${NAME}/stop\\?t=75$`))).toHaveLength(1);

    ctr().checkpoints = [`vx-${tag}-${Date.now().toString(36)}-100`];
    await d.discardSnapshot(NAME);
    expect(ctr().checkpoints).toEqual([]);
    await expect(d.discardSnapshot("hermes-u-ffffffffffff")).resolves.toBeUndefined(); // missing: nothing to drop
  });

  it("with hibernation off, a sleep never checkpoints and a wake always boots cold (disabled), even over a valid snapshot", async () => {
    for (const hib of [{ enabled: false }, null]) {
      engine.reset();
      const d = mk(hib);
      await d.create(spec());
      await d.stop(NAME, { hibernate: true });
      await settle(d);
      expect(calls("POST", /\/exec$|\/checkpoints$/)).toHaveLength(0);
      expect(calls("POST", new RegExp(`^/containers/${NAME}/stop\\?t=75$`))).toHaveLength(1);
      ctr().checkpoints = [`vx-${epochTag(hib ? "1" : "")}-${Date.now().toString(36)}-100`];
      expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toEqual({ mode: "cold", fallback: "disabled" });
      expect(calls("POST", /\/start\?checkpoint=/)).toHaveLength(0);
      const st = await d.hibernateStats();
      expect(st.enabled).toBe(false);
      expect(st.sleeps.skipped).toEqual({ disabled: 1 });
      expect(st.snapshots?.count).toBe(0);
    }
  });

  it("a hibernate request for a container that is not running stops it the normal way (not_running)", async () => {
    const d = mk();
    await d.create(spec());
    await d.stop(NAME);
    await settle(d);
    await d.stop(NAME, { hibernate: true });
    await settle(d);
    expect(calls("POST", /\/checkpoints$/)).toHaveLength(0);
    expect((await d.hibernateStats()).sleeps.skipped).toEqual({ not_running: 1 });
  });
});

describe("Docker never restarts an instance or its holder (crash, dockerd restart, reboot): control does, cold", () => {
  it("a restored sandbox that crashes stays exited (no restart on the old netns with the revoked token): stopped, and the next wake boots cold with the new token", async () => {
    const d = mk();
    await hibernated(d);
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toMatchObject({ mode: "restore" });
    expect(ctr().body.HostConfig.RestartPolicy).toEqual({ Name: "no" });
    expect(ctr().body.Env).toContain(`HERMES_INSTANCE_TOKEN=${T1}`); // Config.Env: the cold boot's token, revoked since
    // The sandbox is OOM-killed. With on-failure, dockerd would start it again from Config.Env (T1) on the holder netns
    // whose address the dead sandbox took: running, unreachable, 401 on every dial.
    engine.crash(NAME, 137);
    expect(ctr().State).toMatchObject({ Running: false, Restarting: false, ExitCode: 137 });
    expect(ctr().RestartCount).toBe(0);
    // Not running/starting: tunnelChanged(false) and the reaper put the row asleep.
    expect(await d.status(NAME)).toEqual({ state: "stopped", node: null, image: IMG });

    engine.calls.length = 0;
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T3 }, IMG)).toEqual({ mode: "cold", fallback: "no_snapshot" });
    expect(calls("POST", /\/start\?checkpoint=/)).toHaveLength(0);
    const [created] = calls("POST", new RegExp(`^/containers/create\\?name=${NAME}$`));
    expect(created!.body.Env).toContain(`HERMES_INSTANCE_TOKEN=${T3}`);
    expect(created!.body.Env.filter((e: string) => e.startsWith("HERMES_INSTANCE_TOKEN="))).toEqual([`HERMES_INSTANCE_TOKEN=${T3}`]);
    expect(created!.body.HostConfig.RestartPolicy).toEqual({ Name: "no" });
    // On a fresh netns: the holder restarted after the crash, before the new container.
    const restart = pos(`POST /containers/${HOLDER}/restart?t=0`);
    expect(restart).toBeGreaterThanOrEqual(0);
    expect(pos(`POST /containers/create?name=${NAME}`)).toBeGreaterThan(restart);
    expect(ctr().State.Running).toBe(true);
    expect(await d.status(NAME)).toMatchObject({ state: "running" });
  });

  it("the same holds for a cold-booted instance, and the fake engine restarts what Docker would (on-failure: the old bug)", async () => {
    const d = mk();
    await d.create(spec());
    engine.crash(NAME, 1);
    expect(await d.status(NAME)).toMatchObject({ state: "stopped" });
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toEqual({ mode: "cold", fallback: "no_snapshot" });
    expect(ctr().body.Env).toContain(`HERMES_INSTANCE_TOKEN=${T2}`);
    // What the old body (on-failure:5) did: dockerd restarts it in place, status says running, nothing recovers it.
    ctr().body.HostConfig.RestartPolicy = { Name: "on-failure", MaximumRetryCount: RESTART_MAX };
    engine.crash(NAME, 137);
    expect(ctr().RestartCount).toBe(1);
    expect(await d.status(NAME)).toMatchObject({ state: "running" });
  });

  it("after a dockerd restart or reboot neither the instance nor its holder comes back; the next wake boots cold, and a hibernated one still restores", async () => {
    const d = mk();
    await d.create(spec());
    engine.add("hermes-u-ffffffffffff", { running: true }); // another awake instance
    engine.add("hermes-n-ffffffffffff", { running: true, holder: true });
    engine.reboot();
    expect([...engine.containers.values()].filter((c) => c.State.Running).map((c) => c.name)).toEqual([]);
    expect(await d.status(NAME)).toMatchObject({ state: "stopped" });
    engine.calls.length = 0;
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toEqual({ mode: "cold", fallback: "no_snapshot" });
    expect(ctr().body.Env).toContain(`HERMES_INSTANCE_TOKEN=${T2}`);
    expect(ctr(HOLDER).State.Running).toBe(true);

    // A snapshot on disk survives the reboot: the (stopped) holder is restarted and the snapshot restored.
    await d.stop(NAME, { hibernate: true });
    await settle(d);
    expect(ctr().checkpoints).toHaveLength(1);
    engine.reboot();
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T3 }, IMG)).toMatchObject({ mode: "restore" });
    expect(ctr(HOLDER).State.Running).toBe(true);
  });

  it("a snapshot taken before the container's last start (left behind by a restore whose sandbox then crashed) is never restored (stale)", async () => {
    const d = mk();
    const ck = await hibernated(d);
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toMatchObject({ mode: "restore" });
    // The single-use delete failed: the old snapshot is still there (taken a minute before the restore started it).
    const old = `vx-${parseCheckpoint(ck)!.tag}-${(Date.parse(ctr().State.StartedAt) - 60_000).toString(36)}-300`;
    ctr().checkpoints = [old];
    engine.crash(NAME, 137);
    engine.calls.length = 0;
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T3 }, IMG)).toEqual({ mode: "cold", fallback: "stale" });
    expect(calls("POST", /\/start\?checkpoint=/)).toHaveLength(0);
    expect(ctr().checkpoints).toEqual([]); // gone with the old container
    expect(ctr().body.Env).toContain(`HERMES_INSTANCE_TOKEN=${T3}`);
  });

  it("every sleep stops the holder, so capacity counts a holder only while its instance is awake", async () => {
    const d = mk();
    const held = async () => (await d.capacity())!.holders!.filter((h) => h.bytes === 16 * MiB && h.instanceId === "");
    await d.create(spec());
    expect(await held()).toHaveLength(1);
    await d.stop(NAME, { hibernate: true });
    await settle(d);
    expect(ctr().checkpoints).toHaveLength(1);
    expect(ctr(HOLDER).State.Running).toBe(false);
    expect(await held()).toHaveLength(0);
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toMatchObject({ mode: "restore" });
    expect(await held()).toHaveLength(1);
    await d.stop(NAME);
    await settle(d);
    expect(ctr(HOLDER).State.Running).toBe(false);
    expect(await held()).toHaveLength(0);
  });
});

describe("prune", () => {
  const ago = (ms: number, mib: number, tag = epochTag("1")) => `vx-${tag}-${(Date.now() - ms).toString(36)}-${mib}`;
  const u = (id: string) => `hermes-u-${id}`;

  it("keeps the newest snapshot per container while the estimated total fits the budget; deletes over-age, other-epoch and superseded ones", async () => {
    engine.add(u("aaaaaaaaaaaa"), { checkpoints: [ago(60_000, 100), ago(300_000, 1)] }); // newest kept; its older one goes
    engine.add(u("bbbbbbbbbbbb"), { checkpoints: [ago(120_000, 100)] });
    engine.add(u("cccccccccccc"), { checkpoints: [ago(180_000, 100)] }); // 300 MiB would not fit 250
    engine.add(u("000000000002"), { checkpoints: [ago(240_000, 40)] }); // older, but still fits (240 MiB)
    engine.add(u("dddddddddddd"), { checkpoints: [ago(2 * 3_600_000, 10)] }); // over max age
    engine.add(u("eeeeeeeeeeee"), { checkpoints: [ago(30_000, 10, epochTag("0"))] }); // an older epoch
    engine.add(u("ffffffffffff"), { env: OTHER, checkpoints: [ago(10_000, 10)] }); // another environment's: never touched
    engine.add(u("000000000001"), { running: true, checkpoints: [ago(10_000, 10)] }); // running: not listed
    engine.add("hermes-n-aaaaaaaaaaaa", { holder: true }); // holders have no snapshots: never asked
    const before = Object.fromEntries([...engine.containers].map(([n, c]) => [n, [...c.checkpoints]]));
    const d = mk({ diskBudgetBytes: 250 * MiB, maxAgeMs: 3_600_000 });

    expect(await d.prune(true)).toEqual({ count: 3, estBytes: 240 * MiB });
    expect(calls("DELETE", /checkpoints/)).toHaveLength(0); // a dry run deletes nothing
    const [list] = calls("GET", /^\/containers\/json/);
    expect(list!.query.get("all")).toBe("1");
    expect(JSON.parse(list!.query.get("filters")!)).toEqual({ label: ["hermes.managed=control", `hermes.env=${ENV}`], status: ["exited", "created", "dead"] });
    expect(calls("GET", /^\/containers\/hermes-n-/)).toHaveLength(0);

    expect(await d.prune()).toEqual({ count: 3, estBytes: 240 * MiB });
    const left = (id: string) => engine.containers.get(u(id))!.checkpoints;
    expect(left("aaaaaaaaaaaa")).toEqual([before[u("aaaaaaaaaaaa")]![0]]);
    expect(left("bbbbbbbbbbbb")).toEqual(before[u("bbbbbbbbbbbb")]);
    expect(left("000000000002")).toEqual(before[u("000000000002")]);
    for (const id of ["cccccccccccc", "dddddddddddd", "eeeeeeeeeeee"]) expect(left(id), id).toEqual([]);
    expect(left("ffffffffffff")).toEqual(before[u("ffffffffffff")]);
    expect(left("000000000001")).toEqual(before[u("000000000001")]);

    expect((await d.hibernateStats()).snapshots).toEqual({ count: 3, estBytes: 240 * MiB, budgetBytes: 250 * MiB });
  });

  it("a new snapshot prunes the box back under the budget (the oldest go first)", async () => {
    engine.add(u("bbbbbbbbbbbb"), { checkpoints: [ago(60_000, 100)] });
    engine.add(u("cccccccccccc"), { checkpoints: [ago(30_000, 40)] });
    const d = mk({ diskBudgetBytes: 350 * MiB });
    const ck = await hibernated(d); // 300 MiB, the newest
    expect(ctr().checkpoints).toEqual([ck]);
    expect(engine.containers.get(u("cccccccccccc"))!.checkpoints).toHaveLength(1); // 340 MiB fits
    expect(engine.containers.get(u("bbbbbbbbbbbb"))!.checkpoints).toEqual([]); // 440 MiB would not
    expect((await d.hibernateStats()).snapshots).toEqual({ count: 2, estBytes: 340 * MiB, budgetBytes: 350 * MiB });
  });

  /** A hibernated instance of its own id (create + hibernating sleep, settled). */
  const sleepOne = async (d: ContainerDriver, id: string) => {
    const name = u(id);
    await d.create({ ...spec(), serviceName: name, volumeName: `hermes-user-${id}`, instanceId: `i-${id}` });
    await d.stop(name, { hibernate: true });
    await settle(d, name);
    return name;
  };
  const scans = () => calls("GET", /^\/containers\/json\?all=1&filters=/).length;
  const ckLists = (name: string) => calls("GET", new RegExp(`^/containers/${name}/checkpoints$`)).length;

  it("many hibernates cost one full scan of the box per rescan window; the admin stats then cost no per-container calls", async () => {
    const sleepers = Array.from({ length: 30 }, (_, i) => u(`5${String(i).padStart(11, "0")}`));
    sleepers.forEach((n, i) => engine.add(n, { checkpoints: [ago(10 * 60_000 + i * 1000, 10)] }));
    const d = mk();
    const mine: string[] = [];
    for (const id of ["aaaaaaaaaaa1", "aaaaaaaaaaa2", "aaaaaaaaaaa3", "aaaaaaaaaaa4", "aaaaaaaaaaa5"]) mine.push(await sleepOne(d, id));
    expect(scans()).toBe(1); // the first hibernate's prune; the next four work from the index
    for (const n of sleepers) expect(ckLists(n), n).toBe(1); // each sleeping container's checkpoints listed once, in that scan
    for (const n of mine) expect(ckLists(n), n).toBeLessThanOrEqual(2); // its own hibernate (old ones) + at most the scan

    engine.calls.length = 0;
    const st = await d.hibernateStats();
    expect(st.snapshots).toEqual({ count: 35, estBytes: 30 * 10 * MiB + 5 * 300 * MiB, budgetBytes: 20 * GiB });
    expect(engine.calls).toHaveLength(0); // warm: no Docker call at all
    expect(await d.prune()).toEqual({ count: 35, estBytes: 30 * 10 * MiB + 5 * 300 * MiB });
    expect(engine.calls).toHaveLength(0); // nothing over budget or age: nothing to delete
  });

  it("budget and max age are enforced from the index: a warm prune's only Docker calls are its deletions", async () => {
    const bck = ago(60_000, 100);
    engine.add(u("bbbbbbbbbbbb"), { checkpoints: [bck] });
    engine.add(u("cccccccccccc"), { checkpoints: [ago(30_000, 40)] });
    const d = mk({ diskBudgetBytes: 700 * MiB, maxAgeMs: 3_600_000 });
    await sleepOne(d, "aaaaaaaaaaa1"); // 300 MiB: 440 MiB in all, fits
    expect(engine.containers.get(u("bbbbbbbbbbbb"))!.checkpoints).toHaveLength(1);
    engine.calls.length = 0;
    await sleepOne(d, "aaaaaaaaaaa2"); // 740 MiB would not fit: the oldest (bbbb, 100 MiB) goes
    expect(engine.containers.get(u("bbbbbbbbbbbb"))!.checkpoints).toEqual([]);
    expect(engine.containers.get(u("cccccccccccc"))!.checkpoints).toHaveLength(1);
    expect(scans()).toBe(0);
    expect(calls("GET", /\/checkpoints$/).map((c) => c.path)).toEqual([`/containers/${u("aaaaaaaaaaa2")}/checkpoints`]); // the hibernate's own
    expect(calls("DELETE", /./).map((c) => c.path)).toEqual([`/containers/${u("bbbbbbbbbbbb")}/checkpoints/${bck}`]);
    expect((await d.hibernateStats()).snapshots).toEqual({ count: 3, estBytes: 640 * MiB, budgetBytes: 700 * MiB });

    // Over max age by the time of the next prune: deleted from the index alone.
    const idx = (d as unknown as { snaps: Map<string, Array<{ ck: string; p: { at: number } }>> }).snaps;
    const cc = idx.get(u("cccccccccccc"))![0]!;
    const aged = ago(2 * 3_600_000, 40);
    engine.containers.get(u("cccccccccccc"))!.checkpoints = [aged];
    idx.set(u("cccccccccccc"), [{ ...cc, ck: aged, p: parseCheckpoint(aged)! }]);
    engine.calls.length = 0;
    expect(await d.prune()).toEqual({ count: 2, estBytes: 600 * MiB });
    expect(engine.log()).toEqual([`DELETE /containers/${u("cccccccccccc")}/checkpoints/${aged}`]);
    expect(engine.containers.get(u("cccccccccccc"))!.checkpoints).toEqual([]);
  });

  it("restores, plain stops, discardSnapshot, cold boots and destroy keep the index right without rescans; a rescan picks up another process's snapshots", async () => {
    const d = mk();
    const count = async () => (await d.hibernateStats()).snapshots!.count;
    await hibernated(d);
    expect(await count()).toBe(1);
    const before = scans();
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).toMatchObject({ mode: "restore" }); // single use
    expect(await count()).toBe(0);
    await d.stop(NAME, { hibernate: true });
    await settle(d);
    expect(await count()).toBe(1);
    await d.discardSnapshot(NAME);
    expect(await count()).toBe(0);
    await d.start(NAME, { HERMES_INSTANCE_TOKEN: T3 }, IMG); // cold (no snapshot)
    await d.stop(NAME, { hibernate: true });
    await settle(d);
    expect(await count()).toBe(1);
    expect(await d.start(NAME, { HERMES_INSTANCE_TOKEN: T2, HERMES_MODEL_KEY: "sk-two" }, IMG)).toEqual({ mode: "cold", fallback: "spec_changed" }); // the container (and its snapshot) re-created
    expect(await count()).toBe(0);
    await d.stop(NAME, { hibernate: true });
    await settle(d);
    expect(await count()).toBe(1);
    await d.stop(NAME); // a plain stop of the exited container drops its snapshot
    await settle(d);
    expect(await count()).toBe(0);
    await d.start(NAME, { HERMES_INSTANCE_TOKEN: T3 }, IMG);
    await d.stop(NAME, { hibernate: true });
    await settle(d);
    expect(await count()).toBe(1);
    await d.destroy(NAME);
    expect(await count()).toBe(0);
    expect(scans()).toBe(before);

    // Another control process's snapshot is not in this index until the next rescan (rescanMs).
    engine.add(u("ffffffffffff"), { checkpoints: [ago(1000, 10)] });
    expect(await count()).toBe(0);
    const fresh = mk({ rescanMs: 0 }); // rescans every time
    expect((await fresh.hibernateStats()).snapshots!.count).toBe(1);
    engine.add(u("eeeeeeeeeeee"), { checkpoints: [ago(1000, 10)] });
    expect((await fresh.hibernateStats()).snapshots!.count).toBe(2);
  });

  it("a rescan that runs while this process changes snapshots keeps those changes; overlapping callers share one scan", async () => {
    engine.add(u("bbbbbbbbbbbb"), { checkpoints: [ago(60_000, 100)] });
    const d = mk();
    await d.create(spec());
    // Hold the scan at bbbb's checkpoint list (white-box) while NAME hibernates.
    const i = d as unknown as { checkpointNames(n: string): Promise<string[]>; pending: Map<string, Promise<void>>; snaps: Map<string, unknown[]> };
    const orig = i.checkpointNames.bind(d);
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    i.checkpointNames = async (n: string) => { if (n === u("bbbbbbbbbbbb")) await gate; return orig(n); };
    engine.calls.length = 0;
    const a = d.hibernateStats(), b = d.hibernateStats();
    await new Promise((r) => setTimeout(r, 30)); // the scan has listed (NAME still running: not in it) and waits
    await d.stop(NAME, { hibernate: true });
    await i.pending.get(NAME); // hibernated; its prune joins the held scan
    expect(i.snaps.has(NAME)).toBe(true);
    open();
    expect((await a).snapshots!.count).toBe((await b).snapshots!.count);
    await settle(d);
    expect(scans()).toBe(1);
    // The scan's result (bbbb only) did not drop NAME's snapshot; no rescan within the window.
    expect([...i.snaps.keys()].sort()).toEqual([u("bbbbbbbbbbbb"), NAME].sort());
    expect((await d.hibernateStats()).snapshots!.count).toBe(2);
    expect(scans()).toBe(1);
  });
});

describe("switching INSTANCE_DRIVER docker -> container on a live box", () => {
  const SWARM = { constraint: "node.labels.role==worker" };

  it("an instance still running as a swarm service is seen running, sleeps by scaling to 0, and its next wake replaces it with a container", async () => {
    const d = mk({}, SWARM);
    engine.addService(NAME);
    expect(await d.status(NAME)).toMatchObject({ state: "running", node: "worker-1", image: IMG });
    expect(await d.logs(NAME, 5)).toEqual(["swarm line"]);
    expect((await d.envShape(NAME))!.lengths).toEqual({ HERMES_INSTANCE_ID: 3, HERMES_INSTANCE_TOKEN: 1 });
    await d.stop(NAME, { hibernate: true }); // nothing to snapshot: the swarm way
    expect(engine.services.get(NAME)!.Spec.Mode).toEqual({ Replicated: { Replicas: 0 } });
    expect(await d.status(NAME)).toMatchObject({ state: "stopped" });
    expect(calls("POST", /\/exec$|\/checkpoints$/)).toHaveLength(0);
    // Its next wake: start finds no container (the orchestrator then creates it), and create retires the service.
    await expect(d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG)).rejects.toBeInstanceOf(DriverNotFound);
    expect(await d.create(spec())).toEqual({ mode: "cold", fallback: "new" });
    expect(engine.services.has(NAME)).toBe(false);
    expect(ctr().State.Running).toBe(true);
    expect(await d.status(NAME)).toEqual({ state: "running", node: "box-1", image: IMG });
  });

  it("stop with neither a container nor a service is DriverNotFound; destroy also removes a leftover service", async () => {
    const d = mk({}, SWARM);
    await expect(d.stop(NAME)).rejects.toBeInstanceOf(DriverNotFound);
    await expect(mk().stop(NAME)).rejects.toBeInstanceOf(DriverNotFound); // without swarm jobs
    expect(await d.status(NAME)).toEqual({ state: "missing", node: null, image: null });
    engine.addService(NAME, { replicas: 0 });
    await d.destroy(NAME);
    expect(engine.services.has(NAME)).toBe(false);
    await expect(d.destroy(NAME)).resolves.toBeUndefined();
  });
});

describe("status, destroy, listing, capacity", () => {
  it("status maps the container's state", async () => {
    const d = mk();
    expect(await d.status(NAME)).toEqual({ state: "missing", node: null, image: null });
    const c = engine.add(NAME, { running: true, image: IMG });
    expect(await d.status(NAME)).toEqual({ state: "running", node: "box-1", image: IMG });
    const set = (s: Partial<typeof c.State>, restarts = 0) => { Object.assign(c.State, s); c.RestartCount = restarts; return d.status(NAME); };
    expect(await set({ Status: "exited", Running: false, ExitCode: 0 })).toEqual({ state: "stopped", node: null, image: IMG });
    expect(await set({ Status: "exited", Running: false, ExitCode: 137, Error: "" })).toEqual({ state: "stopped", node: null, image: IMG }); // a crash (no restart policy)
    // Containers made with on-failure:5 before RestartPolicy "no": stopped between restarts, failed once Docker gave up.
    expect(await set({ Status: "exited", Running: false, ExitCode: 1 }, RESTART_MAX - 1)).toEqual({ state: "stopped", node: null, image: IMG });
    expect(await set({ Status: "exited", Running: false, ExitCode: 137, Error: "oom" }, RESTART_MAX)).toEqual({ state: "failed", node: "box-1", image: IMG, message: "oom" });
    expect(await set({ Status: "exited", Running: false, ExitCode: 0, Error: "" }, RESTART_MAX)).toEqual({ state: "stopped", node: null, image: IMG });
    expect(await set({ Status: "dead", Running: false, ExitCode: 0 })).toMatchObject({ state: "failed" });
    expect(await set({ Status: "restarting", Running: true, Restarting: true })).toMatchObject({ state: "starting", node: "box-1" });
    expect(calls("GET", /^\/info$/)).toHaveLength(1); // the node name is read once
  });

  it("status is `stopping` while a stop is under way; a second stop is a no-op and a start waits for it", async () => {
    const d = mk();
    await d.create(spec());
    // The stop job itself (white-box: with one engine connection, a status() call queues behind the stop's own request).
    const pending = (d as unknown as { pending: Map<string, Promise<void>> }).pending;
    let finish!: () => void;
    pending.set(NAME, new Promise<void>((r) => { finish = r; }).finally(() => pending.delete(NAME)));
    expect(await d.status(NAME)).toEqual({ state: "stopping", node: "box-1", image: IMG });
    engine.calls.length = 0;
    await d.stop(NAME, { hibernate: true });
    const starting = d.start(NAME, { HERMES_INSTANCE_TOKEN: T2 }, IMG);
    await new Promise((r) => setTimeout(r, 30));
    expect(engine.log()).toEqual([`GET /containers/${NAME}/json`]); // only the second stop's inspect; the start waits
    finish();
    expect(await starting).toEqual({ mode: "cold", fallback: "running" }); // never restores over a running sandbox
    expect(calls("POST", /\/exec$|\/checkpoints$|\/stop/)).toHaveLength(0);
    expect((await d.status(NAME)).state).toBe("running");
  });

  // BUG (src/drivers/container.ts:163-164): one undici Client is ONE connection without pipelining, so every Docker call of
  // the control process queues behind the slowest one in flight: a 75 s stop, a `vixi-hibernate prepare` exec (up to 70 s,
  // it runs the backup), a checkpoint (up to 180 s), a restore (120 s) or an image pull (15 min). Meanwhile no other
  // instance can be woken, slept or polled (finishDrain, tunnelAuth's status). Fix: `new Pool(origin, { connections: 16, ... })`
  // instead of `new Client(...)` (same request()/close() API). Flip to `it` once fixed.
  it("a long Docker call for one instance does not hold up the calls for the others", async () => {
    const d = mk();
    await d.create(spec());
    engine.add("hermes-u-ffffffffffff", { running: true });
    engine.holdStops.add(NAME); // the flush of a big sleep: 75 s
    await d.stop(NAME);
    try {
      const other = await Promise.race([d.status("hermes-u-ffffffffffff"), new Promise((r) => setTimeout(() => r("still queued after 1 s"), 1000))]);
      expect(other).toMatchObject({ state: "running" });
    } finally {
      engine.release();
      await settle(d);
    }
  });

  it("destroy removes the instance and its holder (the volume stays) and is idempotent", async () => {
    const d = mk();
    await d.create(spec());
    engine.calls.length = 0;
    await d.destroy(NAME);
    expect(engine.log()).toEqual([`DELETE /containers/${NAME}?force=1`, `DELETE /containers/${HOLDER}?force=1`]);
    expect(engine.containers.size).toBe(0);
    await expect(d.destroy(NAME)).resolves.toBeUndefined();
    expect(await d.status(NAME)).toEqual({ state: "missing", node: null, image: null });
    await expect(d.start(NAME, {}, IMG)).rejects.toBeInstanceOf(DriverNotFound);
  });

  it("logs are demuxed; listOwned lists only this environment's instance containers", async () => {
    const d = mk();
    await d.create(spec());
    expect(await d.logs(NAME, 10)).toEqual(["line one", "line two"]);
    expect(calls("GET", /\/logs\?/)[0]!.query.get("tail")).toBe("10");
    engine.add("hermes-u-ffffffffffff", { env: OTHER, running: true });
    expect(await d.listOwned()).toEqual([{ name: NAME, instanceId: "i-1", userId: "u-1", volume: VOL, replicas: 1, updatedAt: expect.any(Number) }]);
    await d.stop(NAME, { hibernate: true });
    await settle(d);
    expect((await d.listOwned())![0]!.replicas).toBe(0); // hibernated: asleep
    expect(await mk({}, { envId: undefined }).listOwned()).toBeNull(); // cannot prove ownership: sweeps nothing
  });

  it("capacity counts running instances of every environment by hermes.reserve, swarm tasks by their reservation and running holders at 16 MiB (no instance id); stopped ones hold nothing", async () => {
    engine.add("hermes-u-aaaaaaaaaaaa", { running: true, instance: "i-a", reserve: GiB });
    engine.add("hermes-n-aaaaaaaaaaaa", { running: true, holder: true, instance: "i-a" });
    engine.add("hermes-n-bbbbbbbbbbbb", { running: false, holder: true, instance: "i-b" }); // stopped with its sleeping instance
    engine.add("hermes-u-bbbbbbbbbbbb", { running: false, instance: "i-b", reserve: GiB }); // asleep or hibernated
    engine.add("hermes-u-cccccccccccc.1.x7k2", { running: true, instance: "i-c", labels: { "com.docker.swarm.task.id": "t1" } }); // a swarm task: counted from /tasks
    engine.add("hermes-u-dddddddddddd", { running: true, env: OTHER, instance: "i-d", reserve: 2 * GiB }); // the other environment's, same box
    engine.add("hermes-u-eeeeeeeeeeee", { running: true, instance: "i-e" }); // made before hermes.reserve: the configured reserve
    engine.tasks = [
      { NodeID: "n1", Status: { State: "running" }, Spec: { ContainerSpec: { Labels: { "hermes.instance": "i-c" } }, Resources: { Reservations: { MemoryBytes: 512 * MiB }, Limits: { MemoryBytes: GiB } } } },
      { NodeID: "n1", Status: { State: "failed" }, Spec: { ContainerSpec: { Labels: { "hermes.instance": "i-x" } }, Resources: { Reservations: { MemoryBytes: GiB } } } },
      { NodeID: "n1", Status: { State: "running" }, Spec: { ContainerSpec: { Labels: {} } } },
    ];
    const d = mk();
    expect(await d.capacity()).toEqual({
      totalBytes: 64 * GiB, reservedBytes: GiB + 16 * MiB + 2 * GiB + 1024 * MiB + 512 * MiB,
      // The holder's entry has no instance id: a holder restarted for a wake must not mark its instance placed (capacity.ts).
      holders: [{ instanceId: "i-a", state: "running", bytes: GiB }, { instanceId: "", state: "running", bytes: 16 * MiB }, { instanceId: "i-d", state: "running", bytes: 2 * GiB }, { instanceId: "i-e", state: "running", bytes: 1024 * MiB }, { instanceId: "i-c", state: "running", bytes: 512 * MiB }],
    });
    expect(JSON.parse(calls("GET", /^\/containers\/json/)[0]!.query.get("filters")!)).toEqual({ label: ["hermes.instance"] });
    engine.info.MemTotal = 0;
    expect(await d.capacity()).toBeNull();
  });
});
