// Vixi AI for Work E3.1: the Slack app. Signed endpoints (v0 HMAC, 5-minute replay window), url_verification, retry
// dedup, OAuth install, "ask the company" with the right audience (the knowledge-acl fixtures: a public channel never
// leaks a team-only doc; a private channel needs every member to hold both keys), restricted hints, teammates via
// mention and /vixi assign with the reply in the thread, approval buttons (wrong user refused, money refused), App
// Home, feedback → gap, and uninstall.
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessRequests, agentTasks, approvals, audit, gaps, orgConnections, slackInstalls } from "../src/db/schema";
import { sdeps } from "../src/integrations/slack";
import { signSlackBody } from "../src/integrations/slack/api";
import { idleDeliveries } from "../src/services/agents";
import { createApproval } from "../src/services/approvals";
import { FakeEmbedder, FakeLlm } from "../src/services/knowledge";
import { FakeSlack } from "./fake-slack";
import { makeApp, MutableClock, type TestApp } from "./helpers";
import { addGroup, addPerson, call, createSpace, setupOrg, upload, type Who } from "./knowledge-helpers";
import { agentInstance, createAgent, fakeEdge, waitFor } from "./work-helpers";

const SECRET = "slack-signing-secret-test";
const slack = new FakeSlack();
const edge = fakeEdge();
const llm = new FakeLlm();
const clock = new MutableClock(Date.now());
let t: TestApp;
let orgId: string;
let olivia: Who, eve: Who, mal: Who;
let penny: { id: string };
let space: Record<string, string> = {};
let evt = 0;
const RUN = Math.random().toString(36).slice(2, 8);

const sign = (body: string, tsOffsetS = 0) => {
  const ts = String(Math.floor(clock.now() / 1000) + tsOffsetS);
  return { "x-slack-request-timestamp": ts, "x-slack-signature": signSlackBody(SECRET, ts, body) };
};
const postEvent = (event: Record<string, unknown>, o: { eventId?: string; headers?: Record<string, string> } = {}) => {
  const body = JSON.stringify({ type: "event_callback", team_id: "T1", event_id: `${o.eventId ?? `Ev${++evt}`}-${RUN}`, event });
  return t.app.inject({ method: "POST", url: "/v1/integrations/slack/events", headers: { "content-type": "application/json", ...sign(body), ...o.headers }, payload: body });
};
const command = (user: string, text: string, channel = "CPUB") => {
  const body = new URLSearchParams({ team_id: "T1", user_id: user, channel_id: channel, command: "/tavix", text, response_url: "https://hooks.slack.com/commands/T1/1/x" }).toString();
  return t.app.inject({ method: "POST", url: "/v1/integrations/slack/commands", headers: { "content-type": "application/x-www-form-urlencoded", ...sign(body) }, payload: body });
};
const click = (user: string, action_id: string, value: string, extra: Record<string, unknown> = {}) => {
  const body = new URLSearchParams({ payload: JSON.stringify({ type: "block_actions", team: { id: "T1" }, user: { id: user }, actions: [{ action_id, value }], response_url: "https://hooks.slack.com/actions/T1/1/x", ...extra }) }).toString();
  return t.app.inject({ method: "POST", url: "/v1/integrations/slack/interactivity", headers: { "content-type": "application/x-www-form-urlencoded", ...sign(body) }, payload: body });
};
const idle = async () => { await sdeps(t.ctx).queue.idle(); await new Promise((r) => setTimeout(r, 30)); await sdeps(t.ctx).queue.idle(); };
const lastPost = (pred: (p: Record<string, string>) => boolean = () => true) => [...slack.posts()].reverse().find((c) => pred(c.params))?.params;
const lastResponse = () => slack.responses[slack.responses.length - 1]?.body as { text?: string; blocks?: unknown[] } | undefined;
const mention = (user: string, channel: string, text: string) => postEvent({ type: "app_mention", user, channel, text: `<@UBOT> ${text}`, ts: `${++evt}.1` });
const dm = (user: string, text: string) => postEvent({ type: "message", channel_type: "im", user, channel: `D${user}`, text, ts: `${++evt}.1` });

