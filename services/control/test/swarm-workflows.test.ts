// Swarms on the control side (docs/SWARM.md §10, lane D): the workflow `swarm` step (validation, estimate, compile
// prompt, live run on the owner's own Vixi with a fake edge, exactly-once on retry, dry mode), "save as workflow"
// (POST /v1/workflows/from-run and the instance route), and teammates as run members (task → report → run inbox).
import { WorkflowGraph } from "@hermes/protocol";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agents, agentTasks, workflowEffects, workflowRuns } from "../src/db/schema";
import { idleDeliveries } from "../src/services/agents";
import { deliverSwarmReply, fromRunGraph, retrySwarmReplies } from "../src/services/swarm";
import { atCapacity } from "../src/lib/errors";
import { compilePrompt } from "../src/services/workflows/compile";
import { setWorkflowDeps } from "../src/services/workflows/deps";
import { DEFAULT_EXEC, executeRun, type RunRow } from "../src/services/workflows/engine";
import { estimateGraph, swarmCents } from "../src/services/workflows/estimate";
import { configureWorkflows } from "../src/services/workflows/queue";
import { graphIssues } from "../src/services/workflows/store";
import { json, makeApp, signup, type FakeFetch, type TestApp } from "./helpers";
import { FakeGateway, FakeSlack } from "./workflow-helpers";
import { addMember, agentInstance, createAgent, fakeEdge, makeOrg, personInstance, tokenSub, waitFor, type Person } from "./work-helpers";

let t: TestApp;
let owner: Person, member: Person;
let orgId: string;
const edge = fakeEdge();
const inbox: Array<{ url: string; auth: string; key: string; body: Record<string, unknown> }> = [];
let inboxFail = 0;
const handler: FakeFetch = async (url, init) => {
  if (/\/u\/hermes-cloud\/swarm\/runs\/[^/]+\/inbox$/.test(url)) {
    const h = (init.headers ?? {}) as Record<string, string>;
    if (inboxFail > 0) { inboxFail--; return json(503, { error: { code: "instance_unavailable" } }); }
    inbox.push({ url, auth: String(h.authorization), key: String(h["idempotency-key"]), body: JSON.parse(String(init.body)) });
    return json(200, { ok: true, message_id: inbox.length });
  }
  return edge.handler(url, init);
};
const api = (by: { headers: Record<string, string> }, method: string, url: string, payload?: unknown) =>
  t.app.inject({ method: method as "GET", url, headers: by.headers, ...(payload !== undefined ? { payload: payload as object } : {}) });

const swarmGraph = (cfg: Record<string, unknown>, extra: Array<Record<string, unknown>> = []) => ({
  nodes: [{ id: "trigger", type: "trigger", config: { kind: "manual" }, next: ["research"] }, { id: "research", type: "swarm", config: cfg, next: extra.map((n) => n.id) }, ...extra],
});
const CFG = { goal: "Research {{trigger.topic}}", members: [{ goal: "Pricing", node: "Alex's Mac" }, { goal: "News", node: "Office PC" }], budget_usd: 2 };

beforeAll(async () => {
  t = await makeApp({ fetch: handler });
  // No worker: these tests drive executeRun themselves (one at a time, deterministic).
  configureWorkflows(t.ctx, { prefix: `t-swarm-${Math.random().toString(36).slice(2, 8)}` });
  setWorkflowDeps(t.ctx, { gateway: new FakeGateway(), slack: new FakeSlack() });
  const o = await makeOrg(t, "Swarmco");
  owner = o.owner; orgId = o.org.org.id;
  member = await addMember(t, orgId, "member");
});
afterAll(async () => { edge.endAll(); await idleDeliveries(); await t?.close(); });

/** The chat delivery for a session (it lands right after the session id is stored). */
const chatTo = (sid: string | null) => waitFor(async () => edge.calls.find((c) => c.url.endsWith(`/sessions/${sid}/chat/stream`)));
const ex = (id: string) => ({ ...DEFAULT_EXEC, workerId: id, retryBaseMs: 1 });
const run = async (id: string) => { const [r] = await t.ctx.db.select().from(workflowRuns).where(eq(workflowRuns.id, id)); return r! as RunRow; };

