// Lane B automations against a real DB: CRUD + plan limits, reminder fast path, missed runs, agent runs through a fake
// edge, watcher reports, router gates (cooldown, loop guard), webhook trigger, legacy import, occurrences, from-run.
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { automationRuns, automations } from "../src/db/schema";
import * as auto from "../src/services/automations";
import { configureAutomations, inlineJobs } from "../src/services/automations/engine";
import { emitPersonal } from "../src/services/automations/router";
import type { PushMessage } from "../src/services/notify";
import { grantPlan, instanceToken, instHeaders, json, listen, makeApp, signup, type TestApp } from "./helpers";
import { hmac } from "../src/lib/crypto";

let t: TestApp;
const pushes: PushMessage[] = [];
const edgeCalls: Array<{ url: string; body: unknown }> = [];

beforeAll(async () => {
  t = await makeApp({
    fetch: async (url, init) => {
      if (url.startsWith("https://edge.test/")) {
        edgeCalls.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
        if (url.includes("/u/hermes-cloud/work/ready")) return json(200, { inOrg: false });
        if (url.endsWith("/u/api/sessions")) return json(200, { id: `sess-${edgeCalls.length}` });
        if (url.includes("/chat/stream")) return new Response("data: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return json(404, {});
    },
  });
  configureAutomations(t.ctx, { inline: true });
  auto.setAutomationPush(async (_c, m) => { pushes.push(m); });
  auto.setTurnEndGrace(10 * 60_000);
});
afterAll(async () => { auto.setAutomationPush(null); await t?.close(); });
beforeEach(() => { inlineJobs.length = 0; pushes.length = 0; edgeCalls.length = 0; });

const post = (url: string, headers: Record<string, string>, payload: unknown) => t.app.inject({ method: "POST", url, headers, payload: payload as object });
async function drainRuns() {
  for (let i = 0; i < 20; i++) {
    const j = inlineJobs.findIndex((x) => x.name === "run");
    if (j < 0) return;
    const [job] = inlineJobs.splice(j, 1);
    await auto.executeRun(t.ctx, String(job!.data.runId));
  }
}
const reminder = (over: Record<string, unknown> = {}) => ({ name: "Water plants", kind: "reminder", trigger: { type: "at", at: new Date(t.clock.now() + 10 * 60_000).toISOString() }, action: { text: "Water the plants" }, ...over });

describe("CRUD + limits", () => {
  it("creates with next run, trigger text and a fire job; webhook gets a URL once", async () => {
    const s = await signup(t);
    const r = await post("/v1/automations", s.headers, { name: "Brief", kind: "agent", trigger: { type: "cron", cron: "0 8 * * *", tz: "UTC" }, action: { prompt: "Brief me" } });
    expect(r.statusCode).toBe(201);
    const a = r.json();
    expect(a).toMatchObject({ state: "active", triggerText: "Every day at 8 am", showOnCalendar: true, nextRunAt: "2026-10-16T08:00:00.000Z" });
    expect(inlineJobs.find((j) => j.name === "fire")?.jobId).toBe(`auto:${a.id}:${Date.parse(a.nextRunAt)}`);
    const w = (await post("/v1/automations", s.headers, { name: "Hook", kind: "agent", trigger: { type: "webhook" }, action: { prompt: "handle" } })).json();
    expect(w.webhookUrl).toMatch(new RegExp(`^https://api.test/v1/hooks/a/${w.id}/`));
    expect((await t.app.inject({ method: "GET", url: `/v1/automations/${w.id}`, headers: s.headers })).json().webhookUrl).toBeUndefined();
    const list = (await t.app.inject({ method: "GET", url: "/v1/automations", headers: s.headers })).json().automations;
    expect(list).toHaveLength(2);
  });

  it("free plan: 5 active, 60 min minimum; paid lifts both", async () => {
    const s = await signup(t);
    const fast = await post("/v1/automations", s.headers, { name: "Fast", kind: "agent", trigger: { type: "every", minutes: 30 }, action: { prompt: "x" } });
    expect(fast.statusCode).toBe(403);
    expect(fast.json().error.code).toBe("upgrade_required");
    for (let i = 0; i < 5; i++) expect((await post("/v1/automations", s.headers, reminder({ name: `R${i}` }))).statusCode).toBe(201);
    expect((await post("/v1/automations", s.headers, reminder({ name: "R6" }))).statusCode).toBe(403);
    expect((await post("/v1/automations", s.headers, reminder({ name: "R6", paused: true }))).statusCode).toBe(201); // paused doesn't count
    await grantPlan(t, s.auth.user.id, "pro");
    expect((await post("/v1/automations", s.headers, { name: "Fast", kind: "agent", trigger: { type: "every", minutes: 10 }, action: { prompt: "x" } })).statusCode).toBe(201);
  });

  it("validates kind/action and pause/resume/delete", async () => {
    const s = await signup(t);
    expect((await post("/v1/automations", s.headers, { name: "Bad", kind: "agent", trigger: { type: "at", at: "2026-11-01T00:00:00Z" }, action: {} })).statusCode).toBe(400);
    const a = (await post("/v1/automations", s.headers, reminder())).json();
    expect((await post(`/v1/automations/${a.id}/pause`, s.headers, {})).json()).toMatchObject({ state: "paused", nextRunAt: null });
    expect((await post(`/v1/automations/${a.id}/resume`, s.headers, {})).json().state).toBe("active");
    expect((await t.app.inject({ method: "DELETE", url: `/v1/automations/${a.id}`, headers: s.headers })).statusCode).toBe(200);
    expect((await t.app.inject({ method: "GET", url: `/v1/automations/${a.id}`, headers: s.headers })).statusCode).toBe(404);
  });

  it("test: next 5 runs", async () => {
    const s = await signup(t);
    const r = (await post("/v1/automations/test", s.headers, { trigger: { type: "cron", cron: "0 9 * * 1-5", tz: "UTC" } })).json();
    expect(r.ok).toBe(true);
    expect(r.nextRuns).toHaveLength(5);
    expect(r.nextRuns[0]).toBe("2026-10-16T09:00:00.000Z");
  });
});

describe("runs", () => {
  it("reminder: fires at its time without a container, pushes the name as title, one-shot is done", async () => {
    const s = await signup(t);
    const sub = await listen([`hermes:user:${s.auth.user.id}`]);
    try {
      const a = (await post("/v1/automations", s.headers, reminder({ action: { text: "Water the plants", createTodo: true } }))).json();
      t.clock.advance(10 * 60_000);
      const run = await auto.fireScheduled(t.ctx, a.id, Date.parse(a.nextRunAt));
      expect(run?.status).toBe("queued");
      await drainRuns();
      const [r] = await t.ctx.db.select().from(automationRuns).where(eq(automationRuns.automationId, a.id));
      expect(r).toMatchObject({ status: "ok", summary: "Water the plants" });
      expect(pushes).toEqual([expect.objectContaining({ userId: s.auth.user.id, title: "Water plants", body: "Water the plants" })]);
      const [row] = await t.ctx.db.select().from(automations).where(eq(automations.id, a.id));
      expect(row).toMatchObject({ state: "done", nextRunAt: null, runCount: 1, lastStatus: "ok" });
      await sub.waitFor((m) => m.message.includes("\"automation.run\"") && m.message.includes("\"ok\""));
      const todos = (await t.app.inject({ method: "GET", url: "/v1/todos?view=today", headers: s.headers })).json().todos;
      expect(todos.map((x: { title: string }) => x.title)).toContain("Water the plants");
      expect(t.driver.services.size).toBeGreaterThan(0);
      expect(edgeCalls).toHaveLength(0); // no container involved
    } finally { sub.close(); }
  });

  it("skip policy: a fire long after its time is recorded as missed and the next one is planned", async () => {
    const s = await signup(t);
    const a = (await post("/v1/automations", s.headers, { name: "Hourly", kind: "reminder", trigger: { type: "cron", cron: "0 * * * *", tz: "UTC" }, action: { text: "tick" }, catchUp: false })).json();
    t.clock.set(new Date(Date.parse(a.nextRunAt) + 3 * 3600_000).toISOString());
    const run = await auto.fireScheduled(t.ctx, a.id, Date.parse(a.nextRunAt));
    expect(run?.status).toBe("missed");
    const [row] = await t.ctx.db.select().from(automations).where(eq(automations.id, a.id));
    expect(row!.nextRunAt!.getTime()).toBeGreaterThan(t.clock.now());
    expect(await auto.fireScheduled(t.ctx, a.id, Date.parse(a.nextRunAt))).toBeNull(); // stale job ignored
  });

  it("agent: wakes, opens an automation session with the banner, then the watcher's report closes it", async () => {
    const s = await signup(t);
    await grantPlan(t, s.auth.user.id, "pro");
    const a = (await post("/v1/automations", s.headers, { name: "Inbox triage", kind: "agent", trigger: { type: "cron", cron: "0 9 * * *", tz: "UTC" }, action: { prompt: "Triage my inbox", continuity: true } })).json();
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers, {})).json();
    await drainRuns();
    const create = edgeCalls.find((c) => c.url.endsWith("/u/api/sessions"))!;
    expect(create.body).toMatchObject({ source: "automation", automationId: a.id, runId: run.id, metadata: { automationId: a.id, runId: run.id } });
    const chat = edgeCalls.find((c) => c.url.includes("/chat/stream"))!;
    expect((chat.body as { message: string }).message).toMatch(new RegExp(`^\\[Vixi automation: Inbox triage · run ${run.id}\\] Trigger: manual\\..*Previous run: none\\.\\n\\nTriage my inbox\\n\\nTrigger data: .*<<<TRIGGER_DATA\\n\\{.*"source":"manual".*\\nTRIGGER_DATA>>>`, "s"));
    let [r] = await t.ctx.db.select().from(automationRuns).where(eq(automationRuns.id, run.id));
    expect(r).toMatchObject({ status: "running", sessionId: expect.stringMatching(/^sess-/) });
    const tok = instanceToken(t, s.auth.user.id);
    const rep = await post(`/internal/instance/automations/runs/${run.id}`, instHeaders(tok), { status: "ok", summary: "3 emails need you", swarmRunId: "swr_1" });
    expect(rep.statusCode).toBe(200);
    expect(rep.json()).toMatchObject({ status: "ok", summary: "3 emails need you", swarmRunId: "swr_1" });
    expect(pushes.map((p) => p.title)).toEqual(["Inbox triage"]);
    // Second run: continuity passes the previous summary; [SILENT] → silent, no push.
    const run2 = (await post(`/v1/automations/${a.id}/run`, s.headers, {})).json();
    edgeCalls.length = 0; pushes.length = 0;
    await drainRuns();
    expect((edgeCalls.find((c) => c.url.includes("/chat/stream"))!.body as { message: string }).message).toContain("Previous run: 3 emails need you.");
    await post(`/internal/instance/automations/runs/${run2.id}`, instHeaders(tok), { status: "silent", summary: "nothing new" });
    expect(pushes).toHaveLength(0);
    [r] = await t.ctx.db.select().from(automationRuns).where(eq(automationRuns.id, run2.id));
    expect(r!.status).toBe("silent");
    // needs_input pushes "Vixi needs you"; a report for someone else's run is 404.
    const run3 = (await post(`/v1/automations/${a.id}/run`, s.headers, {})).json();
    await drainRuns();
    await post(`/internal/instance/automations/runs/${run3.id}`, instHeaders(tok), { status: "needs_input", summary: "approve the reply" });
    expect(pushes.at(-1)!.body).toContain("Vixi needs you");
    const other = await signup(t);
    expect((await post(`/internal/instance/automations/runs/${run3.id}`, instHeaders(instanceToken(t, other.auth.user.id)), { status: "ok" })).statusCode).toBe(404);
    const runs = (await t.app.inject({ method: "GET", url: `/v1/automations/${a.id}/runs`, headers: s.headers })).json().runs;
    expect(runs.map((x: { status: string }) => x.status)).toEqual(["needs_input", "silent", "ok"]);
  });

  it("run_spec prompt asks for delegate_task with the members", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const r = await post("/internal/instance/automations/from-run", { ...instHeaders(tok), "x-vixi-session": "root-1" }, {
      name: "Weekly research", schedule: "0 9 * * 1", tz: "UTC", runSpec: { goal: "Research competitors", members: [{ goal: "Pricing" }, { goal: "Features", node: "mac" }], budget_usd: 2 },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ kind: "run_spec", sourceSessionId: "root-1", createdBy: "agent", trigger: { type: "cron", cron: "0 9 * * 1" } });
    const run = (await post(`/v1/automations/${r.json().id}/run`, s.headers, {})).json();
    await drainRuns();
    const msg = (edgeCalls.find((c) => c.url.includes("/chat/stream"))!.body as { message: string }).message;
    expect(msg).toContain("Start this run with delegate_task.");
    expect(msg).toContain("1. Pricing\n2. Features (on mac)");
    expect(msg).toContain("Budget: $2");
    expect(run.status).toBe("queued");
  });
});