beforeAll(async () => {
  t = await makeApp({
    clock, fetch: (url, init) => (url.includes("slack.com") ? slack.handler(url, init) : edge.handler(url, init)),
    env: { SLACK_WORK_CLIENT_ID: "123.456", SLACK_WORK_CLIENT_SECRET: "client-secret", SLACK_WORK_SIGNING_SECRET: SECRET, MAX_AWAKE_INSTANCES: "1000", KNOWLEDGE_RATE_LIMIT_MAX: "100000" },
    knowledge: { embedder: new FakeEmbedder(), llm, token: async () => "test-token" },
  });
  ({ owner: olivia, orgId } = await setupOrg(t));
  eve = await addPerson(t, orgId, "eve@acme.test");
  mal = await addPerson(t, orgId, "mal@acme.test");
  const eng = await addGroup(t, orgId, "Eng", [eve.id], "eng@acme.test");
  space.company = (await call(t, olivia, "GET", "/v1/spaces")).json().spaces.find((s: { kind: string }) => s.kind === "company").id;
  space.eng = (await createSpace(t, olivia, { name: "Eng", kind: "team", members: [{ principalType: "group", principalId: eng, role: "editor" }] })).id;
  await upload(t, olivia, space.company, "handbook.md", "# Handbook\n\nTravel per diem is 90 dollars per day. COMPANYPUBLIC");
  await upload(t, olivia, space.eng, "runbook.md", "# Runbook\n\nRotate deploy keys quarterly with ENGSECRET tooling.");
  penny = await createAgent(t, olivia as never, { name: "Penny", job: "Finance ops: invoices and weekly updates." });

  for (const [id, email] of [["UOLIVIA", "olivia@acme.test"], ["UEVE", "eve@acme.test"], ["UMAL", "mal@acme.test"], ["UEXT", "x@partner.test"]] as const) slack.addUser({ id, email });
  slack.addUser({ id: "UBOT", isBot: true });
  slack.addChannel({ id: "CPUB", members: ["UOLIVIA", "UEVE", "UMAL", "UBOT"] });
  slack.addChannel({ id: "GENG", isPrivate: true, members: ["UEVE", "UBOT"] });
  slack.addChannel({ id: "GMIX", isPrivate: true, members: ["UEVE", "UMAL", "UBOT"] });
  slack.addChannel({ id: "GEXT", isPrivate: true, members: ["UEVE", "UEXT", "UBOT"] });
});
afterAll(async () => { edge.endAll(); await idleDeliveries(); await t?.close(); });

describe("signed endpoints", () => {
  it("rejects a bad signature and a replayed (stale) request; answers url_verification", async () => {
    const body = JSON.stringify({ type: "url_verification", challenge: "abc123" });
    const bad = await t.app.inject({ method: "POST", url: "/v1/integrations/slack/events", headers: { "content-type": "application/json", "x-slack-request-timestamp": String(Math.floor(clock.now() / 1000)), "x-slack-signature": "v0=deadbeef" }, payload: body });
    expect(bad.statusCode).toBe(401);
    const stale = await t.app.inject({ method: "POST", url: "/v1/integrations/slack/events", headers: { "content-type": "application/json", ...sign(body, -6 * 60) }, payload: body });
    expect(stale.statusCode).toBe(401);
    expect(stale.json().error.code).toBe("stale_request");
    // a valid signature over a different body
    const tampered = await t.app.inject({ method: "POST", url: "/v1/integrations/slack/events", headers: { "content-type": "application/json", ...sign(body) }, payload: body.replace("abc123", "evil") });
    expect(tampered.statusCode).toBe(401);
    const ok = await t.app.inject({ method: "POST", url: "/v1/integrations/slack/events", headers: { "content-type": "application/json", ...sign(body) }, payload: body });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ challenge: "abc123" });
  });
});

