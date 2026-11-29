// relay.md §6 server-side scale fixes: history retention (#7), Redis keys always with a TTL (#9), throttled `seen` writes (#5).
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit, devices, instances, orgs, subscriptions, usageEvents, usageSessions, usageSync } from "../src/db/schema";
import { bumpCounter } from "../src/lib/counter";
import { CHANNEL_PREFIX } from "../src/lib/events";
import { writeAudit } from "../src/services/audit";
import { CHOSEN_TTL_S, setDefault, userChoseDefault } from "../src/services/calendar/accounts";
import { SEEN_WRITE_EVERY_MS } from "../src/services/device-presence";
import { purgeUsageHistory, USAGE_EVENTS_KEEP_DAYS, USAGE_SESSIONS_KEEP_DAYS } from "../src/services/retention";
import { PERSONAL_AUDIT_KEEP_DAYS, purgePersonalAudit } from "../src/services/trust";
import { edgeHeaders, grantPlan, makeApp, signup, type TestApp } from "./helpers";
import { addMember, makeOrg } from "./work-helpers";

const DAY = 86_400_000;
let t: TestApp;
beforeAll(async () => { t = await makeApp(); });
afterAll(async () => { await t?.close(); });

describe("usage history retention (#7)", () => {
  it("keeps what an annual period and its previous-period comparison read, deletes older rows in batches", async () => {
    expect(USAGE_EVENTS_KEEP_DAYS).toBeGreaterThanOrEqual(2 * 366);
    const s = await signup(t);
    const uid = s.auth.user.id;
    const now = t.clock.now();
    // A yearly plan 360 days into its period: `previous` reads [now - 720 d, now - 360 d).
    await grantPlan(t, uid, "pro", "year");
    await t.ctx.db.update(subscriptions).set({ currentPeriodStart: new Date(now - 360 * DAY), currentPeriodEnd: new Date(now + 5 * DAY) }).where(eq(subscriptions.userId, uid));
    const ev = (id: string, ageDays: number, costMicros = 1_000_000) => ({ id: `${id}-${randomUUID()}`, userId: uid, occurredAt: new Date(now - ageDays * DAY), category: "chat", tier: "smart", costMicros });
    const old = Array.from({ length: 5 }, (_, i) => ev(`old${i}`, USAGE_EVENTS_KEEP_DAYS + 1 + i, 7_000_000));
    await t.ctx.db.insert(usageEvents).values([...old, ev("prev", 700, 2_000_000), ev("cur", 10, 3_000_000)]);
    await t.ctx.db.insert(usageSessions).values([
      { userId: uid, sessionId: "helper-old", kind: "helper", createdAt: new Date(now - (USAGE_SESSIONS_KEEP_DAYS + 1) * DAY) },
      { userId: uid, sessionId: "helper-kept", kind: "helper", createdAt: new Date(now - (USAGE_EVENTS_KEEP_DAYS + 5) * DAY) },
    ]);

    // Batches of 2: 5 old rows go in three statements; nothing recent is touched.
    expect(await purgeUsageHistory(t.ctx, { batch: 2 })).toEqual({ usageEvents: 5, usageSessions: 1 });
    const left = await t.ctx.db.select({ id: usageEvents.id }).from(usageEvents).where(eq(usageEvents.userId, uid));
    expect(left.map((r) => r.id.split("-")[0]).sort()).toEqual(["cur", "prev"]);
    expect((await t.ctx.db.select().from(usageSessions).where(eq(usageSessions.userId, uid))).map((r) => r.sessionId)).toEqual(["helper-kept"]);
    expect(await purgeUsageHistory(t.ctx, { batch: 2 })).toEqual({ usageEvents: 0, usageSessions: 0 });

    // Settings → Usage still shows the whole period and the previous one (the ledger was just copied: no LiteLLM read).
    await t.ctx.db.insert(usageSync).values({ source: "litellm", cursor: new Date(now), syncedAt: new Date(now) })
      .onConflictDoUpdate({ target: usageSync.source, set: { cursor: new Date(now), syncedAt: new Date(now) } });
    const r = await t.app.inject({ method: "GET", url: "/v1/usage?range=period", headers: s.headers });
    expect(r.statusCode).toBe(200);
    const body = r.json() as { currency: string; totals: { cost: number }; previous: { cost: number } };
    const rate = body.totals.cost / 3; // CAD or USD, whichever the FX lookup gave
    expect(body.totals.cost).toBeGreaterThan(0);
    expect(body.previous.cost).toBeCloseTo(2 * rate, 3);
  });

  it("the delete predicates have an index (0087)", async () => {
    const idx = await t.ctx.db.execute<{ indexname: string }>(sql`select indexname from pg_indexes where tablename in ('usage_events', 'usage_sessions')`);
    const names = (idx as unknown as Array<{ indexname: string }>).map((r) => r.indexname);
    expect(names).toEqual(expect.arrayContaining(["usage_events_occurred_idx", "usage_sessions_created_idx"]));
  });
});