describe("router", () => {
  it("todo trigger with cooldown; loop guard drops depth > 2", async () => {
    const s = await signup(t);
    const a = (await post("/v1/automations", s.headers, { name: "Celebrate", kind: "reminder", trigger: { type: "todo", on: "completed" }, action: { text: "Nice!" }, cooldownMin: 60 })).json();
    const t1 = (await post("/v1/todos", s.headers, { title: "One" })).json();
    const t2 = (await post("/v1/todos", s.headers, { title: "Two" })).json();
    await t.app.inject({ method: "PATCH", url: `/v1/todos/${t1.id}`, headers: s.headers, payload: { done: true } });
    await t.app.inject({ method: "PATCH", url: `/v1/todos/${t2.id}`, headers: s.headers, payload: { done: true } });
    const runs = await t.ctx.db.select().from(automationRuns).where(eq(automationRuns.automationId, a.id));
    expect(runs).toHaveLength(1); // second completion inside the cooldown
    expect(runs[0]!.reason).toMatchObject({ source: "todo", kind: "completed", depth: 0 });
    // Depth: a run caused by a depth-2 run would be depth 3 → dropped.
    const [deep] = await t.ctx.db.insert(automationRuns).values({ automationId: a.id, userId: s.auth.user.id, dedupeKey: `deep-${Date.now()}`, reason: { depth: 2 }, status: "ok" }).returning();
    await t.ctx.db.update(automations).set({ cooldownMin: 0 }).where(eq(automations.id, a.id));
    await auto.updateAutomation(t.ctx, s.auth.user.id, a.id, { cooldownMin: 0 }, { actor: "user" });
    expect(await emitPersonal(t.ctx, s.auth.user.id, { source: "todo", kind: "completed", data: { id: "x1" }, causedBy: deep!.id })).toHaveLength(0);
    expect(await emitPersonal(t.ctx, s.auth.user.id, { source: "todo", kind: "completed", data: { id: "x2" }, causedBy: runs[0]!.id })).toHaveLength(1);
    // Same event twice → one run (dedupe key).
    expect(await emitPersonal(t.ctx, s.auth.user.id, { source: "todo", kind: "completed", data: { id: "x2" } })).toHaveLength(0);
  });

  it("dailyCap and activeHours", async () => {
    const s = await signup(t);
    const a = (await post("/v1/automations", s.headers, { name: "Arrive", kind: "reminder", trigger: { type: "location", on: "arrive", place: { name: "Gym", lat: 43.65, lng: -79.38, radiusM: 200 } }, action: { text: "Log workout" }, dailyCap: 1 })).json();
    const sig = (n: number) => post("/v1/automations/signal", s.headers, { kind: "location", on: "arrive", data: { lat: 43.6501, lng: -79.3801, n } });
    expect((await sig(1)).json().runs).toHaveLength(1);
    expect((await sig(2)).json().runs).toHaveLength(0);
    await t.app.inject({ method: "PATCH", url: `/v1/automations/${a.id}`, headers: s.headers, payload: { dailyCap: 10, trigger: { type: "location", on: "arrive", place: { name: "Gym", lat: 43.65, lng: -79.38, radiusM: 200 }, activeHours: { start: "02:00", end: "03:00" }, tz: "UTC" } } });
    expect((await sig(3)).json().runs).toHaveLength(0); // 12:00 UTC is outside 02-03
  });

  it("webhook trigger: secret, optional HMAC, payload in the reason", async () => {
    const s = await signup(t);
    const a = (await post("/v1/automations", s.headers, { name: "Deploys", kind: "reminder", trigger: { type: "webhook" }, action: { text: "Deploy done" } })).json();
    const path = new URL(a.webhookUrl).pathname;
    const secret = path.split("/").pop()!;
    expect((await t.app.inject({ method: "POST", url: path.replace(secret, "nope"), payload: {} })).statusCode).toBe(404);
    const body = JSON.stringify({ ref: "main" });
    expect((await t.app.inject({ method: "POST", url: path, payload: body, headers: { "content-type": "application/json", "x-vixi-signature": "sha256=bad" } })).statusCode).toBe(403);
    const ok = await t.app.inject({ method: "POST", url: path, payload: body, headers: { "content-type": "application/json", "x-vixi-signature": `sha256=${hmac(secret, body)}` } });
    expect(ok.statusCode).toBe(202);
    const [r] = await t.ctx.db.select().from(automationRuns).where(eq(automationRuns.id, ok.json().runId));
    expect(r!.reason).toMatchObject({ source: "webhook", data: { payload: { ref: "main" } } });
  });

  it("webhook rotate: new address once, old one stops working, non-webhook refused (QA-060)", async () => {
    const s = await signup(t);
    const a = (await post("/v1/automations", s.headers, { name: "Hook", kind: "reminder", trigger: { type: "webhook" }, action: { text: "x" } })).json();
    const oldPath = new URL(a.webhookUrl).pathname;
    const r = await post(`/v1/automations/${a.id}/webhook/rotate`, s.headers, {});
    expect(r.statusCode).toBe(200);
    const newPath = new URL(r.json().webhookUrl).pathname;
    expect(newPath).not.toBe(oldPath);
    expect((await t.app.inject({ method: "POST", url: oldPath, payload: {} })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "POST", url: newPath, payload: {} })).statusCode).toBe(202);
    expect((await t.app.inject({ method: "GET", url: `/v1/automations/${a.id}`, headers: s.headers })).json().webhookUrl).toBeUndefined();
    const rem = (await post("/v1/automations", s.headers, { name: "R", kind: "reminder", trigger: { type: "every", minutes: 60 }, action: { text: "x" } })).json();
    expect((await post(`/v1/automations/${rem.id}/webhook/rotate`, s.headers, {})).statusCode).toBe(400);
  });
});