describe("install", () => {
  it("OAuth v2 install stores the bot token in the system agent's vault and an org connection", async () => {
    expect((await call(t, eve, "GET", "/v1/integrations/slack/install")).statusCode).toBe(403);
    const r = await call(t, olivia, "GET", "/v1/integrations/slack/install");
    expect(r.statusCode, r.body).toBe(200);
    const url = new URL(r.json().url);
    expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2/authorize");
    expect(url.searchParams.get("scope")).toContain("chat:write.customize");
    expect(url.searchParams.get("scope")).toContain("users:read.email");
    const state = url.searchParams.get("state")!;
    const bad = await t.app.inject({ method: "GET", url: `/v1/integrations/slack/oauth/callback?code=good-code&state=nope` });
    expect(bad.headers.location).toContain("slack=error");
    const cb = await t.app.inject({ method: "GET", url: `/v1/integrations/slack/oauth/callback?code=good-code&state=${state}` });
    expect(cb.statusCode).toBe(302);
    expect(cb.headers.location).toContain("slack=installed");
    expect(cb.headers.location).toContain("/app/work/admin/slack?"); // TST-ent-012: a route that exists (it was /admin/integrations → 404)
    // the state is single use
    expect((await t.app.inject({ method: "GET", url: `/v1/integrations/slack/oauth/callback?code=good-code&state=${state}` })).headers.location).toContain("expired");
    const [conn] = await t.ctx.db.select().from(orgConnections).where(and(eq(orgConnections.orgId, orgId), eq(orgConnections.provider, "slack_work")));
    expect(conn).toMatchObject({ status: "active", installedBy: olivia.id });
    expect(conn!.vaultItemId).toBeTruthy();
    const [inst] = await t.ctx.db.select().from(slackInstalls).where(eq(slackInstalls.teamId, "T1"));
    expect(inst).toMatchObject({ orgId, botUserId: "UBOT", status: "active" });
    const st = await call(t, eve, "GET", "/v1/integrations/slack");
    expect(st.json().install).toMatchObject({ teamId: "T1", status: "active" });
    expect(st.body).not.toContain("xoxb");
    const ex = slack.calls.find((c) => c.method === "oauth.v2.access")!;
    expect(ex.auth).toBe(`Basic ${Buffer.from("123.456:client-secret").toString("base64")}`);
  });
});

