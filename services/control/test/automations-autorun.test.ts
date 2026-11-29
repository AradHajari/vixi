// Missed vs failed (docs/TIME.md addendum F): catch up is the default; a run is `missed` only when it truly could not
// start; transient start failures retry with backoff (no push, no duplicate turn); a failed turn is continued in the same
// chat; the agent asks through `needs_input` once. Real DB, fake edge whose instance can be down.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { automationRuns, automations } from "../src/db/schema";
import * as auto from "../src/services/automations";
import { catchUpUntil, configureAutomations, inlineJobs } from "../src/services/automations/engine";
import { RUN_RULES, setInstanceWait, startDeadline } from "../src/services/automations/run";
import type { PushMessage } from "../src/services/notify";
import { grantPlan, instanceToken, instHeaders, json, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
const pushes: PushMessage[] = [];
const edge: Array<{ method: string; url: string; body: unknown }> = [];
let instanceUp = true;
let chatStatus = 200;
/** session id → messages the fake gateway holds (a sent chat adds the user message). */
const msgs = new Map<string, Array<{ role: string }>>();
const createdIds = new Set<string>();
let chatAddsMessage = true;

beforeAll(async () => {
  t = await makeApp({
    fetch: async (url, init) => {
      if (!url.startsWith("https://edge.test/")) return json(404, {});
      const method = init.method ?? "GET";
      const body = init.body ? JSON.parse(String(init.body)) : null;
      edge.push({ method, url, body });
      const path = url.slice("https://edge.test".length);
      if (path.startsWith("/u/hermes-cloud/work/ready")) return instanceUp ? json(200, {}) : json(503, {});
      if (!instanceUp) return json(502, {});
      if (path === "/u/api/sessions") {
        const id = (body as { id: string }).id;
        if (createdIds.has(id)) return json(409, { error: { code: "session_exists" } });
        createdIds.add(id); msgs.set(id, []);
        return json(201, { session: { id } });
      }
      let m = /^\/u\/api\/sessions\/([^/]+)\/messages/.exec(path);
      if (m) { const l = msgs.get(decodeURIComponent(m[1]!)); return l ? json(200, { data: l }) : json(404, {}); }
      m = /^\/u\/api\/sessions\/([^/]+)\/chat\/stream$/.exec(path);
      if (m) {
        if (chatAddsMessage) msgs.get(decodeURIComponent(m[1]!))?.push({ role: "user" });
        if (chatStatus !== 200) return json(chatStatus, {});
        return new Response("data: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return json(404, {});
    },
  });
  configureAutomations(t.ctx, { inline: true });
  auto.setAutomationPush(async (_c, m) => { pushes.push(m); });
  auto.setTurnEndGrace(10 * 60_000);
  setInstanceWait(20);
});
afterAll(async () => { auto.setAutomationPush(null); setInstanceWait(90_000); await t?.close(); });
beforeEach(() => { inlineJobs.length = 0; pushes.length = 0; edge.length = 0; instanceUp = true; chatStatus = 200; chatAddsMessage = true; });

const post = (url: string, headers: Record<string, string>, payload: unknown = {}) => t.app.inject({ method: "POST", url, headers, payload: payload as object });
/** Runs the queued `run` jobs once each (their backoff delay is reported, not waited). */
async function drainRuns(): Promise<number[]> {
  const delays: number[] = [];
  const jobs = inlineJobs.filter((x) => x.name === "run");
  inlineJobs.splice(0, inlineJobs.length, ...inlineJobs.filter((x) => x.name !== "run"));
  for (const j of jobs) { delays.push(j.delay); await auto.executeRun(t.ctx, String(j.data.runId)); }
  return delays;
}
const pendingRunDelays = (runId?: string) => inlineJobs.filter((x) => x.name === "run" && (!runId || x.data.runId === runId)).map((x) => x.delay);
const runRow = async (id: string) => (await t.ctx.db.select().from(automationRuns).where(eq(automationRuns.id, id)))[0]!;
const runsOf = async (aid: string) => t.ctx.db.select().from(automationRuns).where(eq(automationRuns.automationId, aid));
const autoRow = async (id: string) => (await t.ctx.db.select().from(automations).where(eq(automations.id, id)))[0]!;
const chats = () => edge.filter((c) => c.url.includes("/chat/stream"));
async function agentUser() { const s = await signup(t); await grantPlan(t, s.auth.user.id, "pro"); return s; }
const agentBody = (over: Record<string, unknown> = {}) => ({ name: "Brief", kind: "agent", trigger: { type: "cron", cron: "0 9 * * *", tz: "UTC" }, action: { prompt: "Write my brief" }, ...over });
async function fireNext(aid: string) { const a = await autoRow(aid); t.clock.set(a.nextRunAt!.toISOString()); return auto.fireScheduled(t.ctx, aid, a.nextRunAt!.getTime()); }

describe("defaults: catch up everywhere, skip only where a late run is useless", () => {
  it("every trigger type defaults to catch up; an explicit skip stays", async () => {
    const s = await signup(t);
    for (const trigger of [{ type: "at", at: new Date(t.clock.now() + 3600_000).toISOString() }, { type: "cron", cron: "0 * * * *" }, { type: "every", minutes: 60 },
      { type: "calendar_relative", offsetMin: -10, anchor: "start", filter: {} }]) {
      expect((await post("/v1/automations", s.headers, { name: "x", kind: "reminder", trigger, action: { text: "x" } })).json().catchUp).toBe(true);
    }
    expect((await post("/v1/automations", s.headers, { name: "y", kind: "reminder", trigger: { type: "cron", cron: "0 * * * *" }, action: { text: "y" }, catchUp: false })).json().catchUp).toBe(false);
  });

  it("catchUpUntil: recurring any time, one-time 12 h, before-meeting until it starts, skip = grace", () => {
    const base = { tz: "UTC", createdAt: new Date(0) };
    const at = 1_800_000_000_000;
    expect(catchUpUntil({ ...base, catchUp: true, trigger: { type: "cron", cron: "0 9 * * *" } }, at)).toBe(Infinity);
    expect(catchUpUntil({ ...base, catchUp: false, trigger: { type: "cron", cron: "0 9 * * *" } }, at)).toBe(at + 120 * 60_000);
    expect(catchUpUntil({ ...base, catchUp: true, trigger: { type: "at", at: new Date(at).toISOString() } }, at)).toBe(at + 12 * 3600_000);
    const meet = { type: "calendar_relative" as const, offsetMin: -10, anchor: "start" as const, filter: {} };
    const start = new Date(at + 10 * 60_000).toISOString();
    expect(catchUpUntil({ ...base, catchUp: true, trigger: meet }, at, { start })).toBe(at + 10 * 60_000);
    expect(catchUpUntil({ ...base, catchUp: false, trigger: meet }, at, { start })).toBe(at + 10 * 60_000); // grace (2 h) is cut at the start
    expect(catchUpUntil({ ...base, catchUp: true, trigger: { ...meet, offsetMin: 30, anchor: "end" } }, at, { start })).toBe(at + 12 * 3600_000);
  });

  it("a one-time run caught up 3 h late runs (reminder says when it was due); 13 h late it is missed", async () => {
    const s = await signup(t);
    const res = await post("/v1/automations", s.headers, { name: "Pills", kind: "reminder", trigger: { type: "at", at: new Date(t.clock.now() + 600_000).toISOString(), tz: "UTC" }, action: { text: "Take pills" } });
    expect(res.statusCode, res.body).toBe(201);
    const once = res.json();
    const late = (await post("/v1/automations", s.headers, { name: "Late", kind: "reminder", trigger: { type: "at", at: once.trigger.at }, action: { text: "x" } })).json();
    t.clock.advance(600_000 + 3 * 3600_000);
    const r = await auto.fireScheduled(t.ctx, once.id, Date.parse(once.nextRunAt));
    expect(r).toMatchObject({ status: "queued", reason: expect.objectContaining({ caughtUp: true }) });
    await drainRuns();
    expect(pushes[0]?.body).toMatch(/^Take pills \(due \d\d:\d\d\)$/);
    t.clock.advance(10 * 3600_000 + 60_000); // 13 h 1 min after Late's time
    expect((await auto.fireScheduled(t.ctx, late.id, Date.parse(late.nextRunAt)))?.status).toBe("missed");
    expect(await autoRow(late.id)).toMatchObject({ state: "done" });
  });
});

describe("instance unreachable: retried quietly, missed only when it truly could not start", () => {
  it("repeated wake failures back off 1 → 5 → 15 min, then the run starts once when the instance is back", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody())).json();
    instanceUp = false;
    const run = (await fireNext(a.id))!;
    expect(await drainRuns()).toEqual([0]);
    expect(await runRow(run.id)).toMatchObject({ status: "queued", attempts: 1 });
    expect(pendingRunDelays()).toEqual([60_000]);
    t.clock.advance(60_000); await drainRuns();
    expect(pendingRunDelays()).toEqual([5 * 60_000]);
    // The sweep does not kick it before its backoff ends (it would hammer a sleeping instance).
    t.clock.advance(11 * 60_000 - 60_000);
    await auto.sweepAutomations(t.ctx);
    expect(pendingRunDelays(run.id)).toEqual([5 * 60_000]);
    inlineJobs.splice(0, inlineJobs.length, ...inlineJobs.filter((x) => x.data.runId === run.id));
    t.clock.advance(60_000); await drainRuns();
    expect(await runRow(run.id)).toMatchObject({ status: "queued", attempts: 3 });
    expect(pendingRunDelays()).toEqual([15 * 60_000]);
    instanceUp = true;
    t.clock.advance(15 * 60_000); await drainRuns();
    expect(await runRow(run.id)).toMatchObject({ status: "running", attempts: 3 });
    expect(chats()).toHaveLength(1);
    expect(pushes).toHaveLength(0); // no "Couldn't finish" for any of the failed starts
  });

  it("skip policy: past the grace window the run is missed, quietly", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody({ catchUp: false }))).json();
    instanceUp = false;
    const run = (await fireNext(a.id))!;
    for (let i = 0; i < 8 && (await runRow(run.id)).status === "queued"; i++) { await drainRuns(); t.clock.advance(Math.max(0, ...pendingRunDelays())); }
    const r = await runRow(run.id);
    expect(r.status).toBe("missed");
    expect(r.error).toMatch(/could not be reached/);
    expect(r.finishedAt!.getTime() - r.scheduledFor!.getTime()).toBeLessThanOrEqual(120 * 60_000 + 30 * 60_000);
    expect(pushes).toHaveLength(0);
    expect(chats()).toHaveLength(0);
  });

  it("catch up: several slots missed while the instance is down collapse into one run when it is back", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody({ trigger: { type: "cron", cron: "0 * * * *", tz: "UTC" } }))).json();
    instanceUp = false;
    const first = (await fireNext(a.id))!;
    await drainRuns(); t.clock.advance(60_000); await drainRuns(); // attempts 2, waiting
    inlineJobs.length = 0;
    const second = (await fireNext(a.id))!;
    expect(await runRow(first.id)).toMatchObject({ status: "missed" });
    await drainRuns();
    inlineJobs.length = 0;
    const third = (await fireNext(a.id))!;
    expect(await runRow(second.id)).toMatchObject({ status: "missed" });
    instanceUp = true;
    await drainRuns();
    expect(await runRow(third.id)).toMatchObject({ status: "running" });
    expect((await runsOf(a.id)).map((r) => r.status).sort()).toEqual(["missed", "missed", "running"]);
    expect(chats()).toHaveLength(1);
    expect(pushes).toHaveLength(0);
  });

  it("control down: a fire hours late runs once (caught up), the next slot is planned from now", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody({ trigger: { type: "cron", cron: "0 * * * *", tz: "UTC" } }))).json();
    t.clock.set(new Date(Date.parse(a.nextRunAt) + 5 * 3600_000).toISOString());
    const r = await auto.fireScheduled(t.ctx, a.id, Date.parse(a.nextRunAt));
    expect(r).toMatchObject({ status: "queued", reason: expect.objectContaining({ caughtUp: true, lateMin: 300 }) });
    await drainRuns();
    expect(chats()).toHaveLength(1);
    expect((await autoRow(a.id)).nextRunAt!.getTime()).toBeGreaterThan(t.clock.now());
    expect(await runsOf(a.id)).toHaveLength(1);
  });

  it("Run now: three tries, then it fails and tells the user (they are waiting for it)", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody())).json();
    instanceUp = false;
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    for (let i = 0; i < 3; i++) { await drainRuns(); t.clock.advance(5 * 60_000); }
    expect(await runRow(run.id)).toMatchObject({ status: "failed", attempts: 3 });
    expect(pushes.map((p) => p.kind)).toEqual(["automation_failed"]);
  });

  it("startDeadline: event runs 24 h, scheduled ones follow the policy", () => {
    const base = { tz: "UTC", createdAt: new Date(0), catchUp: true, trigger: { type: "cron" as const, cron: "0 9 * * *" } };
    const c = new Date(1_800_000_000_000);
    expect(startDeadline(base, { reason: { source: "email" }, scheduledFor: null, createdAt: c }, 4)).toBe(c.getTime() + 24 * 3600_000);
    expect(startDeadline(base, { reason: {}, scheduledFor: c, createdAt: c }, 4)).toBe(c.getTime() + 24 * 3600_000);
    expect(startDeadline({ ...base, catchUp: false }, { reason: {}, scheduledFor: c, createdAt: c }, 4)).toBe(c.getTime() + 120 * 60_000);
    expect(startDeadline(base, { reason: { source: "manual" }, scheduledFor: null, createdAt: c }, 3)).toBe(-Infinity);
  });
});

