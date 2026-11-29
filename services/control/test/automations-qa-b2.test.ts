// QA batch 2 "automations-backend": plan limit on re-activation (047), invalid triggers 400 (048), non-uuid ids 404 (049),
// webhook x-request-id dedupe (051), ask marker (052), paused one-shot resume (053), queued one-shot stays active (054),
// cancel clears the busy error (056), updatedAt on finish (059), reminder sweep catch-up (058).
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { automationRuns, automations, devices, pushTokens } from "../src/db/schema";
import { atCapacity } from "../src/lib/errors";
import * as auto from "../src/services/automations";
import { configureAutomations, inlineJobs } from "../src/services/automations/engine";
import { setEventReminderPush } from "../src/services/automations/event-reminders";
import type { PushMessage } from "../src/services/notify";
import { json, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
const pushes: PushMessage[] = [];

beforeAll(async () => {
  t = await makeApp({
    fetch: async (url, init) => {
      if (url.startsWith("https://edge.test/")) {
        if (url.includes("/u/hermes-cloud/work/ready")) return json(200, {});
        if (url.endsWith("/u/api/sessions")) return json(200, { id: `sess-${Math.random()}` });
        if (url.includes("/chat/stream")) return new Response("data: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      void init;
      return json(404, {});
    },
  });
  configureAutomations(t.ctx, { inline: true });
  auto.setAutomationPush(async (_c, m) => { pushes.push(m); });
  auto.setTurnEndGrace(10 * 60_000);
});
afterAll(async () => { auto.setAutomationPush(null); setEventReminderPush(null); await t?.close(); });
beforeEach(() => { inlineJobs.length = 0; pushes.length = 0; });

const post = (url: string, headers: Record<string, string>, payload: unknown) => t.app.inject({ method: "POST", url, headers, payload: payload as object });
const patch = (url: string, headers: Record<string, string>, payload: unknown) => t.app.inject({ method: "PATCH", url, headers, payload: payload as object });
const get = (url: string, headers: Record<string, string>) => t.app.inject({ method: "GET", url, headers });
async function drainRuns() {
  for (let i = 0; i < 20; i++) {
    const j = inlineJobs.findIndex((x) => x.name === "run");
    if (j < 0) return;
    const [job] = inlineJobs.splice(j, 1);
    await auto.executeRun(t.ctx, String(job!.data.runId));
  }
}
const at = (minFromNow: number) => new Date(t.clock.now() + minFromNow * 60_000).toISOString();
const reminder = (over: Record<string, unknown> = {}) => ({ name: "Water plants", kind: "reminder", trigger: { type: "at", at: at(10) }, action: { text: "Water the plants" }, ...over });
const row = async (id: string) => (await t.ctx.db.select().from(automations).where(eq(automations.id, id)))[0]!;
const runsOf = (id: string) => t.ctx.db.select().from(automationRuns).where(eq(automationRuns.automationId, id));

describe("QA-047 re-activating a done automation counts against the plan", () => {
  it("PATCHing the trigger of a done one at the Free limit is refused", async () => {
    const s = await signup(t);
    const first = (await post("/v1/automations", s.headers, reminder({ trigger: { type: "at", at: at(1) } }))).json();
    for (let i = 0; i < 4; i++) expect((await post("/v1/automations", s.headers, reminder({ name: `C${i}`, trigger: { type: "cron", cron: "0 12 * * *" } }))).statusCode).toBe(201);
    t.clock.advance(2 * 60_000);
    await auto.fireScheduled(t.ctx, first.id, Date.parse(first.nextRunAt));
    await drainRuns();
    expect((await row(first.id)).state).toBe("done");
    expect((await post("/v1/automations", s.headers, reminder({ name: "C5", trigger: { type: "cron", cron: "30 12 * * *" } }))).statusCode).toBe(201); // 5 active
    const r = await patch(`/v1/automations/${first.id}`, s.headers, { trigger: { type: "cron", cron: "30 12 * * *" } });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe("upgrade_required");
    expect((await row(first.id)).state).toBe("done");
  });
});

describe("QA-048 / QA-049 validation", () => {
  it("invalid rrules answer 400 with a plain message", async () => {
    const s = await signup(t);
    for (const rrule of ["garbage", "FREQ=WEEKLY;BYDAY=XX", "FREQ=DAILY;UNTIL=notadate", "FREQ=SECONDLY"]) {
      const r = await post("/v1/automations", s.headers, reminder({ trigger: { type: "rrule", rrule, dtstart: at(0) } }));
      expect(r.statusCode, rrule).toBe(400);
      expect(r.json().error.code).toBe("invalid");
    }
    expect((await post("/v1/automations", s.headers, reminder({ trigger: { type: "rrule", rrule: "FREQ=SECONDLY", dtstart: at(0) } }))).json().error.message).toMatch(/FREQ=SECONDLY/);
    const ok = (await post("/v1/automations", s.headers, reminder())).json();
    expect((await patch(`/v1/automations/${ok.id}`, s.headers, { trigger: { type: "rrule", rrule: "garbage", dtstart: at(0) } })).statusCode).toBe(400);
  });
  it("non-uuid ids are 404", async () => {
    const s = await signup(t);
    const ok = (await post("/v1/automations", s.headers, reminder())).json();
    for (const f of [get("/v1/automations/not-a-uuid", s.headers), patch("/v1/automations/not-a-uuid", s.headers, { name: "x" }), post("/v1/automations/not-a-uuid/run", s.headers, {}),
      get("/v1/automations/not-a-uuid/runs", s.headers), post(`/v1/automations/${ok.id}/runs/nope/cancel`, s.headers, {})]) {
      const r = await f;
      expect(r.statusCode).toBe(404);
    }
  });
});

describe("QA-051 webhook dedupe on x-request-id", () => {
  it("the second delivery with the same x-request-id is not accepted", async () => {
    const s = await signup(t);
    const w = (await post("/v1/automations", s.headers, { name: "Hook", kind: "agent", trigger: { type: "webhook" }, action: { prompt: "handle" } })).json();
    const url = new URL(w.webhookUrl).pathname;
    const send = () => t.app.inject({ method: "POST", url, headers: { "x-request-id": "rq-1" }, payload: { a: 1 } });
    expect((await send()).json().accepted).toBe(true);
    expect((await send()).json().accepted).toBe(false);
  });
});

describe("QA-052 summaries carry no approval marker", () => {
  it("finishRun strips [[vixi-ask:key]] from the summary and the push", async () => {
    const s = await signup(t);
    const a = (await post("/v1/automations", s.headers, { name: "Inv", kind: "agent", trigger: { type: "at", at: at(1) }, action: { prompt: "invite" } })).json();
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers, {})).json();
    await drainRuns();
    await auto.finishRun(t.ctx, run.id, { status: "needs_input", summary: "[[vixi-ask:send_as_you]] Invite Sam to lunch?" });
    expect((await runsOf(a.id))[0]!.summary).toBe("Invite Sam to lunch?");
    expect(pushes.at(-1)!.body).toBe("Vixi needs you: Invite Sam to lunch?");
  });
});

describe("QA-053 resuming a paused one-time automation", () => {
  it("catches up once inside the 12 h window", async () => {
    const s = await signup(t);
    const a = (await post("/v1/automations", s.headers, reminder({ trigger: { type: "at", at: at(2) } }))).json();
    await post(`/v1/automations/${a.id}/pause`, s.headers, {});
    t.clock.advance(5 * 60_000);
    const r = await post(`/v1/automations/${a.id}/resume`, s.headers, {});
    expect(r.statusCode).toBe(200);
    await drainRuns();
    const runs = await runsOf(a.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe("ok");
    expect((await row(a.id)).state).toBe("done");
  });
  it("leaves a visible missed run beyond the window", async () => {
    const s = await signup(t);
    const a = (await post("/v1/automations", s.headers, reminder({ trigger: { type: "at", at: at(2) } }))).json();
    await post(`/v1/automations/${a.id}/pause`, s.headers, {});
    t.clock.advance(13 * 3600_000);
    await auto.setPaused(t.ctx, s.auth.user.id, a.id, false, { actor: "user" }); // direct: the access token expired with the clock jump
    await drainRuns();
    expect((await runsOf(a.id)).map((x) => x.status)).toEqual(["missed"]);
  });
});

describe("QA-054 / QA-056 / QA-059 run lifecycle", () => {
  it("a one-shot agent run waiting for capacity keeps the automation active, retries on the line's ETA, and cancel clears the error", async () => {
    const s = await signup(t);
    const a = (await post("/v1/automations", s.headers, { name: "Later", kind: "agent", trigger: { type: "at", at: at(1) }, action: { prompt: "do it" } })).json();
    const spy = vi.spyOn(t.ctx.orchestrator, "wake").mockRejectedValue(atCapacity(45));
    try {
      t.clock.advance(2 * 60_000);
      await auto.fireScheduled(t.ctx, a.id, Date.parse(a.nextRunAt));
      await drainRuns();
      let runs = await runsOf(a.id);
      expect(runs[0]!.status).toBe("queued");
      expect(runs[0]!.error).toMatch(/busy/);
      expect((await row(a.id)).state).toBe("active"); // not Done while its run waits
      const retry = inlineJobs.find((j) => j.name === "run");
      expect(retry!.delay).toBe(45_000); // the line's own ETA, not the 5-30 min outage backoff
      const c = await post(`/v1/automations/${a.id}/runs/${runs[0]!.id}/cancel`, s.headers, {});
      expect(c.json()).toMatchObject({ status: "cancelled", error: null });
      runs = await runsOf(a.id);
      expect(runs[0]!.error).toBeNull();
      expect((await row(a.id)).state).toBe("done"); // settled once the run ended
    } finally { spy.mockRestore(); }
  });
  it("a finished reminder bumps updatedAt", async () => {
    const s = await signup(t);
    const a = (await post("/v1/automations", s.headers, reminder({ trigger: { type: "at", at: at(1) } }))).json();
    t.clock.advance(3 * 60_000);
    await auto.fireScheduled(t.ctx, a.id, Date.parse(a.nextRunAt));
    await drainRuns();
    const r = await row(a.id);
    expect(r.state).toBe("done");
    expect(r.updatedAt.getTime()).toBeGreaterThan(Date.parse(a.createdAt));
  });
});

describe("QA-058 event reminder sweep catches up", () => {
  it("a late tick still pushes a reminder that fell before the 90 s window", async () => {
    t.clock.set("2026-10-23T09:00:00Z");
    const s = await signup(t);
    const [d] = await t.ctx.db.insert(devices).values({ userId: s.auth.user.id, name: "Web", platform: "web", publicKey: "k", createdAt: new Date(t.clock.now()) }).returning();
    await t.ctx.db.insert(pushTokens).values({ deviceId: d!.id, userId: s.auth.user.id, provider: "webpush", token: `wp-${Math.random()}` });
    const seen: PushMessage[] = [];
    setEventReminderPush(async (_c, m) => { seen.push(m); });
    await auto.sendEventReminders(t.ctx); // a sweep ran at 09:00
    expect((await post("/v1/calendar/events", s.headers, { title: "Standup", start: "2026-10-23T09:12:00Z", end: "2026-10-23T09:30:00Z" })).statusCode).toBe(201);
    t.clock.set("2026-10-23T09:05:00Z");
    await auto.sendEventReminders(t.ctx);   // not due yet (due 09:02? no: 09:12 - 10 min = 09:02 -> due)
    expect(seen.filter((m) => m.title === "Standup")).toHaveLength(1);
  });
});
