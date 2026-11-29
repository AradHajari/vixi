// Lane B2: the automation run lifecycle on a REAL BullMQ queue (fire job → wake → vixiauto_<runId> session with the
// banner → watcher report → next job), quiet-hours hold + digest release, device presence triggers, connection
// events, smart sources, and server event reminders that skip phones with local reminders.
import { Queue } from "bullmq";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { automationRuns, automations, conditionState, devices, pushTokens, timeSettings } from "../src/db/schema";
import { emitSlackEvent } from "../src/integrations/hooks";
import { CHANNEL_PREFIX } from "../src/lib/events";
import * as auto from "../src/services/automations";
import { AUTOMATION_QUEUE, configureAutomations, fireJobId, startAutomationWorker } from "../src/services/automations/engine";
import { knowledgeEventKind } from "../src/services/automations/connection-events";
import { pollOne } from "../src/services/automations/pollers";
import { connectionUrl, UnsupportedSource } from "../src/services/automations/smart-sources";
import type { PushMessage } from "../src/services/notify";
import { edgeHeaders, grantPlan, instanceToken, instHeaders, json, makeApp, REDIS_URL, signup, type TestApp } from "./helpers";

let t: TestApp;
let worker: { close(): Promise<void> };
let queue: Queue;
let qconn: Redis;
const prefix = `b2test-${randomBytes(4).toString("hex")}`;
const pushes: PushMessage[] = [];
const edgeCalls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
const expoBodies: Array<Array<{ to: string; title: string }>> = [];

