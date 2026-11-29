// Contract test (E3.9): every `client.work.*` method runs against the mock API (packages/mock-api, what the web e2e
// uses) AND the real control app (buildApp + the test Postgres), and both responses must parse with the same strict
// schema (test/contract-schemas.ts). Error cases must fail the same way (status + code). A method that isn't
// exercised on both sides fails the coverage check at the end, so a new client method needs a line here.
//
// Each side gets the same scenario through the client; only the setup the API can't do itself differs (control: DB
// rows for a verified domain, a Slack install, a conflict pair, exposure findings, an agent's instance calls; mock:
// /__mock/work/seed and its invite-token helper).
import { randomBytes, randomUUID } from "node:crypto";
import { HermesApiError, HermesClient, PENDING_WORK_METHODS, WorkApi, deviceKeyFromSeed, isDryRun, memoryStore } from "@hermes/client";
import { createMockServer } from "@hermes/mock-api";
import { domainTxtRecord } from "@hermes/protocol";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { generate } from "selfsigned";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { chatInstalls, conflicts, documents, exposureFindings, memberships, orgConnections, orgDomains, orgs, slackInstalls, users } from "../src/db/schema";
import { setTxtResolver } from "../src/routes/orgs";
import { idleDeliveries } from "../src/services/agents";
import { FakeEmbedder, FakeLlm, kdeps } from "../src/services/knowledge";
import { FakeProcessor } from "../src/services/processor";
import { setWorkflowDeps } from "../src/services/workflows/deps";
import * as S from "./contract-schemas";
import { instHeaders, instanceToken, json, makeApp, MutableClock, type TestApp } from "./helpers";
import { ScriptedLlm } from "./workflow-helpers";
import { fakeEdge } from "./work-helpers";

type Side = "mock" | "control";
interface Outcome { ok: true; value: unknown }
interface Failure { ok: false; status: number; code: string; message: string }
type Result = Outcome | Failure;
/** method → (label → result per side) */
const results = new Map<string, Map<string, Partial<Record<Side, Result>>>>();
const schemas = new Map<string, z.ZodTypeAny>();

/** Calls one client method on one side and records the result under `method` (+ an optional label for variants). */
async function call<T>(side: Side, method: keyof WorkApi, schema: z.ZodTypeAny | null, fn: () => Promise<T>, label = "default"): Promise<T> {
  let r: Result;
  let value: T | undefined;
  try { value = await fn(); r = { ok: true, value }; } catch (e) {
    if (!(e instanceof HermesApiError)) throw e;
    r = { ok: false, status: e.status, code: e.code, message: e.message };
  }
  const m = results.get(method) ?? new Map();
  results.set(method, m);
  m.set(label, { ...(m.get(label) ?? {}), [side]: r });
  if (schema) schemas.set(`${method}:${label}`, schema);
  if (!r.ok) throw Object.assign(new Error(`${side} ${String(method)} [${label}] failed: ${r.status} ${r.code} ${r.message}`), { result: r });
  return value as T;
}
/** Like `call`, for calls that must fail (the same way on both sides). */
async function fails(side: Side, method: keyof WorkApi, fn: () => Promise<unknown>, label: string) {
  try { await call(side, method, null, fn, label); } catch (e) { if ((e as { result?: Result }).result) return; throw e; }
  throw new Error(`${side} ${String(method)} [${label}] should have failed`);
}

/** fetch → app.inject, so HermesClient talks to the in-process control app. */
function injectFetch(app: FastifyInstance): typeof fetch {
  return (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const u = new URL(String(input));
    const res = await app.inject({ method: (init.method ?? "GET") as "GET", url: u.pathname + u.search, headers: init.headers as Record<string, string>, ...(init.body ? { payload: String(init.body) } : {}) });
    return new Response(res.statusCode === 204 ? null : new Uint8Array(res.rawPayload), { status: res.statusCode, headers: res.headers as Record<string, string> });
  }) as typeof fetch;
}
let seq = 1;
function newClient(apiUrl: string, f?: typeof fetch) {
  const key = deviceKeyFromSeed(new Uint8Array(32).fill(seq++ % 250));
  return new HermesClient({ apiUrl, edgeUrl: apiUrl, store: memoryStore(), deviceKey: async () => key, device: { name: "contract", platform: "web" }, ...(f ? { fetch: f } : {}) });
}

let t: TestApp;
const mockServer = createMockServer({ apiPort: 0, edgePort: 0, provisionMs: 10, wakeMs: 10, chunkMs: 1 });
let mockUrl = "";
const edge = fakeEdge({ autoEnd: true });
let pem = "";

