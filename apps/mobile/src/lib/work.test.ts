import { WorkApi } from "@hermes/client";
import { describe, expect, it } from "vitest";
import {
  ago, answerParts, approvalAmount, assignableSpaces, canGiveTask, canManageAgent, refusedSpaceIds, decisionSentence, hasLiveDelegation, taskBlockedReason, taskConfirmation, approvalProofString, can, digestOf, inviteTokenFrom, isMoneyApproval, newApprovals, parseAuthReturn, previewRows,
  proposalSummary, requesterLine, riskChips, riskLevel, sourceChips, ssoAppStartUrl, toolLabel, until, workApi, workPathFor, type AgentTask, type Approval, type Citation,
} from "./work";

const risk = (o: Partial<Approval["risk"]> = {}) => ({ reversibility: 0, money: 0, reach: 0, sensitivity: 0, blast: 0, score: 0, ...o });
const approval = (o: Partial<Approval> = {}): Approval => ({
  id: "a1", orgId: "o", requesterId: "r", approverId: null, onBehalfOf: null, runRef: {}, tool: "send_email", argsPreview: {}, risk: risk(),
  tainted: false, reason: null, status: "pending", channel: null, note: null, decidedBy: null, requiresPasskey: false, decidedAt: null,
  expiresAt: "2026-10-18T00:00:00Z", createdAt: "2026-10-17T00:00:00Z", requesterName: "Penny", requesterKind: "agent", onBehalfOfName: null, ...o,
});

describe("work links", () => {
  it("maps push / deep / web links to Work routes", () => {
    expect(workPathFor("tavix://work/approvals/ap_123")).toBe("/work/approvals/ap_123");
    expect(workPathFor("tavix:///work/approvals/ap_123/")).toBe("/work/approvals/ap_123");
    expect(workPathFor("tavix://work/ask")).toBe("/work/ask");
    expect(workPathFor("tavix://work/ask?q=travel%20policy")).toBe("/work/ask?q=travel%20policy");
    expect(workPathFor("hermes://work")).toBe("/work");
    expect(workPathFor("https://tavix.dev/app/work/join?token=abc_DEF-123")).toBe("/work/join?token=abc_DEF-123");
    expect(workPathFor("https://tavix.dev/app/work/approvals/x9")).toBe("/work/approvals/x9");
    expect(workPathFor("/work/teammates/t1")).toBe("/work/teammates/t1");
  });
  it("leaves everything else alone", () => {
    expect(workPathFor("tavix://auth/callback?exchange=x")).toBeNull();
    expect(workPathFor("hermes://connections")).toBeNull();
    expect(workPathFor("tavix://work/approvals/../../evil")).toBeNull();
    expect(workPathFor("tavix://work/unknown")).toBeNull();
    expect(workPathFor("https://evil.example/work/ask")).toBeNull();
    expect(workPathFor("tavix://work/join?token=<script>")).toBe("/work/join");
  });
  it("finds invite tokens in pasted links", () => {
    expect(inviteTokenFrom("https://tavix.dev/app/work/join?token=tok_12345")).toBe("tok_12345");
    expect(inviteTokenFrom("  abcdefgh1234 ")).toBe("abcdefgh1234");
    expect(inviteTokenFrom("hello world")).toBeNull();
  });
});

