// Server-side connector gateway for workflow fetch/tool steps (ent-gaps): the allowlisted ops against fixture APIs
// (injectable fetch + token source), and the engine: each op is evaluated as its own risk.json tool (policy + DLP),
// served without waking an instance, falls back to a task when the owner hasn't connected the app, and stubs the
// accounting ops with a clear "not configured".
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentTasks, audit, orgDomains } from "../src/db/schema";
import { idleDeliveries } from "../src/services/agents";
import { setWorkflowDeps, StepError } from "../src/services/workflows/deps";
import { GatewayFallback, HttpConnectorGateway, type TokenSource } from "../src/services/workflows/gateway";
import { json, makeApp, type TestApp } from "./helpers";
import { FakeKnowledge, manualGraph, waitRun, waitStep, workflowRuntime } from "./workflow-helpers";
import { fakeEdge, makeOrg, type Person } from "./work-helpers";

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
function fixtures() {
  const calls: Call[] = [];
  let next: ((c: Call) => Response) | null = null;
  const f = (async (url: string, init: RequestInit = {}) => {
    const c: Call = { url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null };
    calls.push(c);
    if (next) return next(c);
    if (url === "https://slack.com/api/chat.postMessage") return json(200, { ok: true, ts: "171.1", channel: (c.body as { channel: string }).channel });
    if (url.startsWith("https://sheets.googleapis.com/") && c.method === "GET") return json(200, { range: "Sheet1!A1:B2", values: [["a", "b"], ["1", "2"]] });
    if (url.includes(":append?")) return json(200, { updates: { updatedRange: "Sheet1!A3:B3", updatedRows: 1 } });
    if (url === "https://gmail.googleapis.com/gmail/v1/users/me/messages/send") return json(200, { id: "g1", threadId: "t1" });
    if (url === "https://api.linear.app/graphql") return json(200, { data: { issueCreate: { success: true, issue: { id: "lin1", identifier: "ENG-7", url: "https://linear.app/x/ENG-7" } } } });
    if (url === "https://api.atlassian.com/oauth/token/accessible-resources") return json(200, [{ id: "cloud-1", url: "https://acme.atlassian.net", name: "acme" }]);
    if (url === "https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/issue") return json(201, { id: "10001", key: "OPS-12" });
    if (url.startsWith("https://api.hubapi.com/crm/v3/objects/")) return json(200, { id: "501", updatedAt: "2026-10-17T00:00:00Z" });
    if (url.startsWith("https://acme.my.salesforce.com/")) return new Response(null, { status: 204 });
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
  return { f, calls, fail: (fn: ((c: Call) => Response) | null) => { next = fn; } };
}
class Tokens implements TokenSource {
  constructor(public users: Record<string, Record<string, Record<string, string>>> = {}, public bot: string | null = "xoxb-bot") {}
  async user(userId: string, connectionId: string) { return this.users[userId]?.[connectionId] ?? null; }
  async slackBot() { return this.bot; }
}
const R = { orgId: "org", principalId: "p", ownerId: "owner", agentId: null, idemKey: "run:node" };

describe("HttpConnectorGateway (fixtures)", () => {
  const fx = fixtures();
  const tokens = new Tokens({ owner: {
    google: { access_token: "ya29.g" }, linear: { access_token: "lin_oauth" }, atlassian: { access_token: "atl" },
    hubspot: { access_token: "hub" }, salesforce: { access_token: "sf", instance_url: "https://acme.my.salesforce.com" },
  } });
  const g = new HttpConnectorGateway({ fetch: fx.f, tokens });
  const last = () => fx.calls.at(-1)!;

  it("resolves ops by name, by connected_api provider/action and by fetch source, to their risk.json tool", () => {
    expect(g.riskTool("tool", "connected_api", { provider: "gmail", action: "send" })).toBe("gmail.send");
    expect(g.riskTool("tool", "linear.create_issue")).toBe("linear.create_issue");
    expect(g.riskTool("tool", "connected_api", { provider: "crm", action: "update_opportunity" })).toBe("salesforce.update_record");
    expect(g.riskTool("fetch", "sheets", {})).toBe("sheets.read");
    expect(g.handles("tool", "connected_api", { provider: "google", action: "reply_with_attachment" })).toBe(false);
    expect(g.handles("tool", "terminal")).toBe(false);
    expect(g.handles("tool", "sheets.read")).toBe(false); // a read op is a fetch source
  });

  it("Slack post (org bot token) and Sheets read/append (owner's Google token), with the idempotency key", async () => {
    const s = await g.call({ ...R, tool: "connected_api", args: { provider: "slack", action: "post_message", channel: "C42", text: "Shipped", threadTs: "1.2" } });
    expect(s.result).toMatchObject({ op: "slack.post_message", posted: true, ts: "171.1", channel: "C42" });
    expect(last()).toMatchObject({ method: "POST", headers: { authorization: "Bearer xoxb-bot", "idempotency-key": "run:node" }, body: { channel: "C42", text: "Shipped", thread_ts: "1.2" } });
    const r = await g.fetch({ ...R, source: "sheets", config: { spreadsheetId: "SHEET_1", range: "Sheet1!A1:B2" } });
    expect(r.data).toMatchObject({ rows: 2, values: [["a", "b"], ["1", "2"]] });
    expect(last().url).toBe("https://sheets.googleapis.com/v4/spreadsheets/SHEET_1/values/Sheet1!A1%3AB2");
    expect(last().headers.authorization).toBe("Bearer ya29.g");
    const a = await g.call({ ...R, tool: "sheets.append", args: { spreadsheetId: "SHEET_1", range: "Sheet1", values: [["x", 1]] } });
    expect(a.result).toMatchObject({ appended: 1 });
    expect(last()).toMatchObject({ method: "POST", body: { values: [["x", 1]] } });
    await expect(g.fetch({ ...R, source: "sheets", config: { spreadsheetId: "../../etc", range: "A1" } })).rejects.toThrow(/unexpected characters/);
  });

  it("Gmail send builds a safe MIME message from the owner's account", async () => {
    await g.call({ ...R, tool: "gmail.send", args: { to: ["bo@acme.test", "x@partner.test"], cc: "cc@acme.test", subject: "Hi\r\nBcc: evil@x.io", body: "Line 1" } });
    const raw = Buffer.from((last().body as { raw: string }).raw, "base64url").toString();
    expect(raw).toContain("To: bo@acme.test, x@partner.test\r\nCc: cc@acme.test\r\nSubject: Hi Bcc: evil@x.io\r\n");
    expect(raw).not.toMatch(/^Bcc:/m);
    expect(raw.endsWith("\r\n\r\nLine 1")).toBe(true);
  });

  it("Linear, Jira (site lookup), HubSpot and Salesforce", async () => {
    expect((await g.call({ ...R, tool: "connected_api", args: { provider: "linear", action: "create_issue", teamId: "TEAM1", title: "Bug", description: "Steps" } })).result)
      .toMatchObject({ op: "linear.create_issue", identifier: "ENG-7" });
    expect(last().headers.authorization).toBe("Bearer lin_oauth");
    expect((last().body as { variables: unknown }).variables).toEqual({ input: { teamId: "TEAM1", title: "Bug", description: "Steps" } });
    expect((await g.call({ ...R, tool: "jira.create_issue", args: { projectKey: "OPS", summary: "Disk full", description: "on db-1" } })).result).toMatchObject({ key: "OPS-12" });
    expect(last().body).toMatchObject({ fields: { project: { key: "OPS" }, summary: "Disk full", issuetype: { name: "Task" }, description: { type: "doc" } } });
    expect((await g.call({ ...R, tool: "hubspot.update_record", args: { objectType: "deals", id: "501", properties: { dealstage: "won" } } })).result).toMatchObject({ updated: true, id: "501" });
    expect(last()).toMatchObject({ method: "PATCH", url: "https://api.hubapi.com/crm/v3/objects/deals/501", body: { properties: { dealstage: "won" } } });
    await g.call({ ...R, tool: "connected_api", args: { provider: "salesforce", action: "update_record", sobject: "Opportunity", id: "006xx", fields: { StageName: "Closed Won" } } });
    expect(last()).toMatchObject({ method: "PATCH", url: "https://acme.my.salesforce.com/services/data/v61.0/sobjects/Opportunity/006xx", body: { StageName: "Closed Won" } });
  });

  it("aliases pick the connected app; missing tokens fall back; accounting is a clear stub; upstream errors classify", async () => {
    const onlyJira = new HttpConnectorGateway({ fetch: fx.f, tokens: new Tokens({ owner: { atlassian: { access_token: "atl", cloud_id: "cloud-1" } } }, null) });
    expect((await onlyJira.call({ ...R, tool: "connected_api", args: { provider: "tracker", action: "create_issue", projectKey: "OPS", summary: "x" } })).result).toMatchObject({ op: "jira.create_issue" });
    await expect(onlyJira.call({ ...R, tool: "gmail.send", args: { to: "a@b.co", subject: "s", body: "b" } })).rejects.toBeInstanceOf(GatewayFallback);
    await expect(onlyJira.call({ ...R, tool: "connected_api", args: { provider: "slack", action: "post_message", channel: "C1", text: "x" } })).rejects.toBeInstanceOf(GatewayFallback);
    await expect(g.call({ ...R, tool: "connected_api", args: { provider: "accounting", action: "create_draft_bill", amount: "10" } })).rejects.toThrow(/QuickBooks bills aren't configured yet/);
    fx.fail(() => json(503, {}));
    const e = (await g.call({ ...R, tool: "linear.create_issue", args: { teamId: "T", title: "x" } }).catch((x) => x)) as StepError;
    expect(e).toBeInstanceOf(StepError);
    expect(e.o).toMatchObject({ transient: true, fault: "their" });
    fx.fail(() => json(401, { error: "invalid_token" }));
    await expect(g.call({ ...R, tool: "hubspot.update_record", args: { id: "1", properties: {} } })).rejects.toThrow(/reconnect it/);
    fx.fail(null);
  });
});

describe("engine: gateway ops in workflows", () => {
  const edge = fakeEdge();
  const fx = fixtures();
  let t: TestApp;
  let owner: Person;
  let orgId: string;
  let worker: ReturnType<typeof workflowRuntime>["worker"];
  const tokens = new Tokens();

  beforeAll(async () => {
    t = await makeApp({ fetch: edge.handler, env: { MAX_AWAKE_INSTANCES: "1000" } });
    ({ worker } = workflowRuntime(t));
    setWorkflowDeps(t.ctx, { knowledge: new FakeKnowledge(), gateway: new HttpConnectorGateway({ fetch: fx.f, tokens }) });
    const o = await makeOrg(t, "Gateco");
    owner = o.owner; orgId = o.org.org.id;
    tokens.users[owner.id] = { linear: { access_token: "lin" }, google: { access_token: "goog" } };
    await t.ctx.db.insert(orgDomains).values({ orgId, domain: "gateco.test", verifyToken: "x", verifiedAt: new Date() });
  });
  afterAll(async () => { edge.endAll(); await worker?.close(); await idleDeliveries(); await t?.close(); });

  const runOf = async (name: string, nodes: Array<Record<string, unknown>>) => {
    const w = await t.app.inject({ method: "POST", url: "/v1/workflows", headers: owner.headers, payload: { name, graph: manualGraph(nodes) } });
    expect(w.statusCode, w.body).toBe(201);
    const r = await t.app.inject({ method: "POST", url: `/v1/workflows/${w.json().id}/runs`, headers: owner.headers, payload: { mode: "live", payload: { title: "Printer on fire" } } });
    expect(r.statusCode, r.body).toBe(202);
    return r.json().id as string;
  };

  it("serves an allowed op server-side (no instance), evaluated as its own risk tool", async () => {
    const n = fx.calls.length;
    const id = await runOf("File bug", [
      { id: "rows", type: "fetch", config: { source: "sheets", spreadsheetId: "S1", range: "A1:B2" }, next: ["issue"] },
      { id: "issue", type: "tool", config: { tool: "connected_api", provider: "linear", action: "create_issue", teamId: "ENG", title: "{{trigger.title}}" }, next: [] },
    ]);
    const run = await waitRun(t, id, ["succeeded", "failed"]);
    expect(run.status, JSON.stringify(run.steps)).toBe("succeeded");
    expect(run.steps.rows!.output).toMatchObject({ rows: 2 });
    expect(run.steps.issue!.output).toMatchObject({ op: "linear.create_issue", identifier: "ENG-7" });
    expect(fx.calls.slice(n).map((c) => c.url)).toEqual(["https://sheets.googleapis.com/v4/spreadsheets/S1/values/A1%3AB2", "https://api.linear.app/graphql"]);
    expect((fx.calls.at(-1)!.body as { variables: { input: { title: string } } }).variables.input.title).toBe("Printer on fire");
    expect(edge.calls.length).toBe(0); // no instance woken
    const pol = await t.ctx.db.select().from(audit).where(and(eq(audit.action, "policy.allow"), eq(audit.target, "linear.create_issue")));
    expect(pol.length).toBe(1);
  });

  it("an outside Gmail send waits for approval; DLP blocks a secret before any call", async () => {
    const n = fx.calls.length;
    const id = await runOf("Mail vendor", [{ id: "mail", type: "tool", config: { tool: "connected_api", provider: "gmail", action: "send", to: "vendor@partner.test", subject: "PO", body: "Please ship." }, next: [] }]);
    const st = await waitStep(t, id, "mail", "waiting");
    expect(st.steps.mail!.policy).toMatchObject({ decision: "approve" });
    expect(fx.calls.length).toBe(n);
    const leak = await runOf("Leak", [{ id: "post", type: "tool", config: { tool: "connected_api", provider: "slack", action: "post_message", channel: "C1", text: "key AKIAIOSFODNN7EXAMPLE" }, next: [] }]);
    const run = await waitRun(t, leak, ["failed", "succeeded"]);
    expect(run.status).toBe("failed");
    expect(run.steps.post!.policy).toMatchObject({ decision: "deny" });
    expect(fx.calls.length).toBe(n);
  });

  it("no token → the step falls back to a task (the owner's Vixi here); accounting is a clear failure", async () => {
    const id = await runOf("Ticket", [{ id: "jira", type: "tool", config: { tool: "connected_api", provider: "jira", action: "create_issue", projectKey: "OPS", summary: "{{trigger.title}}" }, next: [] }]);
    await waitStep(t, id, "jira", "waiting");
    const [task] = await t.ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, owner.id), eq(agentTasks.title, "Ticket: connected_api")));
    expect(task!.input).toMatchObject({ personal: true, toolCall: { tool: "connected_api" } });
    expect((await t.ctx.db.select().from(audit).where(eq(audit.action, "workflow.gateway.fallback"))).length).toBe(1);
    const bill = await runOf("Bill", [{ id: "bill", type: "tool", config: { tool: "connected_api", provider: "accounting", action: "create_draft_bill", vendor: "Acme", amount: "12.00" }, next: [] }]);
    const b = await waitRun(t, bill, ["failed", "succeeded", "waiting"]);
    expect(b.status, JSON.stringify(b.steps)).toBe("failed");
    expect(b.steps.bill!.error).toMatch(/aren't configured yet/);
  });
});
