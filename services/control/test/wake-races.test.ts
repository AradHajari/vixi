// Wake/sleep/provision races found by the idle-wake + hibernate review (docs/handoffs/subagent-tree/review-ui-idle-hibernate.json):
// a start re-checks the row right before and after its driver call (a computer's claim, a late tunnel-down), a stop the
// reaper re-asks at the drain deadline is ordered with the instance's starts, a lost wake keeps its place in line, a
// transient-error retry keeps its actor, and a signup's create runs outside capLock.
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { instances, vaultItems } from "../src/db/schema";
import { removals } from "../src/drivers/docker";
import { isCapacity } from "../src/lib/errors";
import { CHANNEL_PREFIX } from "../src/lib/events";
import * as o from "../src/services/orchestrator";
import { LOST_WAKE_AFTER_MS, TRANSIENT_RETRY_AFTER_MS } from "../src/services/orchestrator";
import { BACKGROUND_WAKES, reapOnce, sleepDecision } from "../src/services/reaper";
import { edgeHeaders, instanceToken, json, makeApp, newKey, signup, type TestApp } from "./helpers";

const GB = 1024 ** 3;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ENV = { MODEL_PROXY_URL: "http://litellm.internal:4000", HERMES_MODEL_PROXY_URL: "https://models.test", LITELLM_MASTER_KEY: "sk-master-test" };

/** LiteLLM /key/generate takes `keyMs` (a wake's env build); every key is new. */
function keys(keyMs = 0) {
  let n = 0;
  return async (url: string) => {
    if (!url.endsWith("/key/generate")) return json(404, {});
    await delay(keyMs);
    return json(200, { key: `sk-virtual-${++n}-${Math.random().toString(36).slice(2)}` });
  };
}

async function asleepUsers(t: TestApp, n: number) {
  const users = await Promise.all(Array.from({ length: n }, () => signup(t)));
  await t.ctx.orchestrator.idle();
  const ids = users.map((u) => u.auth.user.id);
  await Promise.all(ids.map((id) => t.ctx.orchestrator.sleep(id, { force: true, wait: true })));
  await t.ctx.orchestrator.idle(); // a drain's own "let the head in" pass must be over before a test puts anyone in line
  return ids;
}
/** The next wake's env build makes a LiteLLM key call (the slow part of a start before its driver call). */
const freshKeys = (t: TestApp, ids: string[]) => t.ctx.db.delete(vaultItems).where(and(inArray(vaultItems.userId, ids), eq(vaultItems.service, "litellm")));
const rowOf = async (t: TestApp, uid: string) => (await t.ctx.db.select().from(instances).where(eq(instances.userId, uid)))[0]!;
const svcOf = (t: TestApp, uid: string) => [...t.driver.services.values()].find((x) => x.spec.userId === uid)!;
async function until(cond: () => Promise<boolean>, ms = 5000) {
  for (const t0 = Date.now(); !(await cond()); await delay(5)) if (Date.now() - t0 > ms) throw new Error("timed out waiting");
}
const tunnelAuth = (t: TestApp, token: string) => t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token } });

