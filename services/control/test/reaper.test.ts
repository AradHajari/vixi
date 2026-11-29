// W3.4 reaper + scheduler: every B4 rule with a fake clock.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { alerts, instances, magicCodes } from "../src/db/schema";
import { purgeExpiredRows } from "../src/services/retention";
import { cronWakeLeadMs, every, idleKnobs, reapOnce, runIfDue, scheduleOnce, sleepDecision, sleepStopped, wakeLeadMs } from "../src/services/reaper";
import { randomBytes } from "node:crypto";
import { isTestAccount } from "../src/services/capacity";
import { CHANNEL_PREFIX } from "../src/lib/events";
import { edgeHeaders, grantPlan, instanceToken, makeApp, signup, type TestApp } from "./helpers";

const H = 3600_000;
const NOW = Date.parse("2026-10-15T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const base = (over: Record<string, unknown> = {}) => ({
  instanceId: "i", at: iso(NOW), lastUserActivityAt: iso(NOW - 6 * H), activeRuns: 0, activeSubagents: 0, backgroundProcesses: 0, kanbanRunning: 0,
  browserBusy: false, voiceOpen: false, nextCronFireAt: null, pinnedAwakeUntil: null, ...over,
});
const row = (snap: object | null, extra: Record<string, unknown> = {}) => ({ id: "i", lastSnapshot: snap, lastForegroundAt: null, wokeAt: new Date(NOW - 10 * H), ...extra }) as never;

describe("durable long-interval jobs (item 89)", () => {
  it("a daily job runs at the first check after a restart when its last run is older than a day, else waits", async () => {
    const t = await makeApp();
    try {
      const name = `test-daily-${Math.random().toString(36).slice(2)}`;
      let runs = 0;
      const job = async () => { runs++; };
      expect(await runIfDue(t.ctx, name, 24 * H, job)).toBe(true);     // never ran: runs at once (startup check)
      t.clock.advance(6 * H);                                          // a redeploy 6 h later: not due
      await t.ctx.redis.del(`${CHANNEL_PREFIX}:control:lock:${name}`);
      expect(await runIfDue(t.ctx, name, 24 * H, job)).toBe(false);
      t.clock.advance(18 * H + 1);                                     // a day after the last run, whatever restarted meanwhile
      await t.ctx.redis.del(`${CHANNEL_PREFIX}:control:lock:${name}`);
      expect(await runIfDue(t.ctx, name, 24 * H, job)).toBe(true);
      expect(runs).toBe(2);
    } finally { await t.close(); }
  });
});

describe("retention purge (item 96)", () => {
  it("deletes magic codes expired over 7 days ago and keeps recent ones", async () => {
    const t = await makeApp();
    try {
      const email = `ret-${Math.random().toString(36).slice(2)}@example.com`;
      await t.app.inject({ method: "POST", url: "/v1/auth/magic/start", payload: { email } });
      const mine = () => t.ctx.db.select().from(magicCodes).where(eq(magicCodes.email, email));
      expect((await mine()).length).toBe(1);
      t.clock.advance(3 * 86_400_000);
      expect((await purgeExpiredRows(t.ctx)).magicCodes).toBe(0);
      t.clock.advance(5 * 86_400_000);
      expect((await purgeExpiredRows(t.ctx)).magicCodes).toBeGreaterThanOrEqual(1);
      expect(await mine()).toEqual([]);
    } finally { await t.close(); }
  });
});