describe("swarm step: graph, estimate, compile", () => {
  it("validates config: goal needed, at most 10 helpers, no duplicate helpers, teammates need delegate_task", () => {
    expect(WorkflowGraph.safeParse(swarmGraph(CFG)).success).toBe(true);
    const noGoal = WorkflowGraph.safeParse(swarmGraph({ members: [{ goal: "x" }] }));
    expect(noGoal.success).toBe(false);
    expect(JSON.stringify(noGoal.error!.issues)).toContain("invalid swarm step");
    expect(WorkflowGraph.safeParse(swarmGraph({ goal: "x", members: Array.from({ length: 11 }, (_, i) => ({ goal: `g${i}` })) })).success).toBe(false);
    expect(WorkflowGraph.safeParse(swarmGraph({ goal: "x", members: [{ goal: "a", extra: 1 }] })).success).toBe(false);
    expect(WorkflowGraph.safeParse(swarmGraph({ goal: "x", budget_usd: -1 })).success).toBe(false);
    const g = WorkflowGraph.parse(swarmGraph({ goal: "x", members: [{ goal: "Same" }, { goal: "same" }] }));
    expect(graphIssues(g).join()).toContain("same goal");
    const ok = WorkflowGraph.parse(swarmGraph(CFG));
    expect(graphIssues(ok)).toEqual([]);
    expect(graphIssues(ok, ["web_search"]).join()).toContain("delegate_task");
    expect(graphIssues(ok, ["delegate_*"])).toEqual([]);
    // templates are checked like every other step
    expect(graphIssues(WorkflowGraph.parse(swarmGraph({ goal: "{{nowhere.x}}" }))).join()).toContain("nowhere");
  });

  it("estimates (members + root) agent turns, capped by the run budget", () => {
    expect(swarmCents({ goal: "x" })).toBe(100); // 3 default helpers + root
    expect(swarmCents({ goal: "x", members: [{ goal: "a" }, { goal: "b" }] })).toBe(75);
    expect(swarmCents({ goal: "x", members: [{ goal: "a" }, { goal: "b" }], budget_usd: 0.5 })).toBe(50);
    const e = estimateGraph(WorkflowGraph.parse({ ...swarmGraph(CFG), nodes: [{ id: "trigger", type: "trigger", config: { kind: "schedule", cron: "0 9 * * 1" }, next: ["research"] }, swarmGraph(CFG).nodes[1]!] }));
    expect(e.perRunCents).toBe(75);
    expect(e.runsPerMonth).toBeGreaterThan(3);
    expect(e.breakdown.find((b) => b.nodeId === "research")?.type).toBe("swarm");
  });

  it("the compile prompt teaches the swarm step with the 'every Monday, 3 helpers' example", () => {
    const p = compilePrompt();
    expect(p).toContain("swarm");
    expect(p).toContain("every Monday, have 3 helpers research competitors");
    expect(p).toMatch(/"type": one of [^\n]*swarm/);
  });
});

