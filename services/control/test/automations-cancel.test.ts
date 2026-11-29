// Upstream v0.23 cron parity: stop a live run (route, agent route, delete), per-automation missed-run policy (catch_up),
// a manual run never consumes a one-shot / maxRuns, and the run prompt carries the fire time. Real DB, fake edge.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { automationRuns, automations } from "../src/db/schema";
import * as auto from "../src/services/automations";
import { configureAutomations, inlineJobs } from "../src/services/automations/engine";
import type { PushMessage } from "../src/services/notify";
import { grantPlan, instanceToken, instHeaders, json, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
const pushes: PushMessage[] = [];
const edge: Array<{ method: string; url: string; body: unknown }> = [];
/** session id → the gateway run the fake edge reports as active. */
const active = new Map<string, string>();
let swarmRuns: Array<{ id: string; status: string }> = [];
let onSessionCreate: (() => Promise<void>) | null = null;
let sessions = 0;

beforeAll(async () => {
  t = await makeApp({
    fetch: async (url, init) => {
      if (!url.startsWith("https://edge.test/")) return json(404, {});
      const method = init.method ?? "GET";
      edge.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : null });
      const path = url.slice("https://edge.test".length);
      if (path.startsWith("/u/hermes-cloud/work/ready")) return json(200, {});
      if (path === "/u/api/sessions") { if (onSessionCreate) await onSessionCreate(); return json(200, { id: `sess-${++sessions}` }); }
      if (path.includes("/chat/stream")) return new Response("data: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
      let m = /^\/u\/hermes-cloud\/sessions\/([^/]+)\/state$/.exec(path);
      if (m) return json(200, { sessionId: m[1], activeRunId: active.get(decodeURIComponent(m[1]!)) ?? null });
      m = /^\/u\/v1\/runs\/([^/]+)\/stop$/.exec(path);
      if (m) return [...active.values()].includes(m[1]!) ? json(200, { ok: true }) : json(409, { error: "run_not_active" });
      if (path.startsWith("/u/hermes-cloud/swarm/runs?session=")) return json(200, { runs: swarmRuns });
      if (/^\/u\/hermes-cloud\/swarm\/runs\/[^/]+\/stop$/.test(path)) return json(200, { ok: true });
      return json(404, {});
    },
  });
  configureAutomations(t.ctx, { inline: true });
  auto.setAutomationPush(async (_c, m) => { pushes.push(m); });
  auto.setTurnEndGrace(10 * 60_000);
  auto.setStopRetry(5);
});
afterAll(async () => { auto.setAutomationPush(null); await t?.close(); });
beforeEach(() => { inlineJobs.length = 0; pushes.length = 0; edge.length = 0; active.clear(); swarmRuns = []; onSessionCreate = null; });

const post = (url: string, headers: Record<string, string>, payload: unknown = {}) => t.app.inject({ method: "POST", url, headers, payload: payload as object });
async function drainRuns() {
  for (let i = 0; i < 20; i++) {
    const j = inlineJobs.findIndex((x) => x.name === "run");
    if (j < 0) return;
    const [job] = inlineJobs.splice(j, 1);
    await auto.executeRun(t.ctx, String(job!.data.runId));
  }
}
const runRow = async (id: string) => (await t.ctx.db.select().from(automationRuns).where(eq(automationRuns.id, id)))[0]!;
const autoRow = async (id: string) => (await t.ctx.db.select().from(automations).where(eq(automations.id, id)))[0]!;
const stops = () => edge.filter((c) => c.method === "POST" && /\/stop$/.test(c.url)).map((c) => c.url.replace("https://edge.test", ""));
async function agentUser() { const s = await signup(t); await grantPlan(t, s.auth.user.id, "pro"); return s; }
const agentBody = (over: Record<string, unknown> = {}) => ({ name: "Inbox triage", kind: "agent", trigger: { type: "cron", cron: "0 9 * * *", tz: "UTC" }, action: { prompt: "Triage my inbox" }, ...over });

