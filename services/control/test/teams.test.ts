// Vixi AI for Work E3.7: the Microsoft Teams app. Bot Connector JWT (OpenID metadata → local JWKS, issuer, audience,
// endorsement, serviceUrl), admin-consent install (tenant → org), Teams audience semantics with the knowledge-acl
// fixtures (a channel never leaks a team-only doc: the whole team must hold both keys, else org-wide content only, and
// guests refuse; group chats need everyone mapped; 1:1 = the asker), restricted hints only to the asker (1:1), Adaptive
// Card feedback, `@Vixi assign` with the teammate's reply in the thread, approval cards (Action.Execute: wrong user
// refused, money sent to the app), proactive approval cards, and uninstall.
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentTasks, approvals, audit, chatInstalls, chatUsers, gaps, orgConnections } from "../src/db/schema";
import { tdeps } from "../src/integrations/teams";
import { idleDeliveries } from "../src/services/agents";
import { createApproval } from "../src/services/approvals";
import { FakeEmbedder, FakeLlm } from "../src/services/knowledge";
import { FakeTeams, SERVICE_URL } from "./fake-teams";
import { makeApp, MutableClock, type TestApp } from "./helpers";
import { addGroup, addPerson, call, createSpace, setupOrg, upload, type Who } from "./knowledge-helpers";
import { agentInstance, createAgent, fakeEdge, waitFor } from "./work-helpers";

const APP_ID = "11111111-2222-3333-4444-555555555555";
const TENANT = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const teams = new FakeTeams(APP_ID, TENANT);
const edge = fakeEdge();
const llm = new FakeLlm();
const clock = new MutableClock(Date.now());
let t: TestApp;
let orgId: string;
let olivia: Who, eve: Who, mal: Who;
let penny: { id: string };
let n = 0;
const RUN = Math.random().toString(36).slice(2, 8);

type Conv = { id: string; type: "personal" | "groupChat" | "channel"; teamId?: string };
const DM = (who: string): Conv => ({ id: `a:dm-${who}`, type: "personal" });
const activity = (from: string, conv: Conv, text: string, extra: Record<string, unknown> = {}) => {
  const a = teams.accounts.get(from)!;
  return {
    type: "message", id: `m${++n}-${RUN}`, channelId: "msteams", serviceUrl: SERVICE_URL, timestamp: new Date(clock.now()).toISOString(),
    from: { id: a.id, aadObjectId: a.aadObjectId, name: a.name }, recipient: { id: `28:${APP_ID}`, name: "Vixi AI" },
    conversation: { id: conv.id, conversationType: conv.type, tenantId: TENANT, isGroup: conv.type !== "personal" },
    channelData: { tenant: { id: TENANT }, ...(conv.teamId ? { team: { id: conv.teamId }, channel: { id: conv.id } } : {}) },
    text: conv.type === "personal" ? text : `<at>Vixi AI</at> ${text}`, ...extra,
  };
};
const post = async (body: Record<string, unknown>, token?: string) => t.app.inject({
  method: "POST", url: "/v1/integrations/teams/messages", payload: body,
  headers: { "content-type": "application/json", authorization: `Bearer ${token ?? await teams.token({ nowMs: clock.now() })}` },
});
const idle = async () => { await tdeps(t.ctx).queue.idle(); await new Promise((r) => setTimeout(r, 30)); await tdeps(t.ctx).queue.idle(); };
const say = async (from: string, conv: Conv, text: string) => { const a = activity(from, conv, text); expect((await post(a)).statusCode).toBe(200); await idle(); return a; };
const invoke = (from: string, verb: string, value: string, conv: Conv = DM(from)) => post({
  ...activity(from, conv, ""), type: "invoke", name: "adaptiveCard/action", text: undefined,
  value: { action: { type: "Action.Execute", verb, data: { value } }, trigger: "manual" },
});
const cardOf = (s: { activity: Record<string, unknown> } | undefined) => JSON.stringify((s?.activity.attachments as unknown[] | undefined) ?? []);
const textOf = (s: { activity: Record<string, unknown> } | undefined) => String(s?.activity.text ?? "");