describe("approvals", () => {
  it("risk chips: dimensions that matter, worst first", () => {
    const c = riskChips(risk({ reversibility: 2, reach: 3, sensitivity: 1, blast: 1, score: 3 }));
    expect(c.map((x) => x.label)).toEqual(["Outside the company", "Sends or posts", "Internal"]);
    expect(c[0]!.tone).toBe("bad");
    expect(riskChips(risk())).toEqual([]);
    expect(riskLevel(2)).toEqual({ label: "Medium risk", tone: "warn" });
  });
  it("money approvals and amounts", () => {
    expect(isMoneyApproval(approval({ risk: risk({ money: 2 }) }))).toBe(true);
    expect(isMoneyApproval(approval({ requiresPasskey: true }))).toBe(true);
    expect(isMoneyApproval(approval())).toBe(false);
    expect(approvalAmount(approval({ argsPreview: { amount: "1,240.50", currency: "cad" } }))).toEqual({ minor: 124050, currency: "CAD" });
    expect(approvalAmount(approval({ amountMinor: 999 }))).toEqual({ minor: 999, currency: "USD" });
    expect(approvalAmount(approval())).toBeNull();
    expect(approvalProofString("ap1", "u1", 1700000000)).toBe("approval:v1:ap1:u1:approve:1700000000");
  });
  it("labels and preview rows", () => {
    expect(toolLabel("send_email")).toBe("Send email");
    expect(toolLabel("slack.post_message")).toBe("Slack: post message");
    const rows = previewRows({ to: ["a@x.com", "b@y.com"], subject: "Hi", body: "x".repeat(300), empty: "", nested: { a: 1 } });
    expect(rows.map((r) => r.k)).toEqual(["To", "Subject", "Body", "Nested"]);
    expect(rows[3]!.v).toBe("a: 1");
    expect(rows[0]!.v).toBe("a@x.com, b@y.com");
    expect(rows[2]!.v.length).toBe(158);
  });
  it("approval rows are plain text, never JSON", () => {
    const rows = previewRows({ to: [{ name: "Dana", email: "d@x.com" }, { name: "Lee", email: "l@y.com" }], cc: { deep: { deeper: { deepest: { x: 1 } } } } });
    expect(rows[0]!.v).toBe("Dana <d@x.com>, Lee <l@y.com>");
    for (const r of rows) expect(r.v).not.toMatch(/[{}]|object Object/);
  });
  it("decision sentences", () => {
    const base = { tool: "send_email", requesterKind: "agent" as const, requesterName: "Penny" };
    expect(decisionSentence({ ...base, argsPreview: { to: [{ name: "Dana", email: "d@x.com" }] } }, "approved")).toBe("Approved. Penny will send it to Dana <d@x.com>.");
    expect(decisionSentence({ ...base, argsPreview: {} }, "approved")).toBe("Approved. Penny will go ahead.");
    expect(decisionSentence({ ...base, tool: "create_task", argsPreview: { customer: "Acme" } }, "approved")).toBe("Approved. Penny will go ahead.");
    expect(decisionSentence({ ...base, argsPreview: {} }, "denied")).toBe("Denied. Penny won't do this.");
    expect(decisionSentence({ ...base, requesterKind: "person", argsPreview: {} }, "denied")).toBe("Denied. Nothing was sent.");
    expect(decisionSentence({ ...base, tool: "pay_invoice", argsPreview: { vendor: "Acme", amount: 120 } }, "approved")).toBe("Approved. Penny will pay $120 to Acme.");
  });
  it("task composer rules", () => {
    const org = { permissions: ["agents.create"] };
    expect(canGiveTask(org, { stage: "supervised" })).toBe(true);
    expect(canGiveTask(org, { stage: "paused" })).toBe(false);
    expect(canGiveTask({ permissions: [] }, { stage: "supervised" })).toBe(false);
    expect(taskBlockedReason({ permissions: [] }, { stage: "supervised", name: "Penny" })).toBe("Your role can't give tasks.");
    expect(taskBlockedReason(org, { stage: "paused", name: "Penny" })).toBe("Resume Penny to give it tasks.");
    expect(taskBlockedReason(org, { stage: "shadow", name: "Penny" })).toBeNull();
    expect(taskConfirmation({ stage: "shadow", name: "Penny" })).toBe("Added. Penny will suggest what it would do, and you decide.");
    expect(taskConfirmation({ stage: "autonomous", name: "Penny" })).toBe("Sent to Penny.");
    const d = (o: object) => ({ grantorId: "me", revokedAt: null, expiresAt: "2030-01-01T00:00:00Z", ...o });
    const now = Date.parse("2026-10-29T00:00:00Z");
    expect(hasLiveDelegation([d({})], "me", now)).toBe(true);
    expect(hasLiveDelegation([d({ grantorId: "x" }), d({ revokedAt: "2026-01-01T00:00:00Z" }), d({ expiresAt: "2026-01-01T00:00:00Z" })], "me", now)).toBe(false);
  });
  it("new approvals since the last poll", () => {
    const a = approval({ id: "a" }); const b = approval({ id: "b" });
    expect(newApprovals(null, [a])).toEqual([]);
    expect(newApprovals([a], [a, b]).map((x) => x.id)).toEqual(["b"]);
    expect(newApprovals([a], [a, { ...b, status: "approved" }])).toEqual([]);
  });
});

