// E1.2 knowledge webhooks: per-source secrets, each provider's signature scheme (valid → incremental sync queued,
// forged/stale → 401 and nothing queued), Notion's verification handshake, Jira deletes, the Slack app hook, and
// registering/renewing a Drive changes.watch channel. Polling stays the fallback.
import { createHash, createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documents, sources } from "../src/db/schema";
import type { Connector } from "../src/services/knowledge/connectors/types";
import { kdeps } from "../src/services/knowledge/deps";
import { InlineQueue, type KnowledgeJob } from "../src/services/knowledge/queue";
import {
  atlassianQsh, registerWebhook, renewWebhooks, slackKnowledgeEvent, verifyAtlassianJwt, verifyGithub, verifyLinear, verifyNotion, webhookSecret, webhookUrl,
} from "../src/services/knowledge/webhooks";
import { FakeDrive } from "./fake-drive";
import { MutableClock, type TestApp } from "./helpers";
import { call, kApp, setupOrg, type Who } from "./knowledge-helpers";

const hmac = (k: string, b: string) => createHmac("sha256", k).update(b).digest("hex");
const JIRA_SECRET = "atlassian-oauth-client-secret-0123456789";
const clock = new MutableClock(Date.parse("2026-10-17T09:00:00Z"));
const drive = new FakeDrive();
let t: TestApp;
let olivia: Who;
let orgId: string;
let space: string;
const src: Record<string, string> = {};
const noop = (provider: string) => (): Connector => ({
  provider: provider as Connector["provider"], listChanges: async () => ({ items: [], cursor: {}, more: false }), fetch: async () => ({ text: "" }),
  acl: async () => ({ publicInOrg: false, users: [], groups: [] }), recheck: async () => null,
});

const ran = () => (kdeps(t.ctx).queue as InlineQueue).ran as KnowledgeJob[];
const syncsOf = (id: string) => ran().filter((j) => j.name === "sync" && j.sourceId === id).length;
const post = (url: string, body: string, headers: Record<string, string>) =>
  t.app.inject({ method: "POST", url, payload: body, headers: { "content-type": "application/json", ...headers } });

beforeAll(async () => {
  ({ t } = await kApp({ clock, knowledge: { connectorFetch: drive.fetch } }));
  t.ctx.env.KNOWLEDGE_JIRA_JWT_SECRET = JIRA_SECRET;
  ({ owner: olivia, orgId } = await setupOrg(t));
  space = (await call(t, olivia, "GET", "/v1/spaces")).json().spaces.find((s: { kind: string }) => s.kind === "company").id;
  kdeps(t.ctx).connectors = Object.fromEntries(["github", "linear", "notion", "jira", "confluence", "slack"].map((p) => [p, noop(p)]));
  for (const [p, config] of Object.entries({
    github: { repos: ["acme/site"] }, linear: { teamIds: ["ENG"] }, notion: { rootPageId: "11111111-1111-4111-8111-111111111111" },
    jira: { projectKeys: ["OPS"] }, confluence: { spaceKeys: ["ENG"] }, drive: { folderIds: ["f1"] }, slack: { channelIds: ["C0GENERAL", "C0OPS"] },
  })) {
    const [s] = await t.ctx.db.insert(sources).values({ orgId, spaceId: space, provider: p, connectionRef: "org:x", config, createdBy: olivia.id }).returning();
    src[p] = s!.id;
  }
}, 60_000);
afterAll(async () => { await t?.close(); });

