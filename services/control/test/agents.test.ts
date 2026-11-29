// Vixi AI for Work E2.1 AI teammates: CRUD + mailbox + audit, stages with the promotion rule, tasks delivered to the
// agent's instance through the edge, shadow proposals, reports, scorecard, digests, delegations, budgets.
import { AGENT_EMAIL_DOMAIN } from "../src/lib/org";
import type { AgentDto, AgentTaskDto, Scorecard } from "@hermes/protocol";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agents, agentTasks, audit, devices, documents, instances, spaceMembers, users } from "../src/db/schema";
import { resolvePrincipal, spacesFor } from "../src/services/knowledge/acl";
import { awaitWorkReady, checkAgentBudgets, deliverQueuedTasks, deliverTask, idleDeliveries, reportToOwner, runDigests, sweepOrphanedTasks } from "../src/services/agents";
import { json, makeApp, type TestApp } from "./helpers";
import { addMember, agentInstance, createAgent, fakeEdge, makeOrg, tokenSub, waitFor, type Person } from "./work-helpers";

let t: TestApp;
let owner: Person, member: Person, viewer: Person, admin: Person;
let orgId: string, orgSlug: string;
const edge = fakeEdge();

const api = (by: Person, method: string, url: string, payload?: unknown) => t.app.inject({ method: method as "GET", url, headers: by.headers, ...(payload !== undefined ? { payload: payload as object } : {}) });
const settle = async () => { await new Promise((r) => setTimeout(r, 30)); };
const delivered = (taskId: string, ms = 15_000) => waitFor(async () => (await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, taskId)))[0]?.sessionId ? (await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, taskId)))[0] : null, ms);

beforeAll(async () => {
  // The fake driver never brings an instance up: without a high cap the boot stagger (MAX_CONCURRENT_WAKING) would hold
  // the line behind the earlier tests' instances still "waking".
  t = await makeApp({ fetch: edge.handler, env: { MAX_CONCURRENT_WAKING: "1000" } });
  const o = await makeOrg(t, "Teamco");
  owner = o.owner; orgId = o.org.org.id; orgSlug = o.org.org.slug;
  member = await addMember(t, orgId, "member");
  viewer = await addMember(t, orgId, "viewer");
  admin = await addMember(t, orgId, "admin");
});
afterAll(async () => { edge.endAll(); await idleDeliveries(); await t?.close(); });

describe("teammate CRUD", () => {
  it("creates the agent user, its mailbox and an audit entry", async () => {
    const a = await createAgent(t, member, { name: "Penny Finance", job: "You process invoices.", budget: 2500, digest: { cadence: "daily", channel: "email" } });
    expect(a).toMatchObject({ name: "Penny Finance", ownerId: member.id, stage: "shadow", mailbox: `penny-finance.${orgSlug}@${AGENT_EMAIL_DOMAIN}`, budgetCentsMonth: 2500, tools: ["*"] });
    const [u] = await t.ctx.db.select().from(users).where(eq(users.id, a.id));
    expect(u).toMatchObject({ kind: "agent", orgId, email: a.mailbox });
    const [au] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "agent.create"), eq(audit.target, a.id)));
    expect(au!.meta).toMatchObject({ ownerId: member.id, mailbox: a.mailbox });
    const list = await api(owner, "GET", "/v1/agents");
    expect((list.json().agents as AgentDto[]).map((x) => x.id)).toContain(a.id);
  });

  it("enforces who may create and manage", async () => {
    expect((await api(viewer, "POST", "/v1/agents", { name: "Nope", job: "x" })).statusCode).toBe(403);
    expect((await api(member, "POST", "/v1/agents", { name: "Theirs", job: "x", ownerId: owner.id })).statusCode).toBe(403);
    expect((await api(member, "POST", "/v1/agents", { name: "NoJob" })).statusCode).toBe(400);
    const a = await createAgent(t, admin, { name: "Owned By Member", job: "x", ownerId: member.id });
    expect(a.ownerId).toBe(member.id);
    const other = await addMember(t, orgId, "member");
    expect((await api(other, "PATCH", `/v1/agents/${a.id}`, { job: "hijack" })).statusCode).toBe(403);
    const ok = await api(member, "PATCH", `/v1/agents/${a.id}`, { job: "Better job", tools: ["company_search", "report_to_owner"] });
    expect(ok.json()).toMatchObject({ job: "Better job", tools: ["company_search", "report_to_owner"] });
    expect((await api(member, "PATCH", `/v1/agents/${a.id}`, { ownerId: other.id })).statusCode).toBe(403); // only admins reassign
    expect((await api(admin, "PATCH", `/v1/agents/${a.id}`, { ownerId: other.id })).json().ownerId).toBe(other.id);
    expect((await api(owner, "GET", "/v1/agents/not-a-uuid")).statusCode).toBe(404);
  });

  it("shows the job prompt only to the owner and admins", async () => {
    const a = await createAgent(t, member, { name: "Secret Sauce", job: "Internal instructions only." });
    const other = await addMember(t, orgId, "member");
    const theirs = (await api(other, "GET", `/v1/agents/${a.id}`)).json() as AgentDto;
    expect(theirs.job).toBe("");
    expect(((await api(other, "GET", "/v1/agents")).json().agents as AgentDto[]).find((x) => x.id === a.id)!.job).toBe("");
    expect(((await api(member, "GET", `/v1/agents/${a.id}`)).json() as AgentDto).job).toBe("Internal instructions only.");
    expect(((await api(admin, "GET", `/v1/agents/${a.id}`)).json() as AgentDto).job).toBe("Internal instructions only.");
  });

  it("retiring suspends the agent user and revokes its delegations", async () => {
    const a = await createAgent(t, member, { name: "Shortlived", job: "x" });
    const d = await api(member, "POST", "/v1/delegations", { agentId: a.id, tools: ["connected_api"], expiresAt: new Date(t.clock.now() + 86_400_000).toISOString() });
    expect(d.statusCode).toBe(201);
    expect((await api(member, "DELETE", `/v1/agents/${a.id}`)).statusCode).toBe(204);
    expect((await api(member, "GET", `/v1/agents/${a.id}`)).json().stage).toBe("retired");
    const ds = await api(member, "GET", `/v1/delegations?agentId=${a.id}`);
    expect(ds.json().delegations[0].revokedAt).toBeTruthy();
    expect((await api(member, "POST", `/v1/agents/${a.id}/stage`, { stage: "shadow" })).statusCode).toBe(409);
  });

  it("retiring cancels its queued and waiting tasks; one queued afterwards is cancelled at delivery (item 90)", async () => {
    const a = await createAgent(t, member, { name: "Leaving Soon", job: "x" });
    const task = (status: "queued" | "waiting_approval") => ({ agentId: a.id, orgId, source: "web" as const, requestedBy: member.id, title: `t-${status}`, input: {}, status });
    const before = await t.ctx.db.insert(agentTasks).values([task("queued"), task("waiting_approval")]).returning();
    expect((await api(member, "DELETE", `/v1/agents/${a.id}`)).statusCode).toBe(204);
    for (const r of before) expect((await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, r.id)))[0]!.status).toBe("cancelled");
    const [late] = await t.ctx.db.insert(agentTasks).values(task("queued")).returning();
    expect((await deliverTask(t.ctx, late!.id))?.status).toBe("cancelled");
  });
});