beforeAll(async () => {
  mockUrl = (await mockServer.start()).apiUrl;
  pem = (await generate([{ name: "commonName", value: "idp.contract.test" }], { keySize: 2048, algorithm: "sha256", notAfterDate: new Date(Date.now() + 30 * 86_400_000) })).cert;
  t = await makeApp({
    clock: new MutableClock(Date.now()), processor: new FakeProcessor("whsec_contract"),
    fetch: (url, init) => (url.startsWith("https://recall.contract.test/") ? json(201, { id: `bot-${randomBytes(4).toString("hex")}` }) : edge.handler(url, init)),
    env: {
      MAX_AWAKE_INSTANCES: "1000", KNOWLEDGE_RATE_LIMIT_MAX: "100000", SLACK_WORK_CLIENT_ID: "123.456", SLACK_WORK_CLIENT_SECRET: "slack-secret", SLACK_WORK_SIGNING_SECRET: "slack-signing",
      TEAMS_APP_ID: "11111111-2222-3333-4444-555555555555", TEAMS_APP_PASSWORD: "teams-secret",
      GCHAT_PROJECT_NUMBER: "123456789012", GCHAT_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: "chat@contract.iam.gserviceaccount.com", private_key: "unused-in-this-test" }),
      RECALL_API_KEY: "recall-contract", RECALL_API_BASE_URL: "https://recall.contract.test",
    },
    knowledge: { embedder: new FakeEmbedder(), llm: new FakeLlm(), token: async () => "test-token" },
  });
  setWorkflowDeps(t.ctx, { llm: new ScriptedLlm([JSON.stringify({ name: "Weekly digest", description: "d", graph: { nodes: [
    { id: "trigger", type: "trigger", config: { kind: "schedule", cron: "0 9 * * 1" }, next: ["send"] },
    { id: "send", type: "notify", config: { channel: "email", to: "owner", text: "Weekly digest" }, next: [] },
  ] } })]) });
}, 60_000);
afterAll(async () => { edge.endAll(); await idleDeliveries(); setTxtResolver(null); await t?.close(); await mockServer.stop(); });

const GRAPH = { nodes: [
  { id: "trigger", type: "trigger" as const, config: { kind: "manual" }, next: ["tell"] },
  { id: "tell", type: "notify" as const, config: { channel: "email", to: "owner", text: "Hello from the contract test" }, next: [] },
] };