describe("signature checks", () => {
  it("each scheme accepts the right signature only", async () => {
    const body = JSON.stringify({ action: "opened", webhookTimestamp: clock.now() });
    expect(verifyGithub("s3cret", body, `sha256=${hmac("s3cret", body)}`)).toBe(true);
    expect(verifyGithub("s3cret", body, `sha256=${hmac("other", body)}`)).toBe(false);
    expect(verifyGithub("s3cret", body, undefined)).toBe(false);
    expect(verifyLinear("s3cret", body, hmac("s3cret", body), clock.now())).toBe(true);
    expect(verifyLinear("s3cret", body, hmac("s3cret", body), clock.now() + 120_000)).toBe(false); // replayed later
    expect(verifyNotion("secret_tok", body, `sha256=${hmac("secret_tok", body)}`)).toBe(true);
    const jwt = await new SignJWT({ sub: "x" }).setProtectedHeader({ alg: "HS256" }).setIssuedAt(clock.now() / 1000).setExpirationTime(clock.now() / 1000 + 300).sign(new TextEncoder().encode(JIRA_SECRET));
    expect(await verifyAtlassianJwt(JIRA_SECRET, `JWT ${jwt}`, clock.now())).toBe(true);
    expect(await verifyAtlassianJwt("wrong-secret-0123456789", `Bearer ${jwt}`, clock.now())).toBe(false);
    expect(await verifyAtlassianJwt(JIRA_SECRET, `Bearer ${jwt}`, clock.now() + 3600_000)).toBe(false);
  });
  it("secrets are per source", () => {
    expect(webhookSecret(t.ctx, src.github!)).not.toBe(webhookSecret(t.ctx, src.linear!));
    expect(webhookUrl(t.ctx, "github", src.github!)).toBe(`https://api.test/v1/hooks/knowledge/github/${src.github}`);
  });
});