describe("events", () => {
  it("dedups retries by event_id (X-Slack-Retry-Num) and acks without processing twice", async () => {
    slack.reset();
    const ev = { type: "app_mention", user: "UEVE", channel: "CPUB", text: "<@UBOT> help", ts: "77.1" };
    expect((await postEvent(ev, { eventId: "EvDUP" })).statusCode).toBe(200);
    const again = await postEvent(ev, { eventId: "EvDUP", headers: { "x-slack-retry-num": "1", "x-slack-retry-reason": "http_timeout" } });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ duplicate: true, retry: 1 });
    await idle();
    expect(slack.posts().length).toBe(1);
    expect(lastPost()!.text).toContain("Vixi AI for Work in Slack");
  });

  it("TST-sw3-w-009: when queueing fails the dedup key is released, so Slack's retry is processed instead of dropped", async () => {
    slack.reset();
    const q = sdeps(t.ctx).queue;
    const real = q.add.bind(q);
    q.add = async () => { throw new Error("queue down"); };
    const ev = { type: "app_mention", user: "UEVE", channel: "CPUB", text: "<@UBOT> help", ts: "78.1" };
    try { expect((await postEvent(ev, { eventId: "EvRETRY" })).statusCode).toBe(500); } finally { q.add = real; }
    const again = await postEvent(ev, { eventId: "EvRETRY", headers: { "x-slack-retry-num": "1" } });
    expect(again.json()).toEqual({ ok: true });
    await idle();
    expect(lastPost()!.text).toContain("Vixi AI for Work in Slack");
  });

  it("public channel: only org-wide content, never a team-only doc", async () => {
    slack.reset();
    const calls0 = llm.calls.length;
    await mention("UEVE", "CPUB", "rotate deploy keys quarterly runbook");
    await idle();
    const reply = lastPost((p) => p.channel === "CPUB")!;
    expect(reply.thread_ts).toBeTruthy();
    expect(JSON.stringify(reply)).not.toContain("ENGSECRET");
    expect(JSON.stringify(reply)).not.toContain("runbook.md");
    expect(JSON.stringify(llm.calls.slice(calls0))).not.toContain("ENGSECRET");
    await mention("UEVE", "CPUB", "travel per diem dollars");
    await idle();
    const ok = lastPost((p) => p.channel === "CPUB")!;
    expect(ok.blocks).toContain("handbook.md");
    expect(ok.blocks).toContain("feedback_up");
  });

  it("DM: the asker's own access (team doc visible to an Eng member)", async () => {
    slack.reset();
    await dm("UEVE", "rotate deploy keys quarterly runbook");
    await idle();
    const reply = lastPost((p) => p.channel === "DUEVE")!;
    expect(reply.blocks).toContain("runbook.md");
    expect(reply.blocks).toContain("Sources");
  });

  it("private channel: every member must hold both keys", async () => {
    slack.reset();
    await mention("UEVE", "GENG", "rotate deploy keys quarterly runbook");
    await idle();
    expect(lastPost((p) => p.channel === "GENG")!.blocks).toContain("runbook.md");
    await mention("UEVE", "GMIX", "rotate deploy keys quarterly runbook");
    await idle();
    expect(JSON.stringify(lastPost((p) => p.channel === "GMIX"))).not.toContain("runbook.md");
    await mention("UEVE", "GEXT", "travel per diem dollars");
    await idle();
    const ext = lastPost((p) => p.channel === "GEXT")!;
    expect(ext.text).toContain("aren't in your Vixi AI organization");
    expect(JSON.stringify(ext)).not.toContain("handbook.md");
  });

  it("restricted hint → Request access button (DM inline, ephemeral in a channel) → owner gets Share/Decline", async () => {
    slack.reset();
    await dm("UMAL", "rotate deploy keys quarterly runbook");
    await idle();
    const reply = lastPost((p) => p.channel === "DUMAL")!;
    expect(reply.blocks).toContain("access_request");
    expect(reply.blocks).not.toContain("runbook.md");
    expect(reply.blocks).not.toContain("ENGSECRET");
    const docId = JSON.parse(reply.blocks!).find((b: { accessory?: { action_id: string } }) => b.accessory?.action_id === "access_request").accessory.value as string;
    // in a public channel the hint is only shown to the asker
    await mention("UMAL", "CPUB", "rotate deploy keys quarterly runbook");
    await idle();
    expect(lastPost((p) => p.channel === "CPUB")!.blocks).not.toContain("access_request");
    const eph = slack.posts("chat.postEphemeral").at(-1)!.params;
    expect(eph).toMatchObject({ channel: "CPUB", user: "UMAL" });
    expect(eph.blocks).toContain("access_request");
    // click it
    slack.reset();
    expect((await click("UMAL", "access_request", docId)).statusCode).toBe(200);
    await idle();
    const [req] = await t.ctx.db.select().from(accessRequests).where(and(eq(accessRequests.requesterId, mal.id), eq(accessRequests.documentId, docId)));
    expect(req).toMatchObject({ status: "pending", ownerId: olivia.id });
    const toOwner = lastPost((p) => p.channel === "DUOLIVIA")!;
    expect(toOwner.blocks).toContain("access_approve");
    // only the owner can decide
    await click("UEVE", "access_approve", req!.id);
    await idle();
    expect((await t.ctx.db.select().from(accessRequests).where(eq(accessRequests.id, req!.id)))[0]!.status).toBe("pending");
    await click("UOLIVIA", "access_deny", req!.id);
    await idle();
    expect((await t.ctx.db.select().from(accessRequests).where(eq(accessRequests.id, req!.id)))[0]!.status).toBe("denied");
  });

  it("unmapped Slack users get no knowledge", async () => {
    slack.reset();
    await dm("UEXT", "travel per diem dollars");
    await idle();
    const r = lastPost((p) => p.channel === "DUEXT")!;
    expect(r.text).toContain("couldn't match your Slack account");
    expect(JSON.stringify(r)).not.toContain("handbook");
  });

  it("feedback 👎 → audit + gap; one vote per person", async () => {
    slack.reset();
    await dm("UEVE", "travel per diem dollars");
    await idle();
    const blocks = JSON.parse(lastPost((p) => p.channel === "DUEVE")!.blocks!) as Array<{ type: string; elements?: Array<{ action_id: string; value: string }> }>;
    const key = blocks.find((b) => b.type === "actions")!.elements!.find((e) => e.action_id === "feedback_down")!.value;
    await click("UEVE", "feedback_down", key);
    await idle();
    expect(lastResponse()!.text).toContain("flagged this as a gap");
    expect((await t.ctx.db.select().from(gaps).where(eq(gaps.orgId, orgId))).some((g) => g.question === "travel per diem dollars")).toBe(true);
    expect((await t.ctx.db.select().from(audit).where(eq(audit.action, "knowledge.answer.feedback"))).length).toBe(1);
    await click("UEVE", "feedback_down", key);
    await idle();
    expect(lastResponse()!.text).toContain("already rated");
  });

  it("save as verified answer: Space editors only", async () => {
    slack.reset();
    await dm("UEVE", "rotate deploy keys quarterly runbook");
    await idle();
    const blocks = JSON.parse(lastPost((p) => p.channel === "DUEVE")!.blocks!) as Array<{ type: string; elements?: Array<{ action_id: string; value: string }> }>;
    const key = blocks.find((b) => b.type === "actions")!.elements!.find((e) => e.action_id === "answer_verify")!.value;
    await click("UMAL", "answer_verify", key);
    await idle();
    expect(lastResponse()!.text).toMatch(/can't|Only owners/);
    await click("UEVE", "answer_verify", key);
    await idle();
    expect(lastResponse()!.text).toContain("Saved as a verified answer");
  });
});