describe("personal audit retention (#7)", () => {
  const age = async (ids: number[], days: number) => {
    await t.ctx.db.execute(sql`alter table audit disable trigger audit_append_only`);
    for (const id of ids) await t.ctx.db.update(audit).set({ at: new Date(t.clock.now() - days * DAY) }).where(eq(audit.id, id));
    await t.ctx.db.execute(sql`alter table audit enable trigger audit_append_only`);
  };
  const write = async (e: Parameters<typeof writeAudit>[1]) => {
    await writeAudit(t.ctx.db, e);
    const [r] = await t.ctx.db.select({ id: audit.id }).from(audit).orderBy(sql`${audit.id} desc`).limit(1);
    return r!.id;
  };

  it("deletes old personal rows in batches; keeps money, deletion, operator and Google sign-in rows, org rows, recent rows and legal holds", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const { org } = await makeOrg(t, "Held Co");
    const member = await addMember(t, org.org.id, "member");
    await t.ctx.db.update(orgs).set({ legalHold: true }).where(eq(orgs.id, org.org.id));
    const mark = `retention-${randomUUID()}`;
    const gone = [
      await write({ userId: uid, actor: mark, action: "approval.decide" }),
      await write({ userId: uid, actor: mark, action: "connection.connect" }),
      await write({ userId: uid, actor: mark, action: "auth.login", meta: { method: "password" } }),
    ];
    const kept = [
      await write({ userId: uid, actor: mark, action: "billing.retry" }),
      await write({ userId: uid, actor: mark, action: "payment.complete" }),
      await write({ userId: uid, actor: mark, action: "payment_method.add" }),
      await write({ userId: uid, actor: mark, action: "account.delete" }),
      await write({ userId: uid, actor: mark, action: "admin.instance.restart" }),
      await write({ userId: uid, actor: mark, action: "auth.login", meta: { method: "google" } }),
      await write({ userId: uid, orgId: org.org.id, actor: mark, action: "org.settings" }), // org rows: the org's own retention
      await write({ userId: member.id, actor: mark, action: "approval.decide" }), // member of an org on legal hold
    ];
    const recent = await write({ userId: uid, actor: mark, action: "approval.decide" });
    await age([...gone, ...kept], PERSONAL_AUDIT_KEEP_DAYS + 1);
    await age([recent], PERSONAL_AUDIT_KEEP_DAYS - 1);

    expect(await purgePersonalAudit(t.ctx, { batch: 2 })).toBeGreaterThanOrEqual(gone.length);
    const left = (await t.ctx.db.select({ id: audit.id }).from(audit).where(eq(audit.actor, mark))).map((r) => r.id).sort((a, b) => a - b);
    expect(left).toEqual([...kept, recent].sort((a, b) => a - b));
    await expect(t.ctx.db.execute(sql`delete from audit where id = ${recent}`)).rejects.toThrow(); // still append-only outside the purge
  });
});

describe("Redis keys always get a TTL (#9)", () => {
  const key = () => `${CHANNEL_PREFIX}:test:counter:${randomUUID()}`;

  it("bumpCounter counts atomically and sets the window once, in the same MULTI", async () => {
    const k = key();
    expect(await bumpCounter(t.ctx.redis, k, 600)).toBe(1);
    const ttl1 = await t.ctx.redis.ttl(k);
    expect(ttl1).toBeGreaterThan(590);
    expect(ttl1).toBeLessThanOrEqual(600);
    await t.ctx.redis.expire(k, 100); // the window is not restarted by later bumps
    expect(await bumpCounter(t.ctx.redis, k, 600)).toBe(2);
    expect(await t.ctx.redis.ttl(k)).toBeLessThanOrEqual(100);
    const counts = await Promise.all(Array.from({ length: 20 }, () => bumpCounter(t.ctx.redis, k, 600)));
    expect(counts.sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 3));
    await t.ctx.redis.del(k);
  });

  it("a counter left without a TTL (crash between INCR and EXPIRE before this fix) gets one on its next bump", async () => {
    const k = key();
    await t.ctx.redis.set(k, "7");
    expect(await t.ctx.redis.ttl(k)).toBe(-1);
    expect(await bumpCounter(t.ctx.redis, k, 3600)).toBe(8);
    expect(await t.ctx.redis.ttl(k)).toBeGreaterThan(3500);
    await t.ctx.redis.del(k);
  });

  it("the feedback and export rate limits leave keys with a TTL", async () => {
    const s = await signup(t);
    const id = randomUUID();
    const r = await t.app.inject({ method: "POST", url: "/v1/feedback", headers: { ...s.headers, "idempotency-key": id }, payload: { id, note: "It froze", env: { platform: "web" } } });
    expect(r.statusCode).toBeLessThan(300);
    expect(await t.ctx.redis.ttl(`${CHANNEL_PREFIX}:feedback:rl:${s.auth.user.id}`)).toBeGreaterThan(3500);
    await t.app.inject({ method: "POST", url: "/v1/account/export", headers: s.headers });
    expect(await t.ctx.redis.ttl(`${CHANNEL_PREFIX}:export-rate:${s.auth.user.id}`)).toBeGreaterThan(3500);
  });

  it("cal:default-chosen expires, and every read pushes the expiry out again", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const k = `${CHANNEL_PREFIX}:cal:default-chosen:${uid}`;
    expect(await userChoseDefault(t.ctx, uid)).toBe(false);
    expect(await t.ctx.redis.exists(k)).toBe(0); // a read never creates it
    await setDefault(t.ctx, uid, randomUUID(), true);
    expect(await t.ctx.redis.ttl(k)).toBeGreaterThan(CHOSEN_TTL_S - 60);
    await t.ctx.redis.expire(k, 100);
    expect(await userChoseDefault(t.ctx, uid)).toBe(true);
    expect(await t.ctx.redis.ttl(k)).toBeGreaterThan(CHOSEN_TTL_S - 60);
    await t.ctx.redis.del(k);
  });
});