describe("a start re-checks the row right before and right after its driver call", () => {
  it("a computer's claim that lands during the env build: the container is never started, the row goes back to sleep", async () => {
    const t = await makeApp({ env: ENV, fetch: keys(300) });
    try {
      const [id] = await asleepUsers(t, 1);
      await freshKeys(t, [id!]);
      const starts = t.driver.calls.filter((c) => c.op === "start").length;
      const woke = t.ctx.orchestrator.wake(id!, "system:prewarm-foreground");
      await until(async () => (await rowOf(t, id!)).status === "waking");
      // The claim read the row asleep before the mark and its update landed after it (the effect of a claim racing the
      // wake's mark): the row is `waking` for this start but run by a computer now.
      await t.ctx.db.update(instances).set({ runnerKind: "device", runnerDeviceId: randomUUID(), runnerGen: 7 }).where(eq(instances.userId, id!));
      await woke;
      expect(t.driver.calls.filter((c) => c.op === "start").length).toBe(starts);
      expect(svcOf(t, id!).replicas).toBe(0);
      expect(await rowOf(t, id!)).toMatchObject({ status: "asleep", tokenHash: null, runnerKind: "device" });
    } finally { await t.close(); }
  });

  it("a claim that lands during the driver call: the container just started is stopped again", async () => {
    const t = await makeApp({ env: ENV, fetch: keys(0) });
    try {
      const [id] = await asleepUsers(t, 1);
      const d = t.driver;
      const start = d.start.bind(d);
      d.start = async (name, env, image) => {
        await start(name, env, image);
        await t.ctx.db.update(instances).set({ runnerKind: "device", runnerDeviceId: randomUUID(), runnerGen: 7 }).where(eq(instances.userId, id!));
      };
      await t.ctx.orchestrator.wake(id!, "system:scheduler");
      expect(t.driver.calls.filter((c) => c.service === svcOf(t, id!).spec.serviceName).map((c) => c.op).slice(-2)).toEqual(["start", "stop"]);
      expect(svcOf(t, id!).replicas).toBe(0);
      expect(await rowOf(t, id!)).toMatchObject({ status: "asleep", tokenHash: null, runnerKind: "device" });
      expect(t.logs.some((l) => l.includes("a computer took the instance over during the start"))).toBe(true);
    } finally { await t.close(); }
  });

  it("a claim that read the row asleep cannot take it once a wake marked it `waking` (runnerAssign is conditional)", async () => {
    const t = await makeApp({ env: ENV, fetch: keys(0) });
    try {
      const [id] = await asleepUsers(t, 1);
      const read = await rowOf(t, id!); // what /v1/runner/claim saw: asleep, cloud: no drain needed
      await t.ctx.orchestrator.wake(id!, "system:prewarm-foreground");
      await expect(t.ctx.orchestrator.runnerAssign(read, randomUUID(), "runner-token")).rejects.toMatchObject({ status: 409 });
      expect(await rowOf(t, id!)).toMatchObject({ status: "waking", runnerKind: "cloud", runnerGen: read.runnerGen });
      // The claim's retry reads it `waking` and sleeps it first (routes/runner.ts); a claim on a row still asleep works.
      await t.ctx.orchestrator.sleep(id!, { force: true, wait: true });
      const again = await rowOf(t, id!);
      expect((await t.ctx.orchestrator.runnerAssign(again, randomUUID(), "runner-token")).runnerKind).toBe("device");
    } finally { await t.close(); }
  });

  it("a tunnel-down report during the start leaves the `waking` row alone (the start was not lost)", async () => {
    const t = await makeApp({ env: ENV, fetch: keys(300) });
    try {
      const [id] = await asleepUsers(t, 1);
      await freshKeys(t, [id!]);
      const woke = t.ctx.orchestrator.wake(id!);
      await until(async () => (await rowOf(t, id!)).status === "waking");
      const r = await rowOf(t, id!);
      // The edge reports the previous container's tunnel down late, while this start builds its env (service at 0).
      expect((await t.ctx.orchestrator.tunnelChanged(id!, r.id, false)).status).toBe("waking");
      await woke;
      expect(await rowOf(t, id!)).toMatchObject({ status: "waking", tokenHash: sha(svcOf(t, id!).env.HERMES_INSTANCE_TOKEN!) });
      expect(svcOf(t, id!).replicas).toBe(1);
      // With no start in flight the old rule holds: a down report for a stopped service puts the row to sleep.
      t.driver.services.get(r.serviceName)!.replicas = 0;
      expect((await t.ctx.orchestrator.tunnelChanged(id!, r.id, false)).status).toBe("asleep");
    } finally { await t.close(); }
  });

  it("a tunnel-down from another control process that put the row asleep during the env build: the start still goes on", async () => {
    const t = await makeApp({ env: ENV, fetch: keys(300) });
    try {
      const [id] = await asleepUsers(t, 1);
      await freshKeys(t, [id!]);
      const woke = t.ctx.orchestrator.wake(id!);
      await until(async () => (await rowOf(t, id!)).status === "waking");
      // The other process's tunnelChanged(false): status asleep, this start's token kept.
      await t.ctx.db.update(instances).set({ status: "asleep" }).where(eq(instances.userId, id!));
      await woke;
      expect(svcOf(t, id!).replicas).toBe(1);
      expect(await rowOf(t, id!)).toMatchObject({ status: "waking", tokenHash: sha(svcOf(t, id!).env.HERMES_INSTANCE_TOKEN!) });
      expect((await tunnelAuth(t, instanceToken(t, id!))).statusCode).toBe(200);
    } finally { await t.close(); }
  });
});

