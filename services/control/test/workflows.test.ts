// Vixi AI for Work E2.4 workflow engine: compile, versioning, triggers (webhook/email/Slack/events/schedule), dry-run,
// retries, crash-resume with exactly-once side effects (a worker process killed mid-step), cost/billed, budgets, kill.
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkflowDto } from "@hermes/protocol";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approvals, audit, orgDomains, orgs, workflowEffects, workflowRuns } from "../src/db/schema";
import { idleDeliveries } from "../src/services/agents";
import { FsBlobStore } from "../src/services/knowledge";
import { setWorkflowDeps } from "../src/services/workflows/deps";
import { effectOnce, LeaseBusy } from "../src/services/workflows/engine";
import { cronRunsPerMonth, estimateGraph } from "../src/services/workflows/estimate";
import { evaluate, render } from "../src/services/workflows/expr";
import { configureWorkflows, scheduledWorkflows, startWorkflowWorker } from "../src/services/workflows/queue";
import { emit, fireSchedule, onInboundEmail, onSlackEvent } from "../src/services/workflows/triggers";
import { makeApp, type TestApp } from "./helpers";
import { FakeKnowledge, HttpGateway, manualGraph, ScriptedLlm, waitRun, workflowRuntime, type FakeGateway, type FakeSlack } from "./workflow-helpers";
import { addMember, createAgent, fakeEdge, makeOrg, type Person } from "./work-helpers";

let t: TestApp;
let owner: Person, member: Person, admin: Person;
let orgId: string;
let gateway: FakeGateway, slack: FakeSlack;
let worker: ReturnType<typeof workflowRuntime>["worker"];
const edge = fakeEdge();

const api = (by: Person, method: string, url: string, payload?: unknown) => t.app.inject({ method: method as "GET", url, headers: by.headers, ...(payload !== undefined ? { payload: payload as object } : {}) });
async function create(by: Person, body: Record<string, unknown>): Promise<WorkflowDto> {
  const r = await api(by, "POST", "/v1/workflows", body);
  expect(r.statusCode, r.body).toBe(201);
  return r.json();
}
const sendNode = (id: string, next: string[] = [], path = "/crm/update") => ({ id, type: "tool", config: { tool: "connected_api", method: "POST", path, record: "{{trigger.record}}" }, next });

beforeAll(async () => {
  t = await makeApp({ fetch: edge.handler });
  ({ gateway, slack, worker } = workflowRuntime(t));
  setWorkflowDeps(t.ctx, { knowledge: new FakeKnowledge() });
  const o = await makeOrg(t, "Flowco");
  owner = o.owner; orgId = o.org.org.id;
  member = await addMember(t, orgId, "member");
  admin = await addMember(t, orgId, "admin");
  await t.ctx.db.insert(orgDomains).values({ orgId, domain: "flowco.test", verifyToken: "x", verifiedAt: new Date() });
});
afterAll(async () => { edge.endAll(); await worker?.close(); await idleDeliveries(); await t?.close(); });

describe("expressions and estimates (pure)", () => {
  it("evaluates conditions safely", () => {
    const s = { answer: { confidence: 0.7, gaps: 2, labels: ["agent-ok"] }, triage: { priority: "urgent" }, x: { total: 600000 } };
    expect(evaluate("answer.confidence >= 0.5", s)).toBe(true);
    expect(evaluate("answer.gaps > 0 && triage.priority == 'urgent'", s)).toBe(true);
    expect(evaluate("answer.labels contains 'agent-ok'", s)).toBe(true);
    expect(evaluate("x.newVendor || x.total > 500000", s)).toBe(true);
    expect(evaluate("missing.thing > 1", s)).toBe(false);
    expect(evaluate("!missing", s)).toBe(true);
    expect(() => evaluate("constructor.constructor('return 1')()", s)).toThrow();
    expect(() => evaluate("a.__proto__", s)).toThrow();
    expect(render("{{answer.labels}}", s)).toEqual(["agent-ok"]);
    expect(render("Gaps: {{answer.gaps}}!", s)).toBe("Gaps: 2!");
  });
  it("estimates per run and per month", () => {
    expect(cronRunsPerMonth("0 9 * * 1")).toBeGreaterThanOrEqual(4);
    expect(cronRunsPerMonth("*/30 * * * *")).toBe(30 * 48);
    const e = estimateGraph({ nodes: [
      { id: "trigger", type: "trigger", config: { kind: "schedule", cron: "0 9 * * *" }, next: ["a"] },
      { id: "a", type: "agent", config: { instructions: "x" }, next: ["c"] },
      { id: "c", type: "condition", config: { if: "a.ok" }, next: ["b", "d"] },
      { id: "b", type: "agent", config: { instructions: "y", estimateCents: 40 }, next: [] },
      { id: "d", type: "notify", config: { channel: "email" }, next: [] },
    ] } as never);
    expect(e).toMatchObject({ perRunCents: 65, perRunMaxCents: 65, runsPerMonth: 30, monthlyCents: 1950 });
  });
});