describe("no duplicate turn on a start retry", () => {
  it("chat answered 502 but the gateway took the turn: the retry follows it instead of sending again", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody())).json();
    chatStatus = 502;
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    await drainRuns();
    const r1 = await runRow(run.id);
    expect(r1).toMatchObject({ status: "queued", attempts: 1, sessionId: `vixiauto_${run.id}` });
    chatStatus = 200;
    t.clock.advance(60_000); await drainRuns();
    expect(await runRow(run.id)).toMatchObject({ status: "running", sessionId: `vixiauto_${run.id}` });
    expect(chats()).toHaveLength(1);
    expect(edge.filter((c) => c.url.endsWith("/u/api/sessions"))).toHaveLength(1);
  });

  it("chat failed before the gateway took it: the retry sends it exactly once more, in the same session", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody())).json();
    chatStatus = 503; chatAddsMessage = false;
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    await drainRuns();
    chatStatus = 200; chatAddsMessage = true;
    t.clock.advance(60_000); await drainRuns();
    expect(await runRow(run.id)).toMatchObject({ status: "running" });
    expect(chats().map((c) => c.url)).toEqual([chats()[0]!.url, chats()[0]!.url]);
    expect(edge.filter((c) => c.url.endsWith("/u/api/sessions"))).toHaveLength(1);
  });
});