describe("swarm step: live run on the owner's own Vixi", () => {
  it("delivers one task whose message starts the run (delegate_task with run_title, helpers and nodes), waits for the report, outputs the result", async () => {
    const w = await api(owner, "POST", "/v1/workflows", { name: "Weekly research", graph: swarmGraph(CFG, [{ id: "tell", type: "notify", config: { channel: "email", to: "owner", subject: "Research", body: "{{research.summary}} / {{research.result.status}}" }, next: [] }]), status: "active" });
    expect(w.statusCode, w.body).toBe(201);
    const r = await api(owner, "POST", `/v1/workflows/${w.json().id}/runs`, { payload: { topic: "competitors" } });
    expect(r.statusCode, r.body).toBe(202);
    const runId = r.json().id as string;

    // First attempt dies right before the task effect is recorded (a crash between doing and recording).
    let crash = true;
    await executeRun(t.ctx, runId, { ...ex("w1"), beforeRecord: () => { if (crash) { crash = false; throw new Error("crash"); } } });
    expect(crash).toBe(false);
    await new Promise((res) => setTimeout(res, 20));
    await executeRun(t.ctx, runId, ex("w2"));
    const after = await run(runId);
    expect(after.steps.research!.attempts).toBe(2); // retried after the crash, and found the task it had already made
    expect(after.status).toBe("waiting");
    expect(after.steps.research!.wait?.kind).toBe("agent_task");
    // exactly once: one task, one effect row for the step's key
    const tasks = await t.ctx.db.select().from(agentTasks).where(sql`${agentTasks.input}->>'workflowRunId' = ${runId}`);
    expect(tasks).toHaveLength(1);
    const effects = await t.ctx.db.select().from(workflowEffects).where(eq(workflowEffects.runId, runId));
    expect(effects.filter((e) => e.idemKey.endsWith(":task"))).toHaveLength(1);
    const task = tasks[0]!;
    expect(task.agentId).toBe(owner.id);
    expect(task.input).toMatchObject({ personal: true, swarm: { goal: "Research competitors", members: CFG.members, budget_usd: 2 }, expects: ["result"] });

    // The chat message the owner's Vixi gets: delegate_task with the helpers pinned to their computers.
    const row = await waitFor(async () => { const [x] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, task.id)); return x?.sessionId ? x : null; });
    const chat = await chatTo(row.sessionId);
    expect(tokenSub(chat.auth)).toMatchObject({ sub: owner.id, kind: "person" });
    const msg = (chat.body as { message: string }).message;
    expect(msg).toContain("Goal: Research competitors");
    expect(msg).toContain("delegate_task once");
    expect(msg).toContain(JSON.stringify({ run_title: "Weekly research: research", tasks: [{ goal: "Pricing", node: "Alex's Mac" }, { goal: "News", node: "Office PC" }], budget_usd: 2 }));
    expect(msg).toContain('result {"result": …, "members": …}');

    // Retrying the run while it waits changes nothing.
    await executeRun(t.ctx, runId, ex("w3"));
    expect(await t.ctx.db.select().from(agentTasks).where(sql`${agentTasks.input}->>'workflowRunId' = ${runId}`)).toHaveLength(1);

    // A done report without the merged result is refused; with it, the step finishes with the structured output.
    const h = personInstance(t, owner.id);
    const bad = await t.app.inject({ method: "POST", url: "/internal/agents/report", headers: h, payload: { summary: "done", status: "done", runRef: { sessionId: row.sessionId } } });
    expect(bad.statusCode).toBe(400);
    const result = { status: "done", summary: "3 competitors cut prices", findings: ["A -10%"], artifacts: [], next_steps: [], questions: [] };
    const ok = await t.app.inject({ method: "POST", url: "/internal/agents/report", headers: h, payload: {
      summary: "Competitors cut prices", status: "done", runRef: { sessionId: row.sessionId },
      result: { result, members: [{ goal: "Pricing", node: "Alex's Mac", status: "done", summary: "A -10%" }], run_id: "run_0123456789ab" },
    } });
    expect(ok.statusCode, ok.body).toBe(200);
    await executeRun(t.ctx, runId, ex("w4"));
    const fin = await run(runId);
    expect(fin.status, JSON.stringify(fin.steps)).toBe("succeeded");
    expect(fin.steps.research!.output).toMatchObject({ summary: "Competitors cut prices", result, run_id: "run_0123456789ab", taskId: task.id });
    expect(t.email.notices.find((n) => n.subject === "Research")?.text).toContain("Competitors cut prices / done");
    edge.endStream(row.sessionId!);
  });

  it("a blocked report fails the step (their fault)", async () => {
    const w = await api(owner, "POST", "/v1/workflows", { name: "Blocked swarm", graph: swarmGraph({ goal: "Do it" }), status: "active" });
    const runId = (await api(owner, "POST", `/v1/workflows/${w.json().id}/runs`, { payload: {} })).json().id as string;
    await executeRun(t.ctx, runId, ex("b1"));
    const [task] = await t.ctx.db.select().from(agentTasks).where(sql`${agentTasks.input}->>'workflowRunId' = ${runId}`);
    const row = await waitFor(async () => { const [x] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, task!.id)); return x?.sessionId ? x : null; });
    const msg = ((await chatTo(row.sessionId)).body as { message: string }).message;
    expect(msg).toContain("Split the goal into up to 3 independent parts");
    await t.app.inject({ method: "POST", url: "/internal/agents/report", headers: personInstance(t, owner.id), payload: { summary: "The PC is offline", status: "blocked", runRef: { sessionId: row.sessionId } } });
    await executeRun(t.ctx, runId, ex("b2"));
    const fin = await run(runId);
    expect(fin.status).toBe("failed");
    expect(fin.steps.research).toMatchObject({ status: "failed", fault: "their", error: "The PC is offline" });
    edge.endStream(row.sessionId!);
  });

  it("dry mode simulates the run: no task, wouldDo.startSwarm, later steps preview placeholders", async () => {
    const w = await api(owner, "POST", "/v1/workflows", { name: "Dry swarm", graph: swarmGraph(CFG, [{ id: "tell", type: "notify", config: { channel: "email", to: "owner", body: "{{research.summary}}" }, next: [] }]) });
    const before = (await t.ctx.db.select().from(agentTasks)).length;
    const r = await api(owner, "POST", `/v1/workflows/${w.json().id}/runs`, { payload: { topic: "x" }, mode: "dry" });
    expect(r.statusCode, r.body).toBe(200);
    const b = r.json();
    expect(b.run.status).toBe("succeeded");
    const wd = b.wouldDo.find((x: { nodeId: string }) => x.nodeId === "research").wouldDo.startSwarm;
    expect(wd).toMatchObject({ on: "the owner's own Vixi", goal: "Research x", members: CFG.members, budget_usd: 2, estimateCents: 75 });
    expect(b.run.steps.research.output.members).toHaveLength(2);
    expect(b.wouldDo.find((x: { nodeId: string }) => x.nodeId === "tell").wouldDo.email.text).toContain("in a live run");
    expect((await t.ctx.db.select().from(agentTasks)).length).toBe(before);
  });
});