describe("sleepDecision (pure, B4)", () => {
  it("sleeps when every condition holds", () => expect(sleepDecision(row(base()), null, NOW)).toEqual({ sleep: true, reasons: [] }));
  it("5 h boundary: 4h59m keeps, exactly 5h sleeps", () => {
    expect(sleepDecision(row(base({ lastUserActivityAt: iso(NOW - 5 * H + 60_000) })), null, NOW).reasons).toEqual(["recent_user_activity"]);
    expect(sleepDecision(row(base({ lastUserActivityAt: iso(NOW - 5 * H) })), null, NOW).sleep).toBe(true);
  });
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["active runs", { activeRuns: 1 }, "active_runs"],
    ["subagents", { activeSubagents: 2 }, "active_subagents"],
    ["background processes", { backgroundProcesses: 1 }, "background_processes"],
    ["kanban", { kanbanRunning: 1 }, "kanban_running"],
    ["browser busy", { browserBusy: true }, "browser_busy"],
    ["voice open", { voiceOpen: true }, "voice_open"],
    ["pinned awake", { pinnedAwakeUntil: iso(NOW + H) }, "pinned_awake"],
    ["cron due within the 10 min guard", { nextCronFireAt: iso(NOW + 9 * 60_000) }, "cron_due"],
    ["timed wake_me due within the guard", { nextCronFireAt: iso(NOW + 9 * 60_000), nextWakeKind: "wake_me" }, "wake_due"],
    ["a live helper next to parked ones", { activeSubagents: 1, helpers: { live: 1, parked: 2 } }, "active_subagents"],
  ];
  for (const [name, over, reason] of cases) {
    it(`keeps awake: ${name}`, () => expect(sleepDecision(row(base(over)), null, NOW)).toEqual({ sleep: false, reasons: [reason] }));
  }
  it("expired pin and cron > 30 min away do not block", () => {
    expect(sleepDecision(row(base({ pinnedAwakeUntil: iso(NOW - 1), nextCronFireAt: iso(NOW + 31 * 60_000) })), null, NOW).sleep).toBe(true);
  });
  it("R1 cheap waiting: a wait longer than the guard sleeps; the guard is a knob (CRON_GUARD_MS)", () => {
    // Before: anything due within 30 min kept the instance (and its 340-800 MB) awake for the whole wait.
    for (const nextWakeKind of ["cron", "wake_me", undefined]) {
      const at = (min: number) => base({ nextCronFireAt: iso(NOW + min * 60_000), nextWakeKind });
      expect(sleepDecision(row(at(11)), null, NOW).sleep).toBe(true);
      expect(sleepDecision(row(at(10)), null, NOW).sleep).toBe(false); // the boundary keeps
      expect(sleepDecision(row(at(11)), null, NOW, undefined, { cronGuardMs: 30 * 60_000 }).sleep).toBe(false);
      expect(sleepDecision(row(at(3)), null, NOW, undefined, { cronGuardMs: 2 * 60_000 }).sleep).toBe(true);
    }
    expect(sleepDecision(row(base({ nextCronFireAt: iso(NOW + 5 * 60_000), nextWakeKind: "wake_me" })), null, NOW).reasons).toEqual(["wake_due"]);
  });
  it("R1: parked helpers (waiting on a time or mail, nothing live) hold the instance unless the sleep hibernates; older images count every subagent", () => {
    const parked = row(base({ activeSubagents: 2, helpers: { live: 0, parked: 2 }, nextCronFireAt: iso(NOW + 40 * 60_000), nextWakeKind: "wake_me" }));
    // A plain stop (SIGTERM, the default driver) ends the parked helpers' threads: they keep the instance awake.
    expect(sleepDecision(parked, null, NOW)).toEqual({ sleep: false, reasons: ["active_subagents"] });
    expect(sleepDecision(parked, null, NOW, undefined, { parkedMaySleep: false })).toEqual({ sleep: false, reasons: ["active_subagents"] });
    // A hibernate (gVisor checkpoint) keeps them; their deadline is in nextCronFireAt.
    expect(sleepDecision(parked, null, NOW, undefined, { parkedMaySleep: true })).toEqual({ sleep: true, reasons: [] });
    expect(sleepDecision(row(base({ activeSubagents: 2 })), null, NOW).reasons).toEqual(["active_subagents"]);
    expect(sleepDecision(row(base({ activeSubagents: 2 })), null, NOW, undefined, { parkedMaySleep: true }).reasons).toEqual(["active_subagents"]);
  });
  it("idleKnobs: parked helpers may sleep only when the idle and make-room sleeps hibernate (HIBERNATE_ENABLED + container driver)", () => {
    const e = (HIBERNATE_ENABLED: boolean, INSTANCE_DRIVER: "docker" | "container" | "fake") => ({ CRON_GUARD_MS: 600_000, BACKGROUND_WAKE_GRACE_MS: 600_000, HIBERNATE_ENABLED, INSTANCE_DRIVER });
    expect(idleKnobs(e(false, "docker"))).toEqual({ cronGuardMs: 600_000, backgroundGraceMs: 600_000, parkedMaySleep: false }); // the default
    expect(idleKnobs(e(true, "docker")).parkedMaySleep).toBe(false);     // no checkpoint without the container driver
    expect(idleKnobs(e(false, "container")).parkedMaySleep).toBe(false);
    expect(idleKnobs(e(true, "fake")).parkedMaySleep).toBe(false);
    expect(idleKnobs(e(true, "container")).parkedMaySleep).toBe(true);
    expect(idleKnobs(e(true, "container"), "make_room").parkedMaySleep).toBe(true);
    expect(idleKnobs(e(true, "container"), "restart").parkedMaySleep).toBe(false); // a restart never hibernates
  });
  it("keepAwakeUntil setting counts as a pin", () => {
    expect(sleepDecision(row(base()), iso(NOW + H), NOW)).toEqual({ sleep: false, reasons: ["keep_awake_setting"] });
    expect(sleepDecision(row(base()), iso(NOW - H), NOW).sleep).toBe(true);
  });
  it("edge foreground `seen` counts as user activity", () => {
    expect(sleepDecision(row(base(), { lastForegroundAt: new Date(NOW - H) }), null, NOW).reasons).toEqual(["recent_user_activity"]);
  });
  it("foreground presence alone keeps an instance up at most one idle window past the last real activity", () => {
    const fgNow = { lastForegroundAt: new Date(NOW - 60_000) };
    // woken 10 h ago, nothing typed since: an app open in the foreground all along does not hold it past 2 idle windows
    expect(sleepDecision(row(base({ lastUserActivityAt: iso(NOW - 11 * H) }), fgNow), null, NOW)).toEqual({ sleep: true, reasons: [] });
    expect(sleepDecision(row(base({ lastUserActivityAt: iso(NOW - 11 * H) }), { ...fgNow, wokeAt: new Date(NOW - 9 * H) }), null, NOW).sleep).toBe(false);
    // within one idle window past the last message, foreground still counts
    expect(sleepDecision(row(base({ lastUserActivityAt: iso(NOW - 6 * H) }), fgNow), null, NOW).reasons).toEqual(["recent_user_activity"]);
    // the same bound with a test account's 10 min window: woken 25 min ago, nothing typed, foreground pinging
    expect(sleepDecision(row(null, { wokeAt: new Date(NOW - 25 * 60_000), ...fgNow }), null, NOW, 10 * 60_000).sleep).toBe(true);
    expect(sleepDecision(row(null, { wokeAt: new Date(NOW - 15 * 60_000), ...fgNow }), null, NOW, 10 * 60_000).sleep).toBe(false);
  });
  it("a cron/automation wake with nobody around holds the instance 10 min, not the whole idle window", () => {
    const woke = (by: string | null, agoMs: number) => row(null, { wokeAt: new Date(NOW - agoMs), wokeBy: by });
    expect(sleepDecision(woke("system:scheduler", 11 * 60_000), null, NOW).sleep).toBe(true);
    expect(sleepDecision(woke("system:automation", 9 * 60_000), null, NOW).sleep).toBe(false);
    expect(sleepDecision(woke("device:d1", 11 * 60_000), null, NOW).sleep).toBe(false); // a person's wake: the full window
    expect(sleepDecision(woke(null, 11 * 60_000), null, NOW).sleep).toBe(false);
    // still up while the run goes on, or when the person shows up
    expect(sleepDecision(row(base({ lastUserActivityAt: null, activeRuns: 1 }), { wokeAt: new Date(NOW - H), wokeBy: "system:scheduler" }), null, NOW).reasons).toEqual(["active_runs"]);
    expect(sleepDecision(row(base({ lastUserActivityAt: iso(NOW - 60_000) }), { wokeAt: new Date(NOW - H), wokeBy: "system:scheduler" }), null, NOW).sleep).toBe(false);
    // the per-user cron wake lead spreads 1-5 min and is stable
    const leads = Array.from({ length: 50 }, (_, i) => cronWakeLeadMs(`user-${i}`));
    expect(Math.min(...leads)).toBeGreaterThanOrEqual(60_000);
    expect(Math.max(...leads)).toBeLessThan(5 * 60_000);
    expect(new Set(leads).size).toBeGreaterThan(10);
    expect(cronWakeLeadMs("u")).toBe(cronWakeLeadMs("u"));
    // a timed wake_me: 45-60 s (one 15 s scheduler tick + a ~11 s p95 cold wake + margin), still spread a little
    const wl = Array.from({ length: 50 }, (_, i) => wakeLeadMs(`user-${i}`, "wake_me"));
    expect(Math.min(...wl)).toBeGreaterThanOrEqual(45_000);
    expect(Math.max(...wl)).toBeLessThan(60_000);
    expect(new Set(wl).size).toBeGreaterThan(5);
    expect(wakeLeadMs("u", "wake_me", { CRON_WAKE_LEAD_MS: 0, CRON_WAKE_SPREAD_MS: 0, WAKE_ME_LEAD_MS: 20_000, WAKE_ME_SPREAD_MS: 0 })).toBe(20_000);
    expect(wakeLeadMs("u", "cron", { CRON_WAKE_LEAD_MS: 30_000, CRON_WAKE_SPREAD_MS: 999, WAKE_ME_LEAD_MS: 0, WAKE_ME_SPREAD_MS: 0 })).toBe(30_000);
  });
  it("BACKGROUND_WAKE_GRACE_MS is a knob (default 10 min kept)", () => {
    const woke = row(null, { wokeAt: new Date(NOW - 4 * 60_000), wokeBy: "system:scheduler" });
    expect(sleepDecision(woke, null, NOW).sleep).toBe(false);
    expect(sleepDecision(woke, null, NOW, undefined, { backgroundGraceMs: 3 * 60_000 }).sleep).toBe(true);
  });
  it("test accounts use TEST_ACCOUNT_STALE_AFTER_MS (10 min) instead of the 5 h idle window", () => {
    const TEST_ACCOUNT_STALE_AFTER_MS = 10 * 60_000;
    const idle15m = row(base({ lastUserActivityAt: iso(NOW - 15 * 60_000) }));
    expect(sleepDecision(idle15m, null, NOW).sleep).toBe(false);
    expect(sleepDecision(idle15m, null, NOW, TEST_ACCOUNT_STALE_AFTER_MS)).toEqual({ sleep: true, reasons: [] });
    // Still never while busy.
    expect(sleepDecision(row(base({ lastUserActivityAt: iso(NOW - 15 * 60_000), activeRuns: 1 })), null, NOW, TEST_ACCOUNT_STALE_AFTER_MS).sleep).toBe(false);
    expect(isTestAccount({ TEST_ACCOUNT_EMAIL_RE: "^qa-|^knows-|@example\\.(com|org|net)$" }, "qa-acc-1793288821-p1@example.com")).toBe(true);
  });
  it("without any snapshot, falls back to wokeAt", () => {
    expect(sleepDecision(row(null, { wokeAt: new Date(NOW - 6 * H) }), null, NOW).sleep).toBe(true);
    expect(sleepDecision(row(null, { wokeAt: new Date(NOW - H) }), null, NOW).sleep).toBe(false);
  });
});