describe("webhook endpoint", () => {
  it("GitHub: signed push → sync; ping → nothing; forged or another source's secret → 401", async () => {
    const url = `/v1/hooks/knowledge/github/${src.github}`;
    const body = JSON.stringify({ ref: "refs/heads/main" });
    const sig = (k: string) => `sha256=${hmac(k, body)}`;
    const n = syncsOf(src.github!);
    expect((await post(url, body, { "x-github-event": "push", "x-hub-signature-256": sig(webhookSecret(t.ctx, src.github!)) })).statusCode).toBe(202);
    expect(syncsOf(src.github!)).toBe(n + 1);
    expect((await post(url, body, { "x-github-event": "ping", "x-hub-signature-256": sig(webhookSecret(t.ctx, src.github!)) })).json()).toMatchObject({ queued: false });
    expect((await post(url, body, { "x-github-event": "push", "x-hub-signature-256": sig(webhookSecret(t.ctx, src.linear!)) })).statusCode).toBe(401);
    expect((await post(url, body, { "x-github-event": "push" })).statusCode).toBe(401);
    expect(syncsOf(src.github!)).toBe(n + 1);
    // A valid signature for a source of another provider doesn't cross over.
    expect((await post(`/v1/hooks/knowledge/github/${src.linear}`, body, { "x-hub-signature-256": `sha256=${hmac(webhookSecret(t.ctx, src.linear!), body)}` })).statusCode).toBe(404);
    expect((await post("/v1/hooks/knowledge/gmail/x", body, {})).statusCode).toBe(404);
  });

  it("Linear: signature + fresh timestamp", async () => {
    const url = `/v1/hooks/knowledge/linear/${src.linear}`;
    const k = webhookSecret(t.ctx, src.linear!);
    const fresh = JSON.stringify({ type: "Issue", action: "update", webhookTimestamp: clock.now() });
    const stale = JSON.stringify({ type: "Issue", action: "update", webhookTimestamp: clock.now() - 10 * 60_000 });
    expect((await post(url, fresh, { "linear-signature": hmac(k, fresh) })).statusCode).toBe(202);
    expect((await post(url, stale, { "linear-signature": hmac(k, stale) })).statusCode).toBe(401);
  });

  it("Notion: a handshake token is only a candidate; the admin confirms the one Notion accepted, and only it signs events", async () => {
    const url = `/v1/hooks/knowledge/notion/${src.notion}`;
    const ev = JSON.stringify({ type: "page.content_updated", entity: { id: "p1" } });
    // An attacker's "handshake" arrives first: it is not trusted, and events signed with it are refused.
    expect((await post(url, JSON.stringify({ verification_token: "secret_attacker000000" }), {})).json()).toEqual({ ok: true, pending: true });
    expect((await post(url, ev, { "x-notion-signature": `sha256=${hmac("secret_attacker000000", ev)}` })).statusCode).toBe(401);
    expect((await post(url, JSON.stringify({ verification_token: "secret_AbCdEf0123456789" }), {})).statusCode).toBe(200);
    expect((await post(url, ev, { "x-notion-signature": `sha256=${hmac("secret_AbCdEf0123456789", ev)}` })).statusCode).toBe(401);
    const st = (await call(t, olivia, "GET", `/v1/sources/${src.notion}/webhook/notion`)).json();
    expect(st).toMatchObject({ verified: false, url: webhookUrl(t.ctx, "notion", src.notion!) });
    expect(st.pending.map((p: { token: string }) => p.token)).toEqual(["secret_attacker000000", "secret_AbCdEf0123456789"]);
    // Only a token that came in a handshake can be confirmed.
    expect((await call(t, olivia, "POST", `/v1/sources/${src.notion}/webhook/notion`, { verificationToken: "secret_madeUp00000000" })).statusCode).toBe(400);
    expect((await call(t, olivia, "POST", `/v1/sources/${src.notion}/webhook/notion`, { verificationToken: "secret_AbCdEf0123456789" })).json()).toEqual({ verified: true });
    const [s] = await t.ctx.db.select().from(sources).where(eq(sources.id, src.notion!));
    expect(s!.webhook).toMatchObject({ notionToken: "secret_AbCdEf0123456789" });
    expect(s!.webhook!.notionPending).toBeUndefined();
    // After that, no handshake replaces it.
    expect((await post(url, JSON.stringify({ verification_token: "secret_attacker111111" }), {})).statusCode).toBe(401);
    expect((await post(url, ev, { "x-notion-signature": `sha256=${hmac("secret_AbCdEf0123456789", ev)}` })).statusCode).toBe(202);
    expect((await post(url, ev, { "x-notion-signature": `sha256=${hmac("secret_attacker000000", ev)}` })).statusCode).toBe(401);
    // The confirmed token never leaks through the sources API.
    expect((await call(t, olivia, "GET", `/v1/spaces/${space}/sources`)).body).not.toContain("secret_AbCdEf");
  });

  it("Jira: app JWT bound to this endpoint (qsh) and deletes confirmed with the connected site; or admin-webhook HMAC", async () => {
    const url = `/v1/hooks/knowledge/jira/${src.jira}`;
    const gone = new Set<string>();
    kdeps(t.ctx).connectors!.jira = () => ({ ...noop("jira")(), gone: async (id: string) => gone.has(id) });
    for (const k of ["OPS-7", "OPS-9"]) await t.ctx.db.insert(documents).values({ orgId, sourceId: src.jira!, spaceId: space, externalId: `issue:${k}`, title: k });
    const del = (key: string) => JSON.stringify({ webhookEvent: "jira:issue_deleted", issue: { key } });
    const jwt = (qsh?: string) => new SignJWT(qsh ? { qsh } : {}).setProtectedHeader({ alg: "HS256" }).setIssuedAt(clock.now() / 1000).setExpirationTime(clock.now() / 1000 + 300).sign(new TextEncoder().encode(JIRA_SECRET));
    const mine = atlassianQsh("POST", url);
    expect((await post(url, del("OPS-7"), { authorization: "JWT forged.token.here" })).statusCode).toBe(401);
    expect((await post(url, del("OPS-7"), { authorization: `JWT ${await jwt()}` })).statusCode).toBe(401);                 // no qsh
    expect((await post(url, del("OPS-7"), { authorization: `JWT ${await jwt("context-qsh")}` })).statusCode).toBe(401);    // context token
    expect((await post(url, del("OPS-7"), { authorization: `JWT ${await jwt(atlassianQsh("POST", `/v1/hooks/knowledge/jira/${src.notion}`))}` })).statusCode).toBe(401); // another endpoint
    const deleted = async (k: string) => (await t.ctx.db.select().from(documents).where(eq(documents.externalId, `issue:${k}`)))[0]!.deletedAt !== null;
    // Signed for this endpoint, but the connected site still has the issue (an app webhook of another site): kept.
    expect((await post(url, del("OPS-7"), { authorization: `JWT ${await jwt(mine)}` })).statusCode).toBe(202);
    expect(await deleted("OPS-7")).toBe(false);
    gone.add("issue:OPS-7");
    expect((await post(url, del("OPS-7"), { authorization: `JWT ${await jwt(mine)}` })).statusCode).toBe(202);
    expect(await deleted("OPS-7")).toBe(true);
    // The admin webhook carries this source's own secret: applied as it is.
    expect((await post(url, del("OPS-9"), { "x-hub-signature": `sha256=${hmac(webhookSecret(t.ctx, src.jira!), del("OPS-9"))}` })).statusCode).toBe(202);
    expect(await deleted("OPS-9")).toBe(true);
    expect(atlassianQsh("GET", "/a/b/?z=1&jwt=x&a=b%20c&a=a")).toBe(createHash("sha256").update("GET&/a/b&a=a,b%20c&z=1").digest("hex"));
  });

  it("Confluence: admin/Automation webhook with the source secret", async () => {
    const url = `/v1/hooks/knowledge/confluence/${src.confluence}`;
    const body = JSON.stringify({ event: "page_updated" });
    const n = syncsOf(src.confluence!);
    expect((await post(url, body, { "x-hub-signature": `sha256=${hmac(webhookSecret(t.ctx, src.confluence!), body)}` })).statusCode).toBe(202);
    expect(syncsOf(src.confluence!)).toBe(n + 1);
  });

  it("Drive: channel token = the source secret; the sync handshake queues nothing", async () => {
    const url = `/v1/hooks/knowledge/drive/${src.drive}`;
    const k = webhookSecret(t.ctx, src.drive!);
    const n = syncsOf(src.drive!);
    expect((await post(url, "", { "x-goog-channel-token": k, "x-goog-resource-state": "sync" })).json()).toMatchObject({ queued: false });
    expect((await post(url, "", { "x-goog-channel-token": k, "x-goog-resource-state": "change" })).statusCode).toBe(202);
    expect((await post(url, "", { "x-goog-channel-token": "nope", "x-goog-resource-state": "change" })).statusCode).toBe(401);
    expect(syncsOf(src.drive!)).toBe(n + 1);
  });
});