beforeAll(async () => {
  await teams.init();
  t = await makeApp({
    clock, fetch: (url, init) => (/login\.(botframework|microsoftonline)\.com|trafficmanager\.net/.test(url) ? teams.handler(url, init) : edge.handler(url, init)),
    env: { TEAMS_APP_ID: APP_ID, TEAMS_APP_PASSWORD: "teams-secret", MAX_AWAKE_INSTANCES: "1000", KNOWLEDGE_RATE_LIMIT_MAX: "100000" },
    knowledge: { embedder: new FakeEmbedder(), llm, token: async () => "test-token" },
  });
  ({ owner: olivia, orgId } = await setupOrg(t));
  eve = await addPerson(t, orgId, "eve@acme.test");
  mal = await addPerson(t, orgId, "mal@acme.test");
  const eng = await addGroup(t, orgId, "Eng", [eve.id], "eng@acme.test");
  const company = (await call(t, olivia, "GET", "/v1/spaces")).json().spaces.find((s: { kind: string }) => s.kind === "company").id;
  const engSpace = (await createSpace(t, olivia, { name: "Eng", kind: "team", members: [{ principalType: "group", principalId: eng, role: "editor" }] })).id;
  await upload(t, olivia, company, "handbook.md", "# Handbook\n\nTravel per diem is 90 dollars per day. COMPANYPUBLIC");
  await upload(t, olivia, engSpace, "runbook.md", "# Runbook\n\nRotate deploy keys quarterly with ENGSECRET tooling.");
  penny = await createAgent(t, olivia as never, { name: "Penny", job: "Finance ops: invoices and weekly updates." });

  for (const [id, email] of [["29:olivia", "olivia@acme.test"], ["29:eve", "eve@acme.test"], ["29:mal", "mal@acme.test"], ["29:sam", "sam@acme.test"]] as const) {
    teams.addAccount({ id, aadObjectId: `aad-${id.slice(3)}`, name: id.slice(3).replace(/^./, (c) => c.toUpperCase()), email });
  }
  teams.addAccount({ id: "29:guest", aadObjectId: "aad-guest", name: "Gus", email: "gus@partner.test", userRole: "guest" });
  teams.addAccount({ id: "29:ext", aadObjectId: "aad-ext", name: "Xena", email: "x@other.test", tenantId: "ffffffff-0000-0000-0000-000000000000" });
  teams.roster("19:team-all", ["29:olivia", "29:eve", "29:mal"]);        // everyone mapped, Mal not in Eng
  teams.roster("19:team-eng", ["29:eve"]);                                // the whole team holds both keys
  teams.roster("19:team-sam", ["29:eve", "29:sam"]);                      // Sam: same tenant, no Vixi AI account
  teams.roster("19:team-guest", ["29:eve", "29:guest"]);                  // a guest
  teams.roster("19:chat-mix", ["29:eve", "29:mal"]);
  teams.roster("19:chat-ext", ["29:eve", "29:ext"]);
}, 60_000);
afterAll(async () => { edge.endAll(); await idleDeliveries(); await t?.close(); });