describe("seen writes (#5)", () => {
  const seen = (s: Awaited<ReturnType<typeof signup>>, foreground = true) =>
    t.app.inject({ method: "POST", url: "/internal/edge/seen", headers: edgeHeaders, payload: { userId: s.auth.user.id, deviceId: s.auth.device.id, foreground } });
  const state = async (s: Awaited<ReturnType<typeof signup>>) => {
    const [d] = await t.ctx.db.select({ at: devices.lastSeenAt }).from(devices).where(eq(devices.id, s.auth.device.id));
    const [i] = await t.ctx.db.select({ fg: instances.lastForegroundAt, q: instances.queueSeenAt }).from(instances).where(eq(instances.userId, s.auth.user.id));
    return { device: d?.at?.getTime() ?? null, fg: i?.fg?.getTime() ?? null, queue: i?.q?.getTime() ?? null };
  };

  it("stamps last_seen_at / last_foreground_at at most every SEEN_WRITE_EVERY_MS; a queued person's place is always kept", async () => {
    const s = await signup(t);
    t.clock.advance(60_000);
    expect((await seen(s)).statusCode).toBe(204);
    const t1 = t.clock.now();
    expect(await state(s)).toMatchObject({ device: t1, fg: t1 });

    t.clock.advance(SEEN_WRITE_EVERY_MS - 20_000); // a chat switch or another tab: no write
    expect((await seen(s)).statusCode).toBe(204);
    expect((await seen(s, false)).statusCode).toBe(204);
    expect(await state(s)).toMatchObject({ device: t1, fg: t1 });

    t.clock.advance(20_001); // the next repeat a minute on: written again
    await seen(s);
    const t2 = t.clock.now();
    expect(await state(s)).toMatchObject({ device: t2, fg: t2 });

    // In line: every foreground frame refreshes queue_seen_at (the capacity line drops people who left).
    await t.ctx.db.update(instances).set({ queuedAt: new Date(t2), queueSeenAt: new Date(t2) }).where(eq(instances.userId, s.auth.user.id));
    t.clock.advance(5_000);
    await seen(s);
    expect((await state(s)).queue).toBe(t.clock.now());
    await t.ctx.db.update(instances).set({ queuedAt: null, queueSeenAt: null }).where(and(eq(instances.userId, s.auth.user.id)));
  });
});

describe("the privacy policy states these retention periods (#7)", () => {
  it("every locale's Retention paragraph names PERSONAL_AUDIT_KEEP_DAYS and USAGE_EVENTS_KEEP_DAYS", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const dir = new URL("../../../apps/app-assets/messages/", import.meta.url);
    const locales = readdirSync(dir).filter((f) => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(f));
    expect(locales.length).toBeGreaterThanOrEqual(23);
    for (const f of locales) {
      const text = JSON.parse(readFileSync(new URL(f, dir), "utf8")).privacy.sections.retention.paragraphs[0] as string;
      // Western digits in every locale, so the numbers can be checked against the code.
      const days = [...text.matchAll(/\d+/g)].map((m) => Number(m[0]));
      expect(days, f).toContain(PERSONAL_AUDIT_KEEP_DAYS);
      expect(days, f).toContain(USAGE_EVENTS_KEEP_DAYS);
    }
  });
});
