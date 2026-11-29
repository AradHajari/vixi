// Orchestrator + HIBERNATE_* flags (docs/runbooks/hibernate.md): which sleeps ask the driver to hibernate, restart drops
// the snapshot, a restored wake that never reconnects is booted cold after HIBERNATE_RESTORE_DEADLINE_MS, and a stop lost
// at the drain deadline is asked again. FakeDriver is wrapped (spies on the instance), never edited.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { instances } from "../src/db/schema";
import type { InstanceDriver, StartOptions } from "../src/drivers/types";
import * as orch from "../src/services/orchestrator";
import { HIBERNATE_REASONS, Orchestrator, readyLatency, RESTORE_WATCH_MARGIN_MS } from "../src/services/orchestrator";
import { sha256 } from "../src/lib/crypto";
import { CHANNEL_PREFIX } from "../src/lib/events";
import { edgeHeaders, instanceToken, makeApp, signup, type TestApp } from "./helpers";

/** Every sleep reason control uses (routes, reaper, make-room, restart, kill switch, runner claim, disk guard, agents) and none. */
const GB = 1024 ** 3;
const REASONS = ["stale", "make_room", "user", "admin", "restart", "org kill switch", "runner_device", "disk_quota", "stale-image", undefined] as const;
const MAY_HIBERNATE = ["stale", "make_room", "user", "admin"];

interface Spy {
  log: string[];
  stops: Array<{ service: string; opts: { hibernate?: boolean } | undefined }>;
  starts: Array<{ service: string; env: Record<string, string>; opts: StartOptions | undefined }>;
  discards: string[];
  /** The next non-cold start reports a restore (a snapshot was used). */
  restoreNext: number;
  /** The next stop is accepted but lost (the container keeps running: a control restart mid-drain). */
  loseNextStop: number;
}
function spyOn(t: TestApp): Spy {
  const fake = t.driver;
  const d = fake as InstanceDriver;
  const s: Spy = { log: [], stops: [], starts: [], discards: [], restoreNext: 0, loseNextStop: 0 };
  const stop = fake.stop.bind(fake), start = fake.start.bind(fake);
  d.stop = async (service, opts) => {
    s.stops.push({ service, opts });
    s.log.push(`stop:${service}:${opts?.hibernate ?? "-"}`);
    if (s.loseNextStop > 0) { s.loseNextStop--; return; }
    return stop(service);
  };
  d.start = async (service, env, image, opts) => {
    s.starts.push({ service, env, opts });
    s.log.push(`start:${service}:${opts?.cold ? "cold" : "-"}`);
    await start(service, env, image);
    if (!opts?.cold && s.restoreNext > 0) { s.restoreNext--; return { mode: "restore", restoreMs: 5 }; }
    return { mode: "cold", ...(opts?.cold ? { fallback: "asked_cold" } : {}) };
  };
  d.discardSnapshot = async (service) => { s.discards.push(service); s.log.push(`discard:${service}`); };
  return s;
}

const tunnelAuth = (t: TestApp, token: string) => t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token } });
const row = async (t: TestApp, userId: string) => (await t.ctx.db.select().from(instances).where(eq(instances.userId, userId)))[0]!;
/** Wakes the instance if needed and connects its tunnel: `running`. */
async function up(t: TestApp, userId: string) {
  if ((await row(t, userId)).status === "asleep") await t.ctx.orchestrator.wake(userId, "system:test"); // a person's wake within the claim hold waits for the fallback
  expect((await tunnelAuth(t, instanceToken(t, userId))).statusCode).toBe(200);
  expect((await row(t, userId)).status).toBe("running");
}
async function sleepFor(t: TestApp, userId: string, reason: string | undefined) {
  await t.ctx.orchestrator.sleep(userId, { force: true, actor: "test", reason, wait: true });
  expect((await row(t, userId)).status).toBe("asleep");
}
/** Reports a swarm whose helpers are all blocked in waits (wait_for_message, ask_user, their own helpers), or `live` ones. */
async function swarmSnapshot(t: TestApp, userId: string, helpers: { live: number; parked: number }) {
  const snap = { instanceId: (await row(t, userId)).id, at: new Date(t.clock.now()).toISOString(), lastUserActivityAt: null, activeRuns: 0,
    activeSubagents: helpers.live + helpers.parked, backgroundProcesses: 0, kanbanRunning: 0, browserBusy: false, voiceOpen: false,
    nextCronFireAt: null, pinnedAwakeUntil: null, helpers };
  const r = await t.app.inject({ method: "POST", url: "/internal/instance/activity", headers: { authorization: `Instance ${instanceToken(t, userId)}` }, payload: snap });
  expect(r.statusCode).toBe(204);
}
/** A person's plain (non-forced) sleep from the app. */
const userSleep = (t: TestApp, headers: Record<string, string>) => t.app.inject({ method: "POST", url: "/v1/instance/sleep", headers, payload: {} });