describe("Bot Connector authentication", () => {
  it("rejects missing, foreign-audience, wrong-issuer, expired, unendorsed and serviceUrl-mismatched tokens", async () => {
    const a = activity("29:eve", DM("29:eve"), "help");
    const nowMs = clock.now();
    expect((await t.app.inject({ method: "POST", url: "/v1/integrations/teams/messages", payload: a })).statusCode).toBe(401);
    expect((await post(a, await teams.token({ nowMs, aud: "someone-elses-bot" }))).statusCode).toBe(401);
    expect((await post(a, await teams.token({ nowMs, iss: "https://sts.windows.net/x/" }))).statusCode).toBe(401);
    expect((await post(a, await teams.token({ nowMs, expSecondsAgo: 3600 }))).statusCode).toBe(401);
    expect((await post(a, await teams.token({ nowMs, kid: "k-webchat" }))).statusCode).toBe(401);
    expect((await post(a, await teams.token({ nowMs, serviceUrl: "https://evil.example/" }))).statusCode).toBe(401);
    // a valid token for another activity's serviceUrl can't be replayed against a forged serviceUrl
    expect((await post({ ...a, serviceUrl: "https://smba.trafficmanager.net/amer/" }))).toMatchObject({ statusCode: 401 });
    const tampered = await teams.token({ nowMs });
    expect((await post(a, `${tampered.slice(0, -4)}AAAA`)).statusCode).toBe(401);
    expect(teams.jwksCalls).toBeGreaterThanOrEqual(1);
  });
});

describe("install", () => {
  it("admin consent maps the tenant to the org (org_connections + chat_installs); a tenant belongs to one org", async () => {
    expect((await call(t, eve, "GET", "/v1/integrations/teams/install")).statusCode).toBe(403);
    const r = await call(t, olivia, "GET", "/v1/integrations/teams/install");
    expect(r.statusCode, r.body).toBe(200);
    const url = new URL(r.json().url);
    expect(url.origin + url.pathname).toBe("https://login.microsoftonline.com/organizations/adminconsent");
    expect(url.searchParams.get("client_id")).toBe(APP_ID);
    const state = url.searchParams.get("state")!;
    expect((await t.app.inject({ method: "GET", url: `/v1/integrations/teams/consent/callback?tenant=${TENANT}&admin_consent=True&state=nope` })).headers.location).toContain("teams=error");
    expect((await t.app.inject({ method: "GET", url: `/v1/integrations/teams/consent/callback?admin_consent=False&error=access_denied&state=${state}` })).headers.location).toContain("access_denied");
    const st2 = new URL((await call(t, olivia, "GET", "/v1/integrations/teams/install")).json().url).searchParams.get("state")!;
    const cb = await t.app.inject({ method: "GET", url: `/v1/integrations/teams/consent/callback?tenant=${TENANT}&admin_consent=True&state=${st2}` });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toContain("/app/work/admin/teams?teams=installed");
    const [inst] = await t.ctx.db.select().from(chatInstalls).where(and(eq(chatInstalls.platform, "teams"), eq(chatInstalls.externalId, TENANT)));
    expect(inst).toMatchObject({ orgId, status: "active", installedBy: olivia.id });
    const [conn] = await t.ctx.db.select().from(orgConnections).where(eq(orgConnections.id, inst!.connectionId));
    expect(conn).toMatchObject({ provider: "teams_work", status: "active" });
    const st = await call(t, eve, "GET", "/v1/integrations/teams");
    expect(st.json()).toMatchObject({ configured: true, install: { externalId: TENANT, status: "active" } });
    // Another org can't take the tenant.
    const other = await setupOrg(t, { email: "boss@globex.test", name: "Globex", domain: "globex.test" });
    const s3 = new URL((await call(t, other.owner, "GET", "/v1/integrations/teams/install")).json().url).searchParams.get("state")!;
    expect((await t.app.inject({ method: "GET", url: `/v1/integrations/teams/consent/callback?tenant=${TENANT}&admin_consent=True&state=${s3}` })).headers.location).toContain("tenant_taken");
  });
});

