// R4 (docs/handoffs/subagent-tree/substrate.md): capLock holds only admission + marking the row `waking`. The env build
// (LiteLLM key) and the driver call of many wakes run at once, with no double start, no over-admission and no lost wake.
import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { instances, vaultItems } from "../src/db/schema";
import { isCapacity } from "../src/lib/errors";
import { LOST_WAKE_AFTER_MS } from "../src/services/orchestrator";
import { scheduleOnce } from "../src/services/reaper";
import { json, makeApp, signup, type TestApp } from "./helpers";

const GB = 1024 ** 3;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** LiteLLM /key/generate and driver start/create each take `ms`; counts how many run at once. */
function slowWorld(ms: { key: number; driver: number }) {
  const keys = { live: 0, max: 0, n: 0 };
  const fetch = async (url: string) => {
    if (!url.endsWith("/key/generate")) return json(404, {});
    keys.live++; keys.max = Math.max(keys.max, keys.live); keys.n++;
    try { await delay(ms.key); return json(200, { key: `sk-virtual-${keys.n}-${Math.random().toString(36).slice(2)}` }); } finally { keys.live--; }
  };
  const drv = { live: 0, max: 0, starts: 0 };
  /** From now on (after the accounts are set up): slow driver calls, counters from zero. */
  const slowDriver = (t: TestApp) => {
    Object.assign(keys, { live: 0, max: 0, n: 0 });
    const d = t.driver;
    const start = d.start.bind(d), create = d.create.bind(d);
    d.start = async (name, env, image) => {
      drv.live++; drv.max = Math.max(drv.max, drv.live); drv.starts++;
      try { await delay(ms.driver); await start(name, env, image); } finally { drv.live--; }
    };
    d.create = async (spec) => {
      drv.live++; drv.max = Math.max(drv.max, drv.live);
      try { await delay(ms.driver); await create(spec); } finally { drv.live--; }
    };
  };
  return { keys, drv, fetch, slowDriver };
}

const ENV = { MODEL_PROXY_URL: "http://litellm.internal:4000", HERMES_MODEL_PROXY_URL: "https://models.test", LITELLM_MASTER_KEY: "sk-master-test" };

async function asleepUsers(t: TestApp, n: number) {
  const users = await Promise.all(Array.from({ length: n }, () => signup(t)));
  await t.ctx.orchestrator.idle();
  const ids = users.map((u) => u.auth.user.id);
  await Promise.all(ids.map((id) => t.ctx.orchestrator.sleep(id, { force: true, wait: true })));
  // A fresh LiteLLM key per wake: env() then makes the key call, which used to run under the lock.
  await t.ctx.db.delete(vaultItems).where(and(inArray(vaultItems.userId, ids), eq(vaultItems.service, "litellm")));
  return ids;
}
const rowOf = async (t: TestApp, uid: string) => (await t.ctx.db.select().from(instances).where(eq(instances.userId, uid)))[0]!;
const svcOf = (t: TestApp, uid: string) => [...t.driver.services.values()].find((x) => x.spec.userId === uid)!;