describe("a stop the reaper re-asks at the drain deadline runs in the instance's driver order", () => {
  it("a wake requested during the drain is not scaled back to 0 by the re-asked stop (swarm removals queue)", async () => {
    const t = await makeApp({ env: { ...ENV, DRAIN_POLL_MS: "20" }, fetch: keys(0) });
    try {
      const [id] = await asleepUsers(t, 1);
      await t.ctx.orchestrator.wake(id!);
      expect((await tunnelAuth(t, instanceToken(t, id!))).statusCode).toBe(200);
      // DockerDriver.stop: a scale to 0 through the global removals chain (300 ms apart); the service reads `running` until then.
      const d = t.driver;
      const stop = d.stop.bind(d);
      d.stop = (name) => removals(() => stop(name));
      void removals(() => delay(250)); // another instance's removal ahead in line
      const sleeping = t.ctx.orchestrator.sleep(id!, { force: true, actor: "test", reason: "user" });
      await until(async () => (await rowOf(t, id!)).status === "draining");
      await t.ctx.orchestrator.wake(id!); // the person comes back during the drain: wakeRequestedAt
      expect((await rowOf(t, id!)).wakeRequestedAt).not.toBeNull();
      // The reaper's "finish stuck drains" pass, while the original stop still waits in the removals chain.
      await t.ctx.orchestrator.finishDrain(id!, 0);
      await sleeping;
      await t.ctx.orchestrator.idle();
      await delay(800); // any stray stop would land within one more removals gap
      expect(svcOf(t, id!).replicas).toBe(1);
      expect(await rowOf(t, id!)).toMatchObject({ status: "waking", tokenHash: sha(svcOf(t, id!).env.HERMES_INSTANCE_TOKEN!) });
      const ops = t.driver.calls.filter((c) => c.service === svcOf(t, id!).spec.serviceName).map((c) => c.op);
      expect(ops.lastIndexOf("start")).toBeGreaterThan(ops.lastIndexOf("stop"));
    } finally { await t.close(); }
  });
});

