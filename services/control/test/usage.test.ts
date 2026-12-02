// Settings → Usage (docs/BILLING.md "Usage and cost"): LiteLLM spend logs copied into usage_events (idempotent), cost by
// kind of work / tier / day / chat, helper sessions reported by the instance, org admins see members, members don't.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Its own Redis prefix: the FX rate cache (FX_CACHE_KEY) is shared with payments.test.ts, which caches other rates.
vi.hoisted(() => { process.env.REDIS_CHANNEL_PREFIX = `ustest${Math.random().toString(36).slice(2, 10)}`; });

import { eq } from "drizzle-orm";
import { chatSessions, memberships, usageEvents, usageSync, users } from "../src/db/schema";
import { classify, syncUsage } from "../src/services/usage";
import { instanceToken, instHeaders, json, makeApp, signup, type TestApp } from "./helpers";
import { FX_CACHE_KEY } from "../src/services/fx";

let t: TestApp;
let spend: unknown[] = [];
/** "window": a read without user_id answers 502 (a busy day); "all": every read does (proxy down). */
let spendFail: "" | "window" | "all" | "user" = "";
let failUser = "";
const row = (id: string, user: string, model: string, prompt: number, out: number, extra: Record<string, unknown> = {}) => ({
  request_id: id, startTime: "2026-10-15T10:00:00Z", model, model_group: model, user, prompt_tokens: prompt, completion_tokens: out, status: "success", ...extra,
});

beforeAll(async () => {
  t = await makeApp({
    env: { MODEL_PROXY_URL: "http://litellm.internal:4000", LITELLM_MASTER_KEY: "sk-master-test", MAGIC_DEV_ECHO: "true" },
    fetch: (url) => {
      if (url.includes("/spend/logs")) {
        const perUser = url.includes("user_id=");
        if (spendFail === "all" || (spendFail === "window" && !perUser) || (spendFail === "user" && (!perUser || url.includes(failUser)))) return json(502, {});
        return json(200, spend);
      }
      if (url.includes("bankofcanada")) return json(200, { observations: [{ d: "2026-10-15", FXUSDCAD: { v: "1.5000" } }] });
      if (url.includes("/key/")) return json(200, { key: "sk-virtual-x" });
      return json(404, {});
    },
  });
  await t.ctx.redis.del(FX_CACHE_KEY);
});
afterAll(async () => { await t?.close(); });