describe("HIBERNATE_ENABLED off (the default)", () => {
  let t: TestApp, spy: Spy;
  beforeAll(async () => { t = await makeApp(); spy = spyOn(t); });
  afterAll(async () => { await t?.close(); });

  it("every sleep is a normal stop, whatever the reason", async () => {
    expect(t.env.HIBERNATE_ENABLED).toBe(false);
    const s = await signup(t);
    const uid = s.auth.user.id;
    const svc = (await row(t, uid)).serviceName;
    for (const reason of REASONS) {
      await up(t, uid);
      await sleepFor(t, uid, reason);
    }
    const mine = spy.stops.filter((x) => x.service === svc);
    expect(mine).toHaveLength(REASONS.length);
    expect(mine.map((x) => x.opts?.hibernate)).toEqual(REASONS.map(() => false));
  });

  it("a person's sleep from the app (POST /v1/instance/sleep) does not hibernate either", async () => {
    const s = await signup(t);
    await up(t, s.auth.user.id);
    const svc = (await row(t, s.auth.user.id)).serviceName;
    expect((await t.app.inject({ method: "POST", url: "/v1/instance/sleep", headers: s.headers, payload: { force: true } })).statusCode).toBe(200);
    await vi.waitFor(() => expect(spy.stops.filter((x) => x.service === svc)).toHaveLength(1));
    expect(spy.stops.find((x) => x.service === svc)!.opts).toEqual({ hibernate: false });
  });

  it("a person's sleep of a fully parked swarm is refused (409 active_subagents): a plain stop would end the parked helpers", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    await up(t, uid);
    await swarmSnapshot(t, uid, { live: 0, parked: 2 });
    const r = await userSleep(t, s.headers);
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("active_subagents");
    expect((await row(t, uid)).status).toBe("running");
  });
});

describe("HIBERNATE_ENABLED on with the docker driver (it cannot checkpoint)", () => {
  let t: TestApp, spy: Spy;
  beforeAll(async () => { t = await makeApp({ env: { HIBERNATE_ENABLED: "true", INSTANCE_DRIVER: "docker" } }); spy = spyOn(t); });
  afterAll(async () => { await t?.close(); });

  it("no sleep asks to hibernate, and a fully parked swarm still blocks a person's sleep", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const svc = (await row(t, uid)).serviceName;
    for (const reason of REASONS) {
      await up(t, uid);
      await sleepFor(t, uid, reason);
    }
    expect(spy.stops.filter((x) => x.service === svc).map((x) => x.opts?.hibernate)).toEqual(REASONS.map(() => false));
    await up(t, uid);
    await swarmSnapshot(t, uid, { live: 0, parked: 2 });
    const r = await userSleep(t, s.headers);
    expect(r.statusCode).toBe(409);
    expect(r.body).toContain("active_subagents");
  });
});