describe("R4: wakes start concurrently (capLock = admission + mark waking)", () => {
  it("10 wakes at once: the LiteLLM key calls and driver calls overlap; every instance starts once with its stored token", async () => {
    const w = slowWorld({ key: 400, driver: 400 });
    const t = await makeApp({ env: { ...ENV, MAX_AWAKE_INSTANCES: "1000" }, fetch: w.fetch });
    try {
      const ids = await asleepUsers(t, 10);
      w.slowDriver(t);
      const t0 = Date.now();
      const states = await Promise.all(ids.map((id) => t.ctx.orchestrator.wake(id)));
      const wall = Date.now() - t0;
      expect(states.every((s) => s.status === "waking")).toBe(true);
      expect(w.drv.starts).toBe(10);
      // Before: one wake at a time under the lock, 10 x (400 + 400) ms = 8 s, never 2 key calls or driver calls at once.
      // Now only admission + marking (DB reads, ~10-60 ms each) is in line.
      expect(w.keys.max).toBeGreaterThanOrEqual(4);
      expect(w.drv.max).toBeGreaterThanOrEqual(4);
      expect(wall).toBeLessThan(4000);
      for (const id of ids) {
        const row = await rowOf(t, id);
        expect(row.status).toBe("waking");
        expect(row.tokenHash).toBe(sha(svcOf(t, id).env.HERMES_INSTANCE_TOKEN!));
        expect(svcOf(t, id).replicas).toBe(1);
      }
      const timing = t.logs.filter((l) => l.includes("instance.wake.timing")).map((l) => JSON.parse(l));
      expect(timing.length).toBeGreaterThanOrEqual(10);
      expect(timing.at(-1)).toMatchObject({ envMs: expect.any(Number), driverMs: expect.any(Number), lockMs: expect.any(Number), admitMs: expect.any(Number) });
    } finally { await t.close(); }
  });

  it("no over-admission: room for 3, 10 wakes at once with slow starts: exactly 3 start, 7 wait in line", async () => {
    const w = slowWorld({ key: 100, driver: 200 });
    const t = await makeApp({ env: { ...ENV, MAX_AWAKE_INSTANCES: "1000" }, fetch: w.fetch });
    try {
      const ids = await asleepUsers(t, 10);
      w.slowDriver(t);
      // 16 GB - 2 GB headroom = 14 GB; 11 GB held and a stale listing (no holders): 3 more 1 GB instances fit.
      t.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 11 * GB, holders: [] };
      const out = await Promise.allSettled(ids.map((id) => t.ctx.orchestrator.wake(id)));
      const ok = out.filter((o) => o.status === "fulfilled");
      expect(ok.length).toBe(3);
      expect(out.filter((o) => o.status === "rejected").every((o) => isCapacity((o as PromiseRejectedResult).reason))).toBe(true);
      expect(w.drv.starts).toBe(3);
      const rows = await Promise.all(ids.map((id) => rowOf(t, id)));
      expect(rows.filter((r) => r.status === "waking").length).toBe(3);
      expect(rows.filter((r) => r.queuedAt).length).toBe(7);
    } finally { await t.close(); }
  });

  it("one instance woken 8 times at once starts once, with the token that is stored", async () => {
    const w = slowWorld({ key: 100, driver: 150 });
    const t = await makeApp({ env: ENV, fetch: w.fetch });
    try {
      const [id] = await asleepUsers(t, 1);
      w.slowDriver(t);
      const states = await Promise.all(Array.from({ length: 8 }, () => t.ctx.orchestrator.wake(id!)));
      expect(states.every((s) => s.status === "waking")).toBe(true);
      expect(w.drv.starts).toBe(1);
      expect(w.keys.n).toBe(1);
      expect((await rowOf(t, id!)).tokenHash).toBe(sha(svcOf(t, id!).env.HERMES_INSTANCE_TOKEN!));
    } finally { await t.close(); }
  });

  it("a sleep issued while a wake's key call or driver call is in flight wins: never a running container nobody can reach", async () => {
    const w = slowWorld({ key: 120, driver: 120 });
    const t = await makeApp({ env: ENV, fetch: w.fetch });
    try {
      const ids = await asleepUsers(t, 3);
      w.slowDriver(t);
      for (const [i, id] of ids.entries()) {
        const woke = t.ctx.orchestrator.wake(id);
        // Marked under the lock almost at once; the start (key 120 ms, then driver 120 ms) is still going.
        for (let k = 0; k < 200 && (await rowOf(t, id)).status !== "waking"; k++) await delay(2);
        await delay([0, 60, 180][i]!); // during the key call, between, during the driver call
        await t.ctx.orchestrator.sleep(id, { force: true, wait: true });
        await woke;
        const row = await rowOf(t, id);
        expect(row.status).toBe("asleep");
        expect(row.tokenHash).toBeNull();
        expect(svcOf(t, id).replicas).toBe(0);
      }
    } finally { await t.close(); }
  });

  it("a start lost to a control restart (row `waking`, service at 0) is started again: by the next wake, or by the scheduler", async () => {
    const t = await makeApp({ env: ENV, fetch: slowWorld({ key: 0, driver: 0 }).fetch });
    try {
      const [a, b, c] = await asleepUsers(t, 3);
      const lose = (id: string, agoMs: number, wokeBy = "system:scheduler") => t.ctx.db.update(instances)
        .set({ status: "waking", tokenHash: sha("lost"), wokeBy, statusChangedAt: new Date(t.clock.now() - agoMs) }).where(eq(instances.userId, id));
      // The next wake (an edge request, a foreground app) finds it and starts it again.
      await lose(a!, LOST_WAKE_AFTER_MS + 1000);
      expect((await t.ctx.orchestrator.wake(a!)).status).toBe("waking");
      expect(svcOf(t, a!).replicas).toBe(1);
      expect((await rowOf(t, a!)).tokenHash).toBe(sha(svcOf(t, a!).env.HERMES_INSTANCE_TOKEN!));
      expect(t.logs.some((l) => l.includes("lost wake"))).toBe(true);
      // Nobody asks again (a timed wake_me at night): the scheduler tick restarts it with its own actor.
      await lose(b!, LOST_WAKE_AFTER_MS + 1000);
      await scheduleOnce(t.ctx);
      expect(svcOf(t, b!).replicas).toBe(1);
      expect(await rowOf(t, b!)).toMatchObject({ status: "waking", wokeBy: "system:scheduler", tokenHash: sha(svcOf(t, b!).env.HERMES_INSTANCE_TOKEN!) });
      // A fresh mark (a start that may still be in flight in another control process) is left alone.
      await lose(c!, 10_000);
      await t.ctx.orchestrator.wake(c!);
      await scheduleOnce(t.ctx);
      expect(svcOf(t, c!).replicas).toBe(0);
      expect((await rowOf(t, c!)).tokenHash).toBe(sha("lost"));
    } finally { await t.close(); }
  });
});