describe("POST /v1/workflows/compile", () => {
  it("validates the model's graph, repairs once, rejects unknown tools, and estimates cost", async () => {
    const bad = JSON.stringify({ name: "Sync", graph: { nodes: [{ id: "trigger", type: "trigger", config: { kind: "manual" }, next: ["x"] }, { id: "x", type: "tool", config: { tool: "launch_rockets" }, next: [] }] } });
    const good = "```json\n" + JSON.stringify({ name: "Daily CRM sync", description: "d", graph: { nodes: [
      { id: "trigger", type: "trigger", config: { kind: "schedule", cron: "0 9 * * *" }, next: ["update"] },
      { id: "update", type: "tool", config: { tool: "connected_api", method: "POST", path: "/crm" }, next: [] },
    ] } }) + "\n```";
    const llm = new ScriptedLlm([bad, good]);
    setWorkflowDeps(t.ctx, { llm });
    const r = await api(member, "POST", "/v1/workflows/compile", { description: "Every morning, update the CRM from yesterday's notes." });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ name: "Daily CRM sync", estimate: { perRunCents: 1, runsPerMonth: 30 } });
    expect(r.json().warnings[0]).toContain("approval");
    expect(llm.calls[1]).toContain('unknown tool "launch_rockets"');
    setWorkflowDeps(t.ctx, { llm: new ScriptedLlm([bad, bad]) });
    const r2 = await api(member, "POST", "/v1/workflows/compile", { description: "Launch the rockets every day please." });
    expect(r2.statusCode).toBe(422);
    setWorkflowDeps(t.ctx, { llm: null });
    expect((await api(member, "POST", "/v1/workflows/compile", { description: "Launch the rockets every day please." })).statusCode).toBe(501);
    const viewer = await addMember(t, orgId, "viewer");
    expect((await api(viewer, "POST", "/v1/workflows/compile", { description: "Launch the rockets every day please." })).statusCode).toBe(403);
  });

  it("refuses unknown tools on save too", async () => {
    const r = await api(member, "POST", "/v1/workflows", { name: "x", graph: manualGraph([{ id: "x", type: "tool", config: { tool: "rm_rf" }, next: [] }]) });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.message).toContain("unknown tool");
  });
});

describe("versioning", () => {
  it("every save is a version; runs pin theirs; rollback is a new version", async () => {
    const v1 = manualGraph([{ id: "ok", type: "approval", config: { approver: "owner" }, next: ["first"] }, sendNode("first")]);
    const w = await create(member, { name: "Versioned", graph: v1, status: "active" });
    expect(w.version).toBe(1);
    const run = await api(member, "POST", `/v1/workflows/${w.id}/runs`, { payload: { record: "r1" } });
    expect(run.statusCode, run.body).toBe(202);
    const waiting = await waitRun(t, run.json().id, ["waiting"]);
    expect(waiting.steps.ok!.status).toBe("waiting");
    const v2 = manualGraph([sendNode("second")]);
    const p = await api(member, "PATCH", `/v1/workflows/${w.id}`, { graph: v2 });
    expect(p.json().version).toBe(2);
    expect((await api(member, "PATCH", `/v1/workflows/${w.id}`, { status: "active" })).json().version).toBe(2); // status only: no new version
    // The waiting run finishes on version 1's graph.
    const [a] = await t.ctx.db.select().from(approvals).where(eq(approvals.id, (waiting.steps.ok!.wait as { id: string }).id));
    expect(a!.approverId).toBe(member.id);
    expect((await api(member, "POST", `/v1/approvals/${a!.id}/decide`, { approve: true })).statusCode).toBe(200);
    const done = await waitRun(t, run.json().id, ["succeeded"]);
    expect(done.version).toBe(1);
    expect(Object.keys(done.steps).sort()).toEqual(["first", "ok", "trigger"]);
    const versions = (await api(member, "GET", `/v1/workflows/${w.id}/versions`)).json().versions;
    expect(versions.map((x: { version: number }) => x.version)).toEqual([2, 1]);
    const rb = await api(member, "POST", `/v1/workflows/${w.id}/rollback`, { version: 1 });
    expect(rb.json()).toMatchObject({ version: 3 });
    expect(rb.json().graph.nodes.map((n: { id: string }) => n.id)).toEqual(["trigger", "ok", "first"]);
    expect((await api(member, "GET", `/v1/workflows/${w.id}?version=2`)).json().graph.nodes[1].id).toBe("second");
    expect((await api(admin, "PATCH", `/v1/workflows/${w.id}`, { name: "Admin can edit" })).statusCode).toBe(200);
    const other = await addMember(t, orgId, "member");
    expect((await api(other, "PATCH", `/v1/workflows/${w.id}`, { name: "nope" })).statusCode).toBe(403);
  });
});