describe("HIBERNATE_ENABLED on with the container driver", () => {
  const DEADLINE = 150;
  let t: TestApp, spy: Spy;
  beforeAll(async () => {
    t = await makeApp({ env: { HIBERNATE_ENABLED: "true", INSTANCE_DRIVER: "container", HIBERNATE_RESTORE_DEADLINE_MS: String(DEADLINE), DRAIN_TIMEOUT_MS: "400", DRAIN_POLL_MS: "20" } });
    spy = spyOn(t);
  });
  afterAll(async () => { await t?.close(); });

  it("only idle (stale), make-room, a person's and an operator's sleeps hibernate", async () => {
    expect([...HIBERNATE_REASONS].sort()).toEqual([...MAY_HIBERNATE].sort());
    const s = await signup(t);
    const uid = s.auth.user.id;
    const svc = (await row(t, uid)).serviceName;
    for (const reason of REASONS) {
      await up(t, uid);
      await sleepFor(t, uid, reason);
    }
    const mine = spy.stops.filter((x) => x.service === svc);
    expect(mine.map((x) => x.opts?.hibernate)).toEqual(REASONS.map((r) => MAY_HIBERNATE.includes(r ?? "")));
    // Through the app's own route (reason "user") too.
    await up(t, uid);
    expect((await t.app.inject({ method: "POST", url: "/v1/instance/sleep", headers: s.headers, payload: { force: true } })).statusCode).toBe(200);
    await vi.waitFor(() => expect(spy.stops.filter((x) => x.service === svc)).toHaveLength(REASONS.length + 1));
    expect(spy.stops.filter((x) => x.service === svc).at(-1)!.opts).toEqual({ hibernate: true });
  });

  it("a person's sleep of a fully parked swarm hibernates (the parked helpers live on in the checkpoint); a live helper still blocks it", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const svc = (await row(t, uid)).serviceName;
    await up(t, uid);
    await swarmSnapshot(t, uid, { live: 1, parked: 1 });
    expect((await userSleep(t, s.headers)).statusCode).toBe(409);
    await swarmSnapshot(t, uid, { live: 0, parked: 2 });
    expect((await userSleep(t, s.headers)).statusCode).toBe(200);
    await vi.waitFor(() => expect(spy.stops.filter((x) => x.service === svc)).toHaveLength(1));
    expect(spy.stops.filter((x) => x.service === svc)[0]!.opts).toEqual({ hibernate: true });
  });

  it("restart stops without hibernating, drops the snapshot, then boots (also when the instance was already asleep)", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const svc = (await row(t, uid)).serviceName;
    await up(t, uid);
    const from = spy.log.length;
    await t.ctx.orchestrator.restart(uid, "test");
    expect(spy.log.slice(from).filter((l) => l.includes(svc))).toEqual([`stop:${svc}:false`, `discard:${svc}`, `start:${svc}:-`]);

    // Hibernated (asleep with a snapshot): sleep() has nothing to stop, but the snapshot must still go before the boot.
    await up(t, uid);
    await sleepFor(t, uid, "stale");
    const from2 = spy.log.length;
    await t.ctx.orchestrator.restart(uid, "test");
    expect(spy.log.slice(from2).filter((l) => l.includes(svc))).toEqual([`discard:${svc}`, `start:${svc}:-`]);
    expect(spy.discards.filter((x) => x === svc)).toHaveLength(2);
  });

  it("a restored wake that never reconnects is booted cold with the same env and token after HIBERNATE_RESTORE_DEADLINE_MS", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const svc = (await row(t, uid)).serviceName;
    await up(t, uid);
    await sleepFor(t, uid, "stale");
    spy.restoreNext = 1;
    const mark = t.logs.length;
    await t.ctx.orchestrator.wake(uid, "user");
    const mine = () => spy.starts.filter((x) => x.service === svc);
    const restored = mine().at(-1)!;
    expect(restored.opts?.cold).toBeFalsy();
    await vi.waitFor(() => expect(mine().at(-1)!.opts).toEqual({ cold: true }), { timeout: 10_000, interval: 20 });
    const cold = mine().at(-1)!;
    expect(cold.env).toEqual(restored.env); // this wake's env: its token is the one whose hash the row holds
    const r = await row(t, uid);
    expect(r.status).toBe("waking");
    expect((await tunnelAuth(t, cold.env.HERMES_INSTANCE_TOKEN!)).statusCode).toBe(200);
    expect((await row(t, uid)).status).toBe("running");
    const lines = t.logs.slice(mark).join("\n");
    expect(lines).toContain("hibernate: restored instance did not reconnect, booting it cold");
    expect(lines).toMatch(/"mode":"restore"[^\n]*"msg":"instance\.wake\.timing"|"msg":"instance\.wake\.timing"[^\n]*"mode":"restore"/);
    expect(lines).toMatch(/"mode":"cold"[^\n]*"msg":"instance\.ready\.timing"|"msg":"instance\.ready\.timing"[^\n]*"mode":"cold"/); // it came up from the cold boot
  });

  it("a restored wake that reconnects in time is left alone, and its ready time is sampled as a restore", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const svc = (await row(t, uid)).serviceName;
    await up(t, uid);
    await sleepFor(t, uid, "stale");
    spy.restoreNext = 1;
    const before = readyLatency().restore?.n ?? 0;
    await t.ctx.orchestrator.wake(uid, "user");
    const n = spy.starts.filter((x) => x.service === svc).length;
    expect((await tunnelAuth(t, instanceToken(t, uid))).statusCode).toBe(200);
    expect(readyLatency().restore?.n).toBe(before + 1);
    await new Promise((r) => setTimeout(r, DEADLINE * 3));
    expect(spy.starts.filter((x) => x.service === svc)).toHaveLength(n); // no cold boot
    expect((await row(t, uid)).status).toBe("running");
  });

  it("a restored wake the person put back to sleep before the deadline is not booted", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const svc = (await row(t, uid)).serviceName;
    await up(t, uid);
    await sleepFor(t, uid, "stale");
    spy.restoreNext = 1;
    await t.ctx.orchestrator.wake(uid, "user");
    const n = spy.starts.filter((x) => x.service === svc).length;
    await sleepFor(t, uid, "user");
    await new Promise((r) => setTimeout(r, DEADLINE * 3));
    expect(spy.starts.filter((x) => x.service === svc)).toHaveLength(n);
    expect((await row(t, uid)).status).toBe("asleep");
  });

  it("a stop lost before the drain deadline (the container still runs) is asked again, the normal way", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const svc = (await row(t, uid)).serviceName;
    await up(t, uid);
    spy.loseNextStop = 1;
    await sleepFor(t, uid, "stale"); // asleep once DRAIN_TIMEOUT_MS (400 ms) passed with the instance still running
    await vi.waitFor(() => expect(spy.stops.filter((x) => x.service === svc)).toHaveLength(2));
    expect(spy.stops.filter((x) => x.service === svc).map((x) => x.opts)).toEqual([{ hibernate: true }, undefined]);
    await vi.waitFor(async () => expect((await t.driver.status(svc)).state).toBe("stopped"));
  });

  it("the watchdog's cold boot retries a transient driver error, and one that keeps failing leaves a retryable error", async () => {
    const saved = [...orch.TRANSIENT_RETRY_MS];
    orch.TRANSIENT_RETRY_MS.splice(0, saved.length, 0, 0);
    try {
      for (const [down, ok] of [[1, true], [3, false]] as const) {
        const s = await signup(t);
        const uid = s.auth.user.id;
        const svc = (await row(t, uid)).serviceName;
        await up(t, uid);
        await sleepFor(t, uid, "stale");
        spy.restoreNext = 1;
        await t.ctx.orchestrator.wake(uid, "user");
        const token = instanceToken(t, uid);
        t.driver.proxyDownCalls = down; // the docker proxy restarting just as the deadline passes
        const cold = () => spy.starts.filter((x) => x.service === svc && x.opts?.cold);
        await vi.waitFor(() => expect(cold()).toHaveLength(ok ? 2 : 3), { timeout: 10_000, interval: 20 });
        await t.ctx.orchestrator.idle();
        if (ok) {
          expect(await row(t, uid)).toMatchObject({ status: "waking", tokenHash: sha256(token) });
          expect((await t.driver.status(svc)).state).toBe("running");
        } else {
          await vi.waitFor(async () => expect(await row(t, uid)).toMatchObject({ status: "error", error: expect.stringMatching(/^wake: fetch failed/) }));
          t.clock.advance(orch.TRANSIENT_RETRY_AFTER_MS);
          expect(t.ctx.orchestrator.retryDue(await row(t, uid))).toBe(true); // the reaper / the person's next GET boots it
        }
      }
    } finally { orch.TRANSIENT_RETRY_MS.splice(0, 2, ...saved); t.driver.proxyDownCalls = 0; }
  });

  it("a restore that connects before the driver call returns is sampled as a restore, and leaves no mode behind", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    await up(t, uid);
    await sleepFor(t, uid, "stale");
    const d = t.driver as InstanceDriver;
    const start = d.start;
    // The sidecar redials as soon as `vixi-hibernate resume` re-keys it; the exec's teardown can come after the tunnel.
    d.start = async (svc, env, image, opts) => {
      const r = await start(svc, env, image, opts);
      if (r && r.mode === "restore") expect((await tunnelAuth(t, env.HERMES_INSTANCE_TOKEN!)).statusCode).toBe(200);
      return r;
    };
    try {
      spy.restoreNext = 1;
      const before = readyLatency().restore?.n ?? 0;
      await t.ctx.orchestrator.wake(uid, "user");
      const r = await row(t, uid);
      expect(r.status).toBe("running");
      expect(readyLatency().restore?.n).toBe(before + 1);
      expect((t.ctx.orchestrator as unknown as { wakeMode: Map<string, string> }).wakeMode.has(r.id)).toBe(false);
    } finally { d.start = start; }
  });

  it("a restored container removed before the deadline (a retry after the cold boot's delete): the watchdog creates it", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const svc = (await row(t, uid)).serviceName;
    await up(t, uid);
    await sleepFor(t, uid, "stale");
    spy.restoreNext = 1;
    await t.ctx.orchestrator.wake(uid, "user");
    const token = instanceToken(t, uid);
    t.driver.services.delete(svc); // what the watchdog's start finds: no container (DriverNotFound)
    await vi.waitFor(() => expect(t.driver.services.get(svc)?.replicas).toBe(1), { timeout: 5000, interval: 20 });
    await t.ctx.orchestrator.idle();
    expect(t.driver.calls.filter((c) => c.op === "create" && c.service === svc).length).toBeGreaterThan(0);
    expect(await row(t, uid)).toMatchObject({ status: "waking", error: null, tokenHash: sha256(token) });
    expect(t.driver.services.get(svc)!.env.HERMES_INSTANCE_TOKEN).toBe(token);
  });

  it("the watchdog's cold boot counts as a start in flight: lost-wake recovery does not start a second one meanwhile", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const svc = (await row(t, uid)).serviceName;
    await up(t, uid);
    await sleepFor(t, uid, "stale");
    const d = t.driver as InstanceDriver;
    const start = d.start;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    d.start = async (name, env, image, opts) => { if (opts?.cold) await gate; return start(name, env, image, opts); };
    try {
      spy.restoreNext = 1;
      await t.ctx.orchestrator.wake(uid, "user");
      await vi.waitFor(() => expect(t.logs.some((l) => l.includes("did not reconnect, booting it cold") && l.includes(uid))).toBe(true), { timeout: 5000, interval: 20 });
      t.clock.advance(5 * 60_000); // long past LOST_WAKE_AFTER_MS and the restore stall time
      expect(await t.ctx.orchestrator.recoverLostWakes()).not.toContain(uid);
      release();
      await vi.waitFor(() => expect(spy.starts.filter((x) => x.service === svc && x.opts?.cold)).toHaveLength(1));
      await t.ctx.orchestrator.idle();
      expect(spy.starts.filter((x) => x.service === svc).map((x) => !!x.opts?.cold)).toEqual([false, true]); // the restore, one cold boot
    } finally { d.start = start; release(); }
  });

  it("a row the driver reports running again is not stopped by the reclaim of an exited instance (another control process woke it)", async () => {
    const drv = t.driver as unknown as { stopAfterExit?: boolean };
    drv.stopAfterExit = true;
    try {
      const s = await signup(t);
      const uid = s.auth.user.id;
      const r = await row(t, uid);
      await up(t, uid);
      await t.ctx.db.update(instances).set({ status: "asleep" }).where(eq(instances.id, r.id)); // what this process saw
      const n = spy.stops.filter((x) => x.service === r.serviceName).length;
      t.ctx.orchestrator.reclaimExited(uid);
      await (t.ctx.orchestrator as unknown as { perInstance: (u: string, f: () => Promise<void>) => Promise<void> }).perInstance(uid, async () => undefined);
      expect(spy.stops.filter((x) => x.service === r.serviceName)).toHaveLength(n);
      expect((await t.driver.status(r.serviceName)).state).toBe("running");
    } finally { drv.stopAfterExit = undefined; }
  });

  it("a crash whose tunnel drops just before Docker records the exit: the re-check puts the row asleep within seconds", async () => {
    const drv = t.driver as unknown as { stopAfterExit?: boolean };
    drv.stopAfterExit = true;
    const saved = [...orch.TUNNEL_DOWN_RECHECK_MS];
    orch.TUNNEL_DOWN_RECHECK_MS.splice(0, saved.length, 50, 100);
    try {
      const s = await signup(t);
      const uid = s.auth.user.id;
      const r = await row(t, uid);
      await up(t, uid);
      const n = spy.stops.filter((x) => x.service === r.serviceName).length;
      // The edge's report comes first: the driver still says running.
      expect((await t.ctx.orchestrator.tunnelChanged(uid, r.id, false)).status).toBe("waking");
      expect((await row(t, uid)).status).toBe("running");
      t.driver.services.get(r.serviceName)!.replicas = 0; // then the exit lands (no Docker restart policy)
      await vi.waitFor(async () => expect((await row(t, uid)).status).toBe("asleep"), { timeout: 3000, interval: 20 });
      await vi.waitFor(() => expect(spy.stops.filter((x) => x.service === r.serviceName)).toHaveLength(n + 1)); // the holder
      expect(t.logs.some((l) => l.includes("instance exited after its tunnel dropped"))).toBe(true);
      // The person's next wake boots it.
      await t.ctx.orchestrator.wake(uid, "user");
      await t.ctx.orchestrator.idle();
      expect((await t.driver.status(r.serviceName)).state).toBe("running");
      expect((await row(t, uid)).status).toBe("waking");
    } finally { drv.stopAfterExit = undefined; orch.TUNNEL_DOWN_RECHECK_MS.splice(0, 2, ...saved); }
  });

  it("a tunnel that drops while the container keeps running (an edge redeploy) is left running after the re-checks", async () => {
    const drv = t.driver as unknown as { stopAfterExit?: boolean };
    drv.stopAfterExit = true;
    const saved = [...orch.TUNNEL_DOWN_RECHECK_MS];
    orch.TUNNEL_DOWN_RECHECK_MS.splice(0, saved.length, 20, 40);
    try {
      const s = await signup(t);
      const uid = s.auth.user.id;
      const r = await row(t, uid);
      await up(t, uid);
      const n = spy.stops.filter((x) => x.service === r.serviceName).length;
      await t.ctx.orchestrator.tunnelChanged(uid, r.id, false);
      await new Promise((res) => setTimeout(res, 200));
      expect((await row(t, uid)).status).toBe("running");
      expect(spy.stops.filter((x) => x.service === r.serviceName)).toHaveLength(n);
    } finally { drv.stopAfterExit = undefined; orch.TUNNEL_DOWN_RECHECK_MS.splice(0, 2, ...saved); }
  });

  it("an instance that exited on its own is stopped once its row is asleep (the container driver's holder), never a woken one", async () => {
    const drv = t.driver as unknown as { stopAfterExit?: boolean };
    drv.stopAfterExit = true;
    try {
      const s = await signup(t);
      const uid = s.auth.user.id;
      const r = await row(t, uid);
      await up(t, uid);
      t.driver.services.get(r.serviceName)!.replicas = 0; // the sandbox crashed (no Docker restart policy)
      const n = spy.stops.filter((x) => x.service === r.serviceName).length;
      expect((await t.ctx.orchestrator.tunnelChanged(uid, r.id, false)).status).toBe("asleep");
      await vi.waitFor(() => expect(spy.stops.filter((x) => x.service === r.serviceName)).toHaveLength(n + 1));
      expect(spy.stops.at(-1)!.opts).toBeUndefined(); // a plain stop: the holder, a leftover snapshot
      // The next wake boots it; the stop was ordered before that start.
      await t.ctx.orchestrator.wake(uid, "user");
      await t.ctx.orchestrator.idle();
      expect((await t.driver.status(r.serviceName)).state).toBe("running");
    } finally { drv.stopAfterExit = undefined; }
  });
});