describe("import + occurrences", () => {
  it("imports legacy jobs idempotently on legacy_job_id", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const body = { tz: "America/Toronto", jobs: [
      { id: "j1", prompt: "Remind the user: stretch", schedule: { kind: "cron", expr: "0 15 * * *" }, deliver: "local" },
      { id: "j2", prompt: "check the site", schedule: { kind: "interval", minutes: 120 }, deliver: "origin", origin: { platform: "whatsapp" } },
      { id: "j3", prompt: "x", schedule: { kind: "weird" } },
    ] };
    const r1 = (await post("/internal/instance/automations/import", instHeaders(tok), body)).json();
    expect(r1.imported).toHaveLength(2);
    expect(r1.imported.every((x: { created: boolean }) => x.created)).toBe(true);
    expect(r1.errors).toEqual([{ legacyJobId: "j3", error: "unknown schedule" }]);
    const r2 = (await post("/internal/instance/automations/import", instHeaders(tok), body)).json();
    expect(r2.imported.every((x: { created: boolean }) => !x.created)).toBe(true);
    const rows = await t.ctx.db.select().from(automations).where(and(eq(automations.userId, s.auth.user.id)));
    expect(rows).toHaveLength(2);
    expect(rows.find((x) => x.legacyJobId === "j1")).toMatchObject({ kind: "reminder", tz: "America/Toronto", createdBy: "agent" });
    expect(rows.find((x) => x.legacyJobId === "j2")!.action).toMatchObject({ deliver: "whatsapp" });
  });

  it("occurrences: time triggers on the calendar layer", async () => {
    const s = await signup(t);
    await post("/v1/automations", s.headers, { name: "Standup", kind: "reminder", trigger: { type: "cron", cron: "0 14 * * *", tz: "UTC" }, action: { text: "standup" } });
    await post("/v1/automations", s.headers, { name: "Hidden", kind: "reminder", trigger: { type: "cron", cron: "0 15 * * *", tz: "UTC" }, action: { text: "x" }, showOnCalendar: false });
    const from = "2026-10-16T00:00:00.000Z", to = "2026-10-19T00:00:00.000Z";
    const r = (await t.app.inject({ method: "GET", url: `/v1/automations/occurrences?from=${from}&to=${to}`, headers: s.headers })).json();
    expect(r.occurrences.map((o: { at: string; name: string }) => `${o.name}@${o.at}`)).toEqual(["Standup@2026-10-16T14:00:00.000Z", "Standup@2026-10-17T14:00:00.000Z", "Standup@2026-10-18T14:00:00.000Z"]);
    const tok = instanceToken(t, s.auth.user.id);
    expect((await t.app.inject({ method: "GET", url: `/internal/instance/automations/occurrences?from=${from}&to=${to}`, headers: instHeaders(tok) })).json().occurrences).toHaveLength(3);
  });
});