describe("triggers", () => {
  it("webhook: secret in the URL, optional HMAC, deduped deliveries, tainted runs, rate limited", async () => {
    const w = await create(member, { name: "Hooked", status: "active", graph: { nodes: [{ id: "trigger", type: "trigger", config: { kind: "webhook" }, next: ["first"] }, sendNode("first")] } });
    expect(w.webhookUrl).toMatch(/\/hooks\/w\/[0-9a-f-]{36}\/[A-Za-z0-9_-]{20,}$/);
    const path = new URL(w.webhookUrl!).pathname;
    expect((await t.app.inject({ method: "POST", url: `/hooks/w/${w.id}/wrong-secret`, payload: { record: 1 } })).statusCode).toBe(404);
    const r1 = await t.app.inject({ method: "POST", url: path, payload: { record: "x" }, headers: { "idempotency-key": "d-1" } });
    expect(r1.statusCode, r1.body).toBe(202);
    const r2 = await t.app.inject({ method: "POST", url: path, payload: { record: "x" }, headers: { "idempotency-key": "d-1" } });
    expect(r2.json()).toEqual({ runId: r1.json().runId, duplicate: true });
    const [run] = await t.ctx.db.select().from(workflowRuns).where(eq(workflowRuns.id, r1.json().runId));
    expect(run!.tainted).toBe(true);
    // A bad signature is refused; a good one goes through.
    const secret = path.split("/").pop()!;
    const body = JSON.stringify({ record: "signed" });
    const ts = String(Math.floor(t.clock.now() / 1000));
    const sig = `v1=${createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex")}`;
    expect((await t.app.inject({ method: "POST", url: path, payload: body, headers: { "content-type": "application/json", "x-tavix-timestamp": ts, "x-tavix-signature": "v1=00" } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "POST", url: path, payload: body, headers: { "content-type": "application/json", "x-tavix-timestamp": ts, "x-tavix-signature": sig } })).statusCode).toBe(202);
  });

  it("email: matches the teammate's mailbox, stores attachments, marks outside senders as tainted, dedupes by message id", async () => {
    const a = await createAgent(t, member, { name: "Inbox", job: "x" });
    const w = await create(member, { name: "Mail in", agentId: a.id, status: "active", graph: { nodes: [{ id: "trigger", type: "trigger", config: { kind: "email" }, next: ["pick"] }, { id: "pick", type: "transform", config: { set: { from: "trigger.from", files: "trigger.attachments.length" } }, next: [] }] } });
    const msg = { from: "Vendor <sec@vendor.example>", subject: "Questionnaire", text: "see attached", messageId: "<m1@vendor>", attachments: [{ filename: "q.csv", contentType: "text/csv", content: Buffer.from("Question\nDo you encrypt?\n").toString("base64") }] };
    const [runId] = await onInboundEmail(t.ctx, a.mailbox!.toUpperCase(), msg);
    expect(runId).toBeTruthy();
    expect(await onInboundEmail(t.ctx, a.mailbox!, msg)).toEqual([runId]); // same message id → same run
    const done = await waitRun(t, runId!, ["succeeded"]);
    expect(done.steps.pick!.output).toEqual({ from: "Vendor <sec@vendor.example>", files: 1 });
    const [row] = await t.ctx.db.select().from(workflowRuns).where(eq(workflowRuns.id, runId!));
    expect(row!.tainted).toBe(true);
    const fileId = (row!.triggerPayload as { attachments: Array<{ fileId: string }> }).attachments[0]!.fileId;
    expect(fileId.startsWith(`${orgId}/`)).toBe(true);
    expect(w.status).toBe("active");
    expect(await onInboundEmail(t.ctx, "nobody@work.vixi.example", msg)).toEqual([]);
  });

  it("Slack and app events; the event depth guard stops loops", async () => {
    const s = await create(member, { name: "Slack q", status: "active", graph: { nodes: [{ id: "trigger", type: "trigger", config: { kind: "slack", event: "mention" }, next: ["reply"] }, { id: "reply", type: "notify", config: { channel: "slack", to: "thread", body: "Got it: {{trigger.text}}" }, next: [] }] } });
    const ev = { orgId, type: "mention" as const, channel: "C1", text: "where is the handbook?", ts: "111.1", eventId: "Ev1" };
    const [runId] = await onSlackEvent(t.ctx, ev);
    expect(await onSlackEvent(t.ctx, ev)).toEqual([runId]);
    expect(await onSlackEvent(t.ctx, { ...ev, type: "reaction", eventId: "Ev2" })).toEqual([]);
    await waitRun(t, runId!, ["succeeded"]);
    expect(slack.posts.find((p) => p.text === "Got it: where is the handbook?")).toMatchObject({ channel: "C1", threadTs: "111.1" });
    const e = await create(member, { name: "On hire", status: "active", graph: { nodes: [{ id: "trigger", type: "trigger", config: { kind: "event", source: "tavix|hris", event: "member.joined" }, next: ["x"] }, { id: "x", type: "transform", config: { set: { who: "trigger.name" } }, next: [] }] } });
    const [er] = await emit(t.ctx, orgId, { source: "hris", event: "member.joined", data: { name: "Ann" }, id: "hire-1" });
    expect((await waitRun(t, er!, ["succeeded"])).steps.x!.output).toEqual({ who: "Ann" });
    expect(await emit(t.ctx, orgId, { source: "hris", event: "member.joined", data: { name: "Bo" }, id: "hire-2", depth: 4 })).toEqual([]);
    const [guard] = await t.ctx.db.select().from(audit).where(eq(audit.action, "workflow.trigger.loop_guard"));
    expect(guard).toBeTruthy();
    expect(s.id && e.id).toBeTruthy();
  });

  it("the Slack app and mailbox integrations start runs through their hook registries", async () => {
    const { emitInboundEmail, emitSlackEvent } = await import("../src/integrations/hooks");
    const s = await create(member, { name: "Hooked Slack", status: "active", graph: { nodes: [{ id: "trigger", type: "trigger", config: { kind: "slack", event: "command", channel: "C9" }, next: ["x"] }, { id: "x", type: "transform", config: { set: { text: "trigger.text" } }, next: [] }] } });
    await emitSlackEvent(t.ctx, { orgId, teamId: "T1", event: "command", channel: "C9", userId: member.id, slackUserId: "U1", text: "/tavix ask hi", ts: "5.5", threadTs: null, raw: { trigger_id: "tr-1" } });
    const [sr] = await t.ctx.db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, s.id));
    expect((await waitRun(t, sr!.id, ["succeeded"])).steps.x!.output).toEqual({ text: "/tavix ask hi" });
    const a = await createAgent(t, member, { name: "Mailroom", job: "x" });
    const m = await create(member, { name: "Hooked mail", agentId: a.id, status: "active", graph: { nodes: [{ id: "trigger", type: "trigger", config: { kind: "email" }, next: ["x"] }, { id: "x", type: "transform", config: { set: { n: "trigger.attachments.length", subject: "trigger.subject" } }, next: [] }] } });
    await emitInboundEmail(t.ctx, { orgId, agentId: a.id, mailbox: a.mailbox!, taskId: null, from: "x@vendor.example", to: [a.mailbox!], subject: "Hello", text: "hi", messageId: "<hm1>", tainted: true, attachments: [{ name: "a.csv", mime: "text/csv", size: 3, blobKey: `${orgId}/mail/a.csv` }] });
    const [mr] = await t.ctx.db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, m.id));
    expect(mr!.tainted).toBe(true);
    expect((await waitRun(t, mr!.id, ["succeeded"])).steps.x!.output).toEqual({ n: 1, subject: "Hello" });
  });

  it("schedule: a BullMQ job scheduler per active workflow; one run per fire minute", async () => {
    const w = await create(member, { name: "Every Monday", status: "active", graph: { nodes: [{ id: "trigger", type: "trigger", config: { kind: "schedule", cron: "0 9 * * 1" }, next: ["x"] }, { id: "x", type: "transform", config: { set: { at: "trigger.firedAt" } }, next: [] }] } });
    const sched = await scheduledWorkflows(t.ctx);
    expect(sched.find((s) => s.key === `wf:${w.id}`)).toMatchObject({ pattern: "0 9 * * 1" });
    const at = Date.parse("2026-10-19T09:00:00Z");
    const id1 = await fireSchedule(t.ctx, w.id, at + 150);
    expect(await fireSchedule(t.ctx, w.id, at + 900)).toBe(id1);
    await waitRun(t, id1!, ["succeeded"]);
    await api(member, "PATCH", `/v1/workflows/${w.id}`, { status: "paused" });
    expect((await scheduledWorkflows(t.ctx)).find((s) => s.key === `wf:${w.id}`)).toBeUndefined();
  });
});