describe("POST /v1/workflows/from-run", () => {
  const body = { name: "Competitor watch", runSpec: { goal: "Research competitors", members: [{ goal: "Pricing" }, { goal: "News", node: "Office PC" }], budget_usd: 1 }, schedule: "0 9 * * 1" };

  it("saves trigger(schedule) → swarm → email summary for an org member; manual without a schedule", async () => {
    const r = await api(member, "POST", "/v1/workflows/from-run", body);
    expect(r.statusCode, r.body).toBe(201);
    const { workflow, estimate, url } = r.json();
    expect(workflow).toMatchObject({ ownerId: member.id, agentId: null, status: "active", trigger: { kind: "schedule", cron: "0 9 * * 1" } });
    expect(workflow.graph.nodes.map((n: { id: string; type: string }) => `${n.id}:${n.type}`)).toEqual(["trigger:trigger", "competitor_watch:swarm", "send_summary:notify"]);
    expect(workflow.graph.nodes[1].config).toEqual(body.runSpec);
    expect(workflow.graph.nodes[2].config.body).toBe("{{competitor_watch.summary}}");
    expect(estimate.perRunCents).toBe(75);
    expect(url).toContain(`/app/work/workflows/${workflow.id}`);
    const manual = await api(member, "POST", "/v1/workflows/from-run", { name: "1 off", runSpec: { goal: "x" } });
    expect(manual.statusCode, manual.body).toBe(201);
    expect(manual.json().workflow.graph.nodes.map((n: { type: string }) => n.type)).toEqual(["trigger", "swarm"]);
    expect(manual.json().workflow.graph.nodes[1].id).toBe("s_1_off");
  });

  it("personal users (no organization) get 403 upgrade_required / work_only; bad specs are 400", async () => {
    const solo = await signup(t);
    const r = await api(solo, "POST", "/v1/workflows/from-run", body);
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toMatchObject({ code: "upgrade_required", details: { reason: "work_only" } });
    expect((await api(member, "POST", "/v1/workflows/from-run", { ...body, schedule: "every monday" })).statusCode).toBe(400);
    expect((await api(member, "POST", "/v1/workflows/from-run", { ...body, runSpec: { goal: "x", extra: 1 } })).statusCode).toBe(400);
  });

  it("the instance route (chat tool run_save_workflow) saves for the instance's person", async () => {
    await t.ctx.orchestrator.wake(member.id, "test");
    const r = await t.app.inject({ method: "POST", url: "/internal/workflows/from-run", headers: personInstance(t, member.id), payload: { ...body, name: "From chat", from: { runId: "run_0123456789ab", sessionId: "s1" } } });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().workflow.ownerId).toBe(member.id);
    expect(fromRunGraph({ name: "Trigger", runSpec: { goal: "x" } }).nodes[1]!.id).toBe("run_helpers");
  });
});