describe("teammates", () => {
  it("@Vixi ask Penny to … → agent_tasks (source slack), ack + done reply in the thread as Penny", async () => {
    slack.reset();
    await postEvent({ type: "app_mention", user: "UEVE", channel: "CPUB", text: "<@UBOT> ask Penny to draft the weekly update", ts: "900.1" });
    await idle();
    const task = await waitFor(async () => (await t.ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, penny.id), eq(agentTasks.source, "slack"))))[0]);
    expect(task).toMatchObject({ title: "draft the weekly update", requestedBy: eve.id, input: { slack: { teamId: "T1", channel: "CPUB", threadTs: "900.1" } } });
    const ack = lastPost((p) => p.thread_ts === "900.1")!;
    expect(ack).toMatchObject({ username: "Penny", icon_emoji: ":robot_face:" });
    const running = await waitFor(async () => (await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, task.id)))[0]?.sessionId ? (await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, task.id)))[0] : null);
    const h = await agentInstance(t, penny.id);
    const rep = await t.app.inject({ method: "POST", url: "/internal/agents/report", headers: h, payload: { summary: "Weekly update drafted", details: "", status: "done", runRef: { sessionId: running!.sessionId, taskId: null }, tainted: false, taintReasons: [] } });
    expect(rep.statusCode, rep.body).toBe(200);
    await idle();
    const done = lastPost((p) => p.thread_ts === "900.1" && p.text.includes("Done"))!;
    // TST-sw3-w-006: a (possibly public) channel only gets a pointer; the result itself goes to the requester's DM
    expect(done).toMatchObject({ username: "Penny", channel: "CPUB" });
    expect(done.text).not.toContain("Weekly update drafted");
    expect(done.text).toContain("<@UEVE>");
    const dm = lastPost((p) => p.channel === "DUEVE" && p.text.includes("Weekly update drafted"));
    expect(dm).toMatchObject({ username: "Penny" });
  });

  it("/vixi assign creates the task and starts a thread as the teammate", async () => {
    slack.reset();
    const ack = await command("UOLIVIA", "assign Penny reconcile the October invoices");
    expect(ack.statusCode).toBe(200);
    expect(ack.json().text).toContain("Handing that over");
    await idle();
    const root = slack.posts().find((c) => c.params.username === "Penny" && !c.params.thread_ts)!;
    expect(root.params.text).toContain("reconcile the October invoices");
    const rows = await t.ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, penny.id), eq(agentTasks.title, "reconcile the October invoices")));
    expect(rows[0]).toMatchObject({ source: "slack", requestedBy: olivia.id });
    await command("UOLIVIA", "assign Nobody do things");
    await idle();
    expect(lastResponse()!.text).toContain("couldn't find a teammate");
  });

  it("/tavix help and /tavix ask (private reply, asker-only audience)", async () => {
    slack.reset();
    const help = await command("UEVE", "help");
    expect(help.statusCode).toBe(200);
    await idle();
    expect(lastResponse()!.text).toContain("/vixi assign");
    await command("UEVE", "ask rotate deploy keys quarterly runbook");
    await idle();
    const r = lastResponse() as { response_type?: string; blocks?: unknown[] };
    expect(r.response_type).toBe("ephemeral");
    expect(JSON.stringify(r.blocks)).toContain("runbook.md");
  });
});