describe("dry run", () => {
  it("does real reads and returns wouldDo for side effects", async () => {
    const w = await create(member, { name: "Dry", graph: manualGraph([
      { id: "deals", type: "fetch", config: { source: "hubspot", stage: "open" }, next: ["update"] },
      { id: "update", type: "tool", config: { tool: "connected_api", method: "POST", path: "/crm/deals", deals: "{{deals.items}}" }, next: ["tell"] },
      { id: "tell", type: "notify", config: { channel: "email", to: "owner", subject: "Updated", body: "Done: {{deals.items.length}} deals" }, next: [] },
    ]) });
    gateway.data.hubspot = { items: [{ id: 1 }, { id: 2 }] };
    const before = { calls: gateway.calls.length, fetches: gateway.fetches.length, mail: t.email.notices.length };
    const r = await api(member, "POST", `/v1/workflows/${w.id}/runs`, { mode: "dry" });
    expect(r.statusCode, r.body).toBe(200);
    const b = r.json();
    expect(b.dryRun).toBe(true);
    expect(b.run).toMatchObject({ status: "succeeded", mode: "dry", billed: false });
    expect(gateway.fetches.length).toBe(before.fetches + 1); // real read
    expect(gateway.calls.length).toBe(before.calls); // no write
    expect(t.email.notices.length).toBe(before.mail); // no email
    expect(b.wouldDo.map((x: { nodeId: string }) => x.nodeId).sort()).toEqual(["tell", "update"]);
    b.wouldDo.sort((x: { nodeId: string }, y: { nodeId: string }) => (x.nodeId === "update" ? -1 : y.nodeId === "update" ? 1 : 0));
    expect(b.wouldDo[0].wouldDo).toMatchObject({ tool: "connected_api", args: { deals: [{ id: 1 }, { id: 2 }] } });
    expect(b.wouldDo[1].wouldDo.email).toMatchObject({ to: [member.auth.user.email.toLowerCase()], text: "Done: 2 deals" });
  });

  it("only the owner or an admin may dry-run or replay: the reads use the workflow's credentials", async () => {
    const w = await create(admin, { name: "Not yours", graph: manualGraph([{ id: "deals", type: "fetch", config: { source: "hubspot", stage: "open" }, next: [] }]) });
    const before = gateway.fetches.length;
    expect((await api(member, "POST", `/v1/workflows/${w.id}/runs`, { mode: "dry" })).statusCode).toBe(403);
    expect(gateway.fetches.length).toBe(before);
    const own = await api(admin, "POST", `/v1/workflows/${w.id}/runs`, { mode: "dry" });
    expect(own.statusCode).toBe(200);
    expect((await api(member, "POST", `/v1/runs/${own.json().run.id}/replay`, { mode: "dry" })).statusCode).toBe(403);
  });
});