describe("stages and shadow proposals", () => {
  const propose = async (h: Record<string, string>, n: number) => {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const r = await t.app.inject({ method: "POST", url: "/internal/agents/propose", headers: h, payload: { action: "connected_api", args: { method: "POST", path: `/crm/${i}` }, reason: `update ${i}`, runRef: { sessionId: null, taskId: null }, tainted: false } });
      expect(r.statusCode).toBe(201);
      ids.push(r.json().id);
    }
    return ids;
  };

  it("shadow → supervised needs ≥10 reviewed proposals at ≥80% accepted", async () => {
    const a = await createAgent(t, member, { name: "Trainee", job: "x" });
    const h = await agentInstance(t, a.id);
    // shadow: non-read calls are proposals
    const ev = await t.app.inject({ method: "POST", url: "/internal/policy/evaluate", headers: h, payload: { tool: "connected_api", args: { method: "POST", path: "/x" }, context: { tainted: false, runRef: {} } } });
    expect(ev.json().decision).toBe("propose");
    expect((await api(member, "POST", `/v1/agents/${a.id}/stage`, { stage: "supervised" })).statusCode).toBe(409);
    const ids = await propose(h, 10);
    for (const [i, id] of ids.entries()) {
      const r = await api(member, "POST", `/v1/agents/${a.id}/tasks/${id}/${i < 8 ? "accept" : "reject"}`, {});
      expect(r.statusCode).toBe(200);
      expect((r.json() as AgentTaskDto).accepted).toBe(i < 8);
    }
    expect((await api(member, "POST", `/v1/agents/${a.id}/tasks/${ids[0]}/reject`, {})).statusCode).toBe(409); // already reviewed
    const list = await api(member, "GET", `/v1/agents/${a.id}/tasks?proposals=true`);
    expect(list.json().tasks).toHaveLength(10);
    const sc = (await api(member, "GET", `/v1/agents/${a.id}/scorecard`)).json() as Scorecard;
    expect(sc).toMatchObject({ proposals: { total: 10, decided: 10, accepted: 8 }, acceptRate: 0.8, promotion: { eligible: true } });
    const up = await api(member, "POST", `/v1/agents/${a.id}/stage`, { stage: "supervised" });
    expect(up.statusCode).toBe(200);
    expect(up.json().stage).toBe("supervised");
    const [au] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "agent.stage"), eq(audit.target, a.id)));
    expect(au!.meta).toMatchObject({ from: "shadow", to: "supervised" });
  });

  it("below 80% only an admin override promotes, and the override is audited", async () => {
    const a = await createAgent(t, member, { name: "Sloppy", job: "x" });
    const h = await agentInstance(t, a.id);
    const ids = await propose(h, 10);
    for (const [i, id] of ids.entries()) await api(member, "POST", `/v1/agents/${a.id}/tasks/${id}/${i < 7 ? "accept" : "reject"}`, {});
    expect((await api(member, "POST", `/v1/agents/${a.id}/stage`, { stage: "supervised" })).statusCode).toBe(409);
    expect((await api(member, "POST", `/v1/agents/${a.id}/stage`, { stage: "supervised", override: true })).statusCode).toBe(403);
    const r = await api(admin, "POST", `/v1/agents/${a.id}/stage`, { stage: "autonomous", override: true, reason: "pilot" });
    expect(r.statusCode).toBe(200);
    const [au] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "agent.stage.override"), eq(audit.target, a.id)));
    expect(au!.meta).toMatchObject({ from: "shadow", to: "autonomous", reason: "pilot", stats: { decided: 10, accepted: 7 } });
    // demotion is always allowed; pausing cuts it off
    expect((await api(member, "POST", `/v1/agents/${a.id}/stage`, { stage: "paused" })).json().stage).toBe("paused");
    expect((await t.app.inject({ method: "POST", url: "/internal/agents/propose", headers: h, payload: { action: "x", args: {}, reason: "", runRef: {} } })).statusCode).toBe(401);
  });
});