describe("HIBERNATE_ENABLED on: a restore whose watchdog was lost (control restarted within the deadline)", () => {
  const DEADLINE = 120_000; // the first process's timer never fires during the test
  let t: TestApp, spy: Spy;
  beforeAll(async () => {
    t = await makeApp({ env: { HIBERNATE_ENABLED: "true", HIBERNATE_RESTORE_DEADLINE_MS: String(DEADLINE), DRAIN_TIMEOUT_MS: "400", DRAIN_POLL_MS: "20" } });
    spy = spyOn(t);
  });
  afterAll(async () => { await t?.close(); });

  it("refused for memory on its restart, the stalled container is removed (no container running behind an asleep row)", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const svc = (await row(t, uid)).serviceName;
    await up(t, uid);
    await sleepFor(t, uid, "stale");
    spy.restoreNext = 1;
    await t.ctx.orchestrator.wake(uid, "system:scheduler");
    expect((await row(t, uid)).status).toBe("waking");
    const next = new Orchestrator(t.ctx as never);
    t.clock.advance(DEADLINE + RESTORE_WATCH_MARGIN_MS + 1000);
    t.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 15.9 * GB, holders: [] };
    try {
      await next.recoverLostWakes();
      await next.idle();
      await vi.waitFor(() => expect(t.driver.services.has(svc)).toBe(false));
      expect(t.driver.calls.filter((c) => c.service === svc).at(-1)!.op).toBe("destroy");
      expect(await row(t, uid)).toMatchObject({ status: "asleep", tokenHash: null });
      expect((await row(t, uid)).queuedAt).not.toBeNull(); // in line; its next admitted wake creates it cold
    } finally { t.driver.fakeCapacity = null; }
    await t.ctx.orchestrator.wake(uid, "user");
    await t.ctx.orchestrator.idle();
    expect(t.driver.services.get(svc)?.replicas).toBe(1);
  });

  it("is booted again by the next control process's lost-wake recovery, with a new token", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const svc = (await row(t, uid)).serviceName;
    await up(t, uid);
    await sleepFor(t, uid, "stale");
    spy.restoreNext = 1;
    await t.ctx.orchestrator.wake(uid, "system:scheduler");
    const restored = spy.starts.at(-1)!;
    expect(restored.opts?.cold).toBeFalsy();
    expect((await row(t, uid)).status).toBe("waking"); // came up from the snapshot, never connected
    await vi.waitFor(async () => expect(await t.ctx.redis.exists(`${CHANNEL_PREFIX}:restore-watch:${(await row(t, uid)).id}`)).toBe(1));
    // The control process that held the watchdog timer is gone; a new one runs the scheduler tick.
    const next = new Orchestrator(t.ctx as never);
    expect(await next.recoverLostWakes()).toEqual([]); // still inside the deadline: not touched
    t.clock.advance(DEADLINE + RESTORE_WATCH_MARGIN_MS + 1000);
    expect(await next.recoverLostWakes()).toEqual([uid]);
    await next.idle();
    const again = spy.starts.filter((x) => x.service === svc).at(-1)!;
    expect(again).not.toBe(restored);
    const token = again.env.HERMES_INSTANCE_TOKEN!;
    expect(token).not.toBe(restored.env.HERMES_INSTANCE_TOKEN);
    expect(await row(t, uid)).toMatchObject({ status: "waking", wokeBy: "system:scheduler", tokenHash: sha256(token) });
    expect(t.logs.some((l) => l.includes("lost wake: starting it again") && l.includes("restore_stalled"))).toBe(true);
    expect((await tunnelAuth(t, token)).statusCode).toBe(200);
  });
});