describe("data flows by name: references are checked, nothing falls back silently", () => {
  /** The QA graph (run 88bf5e0e): the trigger is named receive_question and later steps use that name. */
  const qaGraph = (email: Record<string, unknown> = {}) => ({ nodes: [
    { id: "receive_question", type: "trigger", config: { kind: "webhook" }, next: ["draft_reply"] },
    { id: "draft_reply", type: "agent", config: { instructions: "Answer {{receive_question.question}}." }, next: ["approve_reply"] },
    { id: "approve_reply", type: "approval", config: { approver: "owner", show: ["receive_question.question", "draft_reply.reply"] }, next: ["email_customer"] },
    { id: "email_customer", type: "notify", config: { channel: "email", to: "{{receive_question.customer_email}}", subject: "Re: your question", body: "{{draft_reply.reply}}", ...email }, next: [] },
  ] });
  const payload = { question: "How fast is express shipping?", customer_email: "qa-cust@example.com" };
  const dry = async (graph: unknown, p: Record<string, unknown> = payload) => {
    const w = await create(member, { name: `Refs ${randomBytes(3).toString("hex")}`, graph });
    const r = await api(member, "POST", `/v1/workflows/${w.id}/runs`, { mode: "dry", payload: p });
    expect(r.statusCode, r.body).toBe(200);
    return r.json() as { run: { status: string; error: string | null; errorCode: string | null; errorStep: string | null; steps: Record<string, Record<string, unknown>> }; wouldDo: Array<{ nodeId: string; wouldDo: Record<string, unknown> }> };
  };

  it("the trigger node's id resolves to the payload; the dry run previews the real recipient and the approval shows what is sent", async () => {
    const mail = t.email.notices.length;
    const b = await dry(qaGraph());
    const by = Object.fromEntries(b.wouldDo.map((x) => [x.nodeId, x.wouldDo]));
    expect((by.email_customer as { email: { to: string[]; text: string } }).email.to).toEqual(["qa-cust@example.com"]);
    expect((by.email_customer as { email: { text: string } }).email.text).toBe("[draft_reply writes the reply in a live run]");
    const show = (by.approve_reply as { requestApproval: { show: Record<string, unknown> } }).requestApproval.show;
    expect(show).toEqual({
      question: payload.question, to: ["qa-cust@example.com"], subject: "Re: your question", message: "[draft_reply writes the reply in a live run]",
    });
    expect(Object.keys(show).filter((k) => /\d$/.test(k))).toEqual([]);
    expect(t.email.notices.length).toBe(mail);
  });

  it("an empty recipient or message fails the step with a code instead of mailing the owner", async () => {
    const mail = t.email.notices.length;
    const noTo = await dry(qaGraph({ to: "{{trigger.missing}}" }));
    expect(noTo.run.status).toBe("failed");
    expect(noTo.run.steps.email_customer).toMatchObject({ status: "failed", code: "no_recipient", fault: "their" });
    const noBody = await dry(qaGraph({ body: "{{trigger.nothing}}" }));
    expect(noBody.run.steps.email_customer).toMatchObject({ status: "failed", code: "empty_message" });
    // Every templated recipient must resolve: a missing cc fails the step rather than mailing only the others.
    for (const to of [["owner", "{{trigger.cc}}"], "{{trigger.customer_email}}, {{trigger.cc}}"]) {
      const mixed = await dry(qaGraph({ to }));
      expect(mixed.run.steps.email_customer, JSON.stringify(to)).toMatchObject({ status: "failed", code: "no_recipient" });
      expect(String(mixed.run.steps.email_customer!.detail)).toContain("{{trigger.cc}} was empty");
      // The approver is told why it can't send, without "To: null" / "Message: null" rows.
      const show = (mixed.wouldDo.find((x) => x.nodeId === "approve_reply")!.wouldDo as { requestApproval: { show: Record<string, unknown> } }).requestApproval.show;
      expect(show).toMatchObject({ question: payload.question, problem: "I couldn't tell who to email, because the cc was empty." });
      expect(show).not.toHaveProperty("to");
      expect(show).not.toHaveProperty("message");
    }
    expect(t.email.notices.length).toBe(mail);
  });

  it("an approval that shows the subject and the reply does not repeat them under made-up names", async () => {
    const g = qaGraph({ subject: "{{draft_reply.subject}}" });
    g.nodes[2]!.config = { approver: "owner", show: ["draft_reply.subject", "draft_reply.reply"] };
    const b = await dry(g);
    const show = (b.wouldDo.find((x) => x.nodeId === "approve_reply")!.wouldDo as { requestApproval: { show: Record<string, unknown> } }).requestApproval.show;
    expect(Object.keys(show).sort()).toEqual(["message", "subject", "to"]);
  });

  it("a missing recipient is explained in plain words, with the code on the step and the run", async () => {
    const mail = t.email.notices.length;
    const b = await dry(qaGraph(), { question: "Hi" });
    const st = b.run.steps.email_customer!;
    expect(st).toMatchObject({ status: "failed", code: "no_recipient", error: "I couldn't tell who to email, because the customer email was empty." });
    expect(String(st.error)).not.toContain("{{");
    expect(String(st.detail)).toContain("{{receive_question.customer_email}}");
    expect(b.run).toMatchObject({ errorCode: "no_recipient", errorStep: "email_customer", error: expect.stringMatching(/^email_customer: /) });
    expect(t.email.notices.length).toBe(mail);
  });

  it("a recipient an agent step finds is shown as filled at run time in a dry run, not failed", async () => {
    const mail = t.email.notices.length;
    const b = await dry({ nodes: [
      { id: "trigger", type: "trigger", config: { kind: "webhook" }, next: ["get_order"] },
      { id: "get_order", type: "agent", config: { instructions: "Find order {{trigger.order}} in the shop." }, next: ["approve"] },
      { id: "approve", type: "approval", config: { approver: "owner", show: ["get_order.customer_email"] }, next: ["urgent"] },
      { id: "urgent", type: "condition", config: { if: "trigger.order != ''" }, next: ["email_customer"] },
      { id: "email_customer", type: "notify", config: { channel: "email", to: "{{get_order.customer_email}}", subject: "Your order" }, next: [] },
    ] }, { order: "1042" });
    expect(b.run.status, JSON.stringify(b.run.steps)).toBe("succeeded");
    const by = Object.fromEntries(b.wouldDo.map((x) => [x.nodeId, x.wouldDo]));
    expect((by.email_customer as { email: { to: string[] } }).email.to).toEqual(["(from get_order.customer_email at run time)"]);
    // The approval covers the email through the condition, so its preview shows what will be sent.
    const show = (by.approve as { requestApproval: { show: Record<string, unknown> } }).requestApproval.show;
    expect(show).toMatchObject({ to: ["(from get_order.customer_email at run time)"], message: "[get_order writes this in a live run]" });
    expect(show).not.toHaveProperty("problem");
    expect(t.email.notices.length).toBe(mail);
  });

  it("an empty message says which template was empty in the step detail", async () => {
    const b = await dry(qaGraph({ body: "{{trigger.nothing}}" }));
    expect(b.run.steps.email_customer).toMatchObject({ code: "empty_message", detail: "{{trigger.nothing}}" });
  });

  it("saving a graph that refers to a step that doesn't exist (or isn't earlier) is refused, naming it", async () => {
    const r = await api(member, "POST", "/v1/workflows", { name: "Ghost", graph: qaGraph({ to: "{{ghost.x}}" }) });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.message).toContain('refers to "ghost"');
  });

  it("compile repairs an unknown reference with the reference issue in the repair prompt", async () => {
    const graph = (root: string) => ({ nodes: [
      { id: "receive_question", type: "trigger", config: { kind: "webhook" }, next: ["send"] },
      { id: "send", type: "notify", config: { channel: "email", to: `{{${root}.customer_email}}`, body: `{{${root}.question}}` }, next: [] },
    ] });
    const llm = new ScriptedLlm([JSON.stringify({ name: "Reply", graph: graph("incoming") }), JSON.stringify({ name: "Reply", graph: graph("trigger") })]);
    setWorkflowDeps(t.ctx, { llm });
    const r = await api(member, "POST", "/v1/workflows/compile", { description: "When a question comes in, email the customer." });
    expect(r.statusCode, r.body).toBe(200);
    expect(JSON.stringify(r.json().graph)).toContain("{{trigger.customer_email}}");
    expect(llm.calls[1]).toContain('refers to "incoming"');
    expect(r.json().warnings).toContain("Emails go to an address from the trigger; add an approval step if outsiders can call this webhook.");
    setWorkflowDeps(t.ctx, { llm: null });
  });
});