describe("Slack (through the Vixi AI Slack app's events endpoint)", () => {
  it("messages and membership changes in an indexed channel queue that org's source only", async () => {
    const n = syncsOf(src.slack!);
    expect(await slackKnowledgeEvent(t.ctx, { type: "message", channel: "C0OPS" }, orgId)).toBe(1);
    expect(await slackKnowledgeEvent(t.ctx, { type: "member_left_channel", channel: "C0GENERAL" }, orgId)).toBe(1);
    expect(await slackKnowledgeEvent(t.ctx, { type: "message", channel: "C0OTHER" }, orgId)).toBe(0);
    expect(await slackKnowledgeEvent(t.ctx, { type: "reaction_added", channel: "C0OPS" }, orgId)).toBe(0);
    expect(await slackKnowledgeEvent(t.ctx, { type: "message", channel: "C0OPS" }, "00000000-0000-4000-8000-000000000000")).toBe(0);
    expect(syncsOf(src.slack!)).toBe(n + 2);
  });
});

describe("registration", () => {
  it("Drive changes.watch is registered with the source URL + secret, stored, and renewed before it expires", async () => {
    kdeps(t.ctx).connectors = { ...kdeps(t.ctx).connectors, drive: undefined };
    const w = await registerWebhook(t.ctx, src.drive!);
    expect(drive.watches[0]).toMatchObject({ type: "web_hook", address: webhookUrl(t.ctx, "drive", src.drive!), token: webhookSecret(t.ctx, src.drive!) });
    expect(w).toMatchObject({ provider: "drive", state: { channelId: expect.stringContaining("tavix-"), resourceId: "res-1" } });
    t.ctx.env.KNOWLEDGE_WEBHOOKS = true;
    expect(await renewWebhooks(t.ctx)).toBe(0);
    clock.advance(7 * 86_400_000);
    expect(await renewWebhooks(t.ctx)).toBe(1);
    expect(ran().some((j) => j.name === "watch" && j.sourceId === src.drive)).toBe(true);
    expect(drive.watches.length).toBe(2);
    // A provider without a registration API is marked manual (the admin pastes the URL + secret).
    expect(await registerWebhook(t.ctx, src.confluence!)).toBeNull();
  });
});
