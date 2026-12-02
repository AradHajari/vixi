// Personal always-on agents and AI-owned tasks (docs/AGENTS.md). Real DB, fake edge, inline queue.
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { automationRuns, automations, todos } from "../src/db/schema";
import * as auto from "../src/services/automations";
import { configureAutomations, inlineJobs } from "../src/services/automations/engine";
import type { PushMessage } from "../src/services/notify";
import { agentActivity } from "../src/services/user-agents";
import { sweepTasks } from "../src/services/user-agents/tasks";
import { redisKey } from "../src/lib/redis";
import { grantPlan, instanceToken, instHeaders, json, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
const pushes: PushMessage[] = [];
const edge: Array<{ method: string; url: string; body: Record<string, unknown> | null }> = [];
let sessions = 0;

beforeAll(async () => {
  t = await makeApp({
    fetch: async (url, init) => {
      if (!url.startsWith("https://edge.test/")) return json(404, {});
      const method = init.method ?? "GET";
      edge.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : null });
      const path = url.slice("https://edge.test".length);
      if (path.startsWith("/u/hermes-cloud/work/ready")) return json(200, {});
      if (path === "/u/api/sessions") return json(200, { id: `sess-${++sessions}` });
      if (path.includes("/chat/stream")) return new Response("data: {}\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
      if (/\/approval-mode$/.test(path)) return json(200, {});
      if (/\/state$/.test(path)) return json(200, { activeRunId: null });
      return json(404, {});
    },
  });
  configureAutomations(t.ctx, { inline: true });
  auto.setAutomationPush(async (_c, m) => { pushes.push(m); });
  auto.setTurnEndGrace(10 * 60_000);
  auto.setStopRetry(5);
});
afterAll(async () => { auto.setAutomationPush(null); await t?.close(); });
beforeEach(() => { inlineJobs.length = 0; pushes.length = 0; edge.length = 0; });

const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, headers: Record<string, string>, payload?: unknown) =>
  t.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
const post = (url: string, headers: Record<string, string>, payload: unknown = {}) => call("POST", url, headers, payload);
async function drainRuns() {
  for (let i = 0; i < 20; i++) {
    const j = inlineJobs.findIndex((x) => x.name === "run");
    if (j < 0) return;
    const [job] = inlineJobs.splice(j, 1);
    await auto.executeRun(t.ctx, String(job!.data.runId));
  }
}
const todoRow = async (id: string) => (await t.ctx.db.select().from(todos).where(eq(todos.id, id)))[0]!;
const runsOf = async (userId: string) => t.ctx.db.select().from(automationRuns).where(eq(automationRuns.userId, userId)).orderBy(automationRuns.createdAt);
const prompts = () => edge.filter((c) => c.url.includes("/chat/stream")).map((c) => String(c.body?.message ?? ""));
const modes = () => edge.filter((c) => /\/approval-mode$/.test(c.url)).map((c) => c.body?.mode);
async function paidUser() { const s = await signup(t); await grantPlan(t, s.auth.user.id, "pro"); return { ...s, uid: s.auth.user.id, inst: instHeaders(instanceToken(t, s.auth.user.id)) }; }
const report = (inst: Record<string, string>, runId: string, body: Record<string, unknown>) => post(`/internal/instance/automations/runs/${runId}`, inst, body);