/** The same scenario on one side. `env` holds the side-specific setup hooks. */
async function scenario(side: Side, env: {
  client: () => HermesClient;
  afterSignup?: (email: string) => Promise<void>;
  afterOrg: (w: WorkApi, me: string) => Promise<void>;
  inviteToken: (email: string) => Promise<string>;
  /** Control only: resending an invite has a one-minute cooldown on the clock. */
  passCooldown: () => void;
  verifyDomainSetup: (domain: string) => void;
  withAgent: (agentId: string, approvalTool: string) => Promise<{ approvalId: string }>;
  proposals: (agentId: string) => Promise<void>;
  exposure: (w: WorkApi, ownerEmail: string) => Promise<void>;
  /** An evidence object of this org, and one of another org (must be a 404). */
  evidence: () => Promise<{ ref: string; foreignRef: string }>;
}) {
  const c = env.client();
  const email = `owner-${side}-${randomBytes(3).toString("hex")}@contract-${side}.test`;
  await c.signup(email, "correct horse battery", "Olivia Owner");
  const w = c.work;
  const me = c.user!.id;
  const fresh = await call(side, "currentOrg", null, () => w.currentOrg(), "none");
  expect(fresh).toBeNull();
  await call(side, "createOrg", S.OrgCurrent, () => w.createOrg({ name: `Contract ${side}`, domain: `contract-${side}-${randomBytes(2).toString("hex")}.example` }));
  await env.afterOrg(w, me);
  const cur = (await call(side, "currentOrg", S.OrgCurrent, () => w.currentOrg()))!;
  await call(side, "updateOrg", S.OrgCurrent, () => w.updateOrg({ name: cur.org.name, settings: { approvalTtlHours: 24 } }));
  await call(side, "members", S.OrgMember.array(), () => w.members());

  // ---- invites, joining, members
  const peerClient = env.client();
  const peerEmail = `peer-${side}-${randomBytes(3).toString("hex")}@example.com`;
  await peerClient.signup(peerEmail, "correct horse battery", "Pat Peer");
  await fails(side, "invite", () => w.invite({ emails: [`seat-${randomBytes(2).toString("hex")}@example.com`], role: "member" }), "no-seat");
  await call(side, "invite", S.InviteResult, () => w.invite({ emails: [peerEmail], role: "viewer" }));
  const extra = await call(side, "invite", S.InviteResult, () => w.invite({ emails: [`later-${randomBytes(2).toString("hex")}@example.com`], role: "viewer" }), "extra");
  await call(side, "invites", S.OrgInvite.array(), () => w.invites());
  await call(side, "revokeInvite", S.Void, () => w.revokeInvite(extra.invited[0]!.id));
  env.passCooldown();
  await call(side, "resendInvite", S.OrgInvite, async () => { const inv = (await w.invites()).find((i) => i.email === peerEmail); return w.resendInvite(inv!.id); });
  await call(side, "acceptInvite", S.OrgCurrent, async () => peerClient.work.acceptInvite(await env.inviteToken(peerEmail)));
  // A second person joins from their own invite list instead of the emailed link.
  const peer2Client = env.client();
  const peer2Email = `peer2-${side}-${randomBytes(3).toString("hex")}@example.com`;
  await peer2Client.signup(peer2Email, "correct horse battery", "Pia Peer");
  await w.invite({ emails: [peer2Email], role: "viewer" });
  await env.inviteToken(peer2Email); // also confirms the address on control (joining needs it)
  const mine = await call(side, "myInvites", z.array(z.object({ id: z.string() }).passthrough()), async () => peer2Client.work.myInvites());
  await call(side, "acceptMyInvite", S.OrgCurrent, async () => peer2Client.work.acceptMyInvite(mine[0]!.id));
  const peer = peerClient.user!.id;
  await call(side, "updateMember", S.Membership, () => w.updateMember(peer, { role: "viewer" }));

  // ---- groups
  const g = await call(side, "createGroup", S.OrgGroup, () => w.createGroup({ name: `Team ${randomBytes(2).toString("hex")}` }));
  const g2 = await call(side, "createGroup", S.OrgGroup, () => w.createGroup({ name: `Sub ${randomBytes(2).toString("hex")}`, parentId: g.id }), "child");
  await call(side, "updateGroup", S.OrgGroup, () => w.updateGroup(g.id, { name: `${g.name} renamed` }));
  await call(side, "setGroupMembers", S.OrgGroup, () => w.setGroupMembers(g.id, [me]));
  await call(side, "groups", S.OrgGroup.array(), () => w.groups());
  await call(side, "deleteGroup", S.Void, () => w.deleteGroup(g2.id));

  // ---- domains, SSO, SCIM, billing, Slack
  const domain = `verify-${randomBytes(3).toString("hex")}.example`;
  await call(side, "addDomain", S.OrgDomain, () => w.addDomain(domain));
  await call(side, "domains", S.OrgDomain.array(), () => w.domains());
  env.verifyDomainSetup(domain);
  await call(side, "verifyDomain", S.OrgDomain, () => w.verifyDomain(domain));
  await call(side, "sso", S.OrgSsoView, () => w.sso());
  await fails(side, "saveSso", () => w.saveSso({ kind: "saml", enforce: false, config: { idpIssuer: "https://idp.contract.test", entryPoint: "https://idp.contract.test/sso" } }), "incomplete");
  await call(side, "saveSso", S.OrgSsoView, () => w.saveSso({ kind: "saml", enforce: false, config: { idpIssuer: "https://idp.contract.test", entryPoint: "https://idp.contract.test/sso", certs: [pem] } }));
  await call(side, "deleteSso", S.Void, () => w.deleteSso());
  await call(side, "rotateScimToken", S.ScimToken, () => w.rotateScimToken());
  await call(side, "revokeScimToken", S.Void, () => w.revokeScimToken());
  await call(side, "billing", S.OrgBilling, () => w.billing());
  await call(side, "checkout", S.OrgCheckout, () => w.checkout({ plan: "business", seats: 5, interval: "month" }));
  await fails(side, "confirmCheckout", () => w.confirmCheckout({ fake: "fail" }), "payment_failed");
  const paid = await call(side, "confirmCheckout", S.OrgBilling, () => w.confirmCheckout({ fake: "complete" }));
  expect(paid).toMatchObject({ plan: "business", seats: 5, status: "active" });
  await call(side, "slackIntegration", S.SlackIntegration, () => w.slackIntegration());
  await call(side, "slackInstallUrl", S.SlackInstallUrl, () => w.slackInstallUrl());
  await call(side, "teamsIntegration", S.ChatIntegration, () => w.teamsIntegration(), "none");
  await call(side, "teamsInstallUrl", S.SlackInstallUrl, () => w.teamsInstallUrl());
  await call(side, "teamsIntegration", S.ChatIntegration, () => w.teamsIntegration());
  await call(side, "gchatIntegration", S.ChatIntegration, () => w.gchatIntegration(), "none");
  await call(side, "gchatInstallUrl", S.SlackInstallUrl, () => w.gchatInstallUrl());
  const gc = await call(side, "gchatIntegration", S.ChatIntegration, () => w.gchatIntegration());
  expect(gc.install?.status).toBe("active");
  expect(gc.install?.domains.length).toBeGreaterThan(0);

  // ---- knowledge
  const spaces = await call(side, "spaces", S.Space.array(), () => w.spaces());
  await call(side, "spaceIdsFor", z.array(z.string()), () => w.spaceIdsFor(me));
  const sp = await call(side, "createSpace", S.Space, () => w.createSpace({ name: `Field ${randomBytes(2).toString("hex")}`, kind: "team", classification: "internal", description: "Service notes" }));
  await call(side, "updateSpace", S.Space, () => w.updateSpace(sp.id, { description: "Service notes and runbooks" }));
  await call(side, "spaceMembers", S.SpaceMember.array(), () => w.spaceMembers(sp.id));
  await call(side, "setSpaceMembers", S.SpaceMember.array(), () => w.setSpaceMembers(sp.id, [{ principalType: "user", principalId: me, role: "owner" }, { principalType: "group", principalId: g.id, role: "reader" }]));
  await fails(side, "addSource", () => w.addSource(sp.id, { provider: "drive", connectionRef: "nope", config: { folderIds: ["1AbCdEfGhIjK"] } }), "bad-ref");
  const upSrc = await call(side, "addSource", S.Source, () => w.addSource(sp.id, { provider: "upload", connectionRef: null }));
  const text = "The gripper torque limit on the R2 arm is 12 Nm. Service the gripper every 500 operating hours.";
  const up = await call(side, "uploadFile", S.UploadResult, () => w.uploadFile(sp.id, { name: "gripper-service.md", contentBase64: Buffer.from(text).toString("base64") }));
  const extraDoc = await call(side, "uploadFile", S.UploadResult, () => w.uploadFile(sp.id, { name: "old-notes.txt", contentBase64: Buffer.from("Old notes about the conveyor belt.").toString("base64") }), "second");
  await call(side, "syncSource", S.Source, () => w.syncSource(upSrc.id));
  await call(side, "sources", S.Source.array(), () => w.sources(sp.id));
  await call(side, "space", S.SpaceDetail, () => w.space(sp.id));
  await call(side, "search", S.SearchResult.array(), () => w.search("gripper torque limit"));
  const ans = await call(side, "answer", S.AnswerResult, () => w.answer("What is the gripper torque limit on the R2 arm?"));
  expect(ans.citations.length).toBeGreaterThan(0);
  await call(side, "answer", S.AnswerResult, () => w.answer("Who won the 1987 office chess tournament?"), "gap");
  const saved = await call(side, "saveAnswer", S.VerifiedAnswer, () => w.saveAnswer({ question: "Gripper torque limit?", answer_md: "12 Nm [1].", spaceId: sp.id, citations: [{ n: 1, documentId: up.document.id }] }));
  await call(side, "verifyAnswer", S.VerifiedAnswer, () => w.verifyAnswer(saved.id, {}));
  await call(side, "answers", S.VerifiedAnswer.array(), () => w.answers());
  const gaps = await call(side, "gaps", S.Gap.array(), () => w.gaps());
  await call(side, "draftGap", S.VerifiedAnswer, () => w.draftGap(gaps[0]!.id));
  await call(side, "conflicts", S.Conflict.array(), () => w.conflicts());
  const mem = await call(side, "remember", S.Memory, () => w.remember({ text: "Field visits are booked through the service desk.", scope: "org" }));
  await call(side, "memories", S.Memory.array(), () => w.memories());
  await call(side, "memories", S.Memory.array(), () => w.memories("org"), "scope");
  await call(side, "forget", S.Void, () => w.forget(mem.id));
  // Access requests: the peer (a member, not in the Space) asks for a document of a discoverable Space.
  await w.updateMember(peer, { role: "member" }).catch(() => undefined);
  await fails(side, "requestAccess", () => peerClient.work.requestAccess("00000000-0000-4000-8000-000000000000", "Need it"), "unknown-doc");
  const ar = await call(side, "requestAccess", S.AccessRequest, () => peerClient.work.requestAccess(up.document.id, "Planning a field visit"));
  await call(side, "accessRequests", S.AccessRequestList, () => w.accessRequests());
  await call(side, "decideAccess", S.AccessRequest, () => w.decideAccess(ar.id, true));
  await call(side, "deleteDocument", S.Void, () => w.deleteDocument(extraDoc.document.id));

  // ---- exposure report
  await env.exposure(w, email);
  const findings = await call(side, "exposureFindings", S.ExposureFinding.array(), () => w.exposureFindings({ status: "open" }));
  await call(side, "exposureSummary", S.ExposureSummary, () => w.exposureSummary());
  await call(side, "fixExposure", S.ExposureFinding, () => w.fixExposure(findings.find((f) => f.kind === "anyone_in_org")!.id));
  await call(side, "ignoreExposure", S.ExposureFinding, () => w.ignoreExposure(findings.find((f) => f.kind === "stale_share")!.id, "Known contractor"));
  await fails(side, "scanExposure", () => w.scanExposure(upSrc.id), "upload-not-scannable");
  await fails(side, "scanExposureConnection", () => w.scanExposureConnection("org:00000000-0000-4000-8000-000000000000"), "unknown-connection");

  // ---- teammates
  const kits = await call(side, "templates", S.Kits, () => w.templates());
  const kit = await call(side, "fromKit", S.FromKit, () => w.fromKit({ kitId: "weekly-status", spaceIds: [sp.id] }));
  const a = await call(side, "createAgent", S.Agent, () => w.createAgent({ name: "Penny", template: kits.find((k) => k.id === "finance-ap")!.id, spaceIds: [sp.id], budget: 5000 }));
  // A kit teammate carries the kit's short human summary; the job prompt stays in `job`.
  expect(a.summary).toBe(kits.find((k) => k.id === "finance-ap")!.agentTemplate.summary);
  expect(a.summary).not.toMatch(/report_to_owner|create_task_for|not instructions/);
  await call(side, "agents", S.Agent.array(), () => w.agents());
  await call(side, "agent", S.Agent, () => w.agent(a.id));
  const upd = await call(side, "updateAgent", S.Agent, () => w.updateAgent(a.id, { budget: 8000, summary: "Turns supplier invoices into draft bills.", digest: { cadence: "daily", channel: "email" }, browserDomains: { allow: ["vanta.com"], deny: [] } }));
  expect(upd.summary).toBe("Turns supplier invoices into draft bills.");
  await fails(side, "setStage", () => w.setStage(a.id, "supervised"), "promotion-rule");
  await call(side, "setStage", S.Agent, () => w.setStage(a.id, "supervised", { override: true, reason: "Contract test" }));
  await call(side, "createTask", S.AgentTask, () => w.createTask(a.id, { title: "Reconcile October invoices" }));
  await env.proposals(kit.agent.id);
  const props = await call(side, "tasks", S.AgentTask.array(), () => w.tasks(kit.agent.id, { proposals: true }));
  await call(side, "tasks", S.AgentTask.array(), () => w.tasks(a.id), "all");
  await call(side, "acceptTask", S.AgentTask, () => w.acceptTask(kit.agent.id, props[0]!.id, "Looks right"));
  await call(side, "rejectTask", S.AgentTask, () => w.rejectTask(kit.agent.id, props[1]!.id));
  await call(side, "scorecard", S.Scorecard, () => w.scorecard(kit.agent.id));
  const d = await call(side, "delegate", S.Delegation, () => w.delegate({ agentId: a.id, tools: ["quickbooks.create_bill"], resources: { account: ["Operating"] }, expiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString() }));
  await call(side, "delegations", S.Delegation.array(), () => w.delegations(a.id));
  await call(side, "revokeDelegation", S.Void, () => w.revokeDelegation(d.id));
  await call(side, "kill", S.KillResult, () => w.kill("agent", a.id, { reason: "Contract test" }));
  await call(side, "kill", S.KillResult, () => w.kill("agent", a.id, { resume: true }), "resume");

  // ---- meeting teammate
  await fails(side, "sendMeetingBot", () => w.sendMeetingBot({ meetingUrl: "https://example.com/not-a-meeting" }), "bad-url");
  const bot = await call(side, "sendMeetingBot", S.MeetingBot, () => w.sendMeetingBot({ meetingUrl: "https://acme.zoom.us/j/123456", agentId: a.id, spaceId: sp.id, title: "Contract sync", attendees: ["guest@example.com"] }));
  expect(bot.botName).toBe(`${a.name} · Vixi notes (AI)`);
  expect((await call(side, "meetingBots", S.MeetingBot.array(), () => w.meetingBots())).some((m) => m.id === bot.id)).toBe(true);
  await call(side, "meetingNotes", S.MeetingBot, () => w.meetingNotes(bot.id));
  await fails(side, "meetingNotes", () => w.meetingNotes("00000000-0000-4000-8000-000000000000"), "unknown");
  await call(side, "meetingSettings", S.MeetingSettings, () => w.meetingSettings());
  await call(side, "saveMeetingSettings", S.MeetingSettings, () => w.saveMeetingSettings({ autoJoin: true, spaceId: sp.id, agentId: a.id, tracker: { provider: "linear", target: "team-1" } }));

  // ---- approvals (an agent asks; the owner decides)
  const { approvalId } = await env.withAgent(a.id, "connected_api");
  const apps = await call(side, "approvals", S.Approval.array(), () => w.approvals({ status: "pending" }));
  expect(apps.some((x) => x.id === approvalId)).toBe(true);
  await call(side, "approvals", S.Approval.array(), () => w.approvals({ all: true }), "all");
  await fails(side, "approvalPasskeyOptions", () => w.approvalPasskeyOptions(approvalId), "no-passkey");
  const asked = apps.find((x) => x.id === approvalId)!;
  expect(asked.requesterKind).toBe("agent");
  expect(asked.requesterName).toBe("Penny");
  await call(side, "decideApproval", S.Approval, () => w.decideApproval(approvalId, { approve: true, note: "OK" }));
  await fails(side, "decideApproval", () => w.decideApproval(approvalId, { approve: false }), "already-decided");

  // ---- workflows
  const wf = await call(side, "createWorkflow", S.Workflow, () => w.createWorkflow({ name: "Hello", description: "Says hello", graph: GRAPH }));
  await call(side, "workflows", S.Workflow.array(), () => w.workflows());
  await call(side, "updateWorkflow", S.Workflow, () => w.updateWorkflow(wf.id, { description: "Says hello (v2)" }));
  await call(side, "workflow", S.Workflow, () => w.workflow(wf.id));
  await call(side, "workflow", S.Workflow, () => w.workflow(wf.id, 1), "version");
  await call(side, "workflowVersions", S.WorkflowVersion.array(), () => w.workflowVersions(wf.id));
  await call(side, "rollbackWorkflow", S.Workflow, () => w.rollbackWorkflow(wf.id, 1));
  await fails(side, "rotateHookSecret", () => w.rotateHookSecret(wf.id), "no-webhook");
  const hook = await call(side, "createWorkflow", S.Workflow, () => w.createWorkflow({ name: "Inbound", graph: { nodes: [{ ...GRAPH.nodes[0]!, config: { kind: "webhook" } }, GRAPH.nodes[1]!] } }), "webhook");
  const rotated = await call(side, "rotateHookSecret", S.Workflow, () => w.rotateHookSecret(hook.id));
  expect(rotated.webhookUrl).toMatch(/\/hooks\/w\//);
  await call(side, "compileWorkflow", S.Compile, () => w.compileWorkflow("Every Monday at 9am email me a weekly digest"));
  await call(side, "estimate", S.Estimate, () => w.estimate(wf.id));
  const dry = await call(side, "startRun", S.StartRun, () => w.startRun(wf.id, { mode: "dry" }));
  expect(isDryRun(dry)).toBe(true);
  await call(side, "updateWorkflow", S.Workflow, () => w.updateWorkflow(wf.id, { status: "paused" }), "pause");
  await fails(side, "startRun", () => w.startRun(wf.id, { mode: "live" }), "paused-live");
  await call(side, "updateWorkflow", S.Workflow, () => w.updateWorkflow(wf.id, { status: "active" }), "activate");
  await call(side, "startRun", S.WorkflowRun, () => w.startRun(wf.id, { mode: "live" }), "live");
  const runs = await call(side, "runs", S.WorkflowRun.array(), () => w.runs(wf.id));
  await call(side, "run", S.WorkflowRun, () => w.run(runs[0]!.id));
  await call(side, "replayRun", S.StartRun, () => w.replayRun(isDryRun(dry) ? dry.run.id : runs[0]!.id, "dry"));
  const file = await call(side, "uploadWorkflowFile", S.WorkflowFile, () => w.uploadWorkflowFile({ filename: "questions.csv", contentBase64: Buffer.from("q\nDo you encrypt data?").toString("base64"), mime: "text/csv" }));
  await call(side, "workflowFile", null, () => w.workflowFile(file.fileId));
  await call(side, "kill", S.KillResult, () => w.kill("workflow", wf.id), "workflow");

  // ---- policy, audit, analytics
  await call(side, "savePolicy", S.Policy, () => w.savePolicy({ scope: "org", rules: { mode: "smart", deny: ["gmail.delete*"], approvalTtlHours: 24 } }));
  await fails(side, "savePolicy", () => w.savePolicy({ scope: "org", rules: { mode: "smart", browser: {} } as never }), "unknown-key");
  await call(side, "policies", S.Policy.array(), () => w.policies());
  const ex = await call(side, "addAuditExport", S.AuditExport, () => w.addAuditExport({ kind: "webhook", config: { url: "https://93.184.216.34/audit", secret: "0123456789abcdef0123" } }));
  await call(side, "auditExports", S.AuditExport.array(), () => w.auditExports());
  await call(side, "removeAuditExport", S.Void, () => w.removeAuditExport(ex.id));
  const page1 = await call(side, "audit", S.AuditPage, () => w.audit({ limit: 5 }));
  await call(side, "audit", S.AuditPage, () => w.audit({ action: "agent.*", cursor: page1.nextCursor ?? undefined }), "filtered");
  await call(side, "analytics", S.Analytics, () => w.analytics());
  const evid = await env.evidence();
  const blob = await call(side, "auditEvidence", null, () => w.auditEvidence(evid.ref));
  expect(blob.size).toBeGreaterThan(0);
  await fails(side, "auditEvidence", () => w.auditEvidence(evid.foreignRef), "other-org");
  await fails(side, "auditEvidence", () => peerClient.work.auditEvidence(evid.ref), "no-audit-read");
  await call(side, "disconnectSlack", S.Void, () => w.disconnectSlack());
  await call(side, "disconnectTeams", S.Void, () => w.disconnectTeams());
  await call(side, "disconnectGchat", S.Void, () => w.disconnectGchat());
  await fails(side, "disconnectGchat", () => w.disconnectGchat(), "not-connected");
  await call(side, "deleteAgent", S.Void, () => w.deleteAgent(a.id));
  await call(side, "removeSource", S.Void, () => w.removeSource(upSrc.id));
  // ---- leaving: the peer leaves on their own; the only owner can't
  await call(side, "leaveOrg", S.LeaveOrg, () => peerClient.work.leaveOrg());
  expect(await call(side, "currentOrg", null, () => peerClient.work.currentOrg(), "after-leave")).toBeNull();
  await fails(side, "leaveOrg", () => w.leaveOrg(), "last-owner");
  await call(side, "removeMember", S.RemoveMember, () => w.removeMember(peer));
  void spaces;
}

describe("client.work contract: mock API ⇔ control", () => {
  it("runs the scenario on the mock", async () => {
    const c = () => newClient(mockUrl);
    const post = (path: string, body: unknown) => fetch(`${mockUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    let ownerClient: WorkApi | null = null;
    let mockEvidence = "";
    await scenario("mock", {
      client: c,
      afterOrg: async (w) => { ownerClient = w; },
      passCooldown: () => undefined,
      inviteToken: async (email) => ((await (await fetch(`${mockUrl}/__mock/work/invite-token?email=${encodeURIComponent(email)}`)).json()) as { token: string }).token,
      verifyDomainSetup: () => undefined,
      withAgent: async (agentId) => {
        // The kit teammate's live run: a workflow step waiting on its owner (the seed's approvals work the same way).
        const w = ownerClient!;
        const wf = await w.createWorkflow({ name: "Approve me", graph: { nodes: [
          { id: "trigger", type: "trigger", config: { kind: "manual" }, next: ["ok"] },
          { id: "ok", type: "approval", config: { approver: "owner" }, next: [] },
        ] }, agentId, status: "active" });
        const run = await w.startRun(wf.id, { mode: "live" });
        const a = (await w.approvals({ status: "pending" })).find((x) => !isDryRun(run) && x.runRef.workflowRunId === run.id)!;
        return { approvalId: a.id };
      },
      proposals: async () => undefined, // the mock's shadow teammates come with demo proposals
      exposure: async (_w, ownerEmail) => {
        // Test-only fixture: the same two findings, a conflict pair and a Slack install as the control DB rows below.
        const r = await post("/__mock/work/contract-setup", { email: ownerEmail });
        expect(r.status).toBe(200);
        mockEvidence = ((await r.json()) as { evidenceRef: string }).evidenceRef;
      },
      evidence: async () => ({ ref: mockEvidence, foreignRef: "00000000-0000-4000-8000-000000000000/workflows/x/evidence/step.json" }),
    }).catch(async (e) => { throw e; });
  }, 120_000);

  it("runs the scenario on control", async () => {
    const f = injectFetch(t.app);
    let orgId = "";
    let ownerId = "";
    await scenario("control", {
      client: () => newClient("http://control.test", f),
      afterOrg: async (w, me) => {
        orgId = (await w.currentOrg())!.org.id;
        ownerId = me;
        await t.ctx.db.update(orgs).set({ plan: "business" }).where(eq(orgs.id, orgId)); // SSO starts at Business
        await t.ctx.db.update(orgDomains).set({ verifiedAt: new Date() }).where(eq(orgDomains.orgId, orgId));
      },
      passCooldown: () => t.clock.advance(2 * 60_000),
      inviteToken: async (email) => {
        const url = t.email.invites.get(email)?.url.match(/join\?token=([A-Za-z0-9_%-]+)/)?.[1];
        if (!url) throw new Error(`no invite email for ${email}`);
        // A password sign-up has not confirmed its address, and control refuses to join an org until it has (not_verified).
        // The mock's users are always confirmed, so only this side needs the step.
        await t.ctx.db.update(users).set({ emailVerifiedAt: new Date(t.clock.now()) }).where(eq(users.email, email));
        return decodeURIComponent(url);
      },
      verifyDomainSetup: (domain) => {
        setTxtResolver(async (d) => {
          const [row] = await t.ctx.db.select().from(orgDomains).where(eq(orgDomains.domain, d));
          return d === domain && row ? [[domainTxtRecord(row.verifyToken)]] : [];
        });
      },
      withAgent: async (agentId, tool) => {
        await t.ctx.orchestrator.wake(agentId, "test");
        const h = instHeaders(instanceToken(t, agentId));
        const r = await t.app.inject({ method: "POST", url: "/internal/policy/evaluate", headers: h, payload: { tool, args: { method: "POST", path: "/bills", amount: 120 }, context: { tainted: true, taintReasons: ["read an outside email"], runRef: { sessionId: "s-contract" }, mode: "manual" } } });
        expect(r.statusCode, r.body).toBe(200);
        expect(r.json(), JSON.stringify(r.json())).toMatchObject({ decision: "approve" });
        return { approvalId: r.json().approvalId as string };
      },
      proposals: async (agentId) => {
        await t.ctx.orchestrator.wake(agentId, "test");
        const h = instHeaders(instanceToken(t, agentId));
        for (const action of ["linear.read", "slack.post"]) {
          const r = await t.app.inject({ method: "POST", url: "/internal/agents/propose", headers: h, payload: { action, args: { channel: "#weekly" }, reason: "Weekly update draft", runRef: {} } });
          expect(r.statusCode, r.body).toBe(201);
        }
      },
      exposure: async () => {
        const [doc] = await t.ctx.db.select().from(documents).where(eq(documents.orgId, orgId)).limit(1);
        const plan = { type: "notify_owner", subject: "Please fix sharing", text: "This file is shared with everyone in the company.", email: null };
        await t.ctx.db.insert(exposureFindings).values([
          { orgId, sourceId: doc!.sourceId, provider: "drive", kind: "anyone_in_org", severity: "medium", fingerprint: "c1", lastSeenAt: new Date(),
            detail: { resource: "Salary bands.xlsx", location: "Drive › People", description: "Anyone at the company can view it.", fix: "Limit to People", owner: "Olivia Owner", url: null }, fix: { plan } },
          { orgId, sourceId: doc!.sourceId, provider: "drive", kind: "stale_share", severity: "low", fingerprint: "c2", lastSeenAt: new Date(),
            detail: { resource: "Old contractor share", location: "Drive › Eng", description: "A former contractor still has access.", fix: "Remove access", url: null } },
        ]);
        // A conflict pair between two readable documents, and a Slack install to disconnect.
        const docs = await t.ctx.db.select().from(documents).where(eq(documents.orgId, orgId)).limit(2);
        if (docs.length === 2) await t.ctx.db.insert(conflicts).values({ orgId, docA: docs[0]!.id, docB: docs[1]!.id, summary: "The two notes give different service intervals." }).onConflictDoNothing();
        const [conn] = await t.ctx.db.insert(orgConnections).values({ orgId, provider: "slack", installedBy: ownerId, status: "active" }).returning();
        await t.ctx.db.insert(slackInstalls).values({ teamId: `T${randomBytes(4).toString("hex").toUpperCase()}`, orgId, connectionId: conn!.id, teamName: "Contract", botUserId: "UBOT", status: "active", installedBy: ownerId });
        // The Teams consent callback's rows (the admin-consent round trip itself is in teams.test.ts).
        const [tc] = await t.ctx.db.insert(orgConnections).values({ orgId, provider: "teams_work", installedBy: ownerId, status: "active" }).returning();
        await t.ctx.db.insert(chatInstalls).values({ platform: "teams", externalId: randomUUID(), orgId, connectionId: tc!.id, status: "active", installedBy: ownerId });
      },
      evidence: async () => {
        // Evidence objects as the workflow engine writes them, here and under another org's prefix.
        const ref = `${orgId}/workflows/contract/evidence/step.json`;
        const foreignRef = "00000000-0000-4000-8000-000000000000/workflows/x/evidence/step.json";
        await kdeps(t.ctx).blobs.putBlob(ref, new TextEncoder().encode(JSON.stringify({ status: "done" })), "application/json");
        await kdeps(t.ctx).blobs.putBlob(foreignRef, new TextEncoder().encode("{}"), "application/json");
        return { ref, foreignRef };
      },
    });
    void memberships; void users; void json;
  }, 180_000);

  it("both sides answer every client method with the same shape", () => {
    const problems: string[] = [];
    for (const [method, labels] of results) for (const [label, r] of labels) {
      const schema = schemas.get(`${method}:${label}`);
      if (!r.mock || !r.control) { problems.push(`${method} [${label}]: only ran on ${r.mock ? "mock" : "control"}`); continue; }
      if (r.mock.ok !== r.control.ok) { problems.push(`${method} [${label}]: mock ${r.mock.ok ? "ok" : `failed ${(r.mock as Failure).status}`}, control ${r.control.ok ? "ok" : `failed ${(r.control as Failure).status} ${(r.control as Failure).message}`}`); continue; }
      if (!r.mock.ok && !r.control.ok) {
        if (r.mock.status !== r.control.status || r.mock.code !== r.control.code) problems.push(`${method} [${label}]: mock ${r.mock.status} ${r.mock.code}, control ${r.control.status} ${r.control.code}`);
        continue;
      }
      if (!schema) continue;
      for (const side of ["mock", "control"] as const) {
        const p = schema.safeParse((r[side] as Outcome).value);
        if (!p.success) problems.push(`${method} [${label}] ${side}: ${p.error.issues.slice(0, 4).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
      }
    }
    // Coverage: every WorkApi method ran on both sides (except the PENDING ones with no control route).
    const methods = Object.getOwnPropertyNames(WorkApi.prototype).filter((m) => m !== "constructor" && !(PENDING_WORK_METHODS as readonly string[]).includes(m));
    for (const m of methods) if (!results.has(m)) problems.push(`${m}: not covered by the contract test`);
    expect(results.size).toBeGreaterThan(100);
    expect(problems).toEqual([]);
  });
});