describe("approvals in Slack", () => {
  const risk = { reversibility: 2, money: 0, reach: 1, sensitivity: 0, blast: 0, score: 2 };
  let id: string;

  it("the approver (a mapped Slack user) gets a DM with buttons", async () => {
    slack.reset();
    const a = await createApproval(t.ctx, { orgId, requesterId: penny.id, runRef: { sessionId: "s-ap" }, tool: "send_email", argsPreview: { to: "client@x.test" }, risk, tainted: false, reason: "External email", requiresPasskey: false });
    id = a.id;
    expect(a.approverId).toBe(olivia.id);
    await idle();
    const d = lastPost((p) => p.channel === "DUOLIVIA")!;
    expect(d.blocks).toContain("approval_approve");
    expect(d.text).toContain("Penny");
  });

  it("a click by the wrong person is refused; the approver's click approves (audited)", async () => {
    await click("UEVE", "approval_approve", id);
    await idle();
    expect(lastResponse()!.text).toContain("routed to someone else");
    expect((await t.ctx.db.select().from(approvals).where(eq(approvals.id, id)))[0]!.status).toBe("pending");
    expect((await t.ctx.db.select().from(audit).where(and(eq(audit.action, "slack.action"), eq(audit.userId, eve.id)))).some((r) => (r.meta as { outcome?: string }).outcome === "refused")).toBe(true);
    await click("UOLIVIA", "approval_approve", id);
    await idle();
    const [row] = await t.ctx.db.select().from(approvals).where(eq(approvals.id, id));
    expect(row).toMatchObject({ status: "approved", decidedBy: olivia.id });
    expect((await t.ctx.db.select().from(audit).where(and(eq(audit.action, "approval.approve"), eq(audit.target, id)))).length).toBe(1);
    expect(lastResponse()).toMatchObject({ replace_original: true });
  });

  it("money approvals can't be approved in Slack: deep link to the app instead", async () => {
    const a = await createApproval(t.ctx, { orgId, requesterId: penny.id, runRef: { sessionId: "s-pay" }, tool: "pay", argsPreview: { amount: 120 }, risk: { ...risk, money: 2, score: 3 }, tainted: false, reason: "Pay invoice", requiresPasskey: true });
    await idle();
    const d = lastPost((p) => p.channel === "DUOLIVIA")!;
    expect(d.blocks).not.toContain("approval_approve");
    expect(d.blocks).toContain("Approve in the app");
    await click("UOLIVIA", "approval_approve", a.id);
    await idle();
    expect(lastResponse()!.text).toContain("Approve in the app");
    expect(lastResponse()!.text).toContain(`/app/work/approvals?id=${a.id}`);
    expect((await t.ctx.db.select().from(approvals).where(eq(approvals.id, a.id)))[0]!.status).toBe("pending");
  });

  it("App Home lists pending approvals, my teammates and recent answers", async () => {
    slack.reset();
    await postEvent({ type: "app_home_opened", user: "UOLIVIA", tab: "home" });
    await idle();
    const v = slack.posts("views.publish").at(-1)!.params;
    expect(v.user_id).toBe("UOLIVIA");
    expect(v.view).toContain("Waiting on you (1)");
    expect(v.view).toContain("Penny");
    expect(v.view).toContain("Recent answers");
    await postEvent({ type: "app_home_opened", user: "UEVE", tab: "home" });
    await idle();
    expect(slack.posts("views.publish").at(-1)!.params.view).toContain("travel per diem dollars");
  });

  it("/tavix approvals lists what's waiting", async () => {
    await command("UOLIVIA", "approvals");
    await idle();
    expect(JSON.stringify(lastResponse())).toContain("Approve in the app");
  });
});

describe("lifecycle", () => {
  it("app_uninstalled disables the install, its connection and token; later events are ignored", async () => {
    await postEvent({ type: "app_uninstalled" });
    await idle();
    const [inst] = await t.ctx.db.select().from(slackInstalls).where(eq(slackInstalls.teamId, "T1"));
    expect(inst).toMatchObject({ status: "disabled", disabledReason: "app_uninstalled" });
    const [conn] = await t.ctx.db.select().from(orgConnections).where(eq(orgConnections.id, inst!.connectionId));
    expect(conn).toMatchObject({ status: "disabled", vaultItemId: null });
    slack.reset();
    await dm("UEVE", "travel per diem dollars");
    await idle();
    expect(slack.posts().length).toBe(0);
    expect((await t.ctx.db.select().from(audit).where(eq(audit.action, "slack.disable"))).length).toBe(1);
  });
});