describe("agents: create, carrier, limits", () => {
  it("creates an agent with a hidden carrier that checks in on a daytime schedule", async () => {
    const s = await paidUser();
    const r = await post("/v1/user-agents", s.headers, { name: "Scout", emoji: "🔭", role: "Watches my inbox", instructions: "Flag anything urgent.", checkinMin: 60 });
    expect(r.statusCode).toBe(201);
    const g = r.json();
    expect(g).toMatchObject({ name: "Scout", state: "active", mode: "smart", checkinMin: 60, status: "idle", openTasks: 0, routines: 0, runsToday: 0, capReached: false });
    expect(g.nextWakeAt).toBeTruthy();
    const [carrier] = await t.ctx.db.select().from(automations).where(and(eq(automations.agentId, g.id), eq(automations.system, "agent")));
    expect(carrier).toMatchObject({ state: "active", kind: "agent", showOnCalendar: false });
    expect(carrier!.trigger).toMatchObject({ type: "cron" });
    expect((carrier!.trigger as { cron: string }).cron).toMatch(/^\d+ 7-22 \* \* \*$/);
    // The carrier is not one of the person's automations.
    expect((await call("GET", "/v1/automations", s.headers)).json().automations).toEqual([]);
    expect((await call("GET", `/v1/automations/${carrier!.id}`, s.headers)).statusCode).toBe(404);
    expect((await call("DELETE", `/v1/automations/${carrier!.id}`, s.headers)).statusCode).toBe(404);
    expect((await call("GET", "/v1/user-agents", s.headers)).json().agents).toHaveLength(1);
    // Same name twice is refused; check-ins off = a trigger that never fires.
    expect((await post("/v1/user-agents", s.headers, { name: "scout" })).statusCode).toBe(409);
    const off = (await call("PATCH", `/v1/user-agents/${g.id}`, s.headers, { checkinMin: null })).json();
    expect(off.nextWakeAt).toBeNull();
  });

  it("the free plan gets one agent and slower check-ins", async () => {
    const s = await signup(t);
    expect((await post("/v1/user-agents", s.headers, { name: "One", checkinMin: 30 })).json()).toMatchObject({ error: { code: "upgrade_required" } });
    expect((await post("/v1/user-agents", s.headers, { name: "One" })).statusCode).toBe(201);
    expect((await post("/v1/user-agents", s.headers, { name: "Two" })).json()).toMatchObject({ error: { code: "upgrade_required" } });
  });
});

describe("tasks handed to an agent", () => {
  it("runs in the background with the agent's banner, memory and mode, and is ticked with the result", async () => {
    const s = await paidUser();
    const g = (await post("/v1/user-agents", s.headers, { name: "Scout", role: "Research", instructions: "Be brief.", mode: "auto", memory: "- likes aisle seats" })).json();
    const td = (await post("/v1/todos", s.headers, { title: "Find three flights to Lisbon", agentId: g.id })).json();
    expect(td).toMatchObject({ assignee: "vixi", agentId: g.id, runStatus: "queued", sessionId: null });
    await drainRuns();
    const run = (await runsOf(s.uid)).at(-1)!;
    expect(run).toMatchObject({ status: "running" });
    expect(run.reason).toMatchObject({ source: "task", todoId: td.id });
    expect(await todoRow(td.id)).toMatchObject({ runStatus: "running", sessionId: run.sessionId });
    const p = prompts().at(-1)!;
    expect(p).toContain("[Vixi agent: Scout · run ");
    expect(p).toContain("Be brief.");
    expect(p).toContain("likes aisle seats");
    expect(p).toContain("Find three flights to Lisbon");
    expect(modes().at(-1)).toBe("auto");
    expect((await call("GET", `/v1/user-agents/${g.id}`, s.headers)).json()).toMatchObject({ status: "working", openTasks: 1, runsToday: 1, liveRun: { kind: "task", title: "Find three flights to Lisbon" } });
    await report(s.inst, run.id, { status: "ok", summary: "Three options, cheapest $412 on TAP." });
    const done = await todoRow(td.id);
    expect(done).toMatchObject({ runStatus: "done", runSummary: "Three options, cheapest $412 on TAP." });
    expect(done.doneAt).toBeTruthy();
    expect(pushes.at(-1)).toMatchObject({ title: "Scout" });
    const act = (await call("GET", `/v1/user-agents/${g.id}/activity`, s.headers)).json().activity;
    expect(act[0]).toMatchObject({ kind: "task", title: "Find three flights to Lisbon", status: "ok", todoId: td.id, routineId: null });
  });

  it("a question shows on the task and in Needs you; taking the task back stops the run", async () => {
    const s = await paidUser();
    const g = (await post("/v1/user-agents", s.headers, { name: "Ledger" })).json();
    const td = (await post("/v1/todos", s.headers, { title: "Cancel the gym membership", agentId: g.id })).json();
    await drainRuns();
    const run = (await runsOf(s.uid)).at(-1)!;
    await report(s.inst, run.id, { status: "needs_input", summary: "Which gym account?" });
    expect(await todoRow(td.id)).toMatchObject({ runStatus: "needs_input", runSummary: "Which gym account?" });
    expect((await call("GET", "/v1/needs-you", s.headers)).json().items).toMatchObject([{ agentId: g.id, name: "Ledger", question: "Which gym account?", todoId: td.id }]);
    expect((await call("GET", `/v1/user-agents/${g.id}`, s.headers)).json().status).toBe("needs_you");
    const back = (await call("PATCH", `/v1/todos/${td.id}`, s.headers, { assignee: "me" })).json();
    expect(back).toMatchObject({ assignee: "me", agentId: null, runStatus: null, sessionId: null, runSummary: null });
    expect((await runsOf(s.uid)).at(-1)!.status).toBe("cancelled");
    expect((await call("GET", "/v1/needs-you", s.headers)).json().items).toEqual([]);
  });

  it("a failed task can be retried; a task for the main Vixi runs on the person's tasks carrier", async () => {
    const s = await paidUser();
    const td = (await post("/v1/todos", s.headers, { title: "Summarise my week", assignee: "vixi" })).json();
    expect(td).toMatchObject({ assignee: "vixi", agentId: null, runStatus: "queued" });
    await drainRuns();
    const run = (await runsOf(s.uid)).at(-1)!;
    expect(prompts().at(-1)).toContain("[Vixi task · run ");
    await report(s.inst, run.id, { status: "failed", error: "model unavailable" });
    expect(await todoRow(td.id)).toMatchObject({ runStatus: "failed", runSummary: "model unavailable" });
    const again = await post(`/v1/todos/${td.id}/run`, s.headers);
    expect(again.json()).toMatchObject({ runStatus: "queued" });
    await drainRuns();
    const run2 = (await runsOf(s.uid)).at(-1)!;
    expect(run2.id).not.toBe(run.id);
    await report(s.inst, run2.id, { status: "ok", summary: "Done." });
    expect((await todoRow(td.id)).doneAt).toBeTruthy();
    // No carrier shows up among the automations.
    expect((await call("GET", "/v1/automations", s.headers)).json().automations).toEqual([]);
  });

  it("a task planned for a later day waits; at most two tasks of one owner run at once", async () => {
    const s = await paidUser();
    const g = (await post("/v1/user-agents", s.headers, { name: "Atlas" })).json();
    const later = (await post("/v1/todos", s.headers, { title: "Later", agentId: g.id, plannedFor: "2099-01-01" })).json();
    await drainRuns();
    expect(await runsOf(s.uid)).toHaveLength(0);
    expect((await todoRow(later.id)).runStatus).toBe("queued");
    const ids: string[] = [];
    for (const title of ["A", "B", "C"]) ids.push((await post("/v1/todos", s.headers, { title, agentId: g.id })).json().id);
    await drainRuns();
    const live = (await runsOf(s.uid)).filter((r) => r.status === "running");
    expect(live).toHaveLength(2);
    expect((await todoRow(ids[2]!)).runStatus).toBe("queued");
    // A slot frees: the third starts by itself.
    await report(s.inst, live[0]!.id, { status: "ok", summary: "ok" });
    await drainRuns();
    expect((await todoRow(ids[2]!)).runStatus).toBe("running");
  });
});

