// Vixi AI for Work E3.7: the Google Chat app. Google-signed bearer token (issuer chat@system.gserviceaccount.com,
// audience = project number, service-account JWKS), install per verified Workspace domain, spaces vs DMs with the
// knowledge-acl fixtures (a space never leaks a team-only doc; unknown colleagues → org-wide only; outsiders refuse;
// group chats need everyone mapped), restricted hints as private messages, Cards v2 feedback, assign with the thread
// reply, approval cards (wrong user refused, money to the app), proactive approval cards, and uninstall.
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentTasks, approvals, audit, chatInstalls, chatUsers, gaps, orgConnections } from "../src/db/schema";
import { gdeps } from "../src/integrations/gchat";
import { idleDeliveries } from "../src/services/agents";
import { createApproval } from "../src/services/approvals";
import { FakeEmbedder, FakeLlm } from "../src/services/knowledge";
import { FakeGChat } from "./fake-gchat";
import { makeApp, MutableClock, type TestApp } from "./helpers";
import { addGroup, addPerson, call, createSpace, setupOrg, upload, type Who } from "./knowledge-helpers";
import { agentInstance, createAgent, fakeEdge, waitFor } from "./work-helpers";

const PROJECT = "511810511810";
const CUSTOMER = "C0acme";
const chat = new FakeGChat(PROJECT);
const edge = fakeEdge();
const llm = new FakeLlm();
const clock = new MutableClock(Date.now());
let t: TestApp;
let orgId: string;
let olivia: Who, eve: Who, mal: Who;
let penny: { id: string };
let n = 0;
const RUN = Math.random().toString(36).slice(2, 8);

type Sp = { name: string; spaceType: "DIRECT_MESSAGE" | "GROUP_CHAT" | "SPACE"; externalUserAllowed?: boolean };
const DM = (u: string): Sp => ({ name: `spaces/dm-${u.split("/")[1]}`, spaceType: "DIRECT_MESSAGE" });
const event = (type: string, user: string, sp: Sp, text = "", extra: Record<string, unknown> = {}) => {
  const u = chat.users.get(user)!;
  const thread = `${sp.name}/threads/t${++n}`;
  return {
    type, eventTime: new Date(clock.now()).toISOString(),
    space: { name: sp.name, type: sp.spaceType === "DIRECT_MESSAGE" ? "DM" : "ROOM", spaceType: sp.spaceType, ...(sp.externalUserAllowed ? { externalUserAllowed: true } : {}) },
    user: { name: u.name, displayName: u.displayName, email: u.email, type: "HUMAN", domainId: u.domainId },
    ...(type === "MESSAGE" ? { message: { name: `${sp.name}/messages/m${n}-${RUN}`, text: sp.spaceType === "DIRECT_MESSAGE" ? text : `@Vixi ${text}`, argumentText: ` ${text}`, thread: { name: thread }, sender: { name: u.name, type: "HUMAN" } } } : {}),
    ...extra,
  };
};
const post = async (body: Record<string, unknown>, token?: string) => t.app.inject({
  method: "POST", url: "/v1/integrations/gchat/events", payload: body,
  headers: { "content-type": "application/json", authorization: `Bearer ${token ?? await chat.token({ nowMs: clock.now() })}` },
});
const idle = async () => { await gdeps(t.ctx).queue.idle(); await new Promise((r) => setTimeout(r, 30)); await gdeps(t.ctx).queue.idle(); };
const say = async (user: string, sp: Sp, text: string) => { const e = event("MESSAGE", user, sp, text); expect((await post(e)).statusCode).toBe(200); await idle(); return e; };
const click = (user: string, sp: Sp, verb: string, value: string) => post(event("CARD_CLICKED", user, sp, "", { action: { actionMethodName: verb, parameters: [{ key: "value", value }] }, message: { name: `${sp.name}/messages/card`, thread: { name: `${sp.name}/threads/card` } } }));
const body = (m: { body: Record<string, unknown> } | undefined) => JSON.stringify(m?.body ?? {});