describe("asking with Teams audience semantics", () => {
  it("1:1: the asker's own access (a team doc is visible to an Eng member), mapped by AAD object id + roster email", async () => {
    teams.reset();
    await say("29:eve", DM("29:eve"), "rotate deploy keys quarterly runbook");
    const r = teams.lastTo("a:dm-29:eve")!;
    expect(cardOf(r)).toContain("runbook.md");
    expect(cardOf(r)).toContain("Sources");
    expect(cardOf(r)).toContain("Action.Execute");
    const [m] = await t.ctx.db.select().from(chatUsers).where(and(eq(chatUsers.platform, "teams"), eq(chatUsers.chatUserId, "aad-eve")));
    expect(m).toMatchObject({ userId: eve.id, platformUserId: "29:eve", email: "eve@acme.test" });
  });

  it("channel: the whole team must hold both keys, so a team-only doc never reaches a channel with Mal in the team", async () => {
    teams.reset();
    const calls0 = llm.calls.length;
    const a = await say("29:eve", { id: "19:chan-all;messageid=1", type: "channel", teamId: "19:team-all" }, "rotate deploy keys quarterly runbook");
    const r = teams.lastTo("19:chan-all;messageid=1")!;
    expect(r.replyToId).toBe(a.id); // in the thread
    expect(JSON.stringify(r)).not.toContain("ENGSECRET");
    expect(JSON.stringify(r)).not.toContain("runbook.md");
    expect(JSON.stringify(llm.calls.slice(calls0))).not.toContain("ENGSECRET");
    await say("29:eve", { id: "19:chan-all;messageid=2", type: "channel", teamId: "19:team-all" }, "travel per diem dollars");
    expect(cardOf(teams.lastTo("19:chan-all;messageid=2"))).toContain("handbook.md");
  });

  it("channel where the whole team holds both keys can use the team doc", async () => {
    teams.reset();
    await say("29:eve", { id: "19:chan-eng", type: "channel", teamId: "19:team-eng" }, "rotate deploy keys quarterly runbook");
    expect(cardOf(teams.lastTo("19:chan-eng"))).toContain("runbook.md");
  });

  it("channel with an unmapped colleague: org-wide content only; with a guest: refused", async () => {
    teams.reset();
    await say("29:eve", { id: "19:chan-sam", type: "channel", teamId: "19:team-sam" }, "rotate deploy keys quarterly runbook");
    expect(JSON.stringify(teams.lastTo("19:chan-sam"))).not.toContain("runbook.md");
    expect(JSON.stringify(teams.lastTo("19:chan-sam"))).not.toContain("ENGSECRET");
    await say("29:eve", { id: "19:chan-sam", type: "channel", teamId: "19:team-sam" }, "travel per diem dollars");
    expect(cardOf(teams.lastTo("19:chan-sam"))).toContain("handbook.md");
    await say("29:eve", { id: "19:chan-guest", type: "channel", teamId: "19:team-guest" }, "travel per diem dollars");
    const g = teams.lastTo("19:chan-guest")!;
    expect(textOf(g)).toContain("aren't in your Vixi AI organization");
    expect(JSON.stringify(g)).not.toContain("handbook");
  });

  it("group chat: everyone must hold both keys; someone from another tenant refuses", async () => {
    teams.reset();
    await say("29:eve", { id: "19:chat-mix", type: "groupChat" }, "rotate deploy keys quarterly runbook");
    expect(JSON.stringify(teams.lastTo("19:chat-mix"))).not.toContain("runbook.md");
    await say("29:eve", { id: "19:chat-ext", type: "groupChat" }, "travel per diem dollars");
    expect(textOf(teams.lastTo("19:chat-ext"))).toContain("aren't in your Vixi AI organization");
  });

  it("restricted hint + Request access go only to the asker (inline 1:1; a 1:1 card when asked in a channel)", async () => {
    teams.reset();
    await say("29:mal", DM("29:mal"), "rotate deploy keys quarterly runbook");
    const dm = cardOf(teams.lastTo("a:dm-29:mal"));
    expect(dm).toContain("access_request");
    expect(dm).not.toContain("ENGSECRET");
    expect(dm).not.toContain("runbook.md");
    teams.reset();
    await say("29:mal", { id: "19:chan-all;messageid=9", type: "channel", teamId: "19:team-all" }, "rotate deploy keys quarterly runbook");
    expect(cardOf(teams.lastTo("19:chan-all;messageid=9"))).not.toContain("access_request");
    expect(cardOf(teams.lastTo("a:dm-29:mal"))).toContain("access_request");
  });

  it("unmapped Teams users get no knowledge", async () => {
    teams.reset();
    await say("29:sam", DM("29:sam"), "travel per diem dollars");
    const r = teams.lastTo("a:dm-29:sam")!;
    expect(textOf(r)).toContain("couldn't match your Microsoft Teams account");
    expect(JSON.stringify(r)).not.toContain("handbook");
  });

  it("feedback 👎 (Action.Execute) → gap + audit; one vote per person", async () => {
    teams.reset();
    await say("29:eve", DM("29:eve"), "travel per diem dollars");
    const key = /"verb":"feedback_down","data":\{"value":"([^"]+)"/.exec(cardOf(teams.lastTo("a:dm-29:eve")))![1]!;
    const r = await invoke("29:eve", "feedback_down", key);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ statusCode: 200, type: "application/vnd.microsoft.activity.message" });
    expect(r.json().value).toContain("flagged this as a gap");
    expect((await t.ctx.db.select().from(gaps).where(eq(gaps.orgId, orgId))).some((g) => g.question === "travel per diem dollars")).toBe(true);
    expect((await invoke("29:eve", "feedback_down", key)).json().value).toContain("already rated");
  });
});