describe("teammates as run members", () => {
  let penny: { id: string; name: string };
  beforeAll(async () => {
    penny = await createAgent(t, member, { name: "Penny", template: "weekly-status" });
    await t.ctx.db.update(agents).set({ stage: "autonomous" }).where(eq(agents.userId, penny.id));
    await t.ctx.orchestrator.wake(member.id, "test");
  });
  const ask = (extra: Record<string, unknown> = {}) => t.app.inject({ method: "POST", url: "/internal/swarm/teammate-task", headers: personInstance(t, member.id), payload: {
    teammate: "teammate:Penny", runId: "run_aaaaaaaaaaaa", memberId: "sa_1", text: "What did finance close last week?", messageId: 7, ...extra,
  } });

  it("creates a task for the teammate (idempotent per message), and its report lands in the asking run's inbox once", async () => {
    const r = await ask();
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toMatchObject({ teammate: { id: penny.id, name: "Penny" }, created: true });
    const again = await ask();
    expect(again.statusCode).toBe(200);
    expect(again.json().taskId).toBe(r.json().taskId);
    const row = await waitFor(async () => { const [x] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, r.json().taskId)); return x?.sessionId ? x : null; });
    expect(row).toMatchObject({ agentId: penny.id, requestedBy: member.id, source: "agent" });
    expect(row.input).toMatchObject({ swarm: true, replyTo: { userId: member.id, orgId, runId: "run_aaaaaaaaaaaa", memberId: "sa_1", messageId: "7" } });
    const msg = ((await chatTo(row.sessionId)).body as { message: string }).message;
    expect(msg).toContain("What did finance close last week?");
    expect(msg).toContain("sent back to that helper");

    const h = await agentInstance(t, penny.id);
    const rep = await t.app.inject({ method: "POST", url: "/internal/agents/report", headers: h, payload: { summary: "Closed Q3 books.", status: "done", runRef: { sessionId: row.sessionId }, result: { closed: ["Q3"] } } });
    expect(rep.statusCode, rep.body).toBe(200);
    const got = await waitFor(async () => inbox.find((i) => i.body.task_id === row.id));
    expect(got.url).toBe("https://edge.test/u/hermes-cloud/swarm/runs/run_aaaaaaaaaaaa/inbox");
    expect(tokenSub(got.auth)).toMatchObject({ sub: member.id, kind: "person", org: orgId });
    expect(got.key).toBe(`swarm-reply:${row.id}`);
    expect(got.body).toMatchObject({ from: `teammate:${penny.id}`, to: "sa_1", kind: "answer", status: "done", text: "Closed Q3 books.", result: { closed: ["Q3"] }, in_reply_to: "7", teammate: { name: "Penny" } });
    const [done] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, row.id));
    expect((done!.result as { swarmReply: { status: string } }).swarmReply.status).toBe("sent");
    // the sweep never sends it twice
    await retrySwarmReplies(t.ctx);
    expect(inbox.filter((i) => i.body.task_id === row.id)).toHaveLength(1);
    edge.endStream(row.sessionId!);
  });

  it("an inbox that can't be reached is retried by the sweep", async () => {
    inboxFail = 1;
    const r = await ask({ messageId: 8, memberId: "sa_2" });
    const row = await waitFor(async () => { const [x] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, r.json().taskId)); return x?.sessionId ? x : null; });
    await t.app.inject({ method: "POST", url: "/internal/agents/report", headers: await agentInstance(t, penny.id), payload: { summary: "Can't see payroll.", status: "blocked", runRef: { sessionId: row.sessionId } } });
    const [mid] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, row.id));
    expect((mid!.result as { swarmReply: { status: string } }).swarmReply.status).toBe("retry");
    // Backoff: not again within the first minute.
    await retrySwarmReplies(t.ctx);
    expect(inbox.find((i) => i.body.task_id === row.id)).toBeUndefined();
    t.clock.advance(61_000);
    expect(await retrySwarmReplies(t.ctx)).toBeGreaterThan(0);
    const got = inbox.find((i) => i.body.task_id === row.id)!;
    expect(got.body).toMatchObject({ status: "blocked", text: "Can't see payroll.", to: "sa_2" });
    edge.endStream(row.sessionId!);
  });

  it("a reply held back by capacity is not an attempt and waits up to an hour", async () => {
    const r = await ask({ messageId: 9, memberId: "sa_3" });
    const row = await waitFor(async () => { const [x] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, r.json().taskId)); return x?.sessionId ? x : null; });
    const wake = t.ctx.orchestrator.wake.bind(t.ctx.orchestrator);
    t.ctx.orchestrator.wake = async (userId: string, actor?: string) => { if (actor === "system:swarm-reply") throw atCapacity(30); return wake(userId, actor); };
    try {
      await t.app.inject({ method: "POST", url: "/internal/agents/report", headers: await agentInstance(t, penny.id), payload: { summary: "Later.", status: "done", runRef: { sessionId: row.sessionId } } });
      for (let i = 0; i < 10; i++) {
        t.clock.advance(5 * 60_000);
        expect(await deliverSwarmReply(t.ctx, row.id)).toBe("retry");
      }
      const [mid] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, row.id));
      expect((mid!.result as { swarmReply: { status: string; attempts: number } }).swarmReply).toMatchObject({ status: "retry", attempts: 0 });
      t.clock.advance(15 * 60_000);
      expect(await deliverSwarmReply(t.ctx, row.id)).toBe("failed");
    } finally { t.ctx.orchestrator.wake = wake; }
    edge.endStream(row.sessionId!);
  });

  it("permissions: same org only, unknown/paused teammates refused, personal users refused, bad run ids rejected", async () => {
    expect((await ask({ teammate: "Nobody" })).statusCode).toBe(404);
    expect((await ask({ runId: "nope" })).statusCode).toBe(400);
    await t.ctx.db.update(agents).set({ stage: "paused" }).where(eq(agents.userId, penny.id));
    expect((await ask({ messageId: 99 })).statusCode).toBe(409);
    await t.ctx.db.update(agents).set({ stage: "autonomous" }).where(eq(agents.userId, penny.id));
    // another org's member can't reach Penny
    const other = await makeOrg(t, "Otherco");
    await t.ctx.orchestrator.wake(other.owner.id, "test");
    const x = await t.app.inject({ method: "POST", url: "/internal/swarm/teammate-task", headers: personInstance(t, other.owner.id), payload: { teammate: "Penny", runId: "run_bbbbbbbbbbbb", memberId: "sa_1", text: "hi" } });
    expect(x.statusCode).toBe(404);
    const solo = await signup(t);
    await t.ctx.orchestrator.wake(solo.auth.user.id, "test");
    const s = await t.app.inject({ method: "POST", url: "/internal/swarm/teammate-task", headers: personInstance(t, solo.auth.user.id), payload: { teammate: "Penny", runId: "run_bbbbbbbbbbbb", memberId: "sa_1", text: "hi" } });
    expect(s.statusCode).toBe(403);
    expect(await t.ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, penny.id), sql`${agentTasks.input}->'replyTo'->>'runId' = 'run_bbbbbbbbbbbb'`))).toHaveLength(0);
  });
});