describe("approval requester", () => {
  it("names people, teammates and whom a teammate acts for", () => {
    expect(requesterLine(approval({ requesterName: "Dana Lee", requesterKind: "person" }))).toBe("Dana Lee");
    expect(requesterLine(approval({ requesterName: "Penny", requesterKind: "agent" }))).toBe("Penny · AI teammate");
    expect(requesterLine(approval({ requesterName: "Penny", requesterKind: "agent", onBehalfOf: "u1", onBehalfOfName: "Dana Lee" }), "u1")).toBe("Penny · AI teammate for you");
    expect(requesterLine(approval({ requesterName: "Penny", requesterKind: "agent", onBehalfOf: "u2", onBehalfOfName: "Dana Lee" }), "u1")).toBe("Penny · AI teammate for Dana Lee");
    expect(requesterLine(approval({ requesterName: "", requesterKind: "person" }))).toBe("Someone");
  });
});

describe("answers", () => {
  const cite = (n: number, documentId: string): Citation => ({ n, chunkId: n, documentId, title: `Doc ${n}`, url: null, owner: null, updatedAt: null, space: "Company", classification: "internal" });
  it("splits [n] markers, ignoring unknown numbers", () => {
    expect(answerParts("Travel is $90/day [1]. Book via Navan [2][9].", [1, 2])).toEqual([
      { t: "text", s: "Travel is $90/day " }, { t: "cite", n: 1 }, { t: "text", s: ". Book via Navan " }, { t: "cite", n: 2 }, { t: "text", s: "[9]." },
    ]);
  });
  it("source chips dedupe by document in citation order", () => {
    expect(sourceChips([cite(2, "d2"), cite(1, "d1"), cite(3, "d1")]).map((c) => c.n)).toEqual([1, 2]);
  });
});

describe("teammates", () => {
  const now = Date.parse("2026-10-17T15:00:00");
  const task = (o: Partial<AgentTask>): AgentTask => ({
    id: Math.random().toString(36), agentId: "g", source: "web", requestedBy: null, title: "t", input: {}, status: "done", proposal: null,
    accepted: null, result: null, costCents: 0, startedAt: null, finishedAt: null, createdAt: "2026-10-17T09:00:00", ...o,
  });
  it("today's digest", () => {
    const d = digestOf([
      task({ title: "Filed 3 invoices", finishedAt: "2026-10-17T10:00:00", costCents: 40 }),
      task({ title: "Old", finishedAt: "2026-10-15T10:00:00", createdAt: "2026-10-15T09:00:00", costCents: 99 }),
      task({ title: "Pay Acme", status: "waiting_approval" }),
      task({ title: "Sync CRM", status: "failed", finishedAt: "2026-10-17T11:00:00", costCents: 5 }),
      task({ title: "Reply", status: "queued", proposal: { summary: "Reply to Dana" } }),
    ], now);
    expect(d).toMatchObject({ done: 1, waiting: 1, failed: 1, proposals: 1, spentCents: 45 });
    expect(d.lines).toEqual(["Done: Filed 3 invoices", "Waiting on approval: Pay Acme", "Blocked: Sync CRM"]);
  });
  it("proposal summary", () => {
    expect(proposalSummary(task({ title: "Ticket 42", proposal: { summary: "Refund $20" } }))).toEqual({ title: "Refund $20", detail: "Ticket 42" });
    expect(proposalSummary(task({ title: "Ticket 42", proposal: { tool: "zendesk.reply" } }))).toEqual({ title: "Zendesk: reply", detail: null });
  });
});