describe("teammates", () => {
  it("@Vixi assign Penny … → agent task (source teams), ack and the done reply in the thread as Penny", async () => {
    teams.reset();
    const conv = { id: "19:chan-all;messageid=900", type: "channel" as const, teamId: "19:team-all" };
    const a = await say("29:eve", conv, "assign Penny draft the weekly update");
    const task = await waitFor(async () => (await t.ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, penny.id), eq(agentTasks.source, "teams"))))[0]);
    expect(task).toMatchObject({ title: "draft the weekly update", requestedBy: eve.id, input: { teams: { tenantId: TENANT, conversationId: conv.id, replyToId: a.id, requesterTeamsId: "29:eve" } } });
    const ack = teams.lastTo(conv.id)!;
    expect(ack.replyToId).toBe(a.id);
    expect(textOf(ack)).toContain("**Penny** (AI teammate)");
    const running = await waitFor(async () => { const [x] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, task.id)); return x?.sessionId ? x : null; });
    const h = await agentInstance(t, penny.id);
    const rep = await t.app.inject({ method: "POST", url: "/internal/agents/report", headers: h, payload: { summary: "Weekly update drafted", details: "", status: "done", runRef: { sessionId: running.sessionId, taskId: null }, tainted: false, taintReasons: [] } });
    expect(rep.statusCode, rep.body).toBe(200);
    const done = await waitFor(async () => teams.sentTo(conv.id).find((s) => textOf(s).includes("Done")));
    expect(done.replyToId).toBe(a.id);
    expect(textOf(done)).toContain("Weekly update drafted");
    expect(textOf(done)).toContain("<at>Eve</at>");
    expect(JSON.stringify(done.activity.entities)).toContain("29:eve");
  });
});