describe("tasks", () => {
  let a: AgentDto;
  beforeAll(async () => {
    a = await createAgent(t, member, { name: "Worker", template: "weekly-status" });
    await t.ctx.db.update(agents).set({ stage: "autonomous" }).where(eq(agents.userId, a.id));
  });

  it("queues → wakes the instance → delivers as a chat message through the edge with the agent's token", async () => {
    const r = await api(member, "POST", `/v1/agents/${a.id}/tasks`, { title: "Write the eng update", input: { details: "Use Linear and GitHub", due: "2026-10-16" } });
    expect(r.statusCode).toBe(201);
    await delivered(r.json().id);
    const created = edge.calls.find((c) => c.url === "https://edge.test/u/api/sessions" && tokenSub(c.auth).sub === a.id);
    expect(created).toBeTruthy();
    expect(tokenSub(created!.auth)).toMatchObject({ sub: a.id, kind: "agent", org: orgId });
    const chat = edge.calls.find((c) => /\/u\/api\/sessions\/s\d+\/chat\/stream$/.test(c.url) && tokenSub(c.auth).sub === a.id)!;
    expect((chat.body as { message: string }).message).toContain("Write the eng update");
    expect((chat.body as { message: string }).message).toContain("Use Linear and GitHub");
    expect([...t.driver.services.values()].some((s) => s.spec.userId === a.id)).toBe(true);
    const [row] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, r.json().id));
    expect(row).toMatchObject({ status: "running", requestedBy: member.id });
    expect(row!.sessionId).toMatch(/^s\d+$/);
    const [dev] = await t.ctx.db.select().from(devices).where(eq(devices.userId, a.id));
    expect(dev).toMatchObject({ platform: "node", revokedAt: null });

    // the agent reports done for this run → task done, owner emailed
    const h = await agentInstance(t, a.id);
    const rep = await t.app.inject({ method: "POST", url: "/internal/agents/report", headers: h, payload: { summary: "Update drafted for review", details: "3 shipped, 1 blocked", status: "done", runRef: { sessionId: row!.sessionId, taskId: null }, tainted: false, taintReasons: [] } });
    expect(rep.statusCode).toBe(200);
    expect(rep.json().taskId).toBe(row!.id);
    const [done] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, row!.id));
    expect(done!.status).toBe("done");
    expect(t.email.notices.find((n) => n.to === member.email && n.kind === "agent_report")?.subject).toBe("Worker finished a task");
    edge.endStream(row!.sessionId!);
  });

  it("a turn that ends without a report is nudged once, then fails as no_report and the owner is told once (every source)", async () => {
    for (const source of ["web", "slack"] as const) {
      const before = t.email.notices.filter((n) => n.kind === "agent_escalation").length;
      const r = await api(member, "POST", `/v1/agents/${a.id}/tasks`, { title: `Quick one from ${source}`, source });
      const row = await delivered(r.json().id);
      const chats = () => edge.calls.filter((c) => c.url.endsWith(`/sessions/${row!.sessionId}/chat/stream`));
      edge.endStream(row!.sessionId!);
      await waitFor(async () => chats().length === 2);
      expect(chats().filter((c) => (c.body as { message: string }).message.includes("haven't reported"))).toHaveLength(1);
      edge.endStream(row!.sessionId!);
      await idleDeliveries();
      const [closed] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, row!.id));
      expect(closed).toMatchObject({ status: "failed", result: expect.objectContaining({ code: "no_report", status: "no_report", nudged: true, closedBy: "turn_end" }) });
      expect(chats()).toHaveLength(2);
      const told = t.email.notices.filter((n) => n.kind === "agent_escalation");
      expect(told).toHaveLength(before + 1);
      expect(told.at(-1)).toMatchObject({ to: member.email, subject: "Worker needs you" });
      expect(told.at(-1)!.text).toContain(`Quick one from ${source}`);
    }
  });

  it("a task that reports done is not nudged, failed or escalated", async () => {
    const before = t.email.notices.filter((n) => n.kind === "agent_escalation").length;
    const r = await api(member, "POST", `/v1/agents/${a.id}/tasks`, { title: "Reports fine" });
    const row = await delivered(r.json().id);
    const h = await agentInstance(t, a.id);
    const rep = await t.app.inject({ method: "POST", url: "/internal/agents/report", headers: h, payload: { summary: "Answered. Source: shipping-policy.md [1]", details: "", status: "done", runRef: { sessionId: row!.sessionId, taskId: null }, tainted: false, taintReasons: [] } });
    expect(rep.statusCode).toBe(200);
    edge.endStream(row!.sessionId!);
    await idleDeliveries();
    const chats = edge.calls.filter((c) => c.url.endsWith(`/sessions/${row!.sessionId}/chat/stream`));
    expect(chats).toHaveLength(1);
    const [done] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, row!.id));
    expect(done).toMatchObject({ status: "done", result: expect.objectContaining({ summary: "Answered. Source: shipping-policy.md [1]" }) });
    expect((done!.result as { code?: string }).code).toBeUndefined();
    expect(t.email.notices.filter((n) => n.kind === "agent_escalation")).toHaveLength(before);
    // the task message asks for the source in the summary
    expect((chats[0]!.body as { message: string }).message).toContain("Source: <title> [1]");
  });

  it("a task left running by a control restart is requeued (not delivered yet) or adopted by the sweep and closed as no_report", async () => {
    const started = new Date(t.clock.now() - 10 * 60_000);
    const base = { agentId: a.id, orgId, source: "web" as const, requestedBy: member.id, input: {}, status: "running" as const, createdAt: started, startedAt: started };
    const [lost] = await t.ctx.db.insert(agentTasks).values({ ...base, title: "Lost while waking", result: { phase: "starting" } }).returning();
    const [orphan] = await t.ctx.db.insert(agentTasks).values({ ...base, title: "Lost while working", sessionId: "s-orphan", result: { phase: "working" } }).returning();
    const [fresh] = await t.ctx.db.insert(agentTasks).values({ ...base, title: "Just started", startedAt: new Date(t.clock.now()), sessionId: "s-fresh" }).returning();
    // an agent mid-turn (its instance reports a run) is left alone until the turn ends
    await t.ctx.db.update(instances).set({ status: "running", lastSnapshot: { activeRuns: 1, backgroundProcesses: 0, activeSubagents: 0 } as never }).where(eq(instances.userId, a.id));
    expect(await sweepOrphanedTasks(t.ctx)).toMatchObject({ requeued: 1, adopted: 0 });
    expect((await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, lost!.id)))[0]).toMatchObject({ status: "queued", startedAt: null });
    await t.ctx.db.update(agentTasks).set({ status: "cancelled" }).where(eq(agentTasks.id, lost!.id)); // keep the rest of the suite's queue clean
    await t.ctx.db.update(instances).set({ lastSnapshot: { activeRuns: 0, backgroundProcesses: 0, activeSubagents: 0 } as never }).where(eq(instances.userId, a.id));
    const before = t.email.notices.filter((n) => n.kind === "agent_escalation").length;
    expect(await sweepOrphanedTasks(t.ctx)).toMatchObject({ requeued: 0, adopted: 1 });
    expect(await sweepOrphanedTasks(t.ctx)).toMatchObject({ adopted: 0 }); // the adopter holds the lease
    const nudges = () => edge.calls.filter((c) => c.url.endsWith("/sessions/s-orphan/chat/stream"));
    await waitFor(async () => nudges().length === 1);
    expect((nudges()[0]!.body as { message: string }).message).toContain("haven't reported");
    edge.endStream("s-orphan");
    await idleDeliveries();
    expect((await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, orphan!.id)))[0]).toMatchObject({ status: "failed", result: expect.objectContaining({ code: "no_report", nudged: true, closedBy: "sweep" }) });
    expect(t.email.notices.filter((n) => n.kind === "agent_escalation")).toHaveLength(before + 1);
    expect((await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, fresh!.id)))[0]!.status).toBe("running");
    await t.ctx.db.update(agentTasks).set({ status: "cancelled" }).where(eq(agentTasks.id, fresh!.id));
  });

  it("a new delivery try forgets the session of a failed one, so a restart mid-try is requeued, not nudged in a dead session", async () => {
    const started = new Date(t.clock.now() - 10 * 60_000);
    // an earlier try created s-dead, its chat failed and the task went back to the queue with sessionId still set
    const [q] = await t.ctx.db.insert(agentTasks).values({ agentId: a.id, orgId, source: "web", requestedBy: member.id, input: {}, title: "Retry after a failed chat", status: "queued", sessionId: "s-dead", createdAt: started }).returning();
    // the next try is claimed and fails before it has a session of its own
    let refused = false;
    edge.refuseCreate.push(() => (refused ? null : ((refused = true), { status: 500, code: "boom" })));
    await deliverTask(t.ctx, q!.id);
    expect(refused).toBe(true);
    expect((await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, q!.id)))[0]).toMatchObject({ status: "queued", sessionId: null });
    // a try that control lost at that same point (claimed, no session yet, no lease) is requeued by the sweep
    await t.ctx.db.update(agentTasks).set({ status: "running", startedAt: started }).where(eq(agentTasks.id, q!.id));
    await t.ctx.db.update(instances).set({ lastSnapshot: { activeRuns: 0, backgroundProcesses: 0, activeSubagents: 0 } as never }).where(eq(instances.userId, a.id));
    expect(await sweepOrphanedTasks(t.ctx)).toMatchObject({ requeued: 1, adopted: 0 });
    expect(edge.calls.filter((c) => c.url.endsWith("/sessions/s-dead/chat/stream"))).toHaveLength(0);
    await t.ctx.db.update(agentTasks).set({ status: "cancelled" }).where(eq(agentTasks.id, q!.id));
  });

  it("waits for the instance to confirm its Work tools before the task is delivered", async () => {
    const r = await api(member, "POST", `/v1/agents/${a.id}/tasks`, { title: "Ready first" });
    const row = await delivered(r.json().id);
    const order = edge.calls.map((c) => c.url);
    const ready = order.findIndex((u, i) => u.includes("/work/ready") && order.slice(i).some((x) => x.endsWith(`/sessions/${row!.sessionId}/chat/stream`)));
    expect(ready).toBeGreaterThanOrEqual(0);
    edge.endStream(row!.sessionId!);
    edge.endStream(row!.sessionId!);
  });

  it("a cold instance (probe fails while it boots, then answers before the org is applied) is asked again, and the task is delivered only once its tools are applied", async () => {
    edge.readyReplies.push(503, "pending", 503);
    const r = await api(member, "POST", `/v1/agents/${a.id}/tasks`, { title: "Cold boot" });
    const row = await delivered(r.json().id, 30_000);
    const order = edge.calls.map((c) => c.url);
    const probes = order.map((u, i) => (u.includes("/work/ready") ? i : -1)).filter((i) => i >= 0);
    const chatAt = order.findIndex((u) => u.endsWith(`/sessions/${row!.sessionId}/chat/stream`));
    expect(probes.filter((i) => i < chatAt).slice(-4)).toHaveLength(4); // 503, pending, 503, then ready
    expect(edge.readyReplies).toHaveLength(0);
    const [ev] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "agent.task.ready"), eq(audit.target, row!.id)));
    expect(ev!.meta).toMatchObject({ outcome: "ready", recycled: false });
    expect((ev!.meta as { waitedMs: number }).waitedMs).toBeGreaterThanOrEqual(2_000);
    edge.endStream(row!.sessionId!);
    edge.endStream(row!.sessionId!);
  });

  it("the ready probe gives up after its budget (unknown), and does not retry a refusal such as capacity", async () => {
    const h = { authorization: "Bearer x" };
    const probes = () => edge.calls.filter((c) => c.url.includes("/work/ready")).length;
    let n0 = probes();
    edge.readyReplies.push(...Array(200).fill(503));
    expect(await awaitWorkReady(t.ctx, "http://edge.test", h, { budgetMs: 80, retryMs: 10 })).toBe("unknown");
    expect(probes() - n0).toBeGreaterThan(2);
    edge.readyReplies.length = 0;
    n0 = probes();
    edge.readyReplies.push(429);
    expect(await awaitWorkReady(t.ctx, "http://edge.test", h, { budgetMs: 5_000, retryMs: 10 })).toBe("unknown");
    expect(probes() - n0).toBe(1);
    expect(await awaitWorkReady(t.ctx, "http://edge.test", h, { budgetMs: 5_000, retryMs: 10 })).toBe("ready");
  });

  it("a stale daemon (404 on the ready probe) is recycled once, and the task waits for the recycled instance's tools before it is delivered", async () => {
    edge.readyReplies.push(404);
    const r = await api(member, "POST", `/v1/agents/${a.id}/tasks`, { title: "Stale daemon" });
    const row = await delivered(r.json().id, 90_000); // sleep + wake + a second probe
    expect((row!.result as { recycled?: boolean }).recycled).toBe(true);
    const order = edge.calls.map((c) => c.url);
    const probes = order.map((u, i) => (u.includes("/work/ready") ? i : -1)).filter((i) => i >= 0);
    const chatAt = order.findIndex((u) => u.endsWith(`/sessions/${row!.sessionId}/chat/stream`));
    // the probe that found the daemon stale, then a second one after the recycle, both before the chat message
    expect(probes.filter((i) => i < chatAt).length).toBeGreaterThanOrEqual(2);
    const [ev] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "agent.task.ready"), eq(audit.target, row!.id)));
    expect(ev!.meta).toMatchObject({ outcome: "ready", recycled: true });
    edge.endStream(row!.sessionId!);
    edge.endStream(row!.sessionId!);
  });

  it("a task from the phone is recorded as mobile; an unknown source is still refused", async () => {
    const r = await api(member, "POST", `/v1/agents/${a.id}/tasks`, { title: "From my phone", source: "mobile" });
    expect(r.statusCode).toBe(201);
    expect(r.json().source).toBe("mobile");
    await delivered(r.json().id);
    expect((await api(member, "POST", `/v1/agents/${a.id}/tasks`, { title: "x", source: "carrier-pigeon" })).statusCode).toBe(400);
  });

  it("session titles are unique per task and at most 100 characters", async () => {
    const title = `Same title ${"x".repeat(120)}`;
    const ids = [(await api(member, "POST", `/v1/agents/${a.id}/tasks`, { title })).json().id, (await api(member, "POST", `/v1/agents/${a.id}/tasks`, { title })).json().id] as string[];
    for (const id of ids) await delivered(id);
    const titles = edge.calls.filter((c) => c.url === "https://edge.test/u/api/sessions" && String((c.body as { title?: string } | null)?.title ?? "").startsWith("Same title")).map((c) => (c.body as { title: string }).title);
    expect(titles).toHaveLength(2);
    expect(new Set(titles).size).toBe(2);
    // The two deliveries run concurrently, so their session calls can land in either order: pair each title with its task by suffix.
    for (const x of titles) expect([...x].length).toBeLessThanOrEqual(100);
    expect(titles.map((x) => x.slice(-11)).sort()).toEqual(ids.map((id) => ` · ${id.slice(0, 8)}`).sort());
  });

  it("a title clash (400 invalid_title) retries untitled in the same attempt", async () => {
    edge.refuseCreate.push((b) => b?.title?.startsWith("Clash me") ? { status: 400, code: "invalid_title", message: "Title 'Clash me' is already in use" } : null);
    try {
      const r = await api(member, "POST", `/v1/agents/${a.id}/tasks`, { title: "Clash me" });
      const row = await delivered(r.json().id);
      expect(row).toMatchObject({ status: "running" });
      expect((row!.result as { attempts?: number } | null)?.attempts ?? 0).toBe(0);
      const creates = edge.calls.filter((c) => c.url === "https://edge.test/u/api/sessions").map((c) => c.body as { title?: string });
      const i = creates.findIndex((b) => b.title?.startsWith("Clash me"));
      expect(creates[i + 1]).toEqual({});
    } finally { edge.refuseCreate.length = 0; }
  });

  it("another 400 counts as a try: after 3 the task fails with start_failed and keeps the reason", async () => {
    edge.refuseCreate.push((b) => b?.title?.startsWith("Broken start") ? { status: 400, code: "bad_request", message: "nope" } : null);
    try {
      const r = await api(member, "POST", `/v1/agents/${a.id}/tasks`, { title: "Broken start" });
      const id = r.json().id as string;
      await waitFor(async () => ((await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, id)))[0]?.result as { attempts?: number } | null)?.attempts === 1);
      await deliverQueuedTasks(t.ctx);
      await deliverQueuedTasks(t.ctx);
      const [row] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, id));
      expect(row!.status).toBe("failed");
      expect(row!.result).toMatchObject({ attempts: 3, code: "start_failed" });
      expect((row!.result as { lastError: string }).lastError).toMatch(/^bad_request: create session 400: nope/);
    } finally { edge.refuseCreate.length = 0; }
  });

  it("TST-sw0-w-014/-015: tasks and scorecards are for the owner, admins and auditors; workflows are read by members and up", async () => {
    const other = await addMember(t, orgId, "member");
    for (const [who, url, code] of [
      [member, `/v1/agents/${a.id}/tasks`, 200], [admin, `/v1/agents/${a.id}/tasks`, 200], [owner, `/v1/agents/${a.id}/scorecard`, 200],
      [other, `/v1/agents/${a.id}/tasks`, 403], [other, `/v1/agents/${a.id}/scorecard`, 403], [viewer, `/v1/agents/${a.id}/tasks`, 403],
      [member, "/v1/workflows", 200], [viewer, "/v1/workflows", 403],
    ] as const) expect((await api(who, "GET", url)).statusCode, `${who.email} ${url}`).toBe(code);
  });

  it("TST-ent-022: a teammate's avatar must be an https image address", async () => {
    for (const avatar of ["javascript:alert(1)", "data:text/html,<script>1</script>", "http://insecure.example/a.png", "file:///etc/passwd"]) {
      const r = await api(member, "POST", "/v1/agents", { name: "Av Test", job: "x", avatar });
      expect(r.statusCode, avatar).toBe(400);
    }
    const ok = await api(member, "POST", "/v1/agents", { name: "Av Fine", job: "x", avatar: "https://cdn.example/a.png" });
    expect(ok.statusCode, ok.body).toBe(201);
    expect((await api(member, "PATCH", `/v1/agents/${ok.json().id}`, { avatar: "javascript:alert(1)" })).statusCode).toBe(400);
  });

  it("capacity refusals do not burn the retry budget: the task waits and is delivered once there is room", async () => {
    t.driver.fakeCapacity = { totalBytes: 2 ** 30, reservedBytes: 2 ** 30 };
    await t.ctx.db.update(instances).set({ status: "asleep", tokenHash: null }).where(eq(instances.userId, a.id));
    try {
      const r = await api(member, "POST", `/v1/agents/${a.id}/tasks`, { title: "Needs room" });
      await settle();
      await waitFor(async () => { const [x] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, r.json().id)); return x && x.status !== "running" && x.result; });
      for (let i = 0; i < 5; i++) await deliverQueuedTasks(t.ctx);
      const [row] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, r.json().id));
      expect(row!.status).toBe("queued");
      expect((row!.result as { attempts: number }).attempts).toBe(0);
      // UX-WORK-7: "in line", not the raw capacity error.
      expect(row!.result).toMatchObject({ waiting: "capacity", lastError: null });
      expect((row!.result as { queue: { position: number } }).queue.position).toBeGreaterThanOrEqual(1);
    } finally { t.driver.fakeCapacity = null; }
    await deliverQueuedTasks(t.ctx);
    const [open] = await t.ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, a.id), eq(agentTasks.title, "Needs room")));
    expect(await delivered(open!.id)).toBeTruthy();
  });

  it("a teammate's first task at capacity: its never-created instance waits asleep in line, then is created", async () => {
    const fresh = await createAgent(t, member, { name: "First Timer", job: "x" });
    await t.ctx.db.update(agents).set({ stage: "supervised" }).where(eq(agents.userId, fresh.id));
    await t.ctx.orchestrator.idle(); // earlier tests' background admissions must not land while the worker is "full"
    t.driver.fakeCapacity = { totalBytes: 2 ** 30, reservedBytes: 2 ** 30 };
    let taskId: string;
    try {
      const r = await api(member, "POST", `/v1/agents/${fresh.id}/tasks`, { title: "Day one" });
      taskId = r.json().id;
      await settle();
      // The delivery the POST kicked off runs on its own (not an orchestrator job, so idle() does not wait for it). A new
      // task is already `queued` before that delivery claims it, so wait for its refusal (`waiting: capacity`), written
      // only after its wake has finished: until then the row can be ensure()'s placeholder (`provisioning`, no token,
      // no error), which is what this test used to read under load. The passes below are awaited one by one.
      await waitFor(async () => { const [x] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, taskId)); return x?.status === "queued" && (x.result as { waiting?: string } | null)?.waiting === "capacity"; }, 30_000);
      for (let i = 0; i < 3; i++) await deliverQueuedTasks(t.ctx);
      // Not a phantom "provisioning" row (admitQueued would skip it, it would count as awake, the reaper would error it).
      const [inst] = await t.ctx.db.select().from(instances).where(eq(instances.userId, fresh.id));
      expect(inst).toMatchObject({ status: "asleep", error: "deferred: capacity", wokeAt: null });
      expect(inst!.queuedAt).not.toBeNull();
      // A delivery pass claims the task ("running") before its wake is refused and puts it back; under load one can still be
      // finishing here, so wait for the settled state instead of reading it mid-flight.
      const row = await waitFor(async () => { const [x] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, taskId)); return x?.status === "queued" ? x : null; });
      expect(row!.result).toMatchObject({ waiting: "capacity", lastError: null, attempts: 0 });
    } finally { t.driver.fakeCapacity = null; }
    // Room again: the queue itself lets the teammate in (a first start is a provision), no client needed.
    expect(await t.ctx.orchestrator.admitQueued()).toContain(fresh.id);
    const [inst] = await t.ctx.db.select().from(instances).where(eq(instances.userId, fresh.id));
    expect(inst).toMatchObject({ status: "provisioning", queuedAt: null, error: null });
    await deliverQueuedTasks(t.ctx);
    expect(await delivered(taskId!)).toBeTruthy();
  });

  it("a paused teammate's tasks wait in the queue", async () => {
    const p = await createAgent(t, member, { name: "Sleepy", job: "x" });
    await t.ctx.db.update(agents).set({ stage: "paused" }).where(eq(agents.userId, p.id));
    const r = await api(member, "POST", `/v1/agents/${p.id}/tasks`, { title: "Later" });
    await settle();
    const [row] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, r.json().id));
    expect(row!.status).toBe("queued");
  });

  it("create_task_for: teammate → teammate (inherits taint) and teammate → person (notified)", async () => {
    const h = await agentInstance(t, a.id);
    const helper = await createAgent(t, member, { name: "Helper Bee", job: "x" });
    await t.ctx.db.update(agents).set({ stage: "supervised" }).where(eq(agents.userId, helper.id));
    const r = await t.app.inject({ method: "POST", url: "/internal/agents/tasks", headers: h, payload: { assignee: "helper bee", title: "Check numbers", input: { details: "Q3 sheet", onBehalfOf: owner.id }, runRef: { sessionId: null, taskId: null }, tainted: true } });
    expect(r.statusCode).toBe(201);
    expect(r.json().assignee).toMatchObject({ kind: "agent", id: helper.id });
    const [row] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, r.json().id));
    expect(row).toMatchObject({ source: "agent", requestedBy: a.id });
    expect(row!.input).toMatchObject({ tainted: true, details: "Q3 sheet" });
    expect(row!.input.onBehalfOf).toBeUndefined(); // the model can't claim a delegation
    await delivered(row!.id);
    const chat = edge.calls.filter((c) => c.url.endsWith("/chat/stream") && tokenSub(c.auth).sub === helper.id).pop()!;
    expect((chat.body as { message: string }).message).toContain("outside the company");
    const p = await t.app.inject({ method: "POST", url: "/internal/agents/tasks", headers: h, payload: { assignee: member.email, title: "Review my draft", input: { details: "in Drive" }, runRef: {}, tainted: false } });
    expect(p.json()).toMatchObject({ id: null, status: "notified", assignee: { kind: "person", id: member.id } });
    expect(t.email.notices.some((n) => n.to === member.email && n.kind === "task_assigned")).toBe(true);
    expect((await t.app.inject({ method: "POST", url: "/internal/agents/tasks", headers: h, payload: { assignee: "nobody here", title: "x", runRef: {} } })).statusCode).toBe(404);
  });

  it("task-update records cost; scorecard counts done tasks, escalations and hours saved from the kit baseline", async () => {
    const h = await agentInstance(t, a.id);
    const [one] = await t.ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, a.id), eq(agentTasks.status, "done"))).limit(1);
    expect((await t.app.inject({ method: "POST", url: "/internal/agents/task-update", headers: h, payload: { taskId: one!.id, costCents: 40 } })).statusCode).toBe(200);
    await t.app.inject({ method: "POST", url: "/internal/agents/report", headers: h, payload: { summary: "Linear is down", status: "blocked", runRef: {}, tainted: false, taintReasons: [] } });
    const sc = (await api(member, "GET", `/v1/agents/${a.id}/scorecard`)).json() as Scorecard;
    expect(sc.tasksDone).toBe(2);
    expect(sc.baselineMinutesPerTask).toBe(60); // weekly-status kit
    expect(sc.hoursSaved).toBe(2);
    expect(sc.avgCostCents).toBe(20);
    expect(sc.escalations).toBeGreaterThanOrEqual(1);
  });
});