describe("stop a running run", () => {
  it("stops the session's live turn, marks it cancelled, is idempotent and ignores a late report", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody())).json();
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    await drainRuns();
    const r = await runRow(run.id);
    expect(r.status).toBe("running");
    active.set(r.sessionId!, "run_g1");
    const c1 = await post(`/v1/automations/${a.id}/runs/${run.id}/cancel`, s.headers);
    expect(c1.statusCode).toBe(200);
    expect(c1.json()).toMatchObject({ id: run.id, status: "cancelled", sessionId: r.sessionId });
    expect(stops()).toEqual(["/u/v1/runs/run_g1/stop"]);
    expect((await autoRow(a.id)).lastStatus).toBe("cancelled");
    // Second request: same answer, nothing stopped again.
    edge.length = 0;
    expect((await post(`/v1/automations/${a.id}/runs/${run.id}/cancel`, s.headers)).json().status).toBe("cancelled");
    expect(stops()).toEqual([]);
    // The watcher's report after the stop does not overwrite it or push.
    const tok = instanceToken(t, s.auth.user.id);
    await post(`/internal/instance/automations/runs/${run.id}`, instHeaders(tok), { status: "failed", error: "interrupted" });
    expect((await runRow(run.id)).status).toBe("cancelled");
    expect(pushes).toHaveLength(0);
    // A finished run comes back unchanged; someone else's is 404.
    const run2 = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    await drainRuns();
    await post(`/internal/instance/automations/runs/${run2.id}`, instHeaders(tok), { status: "ok", summary: "done" });
    expect((await post(`/v1/automations/${a.id}/runs/${run2.id}/cancel`, s.headers)).json().status).toBe("ok");
    const other = await signup(t);
    expect((await post(`/v1/automations/${a.id}/runs/${run2.id}/cancel`, other.headers)).statusCode).toBe(404);
  });

  it("a queued run never starts once cancelled", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody())).json();
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    expect((await post(`/v1/automations/${a.id}/cancel`, s.headers)).json()).toMatchObject({ cancelled: 1, runs: [{ id: run.id, status: "cancelled" }] });
    await drainRuns();
    expect(edge).toHaveLength(0);
    expect((await runRow(run.id)).status).toBe("cancelled");
    expect((await post(`/v1/automations/${a.id}/cancel`, s.headers)).json()).toMatchObject({ cancelled: 0, runs: [] });
  });

  it("cancelled while waking: no turn is sent", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody())).json();
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    onSessionCreate = async () => { await auto.cancelRun(t.ctx, s.auth.user.id, a.id, run.id); };
    await drainRuns();
    expect(edge.some((c) => c.url.includes("/chat/stream"))).toBe(false);
    expect((await runRow(run.id)).status).toBe("cancelled");
  });

  it("run_spec: stops the live team runs and the root turn", async () => {
    const s = await agentUser();
    const tok = instanceToken(t, s.auth.user.id);
    const a = (await post("/internal/instance/automations/from-run", instHeaders(tok), { name: "Research", schedule: "0 9 * * 1", tz: "UTC", runSpec: { goal: "Research", members: [{ goal: "Pricing" }] } })).json();
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    await drainRuns();
    const r = await runRow(run.id);
    active.set(r.sessionId!, "run_root");
    swarmRuns = [{ id: "swr_live", status: "running" }, { id: "swr_old", status: "done" }];
    // The agent's tool route: stop whatever is live.
    const c = await post(`/internal/instance/automations/${a.id}/cancel`, instHeaders(tok));
    expect(c.json()).toMatchObject({ cancelled: 1 });
    expect(stops()).toEqual(["/u/hermes-cloud/swarm/runs/swr_live/stop", "/u/v1/runs/run_root/stop"]);
  });

  it("deleting an automation stops its live run", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody())).json();
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    await drainRuns();
    active.set((await runRow(run.id)).sessionId!, "run_g9");
    expect((await t.app.inject({ method: "DELETE", url: `/v1/automations/${a.id}`, headers: s.headers })).statusCode).toBe(200);
    expect((await runRow(run.id)).status).toBe("cancelled");
    expect(stops()).toEqual(["/u/v1/runs/run_g9/stop"]);
  });
});