describe("a failed turn is continued, not escalated", () => {
  it("retryable failure → same chat, continue prompt, twice; then it fails and tells the user", async () => {
    const s = await agentUser();
    const tok = instanceToken(t, s.auth.user.id);
    const a = (await post("/v1/automations", s.headers, agentBody())).json();
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    await drainRuns();
    const sid = (await runRow(run.id)).sessionId!;
    for (const n of [1, 2]) {
      edge.length = 0;
      const rep = await post(`/internal/instance/automations/runs/${run.id}`, instHeaders(tok), { status: "failed", error: "model provider timed out", retryable: true, sessionId: sid });
      expect(rep.json()).toMatchObject({ status: "queued" });
      expect(pushes).toHaveLength(0);
      expect(pendingRunDelays()).toEqual([n === 1 ? 30_000 : 180_000]);
      t.clock.advance(5 * 60_000); await drainRuns();
      const c = chats();
      expect(c).toHaveLength(1);
      expect(c[0]!.url).toContain(encodeURIComponent(sid));
      const b = c[0]!.body as { message: string; metadata: Record<string, unknown> };
      expect(b.message).toMatch(new RegExp(`^\\[Vixi automation retry ${n}\\] The previous attempt of this run stopped with an error \\(model provider timed out\\)`));
      expect(b.message).toContain("Do not repeat steps that already succeeded");
      expect(b.metadata).toMatchObject({ runId: run.id, retry: n });
      expect(await runRow(run.id)).toMatchObject({ status: "running", turnAttempts: n });
    }
    await post(`/internal/instance/automations/runs/${run.id}`, instHeaders(tok), { status: "failed", error: "model provider timed out", retryable: true });
    expect(await runRow(run.id)).toMatchObject({ status: "failed" });
    expect(pushes.map((p) => p.kind)).toEqual(["automation_failed"]);
  });

  it("success after a retry clears the error; a non-retryable failure (timeout, failed team) fails at once", async () => {
    const s = await agentUser();
    const tok = instanceToken(t, s.auth.user.id);
    const a = (await post("/v1/automations", s.headers, agentBody())).json();
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    await drainRuns();
    await post(`/internal/instance/automations/runs/${run.id}`, instHeaders(tok), { status: "failed", error: "Vixi restarted while working.", retryable: true });
    t.clock.advance(60_000); await drainRuns();
    await post(`/internal/instance/automations/runs/${run.id}`, instHeaders(tok), { status: "ok", summary: "Brief sent" });
    expect(await runRow(run.id)).toMatchObject({ status: "ok", error: null, summary: "Brief sent" });
    const run2 = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    await drainRuns();
    await post(`/internal/instance/automations/runs/${run2.id}`, instHeaders(tok), { status: "failed", summary: "The run did not finish within 6 hours." });
    expect(await runRow(run2.id)).toMatchObject({ status: "failed", turnAttempts: 0 });
  });
});