describe("R4: the line lets several people in without serializing their starts", () => {
  let t: TestApp;
  const w = slowWorld({ key: 0, driver: 200 });
  beforeAll(async () => { t = await makeApp({ env: { ...ENV, MAX_AWAKE_INSTANCES: "1000", MAX_CONCURRENT_WAKING: "3" }, fetch: w.fetch }); });
  afterAll(async () => { await t?.close(); });

  it("admitQueued: the stagger still caps starting instances at MAX_CONCURRENT_WAKING, and their starts overlap", async () => {
    const ids = await asleepUsers(t, 5);
    w.slowDriver(t);
    const now = new Date(t.clock.now());
    await t.ctx.db.update(instances).set({ queuedAt: now, queueSeenAt: now }).where(inArray(instances.userId, ids));
    // (A drain's own admitQueued pass may take some of them first: the same rule, the same counts.)
    await t.ctx.orchestrator.admitQueued();
    await t.ctx.orchestrator.idle();
    expect(w.drv.starts).toBe(3);
    expect(w.drv.max).toBeGreaterThanOrEqual(2); // before: one start at a time, inside the lock
    const rows = await Promise.all(ids.map((id) => rowOf(t, id)));
    expect(rows.filter((r) => r.status === "waking").length).toBe(3);
    expect(rows.filter((r) => r.queuedAt).length).toBe(2);
  });
});

// agents.test.ts "a teammate's first task at capacity": the first start of a never-created instance (no row yet: ensure
// -> provisionNow, the path every new teammate's first task takes) is admitted under the same capLock as a wake.
describe("first starts at capacity: exactly the room is admitted, the rest wait asleep in line", () => {
  /** Accounts with no instance row at all (like a teammate before its first task). */
  async function noInstance(t: TestApp, n: number) {
    const users = await Promise.all(Array.from({ length: n }, () => signup(t)));
    await t.ctx.orchestrator.idle();
    const ids = users.map((u) => u.auth.user.id);
    const svc = (await t.ctx.db.select({ s: instances.serviceName }).from(instances).where(inArray(instances.userId, ids))).map((r) => r.s);
    for (const s of svc) await t.driver.destroy(s);
    await t.ctx.db.delete(instances).where(inArray(instances.userId, ids));
    t.driver.calls.length = 0;
    return ids;
  }

  it("room for 4, 12 first starts at once (slow creates): exactly 4 are provisioned, 8 are asleep + deferred: capacity, in line", async () => {
    const w = slowWorld({ key: 50, driver: 200 });
    const t = await makeApp({ env: { ...ENV, MAX_AWAKE_INSTANCES: "1000" }, fetch: w.fetch });
    try {
      const ids = await noInstance(t, 12);
      w.slowDriver(t);
      // 16 GB - 2 GB headroom = 14 GB; 10 GB held, no holders listed: 4 more 1 GB instances fit (unplaced ones count).
      t.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 10 * GB, holders: [] };
      const out = await Promise.allSettled(ids.map((id) => t.ctx.orchestrator.wake(id, "system:agent-task")));
      await t.ctx.orchestrator.idle();
      expect(out.filter((o) => o.status === "fulfilled").length).toBe(4);
      expect(out.filter((o) => o.status === "rejected").every((o) => isCapacity((o as PromiseRejectedResult).reason))).toBe(true);
      expect(t.driver.calls.filter((c) => c.op === "create").length).toBe(4);
      const rows = await Promise.all(ids.map((id) => rowOf(t, id)));
      const admitted = rows.filter((r) => r.status === "provisioning");
      expect(admitted.length).toBe(4);
      expect(admitted.every((r) => r.tokenHash && !r.queuedAt && r.error === null)).toBe(true);
      const waiting = rows.filter((r) => r.status === "asleep");
      expect(waiting.length).toBe(8);
      expect(waiting.every((r) => r.error === "deferred: capacity" && r.queuedAt && !r.tokenHash)).toBe(true);
    } finally { await t.close(); }
  });

  it("a full worker: 8 first starts of one teammate at once never provision it (asleep + deferred, no create)", async () => {
    const t = await makeApp({ env: { ...ENV, MAX_AWAKE_INSTANCES: "1000" }, fetch: slowWorld({ key: 0, driver: 100 }).fetch });
    try {
      const [id] = await noInstance(t, 1);
      t.driver.fakeCapacity = { totalBytes: 2 ** 30, reservedBytes: 2 ** 30, holders: [] };
      const out = await Promise.allSettled(Array.from({ length: 8 }, () => t.ctx.orchestrator.wake(id!, "system:agent-task")));
      await t.ctx.orchestrator.idle();
      expect(out.every((o) => o.status === "rejected" && isCapacity(o.reason))).toBe(true);
      expect(t.driver.calls.filter((c) => c.op === "create").length).toBe(0);
      expect(await rowOf(t, id!)).toMatchObject({ status: "asleep", error: "deferred: capacity", tokenHash: null, wokeAt: null });
      expect((await rowOf(t, id!)).queuedAt).not.toBeNull();
    } finally { await t.close(); }
  });
});