describe("retries, cost and billing", () => {
  it("retries transient failures (max 3) with backoff, then succeeds; cost is accounted", async () => {
    const w = await create(member, { name: "Flaky", graph: manualGraph([sendNode("first")]) });
    gateway.failures.push({ tool: "connected_api", times: 2, transient: true });
    const r = await api(member, "POST", `/v1/workflows/${w.id}/runs`, { payload: { record: "a" } });
    const done = await waitRun(t, r.json().id, ["succeeded", "failed"]);
    expect(done.status).toBe("succeeded");
    expect(done.steps.first).toMatchObject({ status: "done", attempts: 3 });
    expect(done.costCents).toBe(2);
    expect(done.billed).toBe(true);
    expect(done.steps.first!.evidenceRef).toBe(`${orgId}/workflows/${done.id}/evidence/first.json`);
    // The evidence route serves it: the encoded ref is ~150 characters, past Fastify's default 100-character param limit.
    const ev = await api(owner, "GET", `/v1/orgs/current/audit/evidence/${encodeURIComponent(done.steps.first!.evidenceRef!)}`);
    expect(ev.statusCode, ev.body).toBe(200);
    expect(ev.json()).toMatchObject({ runId: done.id, node: { id: "first" }, status: "done" });
  });

  it("gives up after 3 retries; a failure on our side is not billed, theirs is", async () => {
    const w = await create(member, { name: "Broken", graph: manualGraph([sendNode("first")]) });
    gateway.failures.push({ tool: "connected_api", times: 10, transient: true, fault: "our" });
    const r = await api(member, "POST", `/v1/workflows/${w.id}/runs`, { payload: { record: "a" } });
    const failed = await waitRun(t, r.json().id, ["failed"]);
    expect(failed.steps.first).toMatchObject({ status: "failed", attempts: 4, fault: "our" });
    expect(failed.billed).toBe(false);
    gateway.failures.length = 0;
    gateway.failures.push({ tool: "connected_api", times: 1, transient: false, fault: "their", message: "CRM said 403" });
    const r2 = await api(member, "POST", `/v1/workflows/${w.id}/runs`, { payload: { record: "b" } });
    const f2 = await waitRun(t, r2.json().id, ["failed"]);
    expect(f2).toMatchObject({ billed: true, error: "first: CRM said 403" });
    expect(f2.steps.first!.attempts).toBe(1);
  });

  it("replays a run on its pinned version", async () => {
    const w = await create(member, { name: "Replay me", graph: manualGraph([sendNode("first")]) });
    const r = await api(member, "POST", `/v1/workflows/${w.id}/runs`, { payload: { record: "orig" } });
    await waitRun(t, r.json().id, ["succeeded"]);
    await api(member, "PATCH", `/v1/workflows/${w.id}`, { graph: manualGraph([sendNode("changed")]) });
    const rp = await api(member, "POST", `/v1/runs/${r.json().id}/replay`, {});
    expect(rp.statusCode, rp.body).toBe(202);
    const done = await waitRun(t, rp.json().id, ["succeeded"]);
    expect(done).toMatchObject({ version: 1, replayOf: r.json().id, triggerPayload: { record: "orig" } });
    expect(Object.keys(done.steps)).toContain("first");
  });
});