describe("usage", () => {
  it("classifies spend rows into categories and friendly tiers", () => {
    expect(classify(row("a", "00000000-0000-4000-8000-000000000001", "gemini-3.8-flash", 1000, 100))).toMatchObject({ category: "chat", tier: "fast", id: "litellm:a" });
    expect(classify(row("b", "00000000-0000-4000-8000-000000000001", "gemini-nano-banana-2.1", 0, 0, { call_type: "aimage_generation" }))).toMatchObject({ category: "images", tier: "image", units: 1, costMicros: 33_600 });
    expect(classify(row("c", "00000000-0000-4000-8000-000000000001", "embed", 1_000_000, 0))).toMatchObject({ category: "files", tier: "embed", costMicros: 20_000 });
    expect(classify(row("d", "not-a-user", "gemini-3.8-flash", 1, 1))).toBeNull();
  });

  it("bills a helper's or an automation run's calls to the session the instance tagged, not the root chat (QA-042)", () => {
    const u = "00000000-0000-4000-8000-000000000001";
    const tagged = (id: string, vixi: Record<string, unknown>) => row(id, u, "gemini-3.8-flash", 1000, 100, { session_id: "root-chat", metadata: { spend_logs_metadata: { vixi } } });
    expect(classify(tagged("h", { kind: "helper", session: "child-7", parent: "root-chat", run: "run_1" }))).toMatchObject({ sessionId: "child-7" });
    expect(classify(tagged("a", { kind: "automation", session: "vixiauto_run9" }))).toMatchObject({ sessionId: "vixiauto_run9" });
    expect(classify(row("p", u, "gemini-3.8-flash", 1000, 100, { session_id: "root-chat" }))).toMatchObject({ sessionId: "root-chat" });
  });

  it("personal summary, helpers, items; org admins see members; members and outsiders don't", async () => {
    const owner = await signup(t, { email: "owner@acme.test" });
    const member = await signup(t);
    const outsider = await signup(t);
    const org = (await t.app.inject({ method: "POST", url: "/v1/orgs", headers: owner.headers, payload: { name: "Acme" } })).json();
    await t.ctx.db.insert(memberships).values({ orgId: org.org.id, userId: member.auth.user.id, role: "member", status: "active" });
    const o = owner.auth.user.id, m = member.auth.user.id, x = outsider.auth.user.id;
    await t.ctx.db.insert(chatSessions).values({ userId: o, id: "s1", title: "Trip plan", lastActive: new Date(t.clock.now()) });
    spend = [
      row("r1", o, "gemini-4-carbon", 1_000_000, 0, { session_id: "s1" }), // $2 → chat, smart
      row("r2", o, "gemini-3.8-flash", 100_000, 180_000, { session_id: "h1" }), // $1.50 → helpers (reported below)
      row("r3", o, "gemini-nano-banana-2.1", 0, 0, { call_type: "aimage_generation", session_id: "s1" }), // $0.0336 → images
      row("r4", o, "gemini-3.8-flash", 100_000, 180_000, { session_id: "cron_job1_20261015" }), // $1.50 → automations
      row("r5", m, "gemini-3.8-flash", 100_000, 380_000, { session_id: "m1" }), // $3.00 → member chat
      row("r6", x, "gemini-3.8-flash", 3_000_000, 0, { session_id: "x1" }), // outsider
    ];
    const rep = await t.app.inject({ method: "POST", url: "/internal/instance/usage/sessions", headers: instHeaders(instanceToken(t, o)), payload: { sessions: [{ id: "h1", kind: "helper", parentId: "s1", runId: "run1" }] } });
    expect(rep.statusCode, rep.body).toBe(200);

    const r = await t.app.inject({ method: "GET", url: "/v1/usage?range=7d&tz=America/Toronto", headers: owner.headers });
    expect(r.statusCode, t.logs.filter((l) => l.includes("\"level\":50")).join("\n").slice(-3000)).toBe(200);
    const s = r.json();
    expect(s.currency).toBe("CAD");
    const cat = Object.fromEntries(s.byCategory.map((c: { key: string; cost: number }) => [c.key, c.cost]));
    expect(cat).toMatchObject({ chat: 3, helpers: 1.125, images: 0.0504, automations: 1.125, voice: 0 });
    expect(s.totals.cost).toBeCloseTo(5.3004, 4);
    expect(s.totals.units).toBe(1);
    expect(s.byTier.map((x: { key: string }) => x.key)).toEqual(["smart", "fast", "image"]);
    expect(s.daily).toHaveLength(7);
    expect(s.daily.at(-1)).toMatchObject({ date: "2026-10-15" });
    expect(s.top.chats[0]).toMatchObject({ kind: "chat", id: "s1", title: "Trip plan" });
    expect(s.unmetered).toEqual(["browser", "tools", "voice"]);
    expect(JSON.stringify(s)).not.toMatch(/claude|sonnet|haiku|sd3/i);

    // Idempotent copy: re-reading the same spend logs adds nothing.
    const before = (await t.ctx.db.select().from(usageEvents)).length;
    await syncUsage(t.ctx);
    expect((await t.ctx.db.select().from(usageEvents)).length).toBe(before);

    const items = (await t.app.inject({ method: "GET", url: "/v1/usage/items?range=7d", headers: owner.headers })).json();
    expect(items.items).toHaveLength(4);
    expect(items.items[0]).toMatchObject({ category: "chat", tier: "smart", ref: { kind: "chat", id: "s1", title: "Trip plan" }, cost: 3 });
    expect(items.items.every((i: { userId?: string }) => i.userId === undefined)).toBe(true);

    // The member sees only their own; no org view.
    const mine = (await t.app.inject({ method: "GET", url: "/v1/usage?range=7d", headers: member.headers })).json();
    expect(mine.totals.cost).toBeCloseTo(2.25, 4);
    expect((await t.app.inject({ method: "GET", url: "/v1/orgs/current/usage", headers: member.headers })).statusCode).toBe(403);
    expect((await t.app.inject({ method: "GET", url: "/v1/orgs/current/usage", headers: outsider.headers })).statusCode).toBe(403);

    // The owner sees everyone in the org (not the outsider) and can open a member.
    const ov = (await t.app.inject({ method: "GET", url: "/v1/orgs/current/usage?range=30d", headers: owner.headers })).json();
    expect(ov.totals.cost).toBeCloseTo(7.5504, 4);
    expect(ov.members.map((p: { userId: string }) => p.userId)).toEqual([o, m]);
    expect(ov.members[1]).toMatchObject({ kind: "person", role: "member", cost: 2.25, byCategory: { chat: 2.25 } });
    const one = await t.app.inject({ method: "GET", url: `/v1/orgs/current/usage/members/${m}?range=30d`, headers: owner.headers });
    expect(one.json()).toMatchObject({ totals: { cost: 2.25 }, member: { userId: m } });
    expect((await t.app.inject({ method: "GET", url: `/v1/orgs/current/usage/members/${x}`, headers: owner.headers })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: `/v1/orgs/current/usage/items?member=${x}`, headers: owner.headers })).statusCode).toBe(404);
    const oi = (await t.app.inject({ method: "GET", url: `/v1/orgs/current/usage/items?range=30d&member=${m}`, headers: owner.headers })).json();
    expect(oi.items).toEqual([expect.objectContaining({ userId: m, cost: 2.25 })]);

    // A suspended (former) member is no longer in the org's views: their personal use after leaving is theirs.
    await t.ctx.db.update(memberships).set({ status: "suspended" }).where(eq(memberships.userId, m));
    const gone = (await t.app.inject({ method: "GET", url: "/v1/orgs/current/usage?range=30d", headers: owner.headers })).json();
    expect(gone.members.map((p: { userId: string }) => p.userId)).toEqual([o]);
    expect((await t.app.inject({ method: "GET", url: `/v1/orgs/current/usage/members/${m}`, headers: owner.headers })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: `/v1/orgs/current/usage/items?member=${m}`, headers: owner.headers })).statusCode).toBe(404);
    await t.ctx.db.update(memberships).set({ status: "active" }).where(eq(memberships.userId, m));

    // last_month is empty; deleting the chat keeps its cost (untitled).
    expect((await t.app.inject({ method: "GET", url: "/v1/usage?range=last_month", headers: owner.headers })).json().totals.cost).toBe(0);
    await t.ctx.db.delete(chatSessions).where(eq(chatSessions.id, "s1"));
    const after = (await t.app.inject({ method: "GET", url: "/v1/usage?range=7d", headers: owner.headers })).json();
    expect(after.top.chats[0]).toMatchObject({ id: "s1", title: null });
  });
  it("a read shortly after a run shows the run's spend (the copy is at most 10 s old, not a minute)", async () => {
    const u = await signup(t);
    const id = u.auth.user.id;
    spend = [];
    await syncUsage(t.ctx); // a copy just happened, before the run's spend logs existed
    t.clock.advance(15_000);
    spend = [row("fresh1", id, "gemini-3.8-flash", 100_000, 180_000, { session_id: "h9", startTime: new Date(t.clock.now() - 5_000).toISOString() })];
    const r = (await t.app.inject({ method: "GET", url: "/v1/usage?range=7d", headers: u.headers })).json();
    expect(r.totals.cost).toBeGreaterThan(0);
  });
  it("a busy day whose whole read fails is read per person; an unreadable person is skipped with an error and the cursor moves", async () => {
    const a = (await signup(t)).auth.user.id, b = (await signup(t)).auth.user.id;
    spend = [];
    await syncUsage(t.ctx);
    t.clock.advance(60_000);
    const at = new Date(t.clock.now() - 5_000).toISOString();
    spend = [row("busy-a", a, "gemini-3.8-flash", 100_000, 180_000, { startTime: at }), row("busy-b", b, "gemini-3.8-flash", 100_000, 180_000, { startTime: at })];
    spendFail = "window";
    expect(await syncUsage(t.ctx)).toBe(2);
    await syncUsage(t.ctx); // re-read: idempotent, no double count
    expect((await t.ctx.db.select().from(usageEvents).where(eq(usageEvents.id, "litellm:busy-a"))).length).toBe(1);
    // one person's read keeps failing: others copied, error logged, cursor advances
    t.clock.advance(60_000);
    const at2 = new Date(t.clock.now() - 5_000).toISOString();
    spend = [row("skip-a", a, "gemini-3.8-flash", 1, 1, { startTime: at2 }), row("skip-b", b, "gemini-3.8-flash", 1, 1, { startTime: at2 })];
    spendFail = "user"; failUser = a;
    await syncUsage(t.ctx);
    expect(t.logs.some((l) => l.includes("usage-sync skipped"))).toBe(true);
    expect((await t.ctx.db.select().from(usageEvents).where(eq(usageEvents.id, "litellm:skip-b"))).length).toBe(1);
    const cursor = (await t.ctx.db.select().from(usageSync))[0]!.cursor.getTime();
    expect(cursor).toBe(t.clock.now());
    // proxy down: throws, the cursor does not move
    t.clock.advance(60_000);
    spendFail = "all";
    await expect(syncUsage(t.ctx)).rejects.toThrow();
    expect((await t.ctx.db.select().from(usageSync))[0]!.cursor.getTime()).toBe(cursor);
    spendFail = "";
  });

  it("a deleted account's spend logs are not copied again (its users row is a tombstone)", async () => {
    const live = (await signup(t)).auth.user.id, gone = (await signup(t)).auth.user.id;
    await t.ctx.db.update(users).set({ email: `deleted-${gone}@deleted.invalid`, name: "Deleted account" }).where(eq(users.id, gone));
    spend = [];
    await syncUsage(t.ctx);
    t.clock.advance(60_000);
    const at = new Date(t.clock.now() - 5_000).toISOString();
    spend = [row("tomb-live", live, "gemini-3.8-flash", 1, 1, { startTime: at }), row("tomb-gone", gone, "gemini-3.8-flash", 1, 1, { startTime: at })];
    expect(await syncUsage(t.ctx)).toBe(1);
    expect(await t.ctx.db.select().from(usageEvents).where(eq(usageEvents.userId, gone))).toHaveLength(0);
    spend = [];
  });
});