beforeAll(async () => {
  t = await makeApp({
    fetch: async (url, init) => {
      if (url.startsWith("https://edge.test/")) {
        const body = init.body ? JSON.parse(String(init.body)) : null;
        edgeCalls.push({ url, body });
        if (url.includes("/u/hermes-cloud/work/ready")) return json(200, {});
        if (url.endsWith("/u/api/sessions")) return json(200, { id: body.id });
        if (url.includes("/chat/stream")) return new Response("data: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      if (url.startsWith("https://exp.host/")) {
        const msgs = JSON.parse(String(init.body)) as Array<{ to: string; title: string }>;
        expoBodies.push(msgs);
        return json(200, { data: msgs.map(() => ({ status: "ok", id: "r" })) });
      }
      return json(404, {});
    },
  });
  configureAutomations(t.ctx, { prefix });
  auto.wireAutomations();
  auto.setAutomationPush(async (_c, m) => { pushes.push(m); });
  auto.setTurnEndGrace(10 * 60_000);
  worker = startAutomationWorker(t.ctx, { concurrency: 2 });
  qconn = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
  queue = new Queue(AUTOMATION_QUEUE, { connection: qconn, prefix });
});
afterAll(async () => {
  auto.setAutomationPush(null);
  await worker.close();
  await queue.obliterate({ force: true }).catch(() => undefined);
  await queue.close(); qconn.disconnect();
  await t?.close();
});
beforeEach(() => { pushes.length = 0; edgeCalls.length = 0; expoBodies.length = 0; });

const post = (url: string, headers: Record<string, string>, payload: unknown) => t.app.inject({ method: "POST", url, headers, payload: payload as object });
async function until<T>(f: () => Promise<T | null | undefined | false>, ms = 10_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
}
const runRow = (id: string) => t.ctx.db.select().from(automationRuns).where(eq(automationRuns.id, id)).then((r) => r[0]);
const runsOf = (automationId: string) => t.ctx.db.select().from(automationRuns).where(eq(automationRuns.automationId, automationId));

describe("run lifecycle on BullMQ", () => {
  it("every → fire job → session vixiauto_<runId> + banner → report ok → next job; silent no push; needs_input push", async () => {
    const s = await signup(t);
    await grantPlan(t, s.auth.user.id, "pro");
    const a = (await post("/v1/automations", s.headers, { name: "Inbox sweep", kind: "agent", trigger: { type: "every", minutes: 10 }, action: { prompt: "Sweep my inbox", silentOk: true } })).json();
    const first = Date.parse(a.nextRunAt);
    const job = await until(() => queue.getJob(fireJobId(a.id, first)));
    expect(await job.isDelayed()).toBe(true);
    // Time passes: the job comes due (promote = BullMQ moves it to wait now; the fake clock says it's time).
    t.clock.set(new Date(first).toISOString());
    await job.promote();
    const run = await until(async () => (await runsOf(a.id)).find((r) => r.status === "running"));
    const create = edgeCalls.find((c) => c.url.endsWith("/u/api/sessions"))!;
    expect(create.body).toMatchObject({ id: `vixiauto_${run.id}`, source: "automation", automationId: a.id, runId: run.id });
    const chat = edgeCalls.find((c) => c.url.includes("/chat/stream"))!;
    expect(String(chat.body!.message)).toMatch(new RegExp(`^\\[Vixi automation: Inbox sweep · run ${run.id}\\] Trigger: schedule\\..*<<<TRIGGER_DATA\n\\{.*"source":"schedule".*\nTRIGGER_DATA>>>`, "s"));
    expect(run.sessionId).toBe(`vixiauto_${run.id}`);
    // Next occurrence is already queued as its own delayed job.
    const [row] = await t.ctx.db.select().from(automations).where(eq(automations.id, a.id));
    expect(row!.nextRunAt!.getTime()).toBe(first + 10 * 60_000);
    expect(await (await until(() => queue.getJob(fireJobId(a.id, first + 10 * 60_000))))!.isDelayed()).toBe(true);

    const inst = instHeaders(instanceToken(t, s.auth.user.id));
    expect((await post(`/internal/instance/automations/runs/${run.id}`, inst, { status: "ok", summary: "2 emails need you" })).statusCode).toBe(200);
    expect(pushes).toEqual([expect.objectContaining({ title: "Inbox sweep", body: "2 emails need you", kind: "automation_done" })]);

    // silent → no push (manual runs; clock back so the user's access token is still fresh)
    t.clock.set(new Date(first - 10 * 60_000).toISOString());
    pushes.length = 0;
    const r2res = await post(`/v1/automations/${a.id}/run`, s.headers, {});
    expect(r2res.statusCode, r2res.body).toBe(202);
    const r2 = r2res.json();
    await until(async () => (await runRow(r2.id))?.status === "running");
    await post(`/internal/instance/automations/runs/${r2.id}`, inst, { status: "silent" });
    expect((await runRow(r2.id))!.status).toBe("silent");
    expect(pushes).toHaveLength(0);

    // needs_input → push
    const r3 = (await post(`/v1/automations/${a.id}/run`, s.headers, {})).json();
    await until(async () => (await runRow(r3.id))?.status === "running");
    await post(`/internal/instance/automations/runs/${r3.id}`, inst, { status: "needs_input", summary: "Which account?" });
    expect(pushes).toEqual([expect.objectContaining({ kind: "automation_needs_input", body: "Vixi needs you: Which account?" })]);
  });

  it("reminder kind pushes without waking anything", async () => {
    const s = await signup(t);
    const wakes = t.driver.services.size;
    const a = (await post("/v1/automations", s.headers, { name: "Stretch", kind: "reminder", trigger: { type: "every", minutes: 60 }, action: { text: "Stand up and stretch" } })).json();
    const r = (await post(`/v1/automations/${a.id}/run`, s.headers, {})).json();
    await until(async () => (await runRow(r.id))?.status === "ok");
    expect(pushes).toEqual([expect.objectContaining({ title: "Stretch", body: "Stand up and stretch", kind: "automation_reminder" })]);
    expect(edgeCalls).toHaveLength(0);
    expect(t.driver.services.size).toBe(wakes);
  });
});

describe("quiet hours", () => {
  it("holds result pushes, releases one digest at the window's end; needs_input still goes out", async () => {
    t.clock.set("2026-10-20T12:00:00Z");
    const s = await signup(t);
    const userId = s.auth.user.id;
    await grantPlan(t, userId, "pro");
    // 12:00 UTC now; quiet 11:00–13:00 (stored through lane A's settings route: the new CalendarSettings field).
    expect((await t.app.inject({ method: "PATCH", url: "/v1/calendar/settings", headers: s.headers, payload: { quietHours: { start: "11:00", end: "13:00" } } })).statusCode).toBe(200);
    const [ts] = await t.ctx.db.select().from(timeSettings).where(eq(timeSettings.userId, userId));
    expect(ts!.data).toMatchObject({ quietHours: { start: "11:00", end: "13:00" } });
    t.clock.set("2026-10-20T12:00:00Z");
    const inst = instHeaders(instanceToken(t, userId));
    const mk = async (name: string) => (await post("/v1/automations", s.headers, { name, kind: "agent", trigger: { type: "cron", cron: "0 8 * * *", tz: "UTC" }, action: { prompt: "x" } })).json();
    const a1 = await mk("News"), a2 = await mk("Prices");
    const finish = async (id: string, status: string, summary: string) => {
      const res = await post(`/v1/automations/${id}/run`, s.headers, {});
      expect(res.statusCode, res.body).toBe(202);
      const r = res.json();
      await until(async () => (await runRow(r.id))?.status === "running");
      await post(`/internal/instance/automations/runs/${r.id}`, inst, { status, summary });
    };
    await finish(a1.id, "ok", "3 new stories");
    await finish(a2.id, "ok", "Price dropped");
    expect(pushes).toHaveLength(0);
    const end = Date.parse("2026-10-20T13:00:00Z");
    const rel = await until(() => queue.getJob(`quiet:${userId}:${end}`));
    expect(await rel.isDelayed()).toBe(true);
    await finish(a1.id, "needs_input", "Pick one");
    expect(pushes).toEqual([expect.objectContaining({ kind: "automation_needs_input" })]);
    pushes.length = 0;

    // Still quiet: release postpones, sends nothing.
    expect(await auto.releaseHeld(t.ctx, userId)).toBe(0);
    expect(pushes).toHaveLength(0);
    // Window over: the release job's handler sends ONE digest.
    t.clock.set(new Date(end + 30_000).toISOString());
    await rel.promote();
    await until(async () => pushes.length > 0);
    expect(pushes).toEqual([expect.objectContaining({ userId, title: "Vixi AI", body: "While you were away: 2 automation results", kind: "automation_digest" })]);
    expect((pushes[0]!.data as { names: string[] }).names.sort()).toEqual(["News", "Prices"]);
    expect(await auto.releaseHeld(t.ctx, userId)).toBe(0); // nothing left

    // One held push is delivered as itself (minutely sweep path).
    pushes.length = 0;
    t.clock.set("2026-10-20T12:10:00Z"); // quiet again (access token still fresh)
    await finish(a2.id, "ok", "Back in stock");
    expect(pushes).toHaveLength(0);
    t.clock.set("2026-10-20T13:01:00Z");
    // Held pushes of other apps on this Redis (the shared namespace, an interrupted earlier run) are not this app's.
    const shared = `${CHANNEL_PREFIX}:auto-held-users`, stranger = `stranger-${randomBytes(4).toString("hex")}`;
    await qconn.multi().zadd(shared, end, stranger).rpush(`${CHANNEL_PREFIX}:auto-held:${stranger}`, JSON.stringify({ userId: stranger, title: "x", body: "y" })).exec();
    try { expect(await auto.releaseDue(t.ctx)).toBe(1); } finally { await qconn.multi().zrem(shared, stranger).del(`${CHANNEL_PREFIX}:auto-held:${stranger}`).exec(); }
    expect(pushes).toEqual([expect.objectContaining({ title: "Prices", body: "Back in stock", kind: "automation_done" })]);
  });
});

describe("device triggers", () => {
  it("online / offline / idle from edge presence", async () => {
    const t0 = Date.parse("2026-10-22T09:00:00Z");
    t.clock.set(new Date(t0).toISOString());
    const s = await signup(t);
    const deviceId = s.auth.device.id;
    const mk = async (on: string) => (await post("/v1/automations", s.headers, { name: `dev ${on}`, kind: "reminder", trigger: { type: "device", on }, action: { text: `device ${on}` } })).json();
    const on = await mk("online"), off = await mk("offline"), idle = await mk("idle");
    const seen = (foreground: boolean) => post("/internal/edge/seen", edgeHeaders, { userId: s.auth.user.id, deviceId, foreground });
    expect((await seen(true)).statusCode).toBe(204); // live already (signup just saw it): no event, state recorded
    expect(await runsOf(on.id)).toHaveLength(0);
    // Socket gone: no seen for 11 minutes → offline.
    t.clock.advance(11 * 60_000);
    expect(await auto.sweepDevices(t.ctx)).toBe(1);
    const [r] = await runsOf(off.id);
    expect(r!.reason).toMatchObject({ source: "device", kind: "offline", data: { deviceId, name: "Test phone", os: "ios" } });
    // Back: online.
    t.clock.advance(60_000);
    await seen(false);
    expect((await runsOf(on.id))[0]!.reason).toMatchObject({ kind: "online", data: { deviceId } });
    // Connected (heartbeats) but no foreground for 30 min → idle.
    for (let i = 0; i < 8; i++) { t.clock.advance(4 * 60_000); await seen(false); }
    expect(await auto.sweepDevices(t.ctx)).toBe(1);
    expect((await runsOf(idle.id))[0]!.reason).toMatchObject({ kind: "idle" });
    // Foreground again → online again.
    await seen(true);
    expect(await runsOf(on.id)).toHaveLength(2);
  });
});

describe("connection events + smart sources", () => {
  it("Slack event of a mapped user fires a connection_event automation (filter on payload)", async () => {
    const s = await signup(t);
    const a = (await post("/v1/automations", s.headers, { name: "Slack ping", kind: "reminder", trigger: { type: "connection_event", connection: "slack", event: "mention", filter: { channel: "C1" } }, action: { text: "pinged" } })).json();
    const ev = { orgId: "00000000-0000-0000-0000-000000000000", teamId: "T1", event: "mention" as const, userId: s.auth.user.id, slackUserId: "U1", text: "hey", ts: "1.1", threadTs: null };
    await emitSlackEvent(t.ctx, { ...ev, channel: "C2", raw: { event_id: "Ev1" } });
    expect(await runsOf(a.id)).toHaveLength(0);
    await emitSlackEvent(t.ctx, { ...ev, channel: "C1", raw: { event_id: "Ev2" } });
    await emitSlackEvent(t.ctx, { ...ev, channel: "C1", raw: { event_id: "Ev2" } }); // Slack retry: deduped
    const runs = await runsOf(a.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.reason).toMatchObject({ source: "connection", kind: "mention", data: { connection: "slack", payload: { channel: "C1", text: "hey" } } });
  });

  it("knowledge webhook event names; connection source URLs stay on the provider's API hosts", () => {
    expect(knowledgeEventKind("github", { "x-github-event": "issues", "x-github-delivery": "d1" }, { action: "opened" })).toEqual({ kind: "issues", id: "d1" });
    expect(knowledgeEventKind("linear", {}, { type: "Issue", action: "create" }).kind).toBe("issue.create");
    expect(connectionUrl("github", "/repos/a/b/pulls?state=open")).toBe("https://api.github.com/repos/a/b/pulls?state=open");
    expect(connectionUrl("google", "https://gmail.googleapis.com/gmail/v1/users/me/messages?q=is:unread")).toMatch(/^https:\/\/gmail\.googleapis\.com\//);
    expect(connectionUrl("microsoft", "/me/messages")).toBe("https://graph.microsoft.com/v1.0/me/messages");
    expect(() => connectionUrl("github", "https://evil.example/steal")).toThrow(UnsupportedSource);
    expect(() => connectionUrl("github", "http://api.github.com/x")).toThrow(UnsupportedSource);
    expect(() => connectionUrl("nope", "/x")).toThrow(UnsupportedSource);
  });

  it("smart check on a search source pauses with a clear message", async () => {
    const s = await signup(t);
    await grantPlan(t, s.auth.user.id, "pro");
    const a = (await post("/v1/automations", s.headers, { name: "Search watch", kind: "agent", trigger: { type: "smart", condition: "a new M5 MacBook is announced", source: { kind: "search", query: "M5 MacBook" }, everyMin: 60 }, action: { prompt: "tell me" } })).json();
    expect(await pollOne(t.ctx, a.id)).toBe("failed");
    const [row] = await t.ctx.db.select().from(automations).where(eq(automations.id, a.id));
    expect(row!.state).toBe("paused");
    expect(row!.error).toMatch(/search API/);
    await t.ctx.db.delete(conditionState).where(eq(conditionState.automationId, a.id));
  });
});

describe("event reminders", () => {
  it("pushes event_reminder only to devices without local reminders", async () => {
    t.clock.set("2026-10-23T09:00:00Z");
    const s = await signup(t);
    const userId = s.auth.user.id;
    // Phone (lane F build): schedules reminders itself.
    const phoneTok = `ExponentPushToken[${randomBytes(8).toString("hex")}]`;
    expect((await post(`/v1/devices/${s.auth.device.id}/push-token`, s.headers, { token: phoneTok, provider: "expo", localEventReminders: true })).statusCode).toBe(204);
    const [pt] = await t.ctx.db.select().from(pushTokens).where(eq(pushTokens.deviceId, s.auth.device.id));
    expect(pt!.localEventReminders).toBe(true);
    // Older device without the flag.
    const [d2] = await t.ctx.db.insert(devices).values({ userId, name: "Old phone", platform: "android", publicKey: "k", createdAt: new Date(t.clock.now()) }).returning();
    const oldTok = `ExponentPushToken[${randomBytes(8).toString("hex")}]`;
    await t.ctx.db.insert(pushTokens).values({ deviceId: d2!.id, userId, provider: "expo", token: oldTok });
    expect((await post("/v1/calendar/events", s.headers, { title: "Dentist", start: "2026-10-23T09:10:00Z", end: "2026-10-23T09:40:00Z" })).statusCode).toBe(201);

    expect(await auto.sendEventReminders(t.ctx)).toBe(1); // 10 min default reminder is due now
    expect(expoBodies.flat().map((m) => m.to)).toEqual([oldTok]);
    expect(expoBodies.flat()[0]!.title).toBe("Dentist");
    expect(await auto.sendEventReminders(t.ctx)).toBe(0); // once
    // Settings off → none.
    await t.app.inject({ method: "PATCH", url: "/v1/calendar/settings", headers: s.headers, payload: { eventReminderPush: false } });
    await post("/v1/calendar/events", s.headers, { title: "Later", start: "2026-10-23T09:10:00Z", end: "2026-10-23T09:20:00Z" });
    expect(await auto.sendEventReminders(t.ctx)).toBe(0);
    // Unchanged phone flag survives a token refresh without the field.
    await post(`/v1/devices/${s.auth.device.id}/push-token`, s.headers, { token: phoneTok, provider: "expo" });
    expect((await t.ctx.db.select().from(pushTokens).where(and(eq(pushTokens.deviceId, s.auth.device.id))))[0]!.localEventReminders).toBe(true);
  });
});