describe("budgets", () => {
  it("refuses runs over the per-run, teammate and org budgets before they start", async () => {
    const graph = manualGraph([{ id: "think", type: "agent", config: { instructions: "x", estimateCents: 300 }, next: [] }]);
    const w = await create(member, { name: "Pricey", graph, budgetCentsRun: 100 });
    const r = await api(member, "POST", `/v1/workflows/${w.id}/runs`, {});
    expect(r.statusCode).toBe(402);
    expect(r.json().run).toMatchObject({ status: "refused", billed: false });
    expect((await api(member, "GET", `/v1/workflows/${w.id}/estimate`)).json()).toMatchObject({ perRunCents: 300, budgetCentsRun: 100 });
    const a = await createAgent(t, member, { name: "Thrifty", job: "x", budget: 200 });
    const w2 = await create(member, { name: "Agent budget", agentId: a.id, graph });
    const r2 = await api(member, "POST", `/v1/workflows/${w2.id}/runs`, {});
    expect(r2.statusCode).toBe(402);
    expect(r2.json().error.message).toContain("Thrifty");
    const w3 = await create(member, { name: "Org budget", graph: manualGraph([sendNode("first")]) });
    const [o] = await t.ctx.db.select().from(orgs).where(eq(orgs.id, orgId));
    await t.ctx.db.update(orgs).set({ settings: { ...o!.settings, budgets: { workflowsCentsMonth: 0 } } }).where(eq(orgs.id, orgId));
    const r3 = await api(member, "POST", `/v1/workflows/${w3.id}/runs`, { payload: { record: "x" } });
    expect(r3.statusCode).toBe(402);
    expect(r3.json().error.message).toContain("monthly workflow budget");
    expect((await api(member, "POST", `/v1/workflows/${w3.id}/runs`, { mode: "dry" })).statusCode).toBe(200); // dry runs cost nothing
    await t.ctx.db.update(orgs).set({ settings: o!.settings }).where(eq(orgs.id, orgId));
  });
});

describe("policy and DLP on side effects", () => {
  it("external sends wait for approval unless an approval step covered them; DLP blocks card numbers", async () => {
    const w = await create(member, { name: "Send out", graph: manualGraph([
      { id: "tell", type: "notify", config: { channel: "email", to: "partner@outside.example", subject: "Hi", body: "{{trigger.body}}" }, next: [] },
    ]) });
    const r = await api(member, "POST", `/v1/workflows/${w.id}/runs`, { payload: { body: "Quarterly numbers attached." } });
    const waiting = await waitRun(t, r.json().id, ["waiting"]);
    expect(waiting.steps.tell).toMatchObject({ status: "waiting", policy: { decision: "approve" } });
    const id = (waiting.steps.tell!.wait as { id: string }).id;
    expect((await api(member, "POST", `/v1/approvals/${id}/decide`, { approve: true })).statusCode).toBe(200);
    await waitRun(t, r.json().id, ["succeeded"]);
    expect(t.email.notices.filter((n) => n.to === "partner@outside.example" && n.text.startsWith("Quarterly"))).toHaveLength(1);

    const covered = await create(member, { name: "Covered", graph: manualGraph([
      { id: "ok", type: "approval", config: { approver: "owner", show: ["trigger.body"] }, next: ["tell"] },
      { id: "tell", type: "notify", config: { channel: "email", to: "partner@outside.example", subject: "Hi", body: "{{trigger.body}}" }, next: [] },
    ]) });
    const r2 = await api(member, "POST", `/v1/workflows/${covered.id}/runs`, { payload: { body: "Approved once." } });
    const w2 = await waitRun(t, r2.json().id, ["waiting"]);
    await api(member, "POST", `/v1/approvals/${(w2.steps.ok!.wait as { id: string }).id}/decide`, { approve: true });
    const d2 = await waitRun(t, r2.json().id, ["succeeded"]);
    expect(d2.steps.tell!.policy).toMatchObject({ decision: "approve" });
    expect(String((d2.steps.tell!.policy as { reason: string }).reason)).toContain("Covered by the approved step ok");

    const r3 = await api(member, "POST", `/v1/workflows/${w.id}/runs`, { payload: { body: "Card 4111 1111 1111 1111 exp 12/29" } });
    const f3 = await waitRun(t, r3.json().id, ["failed"]);
    expect(f3.error).toContain("data loss prevention");
    const [hit] = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "dlp.card"), eq(audit.orgId, orgId)));
    expect(hit!.meta).toMatchObject({ where: "workflow.notify", action: "block" });
  });
});

describe("kill switch", () => {
  it("pausing a workflow cancels its runs (approvals denied); an org kill refuses new runs", async () => {
    const w = await create(member, { name: "Killable", status: "active", graph: manualGraph([{ id: "ok", type: "approval", config: { approver: "owner" }, next: ["first"] }, sendNode("first")]) });
    const r = await api(member, "POST", `/v1/workflows/${w.id}/runs`, { payload: { record: "k" } });
    const waiting = await waitRun(t, r.json().id, ["waiting"]);
    const k = await api(owner, "POST", "/v1/orgs/current/kill", { target: "workflow", id: w.id, reason: "test" });
    expect(k.json()).toMatchObject({ affected: 2 });
    const cancelled = await waitRun(t, r.json().id, ["cancelled"]);
    expect(cancelled.billed).toBe(false);
    const [a] = await t.ctx.db.select().from(approvals).where(eq(approvals.id, (waiting.steps.ok!.wait as { id: string }).id));
    expect(a!.status).toBe("denied");
    expect((await api(member, "POST", `/v1/workflows/${w.id}/runs`, {})).statusCode).toBe(409);
    await api(owner, "POST", "/v1/orgs/current/kill", { target: "workflow", id: w.id, resume: true });
    await api(owner, "POST", "/v1/orgs/current/kill", { target: "org", reason: "drill" });
    const r2 = await api(member, "POST", `/v1/workflows/${w.id}/runs`, {});
    expect(r2.statusCode).toBe(409);
    expect(r2.json().error.message).toContain("kill switch");
    await api(owner, "POST", "/v1/orgs/current/kill", { target: "org", resume: true });
  });
});