describe("digests", () => {
  it("composes done / waiting / blocked / spend and emails the owner when due", async () => {
    const a = await createAgent(t, member, { name: "Digester", job: "x", digest: { cadence: "daily", channel: "email" } });
    await t.ctx.db.insert(agentTasks).values([
      { agentId: a.id, orgId, title: "Filed 3 bills", status: "done", costCents: 120, createdAt: new Date(t.clock.now() + 3600_000) },
      { agentId: a.id, orgId, title: "Vendor bank change", status: "waiting_approval", proposal: { action: "x" }, createdAt: new Date(t.clock.now() + 3600_000) },
      { agentId: a.id, orgId, title: "QuickBooks login", status: "failed", createdAt: new Date(t.clock.now() + 3600_000) },
    ]);
    expect((await runDigests(t.ctx)).find((d) => d.agentId === a.id)).toBeUndefined(); // not due yet
    t.clock.advance(25 * 3600_000);
    const sent = (await runDigests(t.ctx)).find((d) => d.agentId === a.id)!;
    expect(sent).toMatchObject({ done: 1, waiting: 1, blocked: 1, spendCents: 120, ownerId: member.id });
    const mail = t.email.notices.filter((n) => n.kind === "agent_digest" && n.to === member.email).pop()!;
    expect(mail.text).toContain("Filed 3 bills");
    expect(mail.text).toContain("Vendor bank change");
    expect(mail.text).toContain("$1.20");
    expect((await runDigests(t.ctx)).find((d) => d.agentId === a.id)).toBeUndefined(); // sent once per period
    t.clock.advance(-25 * 3600_000);
  });
});