describe("missed-run policy (catch_up)", () => {
  it("defaults: everything catches up (addendum F); stored, shown, editable", async () => {
    const s = await signup(t);
    const cron = (await post("/v1/automations", s.headers, { name: "Hourly", kind: "reminder", trigger: { type: "cron", cron: "0 * * * *", tz: "UTC" }, action: { text: "tick" } })).json();
    expect(cron.catchUp).toBe(true);
    const once = (await post("/v1/automations", s.headers, { name: "Once", kind: "reminder", trigger: { type: "at", at: new Date(t.clock.now() + 3600_000).toISOString() }, action: { text: "x" } })).json();
    expect(once.catchUp).toBe(true);
    const p = await t.app.inject({ method: "PATCH", url: `/v1/automations/${cron.id}`, headers: s.headers, payload: { catchUp: false } });
    expect(p.json().catchUp).toBe(false);
    // A policy left on its default follows a trigger change; an explicit choice stays.
    const moved = await t.app.inject({ method: "PATCH", url: `/v1/automations/${once.id}`, headers: s.headers, payload: { trigger: { type: "cron", cron: "0 9 * * *", tz: "UTC" } } });
    expect(moved.json().catchUp).toBe(true);
    const kept = await t.app.inject({ method: "PATCH", url: `/v1/automations/${cron.id}`, headers: s.headers, payload: { trigger: { type: "every", minutes: 120 } } });
    expect(kept.json().catchUp).toBe(false);
  });

  it("catch up: a fire long after its time runs once now; skip: it is recorded missed", async () => {
    const s = await signup(t);
    const on = (await post("/v1/automations", s.headers, { name: "On", kind: "reminder", trigger: { type: "cron", cron: "0 * * * *", tz: "UTC" }, action: { text: "tick" } })).json();
    const off = (await post("/v1/automations", s.headers, { name: "Off", kind: "reminder", trigger: { type: "cron", cron: "0 * * * *", tz: "UTC" }, action: { text: "tock" }, catchUp: false })).json();
    t.clock.set(new Date(Date.parse(on.nextRunAt) + 3 * 3600_000 + 60_000).toISOString());
    const r1 = await auto.fireScheduled(t.ctx, on.id, Date.parse(on.nextRunAt));
    expect(r1).toMatchObject({ status: "queued", reason: expect.objectContaining({ caughtUp: true, lateMin: 181 }) });
    const r2 = await auto.fireScheduled(t.ctx, off.id, Date.parse(off.nextRunAt));
    expect(r2?.status).toBe("missed");
    // Both plan the next slot after now: one catch-up run, not a burst.
    for (const id of [on.id, off.id]) expect((await autoRow(id)).nextRunAt!.getTime()).toBeGreaterThan(t.clock.now());
  });

  it("a one-time automation whose run was skipped as missed is finished", async () => {
    const s = await signup(t);
    const once = (await post("/v1/automations", s.headers, { name: "Once", kind: "reminder", trigger: { type: "at", at: new Date(t.clock.now() + 600_000).toISOString() }, action: { text: "x" } })).json();
    t.clock.advance(600_000 + 13 * 3600_000); // a one-time run catches up for 12 h (addendum F)
    expect((await auto.fireScheduled(t.ctx, once.id, Date.parse(once.nextRunAt)))?.status).toBe("missed");
    expect(await autoRow(once.id)).toMatchObject({ state: "done", nextRunAt: null });
  });
});

describe("manual runs + fire time", () => {
  it("Run now does not consume a one-shot or maxRuns", async () => {
    const s = await signup(t);
    const once = (await post("/v1/automations", s.headers, { name: "Once", kind: "reminder", trigger: { type: "at", at: new Date(t.clock.now() + 3600_000).toISOString() }, action: { text: "x" } })).json();
    await post(`/v1/automations/${once.id}/run`, s.headers);
    await drainRuns();
    // An edit reschedules it: still active, same time, the manual run not counted.
    await t.app.inject({ method: "PATCH", url: `/v1/automations/${once.id}`, headers: s.headers, payload: { name: "Once!" } });
    expect(await autoRow(once.id)).toMatchObject({ state: "active", runCount: 0, nextRunAt: new Date(once.nextRunAt), lastStatus: "ok" });
    const capped = (await post("/v1/automations", s.headers, { name: "Capped", kind: "reminder", trigger: { type: "cron", cron: "0 9 * * *", tz: "UTC" }, action: { text: "y" }, maxRuns: 1 })).json();
    await post(`/v1/automations/${capped.id}/run`, s.headers);
    await drainRuns();
    await post(`/v1/automations/${capped.id}/pause`, s.headers);
    expect((await post(`/v1/automations/${capped.id}/resume`, s.headers)).json()).toMatchObject({ state: "active", runCount: 0 });
    // The scheduled time still fires it, and that run is the one that counts.
    t.clock.set(once.nextRunAt);
    expect((await auto.fireScheduled(t.ctx, once.id, Date.parse(once.nextRunAt)))?.status).toBe("queued");
    expect(await autoRow(once.id)).toMatchObject({ state: "active", runCount: 1, nextRunAt: null }); // QA-054: not Done while its run is queued
    await drainRuns();
    expect(await autoRow(once.id)).toMatchObject({ state: "done", runCount: 1 });
  });

  it("the prompt carries the run time and the slot it was scheduled for", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody({ trigger: { type: "cron", cron: "30 9 * * *", tz: "America/Toronto" } }))).json();
    const chatMsg = () => (edge.find((c) => c.url.includes("/chat/stream"))!.body as { message: string }).message;
    await post(`/v1/automations/${a.id}/run`, s.headers);
    await drainRuns();
    expect(chatMsg()).toContain("Started by hand (not on its schedule).");
    edge.length = 0;
    t.clock.set(a.nextRunAt);
    await auto.fireScheduled(t.ctx, a.id, Date.parse(a.nextRunAt));
    await drainRuns();
    expect(chatMsg()).toMatch(/Run time: \w+day, \d{4}-\d\d-\d\d 09:30 \(America\/Toronto\)\. Scheduled for: \w+day, \d{4}-\d\d-\d\d 09:30 \(America\/Toronto\)\./);
    expect(auto.runTimeText({ firedAt: Date.parse("2026-11-08T14:05:00Z"), scheduledFor: Date.parse("2026-11-08T14:00:00Z"), tz: "America/Toronto" }))
      .toBe("Run time: Sunday, 2026-11-08 09:05 (America/Toronto). Scheduled for: Sunday, 2026-11-08 09:00 (America/Toronto).");
  });
});