describe("crash resume: exactly-once side effects", () => {
  let server: Server;
  let child: ChildProcess | null = null;
  const blobDir = mkdtempSync(join(tmpdir(), "wf-crash-"));
  afterAll(async () => { child?.kill("SIGKILL"); server?.closeAllConnections(); await new Promise((r) => server?.close(r)); rmSync(blobDir, { recursive: true, force: true }); });

  it("a worker process killed in the middle of a side effect: the run resumes elsewhere and each effect happens once", async () => {
    const requests: Array<{ key: string; path: string }> = [];
    const applied = new Map<string, number>();
    let killed = false;
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        const key = String(req.headers["idempotency-key"]);
        const path = (JSON.parse(body) as { path: string }).path;
        requests.push({ key, path });
        if (!applied.has(key)) applied.set(key, applied.size + 1); // the external system applies each key once
        if (path === "/charge" && !killed) {
          killed = true;
          child!.kill("SIGKILL"); // dies after the charge happened, before it was recorded
          return; // never answers
        }
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, n: applied.get(key) }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    // Our own worker stops; this test owns the queue.
    await worker.close();
    const prefix = `t-wf-crash-${randomBytes(3).toString("hex")}`;
    configureWorkflows(t.ctx, { prefix });
    setWorkflowDeps(t.ctx, { gateway: new HttpGateway(base), blobs: new FsBlobStore(blobDir) });
    // node itself (not the tsx wrapper, whose child would survive the SIGKILL).
    child = spawn(process.execPath, ["--import", "tsx", "test/fixtures/workflow-worker.ts"], {
      env: { ...process.env, DATABASE_URL: t.env.DATABASE_URL, REDIS_URL: t.env.REDIS_URL, WF_PREFIX: prefix, WF_GATEWAY: base, WF_BLOBS: blobDir, WF_CLOCK_NOW: String(t.clock.now()) },
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise<void>((resolve, reject) => {
      child!.stdout!.on("data", (d: Buffer) => { if (d.toString().includes("ready")) resolve(); });
      child!.on("exit", (c) => reject(new Error(`worker exited ${c}`)));
    });
    child.removeAllListeners("exit");

    const w = await create(member, { name: "Payments run", graph: manualGraph([sendNode("first", ["charge"], "/first"), sendNode("charge", ["receipt"], "/charge"), sendNode("receipt", [], "/receipt")]) });
    const r = await api(member, "POST", `/v1/workflows/${w.id}/runs`, { payload: { record: "inv-1" } });
    const runId = r.json().id as string;
    await new Promise<void>((resolve) => { const i = setInterval(() => { if (killed && child!.exitCode !== null || child!.signalCode) { clearInterval(i); resolve(); } }, 50); });
    const mid = (await t.ctx.db.select().from(workflowRuns).where(eq(workflowRuns.id, runId)))[0]!;
    expect(mid.steps.first!.status).toBe("done");
    expect(mid.steps.charge!.status).toBe("running"); // checkpointed before the effect; the worker died inside it

    // A fresh worker in this process picks the stalled job up once the dead worker's lock and lease expire.
    const rescuer = startWorkflowWorker(t.ctx, { workerId: "rescuer", leaseMs: 1500, lockDuration: 1500, stalledInterval: 500, retryBaseMs: 50 });
    try {
      const done = await waitRun(t, runId, ["succeeded", "failed"], 30_000);
      expect(done.status, JSON.stringify(done.steps)).toBe("succeeded");
      expect(done.steps.charge).toMatchObject({ status: "done", attempts: 2 });
      // Each side effect applied exactly once; the charge was retried with the same idempotency key.
      const byPath = (p: string) => requests.filter((x) => x.path === p);
      expect(byPath("/first")).toHaveLength(1);
      expect(byPath("/receipt")).toHaveLength(1);
      expect(byPath("/charge")).toHaveLength(2);
      expect(new Set(byPath("/charge").map((x) => x.key)).size).toBe(1);
      expect(applied.size).toBe(3);
      const effects = await t.ctx.db.select().from(workflowEffects).where(eq(workflowEffects.runId, runId));
      expect(effects.map((e) => e.status)).toEqual(["done", "done", "done"]);
    } finally {
      await rescuer.close();
      worker = startWorkflowWorker(t.ctx, { retryBaseMs: 40, leaseMs: 10_000, workerId: "test-worker-2" });
    }
  }, 120_000);

  it("BE-04: concurrent effectOnce() calls with the same idemKey execute fn strictly once", async () => {
    const w = await create(member, { name: "Race guard", graph: manualGraph([sendNode("n1", [], "/ok")]) });
    const r = await api(member, "POST", `/v1/workflows/${w.id}/runs`, { mode: "dry" });
    const runId = r.json().run.id as string;
    expect(runId).toBeTruthy();

    let calls = 0;
    const key = `race-${runId}:n1`;
    const runStub = { id: runId };
    const work = () => effectOnce(t.ctx, runStub, "n1", key, async () => {
      calls++;
      await new Promise((res) => setTimeout(res, 80));
      return { ok: true, n: calls };
    });

    const settled = await Promise.allSettled([work(), work(), work(), work()]);
    expect(calls).toBe(1);
    const fulfilled = settled.filter((s): s is PromiseFulfilledResult<{ ok: boolean; n: number }> => s.status === "fulfilled");
    const rejected = settled.filter((s): s is PromiseRejectedResult => s.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(fulfilled[0]!.value).toEqual({ ok: true, n: 1 });
    expect(rejected).toHaveLength(3);
    for (const rej of rejected) expect(rej.reason).toBeInstanceOf(LeaseBusy);

    const replay = await effectOnce(t.ctx, runStub, "n1", key, async () => {
      calls++;
      return { ok: false, n: calls };
    });
    expect(calls).toBe(1);
    expect(replay).toEqual({ ok: true, n: 1 });
  });
});