describe("budgets (LiteLLM key max_budget)", () => {
  let tb: TestApp;
  let spend = 0;
  const llm: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  afterAll(async () => { await tb?.close(); });

  it("sets the key budget, and pauses the teammate + notifies the owner at 100%", async () => {
    tb = await makeApp({
      env: { MODEL_PROXY_URL: "http://litellm.test", LITELLM_MASTER_KEY: "sk-master" },
      fetch: async (url, init) => {
        const body = init.body ? JSON.parse(String(init.body)) : null;
        llm.push({ url, body });
        if (url.endsWith("/key/generate")) return json(200, { key: `sk-${body.user_id}` });
        if (url.endsWith("/key/update")) return json(200, {});
        if (url.includes("/key/info")) return json(200, { info: { spend } });
        if (url.includes("/team/")) return json(url.includes("/team/info") ? 404 : 200, {});
        throw new Error(`unexpected ${url}`);
      },
    });
    const o = await makeOrg(tb, "Budgetco");
    const a = await createAgent(tb, o.owner, { name: "Spender", job: "x", budget: 1000 });
    const upd = llm.filter((c) => c.url.endsWith("/key/update") && c.body?.key === `sk-${a.id}` && "max_budget" in (c.body ?? {})).pop();
    expect(upd!.body).toMatchObject({ max_budget: 10, budget_duration: "30d" });
    await tb.ctx.db.update(agents).set({ stage: "autonomous" }).where(eq(agents.userId, a.id));
    spend = 4;
    expect(await checkAgentBudgets(tb.ctx)).toEqual([]);
    expect((await tb.ctx.db.select().from(agents).where(eq(agents.userId, a.id)))[0]!.spentCentsMonth).toBe(400);
    spend = 10.02;
    expect(await checkAgentBudgets(tb.ctx)).toEqual([a.id]);
    const [row] = await tb.ctx.db.select().from(agents).where(eq(agents.userId, a.id));
    expect(row).toMatchObject({ stage: "paused", spentCentsMonth: 1002 });
    expect(tb.email.notices.find((n) => n.kind === "agent_budget" && n.to === o.owner.email)?.subject).toContain("paused");
    // raising the budget updates the key; promotion while over budget is refused without an override
    const p = await tb.app.inject({ method: "PATCH", url: `/v1/agents/${a.id}`, headers: o.owner.headers, payload: { budget: 5000 } });
    expect(p.statusCode).toBe(200);
    expect(llm.filter((c) => c.url.endsWith("/key/update") && c.body?.max_budget === 50)).toHaveLength(1);
  });
});