describe("a lost wake restarted after a control restart keeps the place in line it was admitted from", () => {
  const lose = (t: TestApp, id: string) => t.ctx.db.update(instances)
    .set({ status: "waking", tokenHash: sha("lost"), wokeBy: "system:queue", statusChangedAt: new Date(t.clock.now() - LOST_WAKE_AFTER_MS - 5000) }).where(eq(instances.userId, id));

  it("its restart is not sent to the back of the line by the people still waiting", async () => {
    const t = await makeApp({ env: ENV, fetch: keys(0) });
    try {
      const [p, q, r] = await asleepUsers(t, 3);
      // Room for one more 1 GB instance (16 GB - 2 GB headroom - 13 GB held); P was let in from the line and its start was lost.
      t.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 13 * GB, holders: [] };
      await lose(t, p!);
      const now = t.clock.now();
      await t.ctx.db.update(instances).set({ queuedAt: new Date(now - 120_000), queueSeenAt: new Date(now) }).where(eq(instances.userId, q!));
      await t.ctx.db.update(instances).set({ queuedAt: new Date(now - 60_000), queueSeenAt: new Date(now) }).where(eq(instances.userId, r!));
      expect(await t.ctx.orchestrator.recoverLostWakes()).toEqual([p]);
      expect(await rowOf(t, p!)).toMatchObject({ status: "waking", queuedAt: null, wokeBy: "system:queue", tokenHash: sha(svcOf(t, p!).env.HERMES_INSTANCE_TOKEN!) });
      expect(svcOf(t, p!).replicas).toBe(1);
      expect((await rowOf(t, q!)).queuedAt?.getTime()).toBe(now - 120_000);
      expect((await rowOf(t, r!)).queuedAt?.getTime()).toBe(now - 60_000);
    } finally { await t.close(); }
  });

  it("refused for memory on its restart, it is put back where it stood when it was let in", async () => {
    const t = await makeApp({ env: { ...ENV, MAX_CONCURRENT_WAKING: "5" }, fetch: keys(0) });
    try {
      const [p, q] = await asleepUsers(t, 2);
      t.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 13 * GB, holders: [] };
      const now = t.clock.now();
      const pSince = new Date(now - 120_000);
      await t.ctx.db.update(instances).set({ queuedAt: pSince, queueSeenAt: new Date(now) }).where(eq(instances.userId, p!));
      await t.ctx.db.update(instances).set({ queuedAt: new Date(now - 60_000), queueSeenAt: new Date(now) }).where(eq(instances.userId, q!));
      expect(await t.ctx.orchestrator.admitQueued()).toEqual([p]); // the head is let in (and Q waits: no room left)
      // Control restarts before P's driver call lands: the row stays `waking`, the service at 0.
      svcOf(t, p!).replicas = 0;
      await lose(t, p!);
      t.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 14 * GB, holders: [] }; // and memory got short meanwhile
      expect(await t.ctx.orchestrator.recoverLostWakes()).toEqual([]);
      const pr = await rowOf(t, p!);
      expect(pr).toMatchObject({ status: "asleep" });
      expect(pr.queuedAt?.getTime()).toBe(pSince.getTime()); // not "now": the back of the line
      expect((await t.ctx.orchestrator.queueInfo(pr))?.position).toBe(1);
      expect((await t.ctx.orchestrator.queueInfo(await rowOf(t, q!)))?.position).toBe(2);
    } finally { await t.close(); }
  });

  it("a wake not from the line clears a place kept by an earlier admission", async () => {
    const t = await makeApp({ env: ENV, fetch: keys(0) });
    try {
      const [id] = await asleepUsers(t, 1);
      const key = `${CHANNEL_PREFIX}:queue-admitted:${id}`;
      await t.ctx.redis.set(key, JSON.stringify({ q: new Date(t.clock.now() - 3_600_000).toISOString(), s: null }), "PX", 60_000);
      await t.ctx.orchestrator.wake(id!);
      expect(await t.ctx.redis.exists(key)).toBe(0);
    } finally { await t.close(); }
  });
});