beforeAll(async () => {
  await chat.init();
  t = await makeApp({
    clock, fetch: (url, init) => (/googleapis\.com/.test(url) ? chat.handler(url, init) : edge.handler(url, init)),
    env: { GCHAT_PROJECT_NUMBER: PROJECT, GCHAT_SERVICE_ACCOUNT_JSON: Buffer.from(chat.serviceAccountJson).toString("base64"), MAX_AWAKE_INSTANCES: "1000", KNOWLEDGE_RATE_LIMIT_MAX: "100000" },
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

  for (const [id, email] of [["users/olivia", "olivia@acme.test"], ["users/eve", "eve@acme.test"], ["users/mal", "mal@acme.test"], ["users/sam", "sam@acme.test"]] as const) {
    chat.addUser({ name: id, email, displayName: id.slice(6), domainId: CUSTOMER });
  }
  chat.addUser({ name: "users/ext", email: "x@partner.test", displayName: "Xena", domainId: "C0partner" });
  chat.space("spaces/ALL", ["users/olivia", "users/eve", "users/mal"]);
  chat.space("spaces/ENG", ["users/eve"]);
  chat.space("spaces/SAM", ["users/eve", "users/sam"]);
  chat.space("spaces/EXT", ["users/eve", "users/ext"]);
  chat.space("spaces/GRPMIX", ["users/eve", "users/mal"]);
  chat.space("spaces/GRPSAM", ["users/eve", "users/sam"]);
}, 60_000);
afterAll(async () => { edge.endAll(); await idleDeliveries(); await t?.close(); });

describe("Google Chat authentication", () => {
  it("rejects a missing token, another project's audience, a wrong issuer and an unknown signing key", async () => {
    const e = event("MESSAGE", "users/eve", DM("users/eve"), "help");
    const nowMs = clock.now();
    expect((await t.app.inject({ method: "POST", url: "/v1/integrations/gchat/events", payload: e })).statusCode).toBe(401);
    expect((await post(e, await chat.token({ nowMs, aud: "999999999999" }))).statusCode).toBe(401);
    expect((await post(e, await chat.token({ nowMs, iss: "attacker@evil.iam.gserviceaccount.com" }))).statusCode).toBe(401);
    expect((await post(e, await chat.token({ nowMs, rogue: true }))).statusCode).toBe(401);
    // ADDED_TO_SPACE with a valid token answers synchronously
    const ok = await post(event("ADDED_TO_SPACE", "users/eve", DM("users/eve")));
    expect(ok.statusCode).toBe(200);
    expect(ok.json().text).toContain("I'm Vixi AI");
  });
});

describe("install per verified Workspace domain", () => {
  it("before install, events from the domain get the not-connected reply; install maps every verified domain", async () => {
    chat.reset();
    await say("users/eve", DM("users/eve"), "travel per diem dollars");
    expect(body(chat.last("spaces/dm-eve"))).toContain("isn't connected");
    expect((await call(t, eve, "GET", "/v1/integrations/gchat/install")).statusCode).toBe(403);
    const r = await call(t, olivia, "GET", "/v1/integrations/gchat/install");
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().url).toContain(`marketplace/app/tavix_for_work/${PROJECT}`);
    const [inst] = await t.ctx.db.select().from(chatInstalls).where(and(eq(chatInstalls.platform, "gchat"), eq(chatInstalls.externalId, "acme.test")));
    expect(inst).toMatchObject({ orgId, status: "active" });
    const [conn] = await t.ctx.db.select().from(orgConnections).where(eq(orgConnections.id, inst!.connectionId));
    expect(conn).toMatchObject({ provider: "gchat_work", status: "active" });
    expect((await call(t, eve, "GET", "/v1/integrations/gchat")).json()).toMatchObject({ configured: true, install: { domains: ["acme.test"], status: "active" } });
    // An org without a verified domain can't connect.
    const other = await setupOrg(t, { email: "boss@initech.test", name: "Initech", domain: "initech.test" });
    await t.ctx.db.execute((await import("drizzle-orm")).sql`update org_domains set verified_at = null where org_id = ${other.orgId}`);
    expect((await call(t, other.owner, "GET", "/v1/integrations/gchat/install")).statusCode).toBe(409);
    // People DM the app once (their Chat id ↔ email is learned from their own events).
    for (const u of ["users/olivia", "users/eve", "users/mal"]) await say(u, DM(u), "help");
    const [m] = await t.ctx.db.select().from(chatUsers).where(and(eq(chatUsers.platform, "gchat"), eq(chatUsers.chatUserId, "users/eve")));
    expect(m).toMatchObject({ userId: eve.id, email: "eve@acme.test", dmRef: { space: "spaces/dm-eve" } });
    expect(chat.tokenAssertions[0]).toMatchObject({ iss: "tavix-chat@vixi-test-project.iam.gserviceaccount.com", aud: "https://oauth2.googleapis.com/token" });
  });
});

describe("spaces vs DMs", () => {
  it("DM: the asker's own access", async () => {
    chat.reset();
    await say("users/eve", DM("users/eve"), "rotate deploy keys quarterly runbook");
    const m = chat.last("spaces/dm-eve")!;
    expect(body(m)).toContain("runbook.md");
    expect(body(m)).toContain("cardsV2");
    expect(m.privateTo).toBeNull();
  });

  it("space: every member must hold both keys, so the team doc never reaches a space with Mal", async () => {
    chat.reset();
    const calls0 = llm.calls.length;
    const e = await say("users/eve", { name: "spaces/ALL", spaceType: "SPACE" }, "rotate deploy keys quarterly runbook");
    const m = chat.last("spaces/ALL")!;
    expect(m.thread).toBe((e.message as { thread: { name: string } }).thread.name);
    expect(body(m)).not.toContain("runbook.md");
    expect(body(m)).not.toContain("ENGSECRET");
    expect(JSON.stringify(llm.calls.slice(calls0))).not.toContain("ENGSECRET");
    await say("users/eve", { name: "spaces/ALL", spaceType: "SPACE" }, "travel per diem dollars");
    expect(body(chat.to("spaces/ALL").find((x) => !x.privateTo && body(x).includes("handbook")))).toContain("handbook.md");
    await say("users/eve", { name: "spaces/ENG", spaceType: "SPACE" }, "rotate deploy keys quarterly runbook");
    expect(body(chat.last("spaces/ENG"))).toContain("runbook.md");
  });

  it("space with a colleague who never used the app: org-wide only; with an outsider: refused", async () => {
    chat.reset();
    await say("users/eve", { name: "spaces/SAM", spaceType: "SPACE" }, "rotate deploy keys quarterly runbook");
    expect(body(chat.to("spaces/SAM").find((x) => !x.privateTo))).not.toContain("runbook.md");
    await say("users/eve", { name: "spaces/SAM", spaceType: "SPACE" }, "travel per diem dollars");
    expect(body(chat.to("spaces/SAM").filter((x) => !x.privateTo).at(-1))).toContain("handbook.md");
    await say("users/eve", { name: "spaces/EXT", spaceType: "SPACE" }, "travel per diem dollars");
    expect(body(chat.last("spaces/EXT"))).toContain("aren't in your Vixi AI organization");
    expect(body(chat.last("spaces/EXT"))).not.toContain("handbook");
  });

  it("group chat: everyone mapped and holding both keys, else refused", async () => {
    chat.reset();
    await say("users/eve", { name: "spaces/GRPMIX", spaceType: "GROUP_CHAT" }, "rotate deploy keys quarterly runbook");
    expect(body(chat.to("spaces/GRPMIX").find((x) => !x.privateTo))).not.toContain("runbook.md");
    await say("users/eve", { name: "spaces/GRPSAM", spaceType: "GROUP_CHAT" }, "travel per diem dollars");
    expect(body(chat.last("spaces/GRPSAM"))).toContain("aren't in your Vixi AI organization");
  });

  it("restricted hints: inline in a DM, a private message to the asker in a space", async () => {
    chat.reset();
    await say("users/mal", DM("users/mal"), "rotate deploy keys quarterly runbook");
    expect(body(chat.last("spaces/dm-mal"))).toContain("access_request");
    expect(body(chat.last("spaces/dm-mal"))).not.toContain("ENGSECRET");
    chat.reset();
    await say("users/mal", { name: "spaces/ALL", spaceType: "SPACE" }, "rotate deploy keys quarterly runbook");
    const pub = chat.to("spaces/ALL").filter((x) => !x.privateTo);
    const priv = chat.to("spaces/ALL").filter((x) => x.privateTo);
    expect(JSON.stringify(pub)).not.toContain("access_request");
    expect(priv.length).toBe(1);
    expect(priv[0]!.privateTo).toBe("users/mal");
    expect(body(priv[0])).toContain("access_request");
  });

  it("people without a Vixi AI account (or from another domain) get no knowledge", async () => {
    chat.reset();
    await say("users/sam", DM("users/sam"), "travel per diem dollars");
    expect(body(chat.last("spaces/dm-sam"))).toContain("couldn't match your Google Chat account");
    await say("users/ext", DM("users/ext"), "travel per diem dollars");
    expect(body(chat.last("spaces/dm-ext"))).toContain("isn't connected");
    expect(JSON.stringify(chat.messages)).not.toContain("handbook");
  });

  it("feedback click → gap; in a space the acknowledgement is private", async () => {
    chat.reset();
    await say("users/eve", { name: "spaces/ENG", spaceType: "SPACE" }, "travel per diem dollars");
    const key = /"function":"feedback_down","parameters":\[\{"key":"value","value":"([^"]+)"/.exec(body(chat.last("spaces/ENG")))![1]!;
    const r = await click("users/eve", { name: "spaces/ENG", spaceType: "SPACE" }, "feedback_down", key);
    expect(r.json()).toEqual({});
    const ack = chat.last("spaces/ENG")!;
    expect(ack.privateTo).toBe("users/eve");
    expect(body(ack)).toContain("flagged this as a gap");
    expect((await t.ctx.db.select().from(gaps).where(eq(gaps.orgId, orgId))).some((g) => g.question === "travel per diem dollars")).toBe(true);
  });
});

describe("teammates", () => {
  it("@Vixi assign Penny … → task (source gchat); ack and done reply in the thread", async () => {
    chat.reset();
    const sp = { name: "spaces/ALL", spaceType: "SPACE" as const };
    const e = await say("users/eve", sp, "ask Penny to draft the weekly update");
    const thread = (e.message as { thread: { name: string } }).thread.name;
    const task = await waitFor(async () => (await t.ctx.db.select().from(agentTasks).where(and(eq(agentTasks.agentId, penny.id), eq(agentTasks.source, "gchat"))))[0]);
    expect(task).toMatchObject({ title: "draft the weekly update", requestedBy: eve.id, input: { gchat: { space: "spaces/ALL", thread, requester: "users/eve" } } });
    expect(chat.last("spaces/ALL")).toMatchObject({ thread });
    expect(body(chat.last("spaces/ALL"))).toContain("*Penny* (AI teammate)");
    const running = await waitFor(async () => { const [x] = await t.ctx.db.select().from(agentTasks).where(eq(agentTasks.id, task.id)); return x?.sessionId ? x : null; });
    const h = await agentInstance(t, penny.id);
    const rep = await t.app.inject({ method: "POST", url: "/internal/agents/report", headers: h, payload: { summary: "Weekly update drafted", details: "", status: "done", runRef: { sessionId: running.sessionId, taskId: null }, tainted: false, taintReasons: [] } });
    expect(rep.statusCode, rep.body).toBe(200);
    const done = await waitFor(async () => chat.to("spaces/ALL").find((m) => body(m).includes("Done")));
    expect(done.thread).toBe(thread);
    expect(body(done)).toContain("<users/eve> Done: Weekly update drafted");
  });
});

describe("approvals in Google Chat", () => {
  const risk = { reversibility: 2, money: 0, reach: 1, sensitivity: 0, blast: 0, score: 2 };
  let id: string;

  it("the approver gets a card in their DM", async () => {
    chat.reset();
    const a = await createApproval(t.ctx, { orgId, requesterId: penny.id, runRef: { sessionId: "s-ap" }, tool: "send_email", argsPreview: { to: "client@x.test" }, risk, tainted: false, reason: "External email", requiresPasskey: false });
    id = a.id;
    const m = await waitFor(async () => chat.last("spaces/dm-olivia"));
    expect(body(m)).toContain("approval_approve");
    expect(body(m)).toContain("Penny (AI teammate)");
  });

  it("a click by the wrong person is refused; the approver's approves and updates the card", async () => {
    const wrong = await click("users/eve", DM("users/eve"), "approval_approve", id);
    expect(wrong.json()).toMatchObject({ actionResponse: { type: "NEW_MESSAGE" } });
    expect(wrong.json().text).toContain("routed to someone else");
    expect((await t.ctx.db.select().from(approvals).where(eq(approvals.id, id)))[0]!.status).toBe("pending");
    expect((await t.ctx.db.select().from(audit).where(and(eq(audit.action, "gchat.action"), eq(audit.userId, eve.id)))).some((r) => (r.meta as { outcome?: string }).outcome === "refused")).toBe(true);
    const ok = await click("users/olivia", DM("users/olivia"), "approval_approve", id);
    expect(ok.json()).toMatchObject({ actionResponse: { type: "UPDATE_MESSAGE" } });
    expect(JSON.stringify(ok.json().cardsV2)).toContain("approved");
    expect((await t.ctx.db.select().from(approvals).where(eq(approvals.id, id)))[0]).toMatchObject({ status: "approved", decidedBy: olivia.id });
  });

  it("money approvals are approved in the app only", async () => {
    chat.reset();
    const a = await createApproval(t.ctx, { orgId, requesterId: penny.id, runRef: { sessionId: "s-pay" }, tool: "pay", argsPreview: { amount: 120 }, risk: { ...risk, money: 2, score: 3 }, tainted: false, reason: "Pay invoice", requiresPasskey: true });
    const m = await waitFor(async () => chat.last("spaces/dm-olivia"));
    expect(body(m)).toContain("Approve in the app");
    expect(body(m)).not.toContain("approval_approve");
    const r = await click("users/olivia", DM("users/olivia"), "approval_approve", a.id);
    expect(r.json().text).toContain(`/app/work/approvals?id=${a.id}`);
    expect((await t.ctx.db.select().from(approvals).where(eq(approvals.id, a.id)))[0]!.status).toBe("pending");
  });
});

describe("lifecycle", () => {
  it("uninstall disables every domain; later events get the not-connected reply", async () => {
    expect((await call(t, olivia, "DELETE", "/v1/integrations/gchat")).statusCode).toBe(204);
    expect((await t.ctx.db.select().from(chatInstalls).where(eq(chatInstalls.externalId, "acme.test")))[0]).toMatchObject({ status: "disabled" });
    chat.reset();
    await say("users/eve", DM("users/eve"), "travel per diem dollars");
    expect(body(chat.last("spaces/dm-eve"))).toContain("isn't connected");
    expect((await call(t, olivia, "DELETE", "/v1/integrations/gchat")).statusCode).toBe(404);
  });
});