describe("pause, limit, wake, memory, routines", () => {
  it("pause stops everything and parks tasks; resume starts them again", async () => {
    const s = await paidUser();
    const g = (await post("/v1/user-agents", s.headers, { name: "Scout", checkinMin: 60 })).json();
    const routine = (await post("/v1/automations", s.headers, { name: "Morning inbox", kind: "agent", trigger: { type: "cron", cron: "0 8 * * *", tz: "UTC" }, action: { prompt: "Triage my inbox" }, agentId: g.id })).json();
    expect(routine).toMatchObject({ agentId: g.id, state: "active" });
    expect((await call("GET", `/v1/automations?agentId=${g.id}`, s.headers)).json().automations).toHaveLength(1);
    const td = (await post("/v1/todos", s.headers, { title: "Long job", agentId: g.id })).json();
    await drainRuns();
    expect((await todoRow(td.id)).runStatus).toBe("running");
    const paused = (await post(`/v1/user-agents/${g.id}/pause`, s.headers)).json();
    expect(paused).toMatchObject({ state: "paused", status: "paused", liveRun: null, nextWakeAt: null });
    expect((await runsOf(s.uid)).at(-1)!.status).toBe("cancelled");
    expect(await todoRow(td.id)).toMatchObject({ runStatus: "queued", sessionId: null });
    expect((await call("GET", `/v1/automations/${routine.id}`, s.headers)).json()).toMatchObject({ state: "paused" });
    // Nothing starts while paused: not a wake, not the sweep.
    expect((await post(`/v1/user-agents/${g.id}/run`, s.headers, {})).statusCode).toBe(409);
    t.clock.advance(120_000);
    await sweepTasks(t.ctx);
    await drainRuns();
    expect(await todoRow(td.id)).toMatchObject({ runStatus: "queued", sessionId: null });
    expect((await runsOf(s.uid)).filter((r) => ["queued", "waking", "running"].includes(r.status))).toEqual([]);
    const resumed = (await post(`/v1/user-agents/${g.id}/resume`, s.headers)).json();
    expect(resumed.state).toBe("active");
    expect((await call("GET", `/v1/automations/${routine.id}`, s.headers)).json()).toMatchObject({ state: "active" });
    await drainRuns();
    expect((await todoRow(td.id)).runStatus).toBe("running");
  });

  it("the daily limit holds the agent's own work, tells the person once, and never caps a wake by hand", async () => {
    const s = await paidUser();
    const g = (await post("/v1/user-agents", s.headers, { name: "Scout", dailyRuns: 1 })).json();
    const a = (await post("/v1/todos", s.headers, { title: "First", agentId: g.id })).json();
    await drainRuns();
    await report(s.inst, (await runsOf(s.uid)).at(-1)!.id, { status: "ok", summary: "ok" });
    expect((await todoRow(a.id)).doneAt).toBeTruthy();
    const b = (await post("/v1/todos", s.headers, { title: "Second", agentId: g.id })).json();
    await drainRuns();
    expect(await todoRow(b.id)).toMatchObject({ runStatus: "queued", sessionId: null });
    expect((await runsOf(s.uid)).filter((r) => r.reason?.todoId === b.id)).toHaveLength(0);
    expect(pushes.filter((p) => p.kind === "agent_limit")).toHaveLength(1);
    expect((await call("GET", `/v1/user-agents/${g.id}`, s.headers)).json()).toMatchObject({ capReached: true, runsToday: 1 });
    t.clock.advance(120_000);
    await sweepTasks(t.ctx);
    expect(pushes.filter((p) => p.kind === "agent_limit")).toHaveLength(1); // once a day
    // The person asking is never capped.
    const wake = await post(`/v1/user-agents/${g.id}/run`, s.headers, { message: "What did you find?" });
    expect(wake.statusCode).toBe(202);
    expect(wake.json()).toMatchObject({ kind: "message", status: "queued" });
    await drainRuns();
    expect((await runsOf(s.uid)).at(-1)!.status).toBe("running");
    expect(prompts().at(-1)).toContain("What did you find?");
    // Raising the limit lets the waiting task start.
    await call("PATCH", `/v1/user-agents/${g.id}`, s.headers, { dailyRuns: 10 });
    await drainRuns();
    expect((await todoRow(b.id)).runStatus).toBe("running");
  });

  it("the agent's own tools: name lookup, self, remember, hand a task to another agent, suggestions", async () => {
    const s = await paidUser();
    const scout = (await post("/internal/instance/user-agents", s.inst, { name: "Scout", role: "Research" })).json();
    const ledger = (await post("/v1/user-agents", s.headers, { name: "Ledger" })).json();
    expect(scout.createdBy).toBe("agent");
    expect((await call("GET", "/internal/instance/user-agents/scout", s.inst)).json().id).toBe(scout.id);
    expect((await call("GET", "/internal/instance/user-agents/nobody", s.inst)).json().error.message).toContain("Scout, Ledger");
    expect((await call("GET", "/internal/instance/user-agents/self", s.inst)).statusCode).toBe(404);
    // A message wakes Scout; in that run Scout remembers something and hands a task to Ledger.
    await post(`/internal/instance/user-agents/Scout/run`, s.inst, { message: "Look into the Q3 invoices" });
    await drainRuns();
    const run = (await runsOf(s.uid)).at(-1)!;
    const inRun = { ...s.inst, "x-vixi-session": run.sessionId! };
    expect((await post("/internal/instance/user-agents/self/remember", inRun, { append: "Invoices live in the Finance folder" })).json()).toMatchObject({ ok: true });
    const mem = (await call("GET", `/v1/user-agents/${scout.id}`, s.headers)).json();
    expect(mem.memory).toMatch(/^- \[\d{4}-\d{2}-\d{2}\] Invoices live in the Finance folder$/);
    expect(mem.memoryBy).toBe("agent");
    const handed = (await post("/internal/instance/todos", inRun, { title: "Pay invoice 118", agent: "ledger", listName: "Finance", sessionId: run.sessionId })).json();
    expect(handed).toMatchObject({ assignee: "vixi", agentId: ledger.id, runStatus: "queued", sessionId: null });
    expect((await call("GET", "/v1/todo-lists", s.headers)).json().lists.map((l: { name: string }) => l.name)).toContain("Finance");
    await drainRuns();
    expect((await runsOf(s.uid)).at(-1)!.reason).toMatchObject({ source: "task", todoId: handed.id, depth: 1 });
    const view = (await call("GET", "/internal/instance/todos?view=all", s.inst)).json();
    expect(view.agents.map((x: { name: string }) => x.name).sort()).toEqual(["Ledger", "Scout"]);
    // Suggestions change nothing until accepted; accepting is undoable.
    const mine = (await post("/v1/todos", s.headers, { title: "Renew passport" })).json();
    const sug = (await post("/internal/instance/todos/suggestions", inRun, { suggestions: [
      { kind: "add", fields: { title: "Book the dentist" }, reason: "You mentioned a toothache." },
      { kind: "complete", todoId: mine.id, reason: "The confirmation email arrived." },
      { kind: "complete", todoId: mine.id, reason: "duplicate" },
    ] })).json();
    expect(sug.suggestions).toHaveLength(2);
    expect(sug.dropped).toBe(1);
    expect(sug.suggestions[0]).toMatchObject({ kind: "add", title: "Book the dentist", agentId: scout.id });
    const open = (await call("GET", "/v1/todos/suggestions", s.headers)).json().suggestions;
    expect(open).toHaveLength(2);
    expect((await todoRow(mine.id)).doneAt).toBeNull();
    const acc = (await post(`/v1/todos/suggestions/${open[1].id}/accept`, s.headers)).json();
    expect(acc).toMatchObject({ ok: true, todo: { id: mine.id } });
    expect(acc.changeId).toBeTruthy();
    expect((await todoRow(mine.id)).doneAt).toBeTruthy();
    expect((await post(`/v1/todos/suggestions/${open[0].id}/dismiss`, s.headers)).json()).toEqual({ ok: true });
    expect((await call("GET", "/v1/todos/suggestions", s.headers)).json().suggestions).toEqual([]);
    expect((await post(`/v1/todos/suggestions/${open[0].id}/accept`, s.headers)).statusCode).toBe(404);
  });

  it("deleting an agent stops its work, removes its routines and gives its tasks back", async () => {
    const s = await paidUser();
    const g = (await post("/v1/user-agents", s.headers, { name: "Temp" })).json();
    const routine = (await post("/v1/automations", s.headers, { name: "Daily", kind: "agent", trigger: { type: "cron", cron: "0 8 * * *", tz: "UTC" }, action: { prompt: "x" }, agentId: g.id })).json();
    const td = (await post("/v1/todos", s.headers, { title: "Open task", agentId: g.id })).json();
    await drainRuns();
    expect((await call("DELETE", `/v1/user-agents/${g.id}`, s.headers)).json()).toEqual({ ok: true });
    expect(await todoRow(td.id)).toMatchObject({ assignee: "me", agentId: null, runStatus: null });
    expect((await call("GET", `/v1/automations/${routine.id}`, s.headers)).statusCode).toBe(404);
    expect((await call("GET", `/v1/user-agents/${g.id}`, s.headers)).statusCode).toBe(404);
    expect((await runsOf(s.uid)).every((r) => r.status === "cancelled")).toBe(true);
    expect((await call("GET", "/v1/user-agents", s.headers)).json().agents).toEqual([]);
  });

  it("an agent's run chat is marked background (kept out of the chat list) and sends no 'A chat is done' notice", async () => {
    const s = await paidUser();
    const g = (await post("/v1/user-agents", s.headers, { name: "Scout", checkinMin: null })).json();
    const td = (await post("/v1/todos", s.headers, { title: "Sort the inbox", agentId: g.id })).json();
    await drainRuns();
    const run = (await runsOf(s.uid)).at(-1)!;
    const sid = `vixiauto_${run.id}`;                       // the id a real instance gives the run's chat
    const row = (id: string, runState: string) => ({ id, title: id === sid ? "Scout · Sort the inbox" : "Trip plan", runState, runId: "run_1", lastSeq: 1, lastActive: t.clock.now() });
    const tell = (rows: unknown[]) => post("/internal/instance/sessions", s.inst, { sessions: rows });
    expect((await tell([row(sid, "running"), row("api_chat", "running")])).statusCode).toBe(200);
    const list = (await call("GET", "/v1/sessions", s.headers)).json();
    expect(list.sessions.find((x: { id: string }) => x.id === sid)).toMatchObject({ background: true });
    expect(list.sessions.find((x: { id: string }) => x.id === "api_chat").background).toBeUndefined();
    // The run ends quietly; both chats report completed. Only the person's own chat gets "A chat is done".
    await report(s.inst, run.id, { status: "silent" });
    expect((await tell([row(sid, "completed"), row("api_chat", "completed")])).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 150));
    const sent = (id: string) => t.ctx.redis.get(redisKey("session-notice", s.uid, id, "run_1", "session_done"));
    expect(await sent("api_chat")).toBe("1");
    expect(await sent(sid)).toBeNull();
    expect(pushes).toHaveLength(0);
    expect((await todoRow(td.id)).doneAt).toBeTruthy();
    // Long after the run, a turn the person sends in that chat is told like any chat.
    t.clock.advance(10 * 60_000);
    await tell([{ ...row(sid, "running"), runId: "run_2" }]);
    await tell([{ ...row(sid, "completed"), runId: "run_2" }]);
    await new Promise((r) => setTimeout(r, 150));
    expect(await t.ctx.redis.get(redisKey("session-notice", s.uid, sid, "run_2", "session_done"))).toBe("1");
  });

  it("checks in on its schedule, stays quiet when there is nothing, and a routine runs with the agent's banner", async () => {
    const s = await paidUser();
    const g = (await post("/v1/user-agents", s.headers, { name: "Scout", role: "Inbox", checkinMin: 30 })).json();
    const routine = (await post("/v1/automations", s.headers, { name: "Morning inbox", kind: "agent", trigger: { type: "cron", cron: "0 8 * * *", tz: "UTC" }, action: { prompt: "Triage my inbox" }, agentId: g.id })).json();
    const [carrier] = await t.ctx.db.select().from(automations).where(and(eq(automations.agentId, g.id), eq(automations.system, "agent")));
    expect((carrier!.trigger as { cron: string }).cron).toMatch(/^(\d+),(\d+) 7-22 \* \* \*$/);
    // Its check-in time comes (the clock moves hours ahead, so from here the services are called directly).
    t.clock.set(new Date(carrier!.nextRunAt!.getTime() + 1000).toISOString());
    const run = await auto.fireScheduled(t.ctx, carrier!.id, carrier!.nextRunAt!.getTime());
    expect(run).toMatchObject({ status: "queued" });
    await drainRuns();
    expect(prompts().at(-1)).toContain("Why you are awake: a regular check-in.");
    expect(prompts().at(-1)).toContain("reply exactly [SILENT]");
    await auto.finishRun(t.ctx, run!.id, { status: "silent" });
    expect(pushes).toHaveLength(0);
    expect((await agentActivity(t.ctx, s.uid, g.id))[0]).toMatchObject({ kind: "checkin", title: "Check-in", status: "silent" });
    // A routine of the agent runs with its banner; a check-in that falls while it works is dropped and not shown.
    await auto.runNow(t.ctx, s.uid, routine.id, { actor: "user" });
    await drainRuns();
    const p = prompts().at(-1)!;
    expect(p).toContain("[Vixi agent: Scout · run ");
    expect(p).toContain("your routine “Morning inbox”");
    expect(p).toContain("Triage my inbox");
    const [c2] = await t.ctx.db.select().from(automations).where(eq(automations.id, carrier!.id));
    t.clock.set(new Date(c2!.nextRunAt!.getTime() + 1000).toISOString());
    const dropped = await auto.fireScheduled(t.ctx, c2!.id, c2!.nextRunAt!.getTime());
    await drainRuns();
    expect((await t.ctx.db.select().from(automationRuns).where(eq(automationRuns.id, dropped!.id)))[0]).toMatchObject({ status: "skipped", error: "busy with other work" });
    const act = await agentActivity(t.ctx, s.uid, g.id);
    expect(act.map((x) => x.kind)).toEqual(["routine", "checkin"]);
    expect(act[0]).toMatchObject({ kind: "routine", title: "Morning inbox", routineId: routine.id, status: "running" });
  });
});