describe("teammate Spaces", () => {
  const spaceOf = async (by: Person, body: Record<string, unknown>) => {
    const r = await api(by, "POST", "/v1/spaces", body);
    expect(r.statusCode, r.body).toBe(201);
    return r.json().id as string;
  };
  const uploadTo = async (by: Person, spaceId: string, name: string, text: string) => {
    const r = await api(by, "POST", `/v1/spaces/${spaceId}/files`, { name, contentBase64: Buffer.from(text).toString("base64") });
    expect(r.statusCode, r.body).toBe(201);
    return r.json().document.id as string;
  };
  const rowOf = async (spaceId: string, userId: string) =>
    (await t.ctx.db.select().from(spaceMembers).where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.principalId, userId))))[0];
  const docAcl = async (docId: string) => (await t.ctx.db.select({ u: documents.aclUsers }).from(documents).where(eq(documents.id, docId)))[0]!.u;
  /** Every Space the teammate holds the space key for (works after its owner left, unlike the instance route). */
  const readable = async (agentId: string) => {
    const p = await resolvePrincipal(t.ctx.db, agentId, orgId);
    return p ? (await spacesFor(t.ctx.db, p)).map((s) => s.id) : [];
  };
  const agentRow = async (agentId: string) => (await t.ctx.db.select().from(agents).where(eq(agents.userId, agentId)))[0]!;
  let handbook = "";
  const companyHandbook = async () => (handbook ||= await spaceOf(owner, { name: "Company Handbook", kind: "company" }));
  const ctxSpaces = async (agentId: string) => {
    const r = await t.app.inject({ method: "GET", url: "/internal/org/context", headers: await agentInstance(t, agentId) });
    return (r.json().spaces as Array<{ id: string }>).map((x) => x.id);
  };

  it("assigning a team Space makes the teammate a reader of it and its uploads", async () => {
    const playbook = await spaceOf(member, { name: "QA Support Playbook", kind: "team" });
    const doc = await uploadTo(member, playbook, "shipping.md", "# Shipping\n\nExpress shipping costs $19 and takes 2 business days.");
    const a = await createAgent(t, member, { name: "Ask Desk", job: "Answer from the playbook.", spaceIds: [playbook] });
    expect(a.spaceIds).toEqual([playbook]);
    expect(await rowOf(playbook, a.id)).toMatchObject({ principalType: "user", role: "reader" });
    expect(await docAcl(doc)).toContain(a.id);
    expect(await ctxSpaces(a.id)).toEqual([playbook]);
    const [au] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "agent.create"), eq(audit.target, a.id)));
    expect(au!.meta).toMatchObject({ spaceIds: [playbook] });

    // Removing it (patch) takes the row and the document access away again. A manager's own [] is "org-wide only".
    const hb = await companyHandbook();
    const p = await api(member, "PATCH", `/v1/agents/${a.id}`, { spaceIds: [] });
    expect(p.statusCode, p.body).toBe(200);
    expect(p.json()).toMatchObject({ spaceIds: [], spacesNone: false });
    expect(await rowOf(playbook, a.id)).toBeUndefined();
    expect(await docAcl(doc)).not.toContain(a.id);
    expect(await readable(a.id)).toContain(hb);
  });

  it("only Spaces the caller and the owner can read; never personal; Restricted needs an editor", async () => {
    const mine = await spaceOf(owner, { name: "Owner only", kind: "team" });
    const r = await api(member, "POST", "/v1/agents", { name: "Sneaky", job: "x", spaceIds: [mine] });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.details.spaceIds).toEqual([mine]);
    // An admin may read it, but the member who would own the teammate can't.
    const asAdmin = await api(owner, "POST", "/v1/agents", { name: "Theirs", job: "x", ownerId: member.id, spaceIds: [mine] });
    expect(asAdmin.statusCode).toBe(403);
    const personal = (await api(member, "GET", "/v1/spaces")).json().spaces.find((s: { kind: string }) => s.kind === "personal").id;
    expect((await api(member, "POST", "/v1/agents", { name: "Diary", job: "x", spaceIds: [personal] })).statusCode).toBe(400);
    const restricted = await spaceOf(member, { name: "Legal hold", kind: "restricted" });
    expect((await api(admin, "POST", "/v1/agents", { name: "Peek", job: "x", spaceIds: [restricted] })).statusCode).toBe(403);
    // Lookup for the wizard: what the chosen owner can read.
    const look = await api(admin, "GET", `/v1/spaces?for=${member.id}`);
    expect(look.json().spaceIds).toEqual(expect.arrayContaining([restricted]));
    expect(look.json().spaceIds).not.toContain(mine);
    expect((await api(member, "GET", `/v1/spaces?for=${owner.id}`)).statusCode).toBe(403);
  });

  it("removing the teammate from the Space's members unassigns it without widening it; retiring drops its rows", async () => {
    const hb = await companyHandbook();
    const team = await spaceOf(member, { name: "Support", kind: "team" });
    const a = await createAgent(t, member, { name: "Helper Bee", job: "x", spaceIds: [team] });
    expect(await readable(a.id)).toEqual([team]);
    const now = (await api(member, "GET", `/v1/spaces/${team}/members`)).json().members as Array<{ principalType: string; principalId: string; role: string }>;
    const put = await api(member, "PUT", `/v1/spaces/${team}/members`, { members: now.filter((m) => m.principalId !== a.id) });
    expect(put.statusCode, put.body).toBe(200);
    // "Only Support" must not turn into "every org-wide Space": it now reads no Spaces at all.
    expect(await agentRow(a.id)).toMatchObject({ spaceIds: [], spacesNone: true });
    expect(await readable(a.id)).toEqual([]);
    expect((await api(member, "GET", `/v1/agents/${a.id}`)).json()).toMatchObject({ spaceIds: [], spacesNone: true });
    // An unrelated edit keeps it that way; assigning a Space again (or an explicit []) is the manager's call.
    expect((await api(member, "PATCH", `/v1/agents/${a.id}`, { name: "Helper Bee 2" })).json().spacesNone).toBe(true);
    expect(await readable(a.id)).toEqual([]);
    expect((await api(member, "PATCH", `/v1/agents/${a.id}`, { spaceIds: [hb] })).json()).toMatchObject({ spaceIds: [hb], spacesNone: false });
    expect(await readable(a.id)).toEqual([hb]);

    const b = await createAgent(t, member, { name: "Retiree", job: "x", spaceIds: [team] });
    expect(await rowOf(team, b.id)).toBeTruthy();
    expect((await api(member, "DELETE", `/v1/agents/${b.id}`)).statusCode).toBe(204);
    expect(await rowOf(team, b.id)).toBeUndefined();
  });

  it("a teammate only ever reads a Space: no promotion, never the owner, never added from the member list", async () => {
    const team = await spaceOf(member, { name: "Reader Only", kind: "team" });
    const a = await createAgent(t, member, { name: "Quiet Reader", job: "x", spaceIds: [team] });
    const now = (await api(member, "GET", `/v1/spaces/${team}/members`)).json().members as Array<{ principalType: string; principalId: string; role: string }>;
    const promote = await api(member, "PUT", `/v1/spaces/${team}/members`, { members: now.map((m) => (m.principalId === a.id ? { ...m, role: "owner" } : m)) });
    expect(promote.statusCode).toBe(400);
    expect(await rowOf(team, a.id)).toMatchObject({ role: "reader" });
    // The teammate can't be the Space's only owner (the person owner is dropped here).
    const onlyAgent = await api(member, "PUT", `/v1/spaces/${team}/members`, { members: now.filter((m) => m.principalId === a.id) });
    expect(onlyAgent.statusCode).toBe(400);
    // Another teammate can't be slipped in through the member list (no matching space_ids).
    const b = await createAgent(t, member, { name: "Outsider", job: "x" });
    const add = await api(member, "PUT", `/v1/spaces/${team}/members`, { members: [...now, { principalType: "user", principalId: b.id, role: "reader" }] });
    expect(add.statusCode).toBe(400);
    expect(await rowOf(team, b.id)).toBeUndefined();
  });

  it("a teammate is never wider than its owner: the owner leaving a Space or the org takes it away", async () => {
    await companyHandbook();
    const lead = await addMember(t, orgId, "member");
    const team = await spaceOf(member, { name: "Ops", kind: "team", members: [{ principalType: "user", principalId: lead.id, role: "reader" }] });
    const other = await spaceOf(member, { name: "Ops 2", kind: "team", members: [{ principalType: "user", principalId: lead.id, role: "reader" }] });
    const a = await createAgent(t, lead, { name: "Lead Helper", job: "x", spaceIds: [team, other] });
    expect(await rowOf(team, a.id)).toBeTruthy();
    // The Space owner removes the lead (not the teammate): the teammate loses that Space too.
    const now = (await api(member, "GET", `/v1/spaces/${team}/members`)).json().members as Array<{ principalId: string }>;
    expect((await api(member, "PUT", `/v1/spaces/${team}/members`, { members: now.filter((m) => m.principalId !== lead.id) })).statusCode).toBe(200);
    expect(await rowOf(team, a.id)).toBeUndefined();
    expect(await agentRow(a.id)).toMatchObject({ spaceIds: [other], spacesNone: false });
    expect(await readable(a.id)).toEqual([other]);
    // Offboarding the lead takes the rest, and the teammate doesn't fall back to the org-wide Spaces.
    expect((await api(owner, "DELETE", `/v1/orgs/current/members/${lead.id}`)).statusCode).toBe(200);
    expect(await rowOf(other, a.id)).toBeUndefined();
    expect(await agentRow(a.id)).toMatchObject({ spaceIds: [], spacesNone: true });
    expect(await readable(a.id)).toEqual([]);
  });

  it("0064 backfill: grants what the owner reads, drops the rest, and never widens a teammate to org-wide", async () => {
    await companyHandbook();
    const lead = await addMember(t, orgId, "member");
    const shared = await spaceOf(member, { name: "Backfill Shared", kind: "team", members: [{ principalType: "user", principalId: lead.id, role: "reader" }] });
    const hidden = await spaceOf(member, { name: "Backfill Hidden", kind: "team" });
    const doc = await uploadTo(member, shared, "faq.md", "# FAQ\n\nReturns take 30 days.");
    const keeps = await createAgent(t, lead, { name: "Backfill Keeper", job: "x" });
    const loses = await createAgent(t, lead, { name: "Backfill Loser", job: "x" });
    // Pre-0064 state: space_ids set directly, no reader rows.
    await t.ctx.db.update(agents).set({ spaceIds: [shared, hidden] }).where(eq(agents.userId, keeps.id));
    await t.ctx.db.update(agents).set({ spaceIds: [hidden] }).where(eq(agents.userId, loses.id));
    const file = readFileSync(join(__dirname, "../drizzle/0065_agent_space_members.sql"), "utf8");
    const steps = file.split("--> statement-breakpoint").map((x) => x.trim()).filter((x) => x && !/^(--.*\n)*ALTER TABLE/.test(x));
    await t.ctx.db.transaction(async (tx) => { for (const s of steps) await tx.execute(sql.raw(s)); });
    expect(await agentRow(keeps.id)).toMatchObject({ spaceIds: [shared], spacesNone: false });
    expect(await rowOf(shared, keeps.id)).toMatchObject({ role: "reader" });
    expect(await rowOf(hidden, keeps.id)).toBeUndefined();
    expect(await docAcl(doc)).toContain(keeps.id);
    expect(await readable(keeps.id)).toEqual([shared]);
    // Its only Space was one the owner can't read: it reads nothing, not the company Spaces.
    expect(await agentRow(loses.id)).toMatchObject({ spaceIds: [], spacesNone: true });
    expect(await readable(loses.id)).toEqual([]);
  });

  it("a new delivery try clears an earlier lastError; a blocked report keeps its summary without it", async () => {
    const a = await createAgent(t, member, { name: "Fresh Start", job: "x" });
    const [task] = await t.ctx.db.insert(agentTasks).values({
      agentId: a.id, orgId, source: "web", requestedBy: member.id, title: "Shipping question", input: {}, status: "queued",
      result: { attempts: 1, lastError: "Vixi AI is at capacity right now." },
    }).returning();
    const r = await deliverTask(t.ctx, task!.id);
    expect(r?.status).toBe("running");
    expect(r?.result).toMatchObject({ attempts: 1 });
    expect(r?.result).not.toHaveProperty("lastError");
    const [row] = await t.ctx.db.select().from(agents).where(eq(agents.userId, a.id));
    await reportToOwner(t.ctx, row!, { summary: "A document exists that I can't open.", details: "", status: "blocked", runRef: { sessionId: r!.sessionId! }, tainted: false, taintReasons: [] });
    const [done] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, task!.id));
    expect(done!.status).toBe("failed");
    expect(done!.result).toMatchObject({ summary: "A document exists that I can't open.", status: "blocked", attempts: 1 });
    expect(done!.result).not.toHaveProperty("lastError");
  });
});