describe("truly blocked: one question", () => {
  it("needs_input pushes one 'Vixi needs you' with the question; the user's answer finishes the run", async () => {
    const s = await agentUser();
    const tok = instanceToken(t, s.auth.user.id);
    const a = (await post("/v1/automations", s.headers, agentBody())).json();
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    await drainRuns();
    await post(`/internal/instance/automations/runs/${run.id}`, instHeaders(tok), { status: "needs_input", summary: "Gmail isn't connected. Connect it in Connections, or should I skip the inbox part?" });
    expect(await runRow(run.id)).toMatchObject({ status: "needs_input" });
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ kind: "automation_needs_input", body: expect.stringMatching(/^Vixi needs you: Gmail isn't connected/) });
    await post(`/internal/instance/automations/runs/${run.id}`, instHeaders(tok), { status: "ok", summary: "Brief without the inbox part" });
    expect(await runRow(run.id)).toMatchObject({ status: "ok" });
  });

  it("the run prompt tells the agent to work around errors, skip with a note, and ask only when blocked", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody())).json();
    await post(`/v1/automations/${a.id}/run`, s.headers);
    await drainRuns();
    const msg = (chats()[0]!.body as { message: string }).message;
    expect(msg).toContain(RUN_RULES);
    expect(RUN_RULES).toMatch(/retry it or try another way and carry on/);
    expect(RUN_RULES).toMatch(/skip it and say so in your summary/);
    expect(RUN_RULES).toMatch(/\[NEEDS_INPUT\]/);
    expect(RUN_RULES).toMatch(/\[SILENT\]/);
  });
});

describe("the chat's approval mode travels with the automation (QA-015)", () => {
  it("a run's session gets action.mode before the turn; without it the default applies (no call)", async () => {
    const s = await agentUser();
    const a = (await post("/v1/automations", s.headers, agentBody({ action: { prompt: "Write my brief", mode: "auto" } }))).json();
    expect(a.action.mode).toBe("auto");
    const run = (await post(`/v1/automations/${a.id}/run`, s.headers)).json();
    await drainRuns();
    const sid = `vixiauto_${run.id}`;
    const i = edge.findIndex((c) => c.url.endsWith(`/u/hermes-cloud/sessions/${sid}/approval-mode`));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(edge[i]).toMatchObject({ method: "PUT", body: { mode: "auto" } });
    expect(i).toBeLessThan(edge.findIndex((c) => c.url.includes("/chat/stream")));
    expect(await runRow(run.id)).toMatchObject({ status: "running" });

    edge.length = 0;
    const b = (await post("/v1/automations", s.headers, agentBody())).json();
    await post(`/v1/automations/${b.id}/run`, s.headers);
    await drainRuns();
    expect(edge.some((c) => c.url.includes("/approval-mode"))).toBe(false);
  });
});