describe("reapOnce / scheduleOnce (DB, fake clock)", () => {
  let t: TestApp;
  beforeAll(async () => { t = await makeApp(); });
  afterAll(async () => { await t?.close(); });

  async function running() {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const { instanceId } = (await t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token: tok } })).json();
    const snap = (over: Record<string, unknown> = {}) => t.app.inject({
      method: "POST", url: "/internal/instance/activity", headers: { authorization: `Instance ${tok}` },
      payload: { ...base(over), instanceId, at: iso(t.clock.now()) },
    });
    return { s, tok, instanceId, snap };
  }
  const status = async (userId: string) => (await t.ctx.db.select().from(instances).where(eq(instances.userId, userId)))[0]!;

  it("sleeps stale instances and keeps busy/pinned ones", async () => {
    t.clock.set("2026-10-15T12:00:00Z");
    const stale = await running();
    const busy = await running();
    const pinned = await running();
    // Keep awake is a Pro feature.
    const denied = await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: pinned.s.headers, payload: { keepAwakeUntil: iso(t.clock.now() + 7 * H) } });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error.code).toBe("upgrade_required");
    await grantPlan(t, pinned.s.auth.user.id, "pro");
    const patched = await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: pinned.s.headers, payload: { keepAwakeUntil: iso(t.clock.now() + 7 * H) } });
    expect(patched.statusCode).toBe(200);
    t.clock.advance(6 * H);
    await stale.snap({ lastUserActivityAt: iso(t.clock.now() - 6 * H) });
    await busy.snap({ lastUserActivityAt: iso(t.clock.now() - 6 * H), activeRuns: 1 });
    await pinned.snap({ lastUserActivityAt: iso(t.clock.now() - 6 * H) });
    const r = await reapOnce(t.ctx);
    expect(r.slept).toContain(stale.s.auth.user.id);
    expect(r.kept[busy.s.auth.user.id]).toEqual(["active_runs"]);
    expect(r.kept[pinned.s.auth.user.id]).toEqual(["keep_awake_setting"]);
    expect((await status(stale.s.auth.user.id)).status).toBe("asleep");
    expect((await status(busy.s.auth.user.id)).status).toBe("running");
    const svc = [...t.driver.services.values()].find((x) => x.spec.userId === stale.s.auth.user.id)!;
    expect(svc.replicas).toBe(0);
  });

  it("reapOnce: a test account (by email) sleeps after TEST_ACCOUNT_STALE_AFTER_MS, a real address keeps the idle window", async () => {
    t.clock.set("2026-10-15T12:00:00Z");
    const mk = async (email: string) => {
      const s = await signup(t, { email });
      const tok = instanceToken(t, s.auth.user.id);
      const { instanceId } = (await t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token: tok } })).json();
      return { s, tok, instanceId };
    };
    const test = await mk(`qa-reap-${Date.now()}@vixi.dev`);
    const real = await mk(`person-${Date.now()}@gmail.com`);
    t.clock.advance(15 * 60_000);
    for (const x of [test, real]) {
      await t.app.inject({ method: "POST", url: "/internal/instance/activity", headers: { authorization: `Instance ${x.tok}` },
        payload: { ...base({ lastUserActivityAt: iso(t.clock.now() - 15 * 60_000) }), instanceId: x.instanceId, at: iso(t.clock.now()) } });
    }
    const r = await reapOnce(t.ctx);
    expect(r.slept).toContain(test.s.auth.user.id);
    expect(r.slept).not.toContain(real.s.auth.user.id);
  });

  it("TST-agent-037: a pin written by the agent's own hold_awake tool counts only on plans that have keep-awake", async () => {
    t.clock.set("2026-10-15T12:00:00Z");
    const free = await running();
    const pro = await running();
    await grantPlan(t, pro.s.auth.user.id, "pro");
    t.clock.advance(6 * H);
    for (const x of [free, pro]) await x.snap({ lastUserActivityAt: iso(t.clock.now() - 6 * H), pinnedAwakeUntil: iso(t.clock.now() + 8 * H) });
    const r = await reapOnce(t.ctx);
    expect(r.slept).toContain(free.s.auth.user.id);
    expect(r.kept[pro.s.auth.user.id]).toEqual(["pinned_awake"]);
  });

  it("scheduler wakes a sleeping instance 60 s before its next cron fire, not earlier", async () => {
    const a = await running();
    const fire = t.clock.now() + 2 * H;
    t.clock.advance(6 * H);
    await a.snap({ lastUserActivityAt: iso(t.clock.now() - 6 * H), nextCronFireAt: iso(t.clock.now() + 2 * H) });
    await reapOnce(t.ctx);
    expect((await status(a.s.auth.user.id)).status).toBe("asleep");
    const fireAt = (await status(a.s.auth.user.id)).nextCronFireAt!.getTime();
    expect(fireAt).toBe(fire + 6 * H);
    const lead = cronWakeLeadMs(a.s.auth.user.id);
    t.clock.set(iso(fireAt - lead - 1000));
    expect(await scheduleOnce(t.ctx)).not.toContain(a.s.auth.user.id);
    t.clock.set(iso(fireAt - lead));
    expect(await scheduleOnce(t.ctx)).toContain(a.s.auth.user.id);
    expect(await status(a.s.auth.user.id)).toMatchObject({ status: "waking", wokeBy: "system:scheduler" });
  });

  it("R1 e2e (fake clock): a root waiting on wake_me sleeps, the scheduler wakes it 45-60 s before the time, not before", async () => {
    t.clock.set("2026-10-15T12:00:00Z");
    const a = await running();
    const uid = a.s.auth.user.id;
    t.clock.advance(6 * H);
    // The root ended its turn with wake_me(after 20 min): the image reports it as nextCronFireAt + nextWakeKind wake_me.
    const due = t.clock.now() + 20 * 60_000;
    await a.snap({ lastUserActivityAt: iso(t.clock.now() - 6 * H), nextCronFireAt: iso(due), nextWakeKind: "wake_me" });
    expect((await reapOnce(t.ctx)).slept).toContain(uid);   // before: kept awake 20 min by the 30 min guard
    expect(await status(uid)).toMatchObject({ status: "asleep" });
    expect((await status(uid)).nextCronFireAt!.getTime()).toBe(due);
    const lead = wakeLeadMs(uid, "wake_me");
    expect(lead).toBeLessThan(cronWakeLeadMs(uid) + 60_000);
    t.clock.set(iso(due - lead - 1000));
    expect(await scheduleOnce(t.ctx)).not.toContain(uid);  // not before its slot
    t.clock.set(iso(due - lead));
    expect(await scheduleOnce(t.ctx)).toContain(uid);
    expect(await status(uid)).toMatchObject({ status: "waking", wokeBy: "system:scheduler" });
    expect(t.logs.some((l) => l.includes("scheduler.wake") && l.includes(uid) && l.includes('"kind":"wake_me"'))).toBe(true);
    // It comes up, the [VIXI WAKE] turn runs (kept by active_runs), then nothing more is due: asleep after the 10 min grace.
    const tok = instanceToken(t, uid);
    await t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token: tok } });
    const snap = (over: Record<string, unknown>) => t.app.inject({ method: "POST", url: "/internal/instance/activity", headers: { authorization: `Instance ${tok}` },
      payload: { ...base({ lastUserActivityAt: iso(t.clock.now() - 6 * H), ...over }), instanceId: a.instanceId, at: iso(t.clock.now()) } });
    t.clock.advance(lead);
    expect((await snap({ activeRuns: 1 })).statusCode).toBe(204);
    expect((await reapOnce(t.ctx)).kept[uid]).toEqual(["recent_user_activity", "active_runs"]);
    t.clock.advance(5 * 60_000);
    await snap({});
    expect((await reapOnce(t.ctx)).kept[uid]).toEqual(["recent_user_activity"]);  // within the background grace
    t.clock.advance(5 * 60_000);
    await snap({});
    expect((await reapOnce(t.ctx)).slept).toContain(uid);
  });

  it("R1: a wake_me inside the guard keeps it up (wake_due); a cron keeps the spread cron lead; knobs come from the env", async () => {
    const t2 = await makeApp({ env: { CRON_GUARD_MS: String(3 * 60_000), WAKE_ME_LEAD_MS: "20000", WAKE_ME_SPREAD_MS: "0", CRON_WAKE_LEAD_MS: "120000", CRON_WAKE_SPREAD_MS: "0" } });
    try {
      t2.clock.set("2026-10-15T12:00:00Z");
      const mk = async () => {
        const s = await signup(t2);
        const tok = instanceToken(t2, s.auth.user.id);
        const { instanceId } = (await t2.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token: tok } })).json();
        return { uid: s.auth.user.id, snap: (over: Record<string, unknown>) => t2.app.inject({ method: "POST", url: "/internal/instance/activity", headers: { authorization: `Instance ${tok}` },
          payload: { ...base({ lastUserActivityAt: iso(t2.clock.now() - 6 * H), ...over }), instanceId, at: iso(t2.clock.now()) } }) };
      };
      const st = async (uid: string) => (await t2.ctx.db.select().from(instances).where(eq(instances.userId, uid)))[0]!;
      const soon = await mk(), w = await mk(), c = await mk();
      t2.clock.advance(6 * H);
      const now = t2.clock.now();
      await soon.snap({ nextCronFireAt: iso(now + 2 * 60_000), nextWakeKind: "wake_me" }); // inside the 3 min guard: stays up
      await w.snap({ nextCronFireAt: iso(now + 4 * 60_000), nextWakeKind: "wake_me" });
      await c.snap({ nextCronFireAt: iso(now + 4 * 60_000) });                             // a cron (older image: no kind)
      const r = await reapOnce(t2.ctx);
      expect(r.kept[soon.uid]).toEqual(["wake_due"]);
      expect(r.slept).toEqual(expect.arrayContaining([w.uid, c.uid]));
      t2.clock.set(iso(now + 4 * 60_000 - 120_000));
      expect(await scheduleOnce(t2.ctx)).toEqual([c.uid]);              // the cron: 120 s lead
      t2.clock.set(iso(now + 4 * 60_000 - 20_001));
      expect(await scheduleOnce(t2.ctx)).toEqual([]);
      t2.clock.set(iso(now + 4 * 60_000 - 20_000));
      expect(await scheduleOnce(t2.ctx)).toEqual([w.uid]);              // the wake_me: 20 s lead
    } finally { await t2.close(); }
  });

  it("R1: parked helpers keep the instance awake on the default driver (a stop would end them); a live one keeps it too", async () => {
    t.clock.set("2026-10-15T12:00:00Z");
    const parked = await running(), live = await running();
    t.clock.advance(6 * H);
    await parked.snap({ lastUserActivityAt: iso(t.clock.now() - 6 * H), activeSubagents: 2, helpers: { live: 0, parked: 2 }, nextCronFireAt: iso(t.clock.now() + H), nextWakeKind: "wake_me" });
    await live.snap({ lastUserActivityAt: iso(t.clock.now() - 6 * H), activeSubagents: 2, helpers: { live: 1, parked: 1 } });
    const r = await reapOnce(t.ctx);
    expect(r.slept).not.toContain(parked.s.auth.user.id);
    expect(r.kept[parked.s.auth.user.id]).toEqual(["active_subagents"]);
    expect(r.kept[live.s.auth.user.id]).toEqual(["active_subagents"]);
  });

  it("R1: with hibernate (HIBERNATE_ENABLED + container driver) parked helpers let the reaper sleep the instance; a live one keeps it", async () => {
    const t2 = await makeApp({ env: { HIBERNATE_ENABLED: "true", INSTANCE_DRIVER: "container" } });
    try {
      t2.clock.set("2026-10-15T12:00:00Z");
      const mk = async () => {
        const s = await signup(t2);
        const tok = instanceToken(t2, s.auth.user.id);
        const { instanceId } = (await t2.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token: tok } })).json();
        return { uid: s.auth.user.id, snap: (over: Record<string, unknown>) => t2.app.inject({ method: "POST", url: "/internal/instance/activity", headers: { authorization: `Instance ${tok}` },
          payload: { ...base({ lastUserActivityAt: iso(t2.clock.now() - 6 * H), ...over }), instanceId, at: iso(t2.clock.now()) } }) };
      };
      const parked = await mk(), live = await mk();
      t2.clock.advance(6 * H);
      await parked.snap({ activeSubagents: 2, helpers: { live: 0, parked: 2 }, nextCronFireAt: iso(t2.clock.now() + H), nextWakeKind: "wake_me" });
      await live.snap({ activeSubagents: 2, helpers: { live: 1, parked: 1 } });
      const r = await reapOnce(t2.ctx);
      expect(r.slept).toContain(parked.uid);
      expect(r.kept[live.uid]).toEqual(["active_subagents"]);
    } finally { await t2.close(); }
  });

  it("a running row whose service is gone stops counting against capacity", async () => {
    const a = await running();
    t.clock.advance(10 * 60_000);
    t.driver.services.delete([...t.driver.services.values()].find((x) => x.spec.userId === a.s.auth.user.id)!.spec.serviceName);
    const r = await reapOnce(t.ctx);
    expect(r.slept).toContain(a.s.auth.user.id);
    expect((await status(a.s.auth.user.id)).status).toBe("asleep");
  });

  it("when a self-hosted control starts, a stopped sandbox goes to sleep at once; a running one and a newer wake stay", async () => {
    const [down, up, again] = [await running(), await running(), await running()];
    const svc = (x: typeof down) => [...t.driver.services.values()].find((v) => v.spec.userId === x.s.auth.user.id)!;
    svc(down).replicas = 0;
    svc(again).replicas = 0;
    const real = t.driver.status.bind(t.driver);
    t.driver.status = async (name) => {
      const st = await real(name);
      // Woken again (a new token) between the driver's answer and the update.
      if (name === svc(again).spec.serviceName) await t.ctx.db.update(instances).set({ tokenHash: `newer-${name}` }).where(eq(instances.serviceName, name));
      return st;
    };
    try { await sleepStopped(t.ctx); } finally { t.driver.status = real; }
    expect((await status(down.s.auth.user.id)).status).toBe("asleep");
    expect((await status(up.s.auth.user.id)).status).toBe("running");
    expect((await status(again.s.auth.user.id)).status).toBe("running");
  });

  it("a running row whose task swarm gave up on (5 sandbox OOMs) goes to sleep so the next request wakes it", async () => {
    const a = await running();
    t.clock.advance(10 * 60_000);
    [...t.driver.services.values()].find((x) => x.spec.userId === a.s.auth.user.id)!.failed = true;
    const r = await reapOnce(t.ctx);
    expect(r.slept).toContain(a.s.auth.user.id);
    expect((await status(a.s.auth.user.id)).status).toBe("asleep");
  });

  it("instances stuck waking > 5 min become error with an alert", async () => {
    const s = await signup(t);
    t.clock.advance(6 * 60_000);
    await reapOnce(t.ctx);
    expect((await status(s.auth.user.id)).status).toBe("error");
    const a = await t.ctx.db.select().from(alerts).where(eq(alerts.userId, s.auth.user.id));
    expect(a.map((x) => x.kind)).toContain("instance_wake_timeout");
  });
  it("a snapshot older than SNAPSHOT_EXPIRY_MS no longer keeps a dead instance awake", () => {
    const busy = base({ activeRuns: 2 });
    expect(sleepDecision(row(busy, { lastSnapshotAt: new Date(NOW - 5 * 60_000) }), null, NOW).reasons).toEqual(["active_runs"]);
    expect(sleepDecision(row(busy, { lastSnapshotAt: new Date(NOW - 20 * 60_000), wokeAt: new Date(NOW - 10 * H) }), null, NOW).sleep).toBe(true);
  });
  it("STALE_AFTER_MS override (staging) sleeps sooner", () => {
    expect(sleepDecision(row(base({ lastUserActivityAt: iso(NOW - 31 * 60_000) })), null, NOW, 30 * 60_000).sleep).toBe(true);
    expect(sleepDecision(row(base({ lastUserActivityAt: iso(NOW - 29 * 60_000) })), null, NOW, 30 * 60_000).sleep).toBe(false);
  });
});

describe("every(): job guard", () => {
  let t: TestApp;
  beforeAll(async () => { t = await makeApp(); });
  afterAll(async () => { await t?.close(); });

  it("a tick slower than its interval never overlaps itself, in one process or across two replicas", async () => {
    const key = `test:lock:${randomBytes(4).toString("hex")}`;
    let active = 0, peak = 0, runs = 0;
    const slow = async () => { active++; runs++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 1300)); active--; }; // longer than the 1 s lock TTL
    const timers = [every(t.ctx, "slow", 100, slow, { key }), every(t.ctx, "slow", 100, slow, { key })]; // two "replicas"
    await new Promise((r) => setTimeout(r, 3600));
    for (const x of timers) clearInterval(x);
    while (active) await new Promise((r) => setTimeout(r, 20));
    expect(peak).toBe(1);
    expect(runs).toBeGreaterThanOrEqual(2);
  });
});