describe("a transient-error retry keeps the failed wake's actor", () => {
  it("a scheduler wake that hit a docker-proxy blip is retried as a scheduler wake: short idle grace, no place refreshed", async () => {
    const saved = [...o.TRANSIENT_RETRY_MS];
    o.TRANSIENT_RETRY_MS.splice(0, saved.length, 0, 0);
    const t = await makeApp({ env: ENV, fetch: keys(0) });
    try {
      const [id] = await asleepUsers(t, 1);
      t.driver.proxyDownCalls = 3; // every attempt of this wake's driver call fails: "fetch failed"
      await t.ctx.orchestrator.wake(id!, "system:scheduler");
      expect(await rowOf(t, id!)).toMatchObject({ status: "error", error: expect.stringMatching(/^wake: fetch failed/), wokeBy: "system:scheduler" });
      t.clock.advance(TRANSIENT_RETRY_AFTER_MS);
      await reapOnce(t.ctx);
      await t.ctx.orchestrator.idle();
      const r = await rowOf(t, id!);
      expect(r).toMatchObject({ status: "waking", wokeBy: "system:scheduler", queueSeenAt: null });
      expect(BACKGROUND_WAKES.has(r.wokeBy!)).toBe(true);
      // Up and idle 15 min after that retry: the background grace (10 min) applies, not the full 30 min window.
      expect((await tunnelAuth(t, instanceToken(t, id!))).statusCode).toBe(200);
      const up = await rowOf(t, id!);
      expect(sleepDecision({ ...up, lastSnapshot: null }, null, up.wokeAt!.getTime() + 15 * 60_000, 30 * 60_000).sleep).toBe(true);
    } finally { o.TRANSIENT_RETRY_MS.splice(0, 2, ...saved); await t.close(); }
  });
});

describe("a signup's create runs outside capLock", () => {
  it("a slow create (image pull, holder, sandbox start) does not hold other wakes in line, and a wake meanwhile does not create twice", async () => {
    const t = await makeApp({ env: { ...ENV, MAX_AWAKE_INSTANCES: "1000" }, fetch: keys(0) });
    try {
      const [b] = await asleepUsers(t, 1);
      const d = t.driver;
      const create = d.create.bind(d);
      let creating = 0;
      d.create = async (spec) => { creating++; try { await delay(1500); return await create(spec); } finally { creating--; } };
      // Sign-up (provisionInBackground): marked under the lock, then the slow create. signup() would wait for it.
      const res = await t.app.inject({ method: "POST", url: "/v1/auth/signup", payload: { email: `slow-${randomUUID()}@example.com`, password: "correct horse battery", name: "Slow", device: { name: "d", platform: "web", publicKey: newKey().publicKey } } });
      expect(res.statusCode).toBe(201);
      const a = (res.json() as { user: { id: string } }).user.id;
      await until(async () => creating === 1);
      const t0 = Date.now();
      expect((await t.ctx.orchestrator.wake(b!)).status).toBe("waking");
      expect(Date.now() - t0).toBeLessThan(1000); // before: behind A's whole create
      expect(svcOf(t, b!).replicas).toBe(1);
      // A wake of A while its create runs (service still missing) does not provision it again; it returns once the
      // create has landed (a caller that wakes and then uses the instance finds it created).
      expect(creating).toBe(1);
      expect((await t.ctx.orchestrator.wake(a)).status).toBe("provisioning");
      expect(creating).toBe(0);
      expect(svcOf(t, a)).toBeDefined();
      await t.ctx.orchestrator.idle();
      const aSvc = (await rowOf(t, a)).serviceName;
      expect(t.driver.calls.filter((c) => c.op === "create" && c.service === aSvc)).toHaveLength(1);
      expect((await rowOf(t, a)).tokenHash).toBe(sha(svcOf(t, a).env.HERMES_INSTANCE_TOKEN!));
      expect((await tunnelAuth(t, instanceToken(t, a))).statusCode).toBe(200);
    } finally { await t.close(); }
  });

  it("a signup refused at capacity is still deferred (in line), never left `provisioning`", async () => {
    const t = await makeApp({ env: ENV, fetch: keys(0) });
    try {
      t.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 14 * GB, holders: [] };
      const a = (await signup(t)).auth.user.id;
      await t.ctx.orchestrator.idle();
      const r = await rowOf(t, a);
      expect(r).toMatchObject({ status: "asleep", error: "deferred: capacity" });
      expect(r.queuedAt).not.toBeNull();
      expect(t.driver.calls.filter((c) => c.op === "create")).toHaveLength(0);
      await expect(t.ctx.orchestrator.wake(a)).rejects.toSatisfy(isCapacity);
    } finally { await t.close(); }
  });
});