describe("approvals in Teams", () => {
  const risk = { reversibility: 2, money: 0, reach: 1, sensitivity: 0, blast: 0, score: 2 };
  let id: string;

  it("the approver gets a proactive Adaptive Card in their 1:1 chat", async () => {
    await say("29:olivia", DM("29:olivia"), "help"); // Olivia has used the app (her Teams id is known)
    await t.ctx.db.update(chatUsers).set({ dmRef: null }).where(eq(chatUsers.chatUserId, "aad-olivia")); // force a fresh 1:1
    teams.reset();
    const a = await createApproval(t.ctx, { orgId, requesterId: penny.id, runRef: { sessionId: "s-ap" }, tool: "send_email", argsPreview: { to: "client@x.test" }, risk, tainted: false, reason: "External email", requiresPasskey: false });
    id = a.id;
    expect(a.approverId).toBe(olivia.id);
    await waitFor(async () => teams.dms.find((d) => d.userId === "29:olivia"));
    const card = cardOf(teams.lastTo("a:dm-29:olivia"));
    expect(card).toContain("approval_approve");
    expect(card).toContain("Penny (AI teammate)");
  });

  it("Action.Execute by the wrong person is refused; the approver's approves (audited) and the card updates", async () => {
    const wrong = await invoke("29:eve", "approval_approve", id);
    expect(wrong.json().value).toContain("routed to someone else");
    expect((await t.ctx.db.select().from(approvals).where(eq(approvals.id, id)))[0]!.status).toBe("pending");
    expect((await t.ctx.db.select().from(audit).where(and(eq(audit.action, "teams.action"), eq(audit.userId, eve.id)))).some((r) => (r.meta as { outcome?: string }).outcome === "refused")).toBe(true);
    const ok = await invoke("29:olivia", "approval_approve", id);
    expect(ok.json()).toMatchObject({ statusCode: 200, type: "application/vnd.microsoft.card.adaptive" });
    expect(JSON.stringify(ok.json().value)).toContain("approved");
    const [row] = await t.ctx.db.select().from(approvals).where(eq(approvals.id, id));
    expect(row).toMatchObject({ status: "approved", decidedBy: olivia.id });
    expect((await t.ctx.db.select().from(audit).where(and(eq(audit.action, "approval.approve"), eq(audit.target, id)))).length).toBe(1);
  });

  it("money approvals go to the app: the card links there and Approve is refused", async () => {
    teams.reset();
    const a = await createApproval(t.ctx, { orgId, requesterId: penny.id, runRef: { sessionId: "s-pay" }, tool: "pay", argsPreview: { amount: 120 }, risk: { ...risk, money: 2, score: 3 }, tainted: false, reason: "Pay invoice", requiresPasskey: true });
    const card = await waitFor(async () => cardOf(teams.lastTo("a:dm-29:olivia")) || null);
    expect(card).toContain("Approve in the app");
    expect(card).not.toContain("approval_approve");
    const r = await invoke("29:olivia", "approval_approve", a.id);
    expect(r.json().value).toContain("Approve in the app");
    expect(r.json().value).toContain(`/app/work/approvals?id=${a.id}`);
    expect((await t.ctx.db.select().from(approvals).where(eq(approvals.id, a.id)))[0]!.status).toBe("pending");
  });

  it("@Vixi approvals sends what's waiting to the approver's 1:1", async () => {
    teams.reset();
    await say("29:olivia", { id: "19:chan-all;messageid=77", type: "channel", teamId: "19:team-all" }, "approvals");
    expect(textOf(teams.lastTo("19:chan-all;messageid=77"))).toContain("1:1 chat");
    expect(cardOf(teams.lastTo("a:dm-29:olivia"))).toContain("Approve in the app");
  });
});

describe("lifecycle", () => {
  it("uninstall disables the tenant; later messages get the not-connected reply", async () => {
    expect((await call(t, eve, "DELETE", "/v1/integrations/teams")).statusCode).toBe(403);
    expect((await call(t, olivia, "DELETE", "/v1/integrations/teams")).statusCode).toBe(204);
    const [inst] = await t.ctx.db.select().from(chatInstalls).where(eq(chatInstalls.externalId, TENANT));
    expect(inst).toMatchObject({ status: "disabled", disabledReason: "uninstalled" });
    teams.reset();
    await say("29:eve", DM("29:eve"), "travel per diem dollars");
    expect(textOf(teams.lastTo("a:dm-29:eve"))).toContain("isn't connected");
    expect((await t.ctx.db.select().from(audit).where(eq(audit.action, "teams.disable"))).length).toBe(1);
    expect((await call(t, olivia, "DELETE", "/v1/integrations/teams")).statusCode).toBe(404);
  });
});