describe("misc", () => {
  it("permissions, time, sso", () => {
    expect(can({ permissions: ["knowledge.ask"] }, "knowledge.ask")).toBe(true);
    expect(can(null, "knowledge.ask")).toBe(false);
    const now = Date.parse("2026-10-17T12:00:00Z");
    expect(ago("2026-10-17T11:59:30Z", now)).toBe("just now");
    expect(ago("2026-10-17T09:00:00Z", now)).toBe("3h ago");
    expect(until("2026-10-17T14:30:00Z", now)).toBe("in 2h");
    expect(until("2026-10-17T11:00:00Z", now)).toBe("");
    const u = new URL(ssoAppStartUrl("https://api.x/v1/sso/acme/start", { platform: "android", name: "Pixel", publicKey: "pk" }, "a@acme.com"));
    expect(Object.fromEntries(u.searchParams)).toEqual({ app: "1", platform: "android", name: "Pixel", publicKey: "pk", login_hint: "a@acme.com" });
    expect(parseAuthReturn("tavix://auth/callback?exchange=abc")).toEqual({ exchange: "abc", error: undefined });
    expect(parseAuthReturn("tavix://auth/callback?error=No%20seat")).toEqual({ exchange: undefined, error: "No seat" });
  });
  it("api calls go through the shared client (contract paths and bodies)", async () => {
    const calls: Array<[string, string | undefined, unknown]> = [];
    const req = async <T,>(path: string, init?: { method?: string; json?: unknown }): Promise<T> => {
      calls.push([path, init?.method, init?.json]);
      if (path === "/v1/orgs/mine") return { org: null } as T;
      if (path.startsWith("/v1/approvals?")) return { approvals: [approval({ id: "x" })] } as T;
      if (path === "/v1/spaces") return { spaces: [] } as T;
      if (path === "/v1/invites/mine") return { invites: [{ id: "i1", orgName: "Acme" }] } as T;
      return {} as T;
    };
    const api = workApi({ work: new WorkApi(req, async () => new Response("")), ssoDiscover: async () => ({ sso: false }) } as never);
    expect(await api.currentOrg()).toBeNull();
    expect((await api.approval("x"))?.id).toBe("x");
    await api.decide("x", true, { proof: { kind: "device", sig: "s", ts: 1 } });
    await api.answer("q?");
    await api.decideProposal("g1", "t1", false);
    await api.decideProposal("g1", "t2", true, "ok");
    await api.setStage("g1", "paused");
    await api.createTask("g1", "  Summarise tickets ", { onBehalfOf: "me" });
    await api.leaveOrg();
    expect(await api.spaces()).toEqual([]);
    expect(await api.myInvites()).toEqual([{ id: "i1", orgName: "Acme" }]);
    await api.acceptMyInvite("i1");
    await api.resendInvite("i2");
    expect(calls.map((c) => `${c[1] ?? "GET"} ${c[0]}`)).toEqual([
      "GET /v1/orgs/mine", "GET /v1/approvals?all=true&limit=200", "POST /v1/approvals/x/decide", "POST /v1/knowledge/answer",
      "POST /v1/agents/g1/tasks/t1/reject", "POST /v1/agents/g1/tasks/t2/accept", "POST /v1/agents/g1/stage", "POST /v1/agents/g1/tasks", "POST /v1/orgs/current/leave", "GET /v1/spaces",
      "GET /v1/invites/mine", "POST /v1/invites/mine/i1/accept", "POST /v1/orgs/current/invites/i2/resend",
    ]);
    expect(calls[2]![2]).toEqual({ approve: true, proof: { kind: "device", sig: "s", ts: 1 } });
    expect(calls[3]![2]).toEqual({ question: "q?", channel: "mobile" });
    expect(calls[5]![2]).toEqual({ note: "ok" });
    expect(calls[7]![2]).toEqual({ title: "Summarise tickets", source: "mobile", input: { onBehalfOf: "me" } });
    expect(await api.ssoDiscover("a@b.c")).toEqual({ sso: false });
  });
});

describe("teammate Spaces", () => {
  const sp = (id: string, kind: string, role: string | null) => ({ id, kind, role }) as never;
  it("offers shared Spaces the caller belongs to, never personal or unjoined ones", () => {
    expect(assignableSpaces([sp("c", "company", "reader"), sp("t", "team", "owner"), sp("p", "personal", "owner"), sp("x", "team", null)]).map((x) => x.id)).toEqual(["c", "t"]);
  });
  it("owner or agents.manage may change them", () => {
    expect(canManageAgent({ permissions: [] }, { ownerId: "me" }, "me")).toBe(true);
    expect(canManageAgent({ permissions: [] }, { ownerId: "x" }, "me")).toBe(false);
    expect(canManageAgent({ permissions: ["agents.manage"] }, { ownerId: "x" }, "me")).toBe(true);
  });
  it("reads the refused Space ids off a 403", () => {
    expect(refusedSpaceIds({ status: 403, details: { spaceIds: ["a", 3, "b"] } })).toEqual(["a", "b"]);
    expect(refusedSpaceIds({ status: 400, details: { spaceIds: ["a"] } })).toEqual([]);
    expect(refusedSpaceIds(new Error("x"))).toEqual([]);
  });
});
