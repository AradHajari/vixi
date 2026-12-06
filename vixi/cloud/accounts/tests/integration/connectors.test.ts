import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as tokenTools } from "@/app/api/v1/connectors/[slug]/tools/route";
import { DELETE as deleteAccount, PATCH as renameAccount } from "@/app/api/v1/connectors/accounts/[id]/route";
import { GET as portalAccounts } from "@/app/api/v1/connectors/accounts/route";
import { GET as publicCatalog } from "@/app/api/v1/connectors/catalog/public/route";
import { GET as getPolicy, PUT as putPolicy } from "@/app/api/v1/connectors/policy/route";
import { GET as callback } from "@/app/api/connectors/oauth/callback/route";
import { GET as start } from "@/app/api/connectors/oauth/start/route";
import { GET as serviceToken } from "@/app/api/internal/connectors/[service]/token/route";
import { GET as getAgent } from "@/app/api/me/agent/route";
import { GET as accountStatus } from "@/app/v1/connectors/accounts/[id]/route";
import { POST as connections } from "@/app/v1/connectors/connections/route";
import { POST as execute } from "@/app/v1/connectors/execute/route";
import { GET as list } from "@/app/v1/connectors/route";
import { POST as schemas } from "@/app/v1/connectors/schemas/route";
import { POST as search } from "@/app/v1/connectors/search/route";
import { getDb } from "@/db";
import { auditEvent, connectorAccount, instance } from "@/db/schema/app";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { BASE, installFakes, resetDb, signUpVerified, type Harness } from "./helpers";

/**
 * App connections end to end: the agent's connector client (as hermes sends it) against the broker,
 * with a real OAuth provider and API (vixi/cloud/deploy/mock-oauth) in process.
 */

let mock: Server;
let mockUrl = "";
let h: Harness;

beforeAll(async () => {
  // @ts-expect-error -- plain ESM module without types
  const { start: startMock } = await import("../../../deploy/mock-oauth/server.mjs");
  mock = (await startMock(0)) as Server;
  mockUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`;
  process.env.CONNECTORS_MOCK_URL = mockUrl;
});

afterAll(async () => {
  delete process.env.CONNECTORS_MOCK_URL;
  await new Promise((r) => mock.close(r));
});

beforeEach(async () => {
  await resetDb();
  h = installFakes();
});

afterEach(() => {
  delete process.env.CONNECTOR_GITHUB_CLIENT_ID;
  delete process.env.CONNECTOR_GITHUB_CLIENT_SECRET;
});

// oxlint-disable-next-line no-explicit-any -- response bodies are read loosely and checked by matchers
type Json = Record<string, any>;
const body = async (res: Response): Promise<Json> => (await res.json()) as Json;
const mockState = async (): Promise<Json> => (await fetch(`${mockUrl}/_test/state`)).json() as Promise<Json>;
const ctx = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) });

/** A caller of the connector API: a browser session or a Bearer token. */
type Caller = (path: string, init?: { method?: string; json?: unknown }) => Request;

function bearer(token: string): Caller {
  return (path, init = {}) =>
    new Request(new URL(path, BASE), {
      method: init.method ?? (init.json === undefined ? "GET" : "POST"),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
    });
}

async function signedIn(email: string): Promise<{ as: Caller; userId: string }> {
  const { browser, userId } = await signUpVerified(h, email);
  return { as: (path, init) => browser.request(path, init), userId };
}

/** Open a connect link the way a browser would: start → provider consent → callback → done page. */
async function authorize(connectUrl: string, decision: "allow" | "deny" = "allow", user = "ada"): Promise<URL> {
  const toProvider = await start(new Request(connectUrl));
  expect(toProvider.status).toBe(302);
  const consent = new URL(toProvider.headers.get("location") ?? "");
  expect(consent.origin).toBe(mockUrl);
  expect(consent.searchParams.get("code_challenge_method")).toBe("S256");
  expect(consent.searchParams.get("redirect_uri")).toBe(`${BASE}/api/connectors/oauth/callback`);
  consent.searchParams.set("decision", decision);
  consent.searchParams.set("user", user);
  const back = await fetch(consent, { redirect: "manual" });
  expect(back.status).toBe(302);
  const done = await callback(new Request(back.headers.get("location") ?? ""));
  expect(done.status).toBe(302);
  return new URL(done.headers.get("location") ?? "");
}

const ask = (as: Caller, service = "mockapp", query = "") =>
  serviceToken(as(`/api/internal/connectors/${service}/token${query}`), ctx({ service }));

const run = (as: Caller, tool: string, args: Json = {}, extra: Json = {}) =>
  execute(as("/v1/connectors/execute", { json: { call: { connector: "mockapp", tool, arguments: args }, ...extra } }));

async function connectMock(as: Caller, extra: Json = {}): Promise<{ connectionId: string; done: URL }> {
  const res = await body(await connections(as("/v1/connectors/connections", { json: { connectors: ["mockapp"], ...extra } })));
  expect(res.summary).toEqual({ total: 1, active: 0, initiated: 1, failed: 0 });
  const [r] = res.results;
  const done = await authorize(r.connectUrl);
  return { connectionId: r.connectionId, done };
}

describe("app connections", () => {
  it("lists only the apps this deployment has credentials for", async () => {
    const { as } = await signedIn("cat@example.com");
    const apps = await body(await list(as("/v1/connectors")));
    expect(apps.items.map((i: Json) => i.connector)).toEqual(["mockapp"]);
    expect(apps.items[0]).toMatchObject({ enabled: true, connected: false, disabledTools: [] });
    expect(apps.nextCursor).toBeNull();

    process.env.CONNECTOR_GITHUB_CLIENT_ID = "gh-id";
    process.env.CONNECTOR_GITHUB_CLIENT_SECRET = "gh-secret";
    const catalog = await body(publicCatalog());
    expect(catalog.connectors.map((c: Json) => c.slug).sort()).toEqual(["github", "mockapp"]);
    expect(catalog.connectors[0]).toHaveProperty("logoUrl", null);

    const anon = await list(new Request(`${BASE}/v1/connectors`));
    expect(anon.status).toBe(401);
  });

  it("connects an app through the browser and runs its tools with refreshed, sealed tokens", async () => {
    const { as, userId } = await signedIn("flow@example.com");

    // The model calls a tool before the app is connected: the broker answers with a link.
    const first = await run(as, "MOCKAPP_LIST_NOTES", {}, { returnTo: "hermes-desktop", op: "op_1" });
    expect(first.status).toBe(409);
    const required = await body(first);
    expect(required).toMatchObject({ code: "CONNECTION_REQUIRED", connector: "mockapp" });
    expect(required.connectUrl).toMatch(`${BASE}/api/connectors/oauth/start?state=`);

    // The agent's watcher polls the account while the user is at the consent screen.
    const pending = await body(await accountStatus(as(`/v1/connectors/accounts/${required.connectionId}`), ctx({ id: required.connectionId })));
    expect(pending).toMatchObject({ connectionId: required.connectionId, connector: "mockapp", status: "pending" });

    const done = await authorize(required.connectUrl);
    expect(done.pathname).toBe("/connections/done");
    expect(Object.fromEntries(done.searchParams)).toMatchObject({ app: "mockapp", status: "connected", rt: "hermes-desktop", op: "op_1" });

    const active = await body(await accountStatus(as(`/v1/connectors/accounts/${required.connectionId}`), ctx({ id: required.connectionId })));
    expect(active).toMatchObject({ status: "active", label: "ada@mock.test", active: true });

    // Tokens are sealed at rest.
    const [row] = await getDb().select().from(connectorAccount).where(eq(connectorAccount.userId, userId));
    expect(row?.tokensEncrypted).toBeTruthy();
    expect(row?.tokensEncrypted).not.toContain("mock_");

    const created = await body(await run(as, "MOCKAPP_CREATE_NOTE", { text: "buy milk" }));
    expect(created.result).toMatchObject({ connector: "mockapp", tool: "MOCKAPP_CREATE_NOTE", account: null });
    expect(JSON.stringify(created.result.data)).toContain("buy milk");

    // The provider stops accepting the access token: the broker refreshes once and retries.
    await fetch(`${mockUrl}/_test/expire-access`, { method: "POST" });
    const listed = await body(await run(as, "MOCKAPP_LIST_NOTES"));
    expect(JSON.stringify(listed.result.data)).toContain("buy milk");
    expect((await mockState()).refreshes).toBe(1);

    // A retried call (same idempotency key) gets the first answer and is not sent twice.
    const retried = () =>
      execute(
        new Request(`${BASE}/v1/connectors/execute`, {
          method: "POST",
          headers: { ...Object.fromEntries(as("/x").headers), "content-type": "application/json", "x-idempotency-key": "retry-key-0001" },
          body: JSON.stringify({ call: { connector: "mockapp", tool: "MOCKAPP_CREATE_NOTE", arguments: { text: "once" } } }),
        }),
      );
    const [r1, r2] = await Promise.all([retried(), retried()]);
    expect(await body(r1)).toEqual(await body(r2));
    const notes = await body(await run(as, "MOCKAPP_LIST_NOTES"));
    expect(JSON.stringify(notes.result.data).match(/"once"/g)).toHaveLength(1);

    // Bad arguments never reach the provider.
    const bad = await run(as, "MOCKAPP_CREATE_NOTE", {});
    expect(bad.status).toBe(422);
    expect(await body(bad)).toMatchObject({ code: "INVALID_ARGUMENTS" });
    const unknown = await run(as, "MOCKAPP_DROP_TABLES");
    expect(unknown.status).toBe(404);
    expect(await body(unknown)).toMatchObject({ code: "TOOL_NOT_FOUND" });

    // Connecting again answers `active` without a new link.
    const again = await body(await connections(as("/v1/connectors/connections", { json: { connectors: ["mockapp"] } })));
    expect(again.results[0]).toMatchObject({ status: "active", connectionId: required.connectionId });

    const apps = await body(await list(as("/v1/connectors")));
    expect(apps.items[0]).toMatchObject({ connector: "mockapp", connected: true, connectionStatus: "active" });
  });

  it("uses a link once, reports a declined consent, and never leaves the done page for an unknown target", async () => {
    const { as } = await signedIn("once@example.com");
    const res = await body(await connections(as("/v1/connectors/connections", { json: { connectors: ["mockapp"], returnTo: "portal" } })));
    const link = res.results[0].connectUrl as string;
    const declined = await authorize(link, "deny");
    expect(declined.searchParams.get("status")).toBe("failed");
    expect(declined.searchParams.get("reason")).toMatch(/did not allow/);
    const account = await body(await accountStatus(as(`/v1/connectors/accounts/${res.results[0].connectionId}`), ctx({ id: res.results[0].connectionId })));
    expect(account.status).toBe("failed");

    const reused = await start(new Request(link));
    const to = new URL(reused.headers.get("location") ?? "");
    expect(to.origin).toBe(BASE);
    expect(to.searchParams.get("status")).toBe("failed");

    const forged = await callback(new Request(`${BASE}/api/connectors/oauth/callback?state=nope&code=x`));
    expect(new URL(forged.headers.get("location") ?? "").searchParams.get("status")).toBe("failed");

    const body2 = await connections(as("/v1/connectors/connections", { json: { connectors: ["mockapp"], returnTo: "https://evil.test" } }));
    expect(body2.status).toBe(400);
  });

  it("serves the cloud agent with its instance token and keeps every user's accounts apart", async () => {
    const owner = await signedIn("owner@example.com");
    const other = await signedIn("other@example.com");
    const token = randomToken("vxi_");
    await getAgent(owner.as("/api/me/agent"));
    await getDb().update(instance).set({ instanceTokenHash: sha256Hex(token) }).where(eq(instance.userId, owner.userId));
    const agent = bearer(token);

    const { connectionId } = await connectMock(agent);
    const whoami = await body(await run(agent, "MOCKAPP_WHOAMI"));
    expect(whoami.result.data).toMatchObject({ email: "ada@mock.test" });
    // The owner's browser sees the same account.
    expect((await body(await portalAccounts(owner.as("/api/v1/connectors/accounts")))).accounts).toHaveLength(1);

    // Another user cannot see, rename, delete or use it.
    const peek = await accountStatus(other.as(`/v1/connectors/accounts/${connectionId}`), ctx({ id: connectionId }));
    expect(peek.status).toBe(404);
    expect(await body(peek)).toMatchObject({ error: "connection_not_found" });
    expect((await deleteAccount(other.as(`/api/v1/connectors/accounts/${connectionId}`, { method: "DELETE" }), ctx({ id: connectionId }))).status).toBe(404);
    const theirs = await run(other.as, "MOCKAPP_WHOAMI");
    expect(theirs.status).toBe(409);
    expect(await body(theirs)).toMatchObject({ code: "CONNECTION_REQUIRED" });

    expect((await run(bearer("vxi_wrong"), "MOCKAPP_WHOAMI")).status).toBe(401);
  });

  it("chooses between two accounts by name", async () => {
    const { as } = await signedIn("two@example.com");
    const ada = await connectMock(as);
    const res = await body(await connections(as("/v1/connectors/connections", { json: { connectors: ["mockapp"], alias: "work", reinitiate: true } })));
    expect(res.results[0]).toMatchObject({ status: "initiated", alias: "work" });
    await authorize(res.results[0].connectUrl, "allow", "grace");

    const renamed = await body(await renameAccount(as(`/api/v1/connectors/accounts/${ada.connectionId}`, { method: "PATCH", json: { alias: "home" } }), ctx({ id: ada.connectionId })));
    expect(renamed.alias).toBe("home");
    const clash = await renameAccount(as(`/api/v1/connectors/accounts/${ada.connectionId}`, { method: "PATCH", json: { alias: "work" } }), ctx({ id: ada.connectionId }));
    expect(clash.status).toBe(409);

    const home = await body(await run(as, "MOCKAPP_WHOAMI", { connector_alias: "home" }));
    expect(home.result).toMatchObject({ account: "home", data: { email: "ada@mock.test" } });
    const work = await body(await run(as, "MOCKAPP_WHOAMI", { connector_alias: "work" }));
    expect(work.result).toMatchObject({ account: "work", data: { email: "grace@mock.test" } });
    const nobody = await run(as, "MOCKAPP_WHOAMI", { connector_alias: "school" });
    expect(nobody.status).toBe(422);
    expect(await body(nobody)).toMatchObject({ code: "ALIAS_UNKNOWN", details: { kind: "account_choice" } });
  });

  it("applies the user's rules to search, schemas and execution", async () => {
    const { as } = await signedIn("rules@example.com");
    await connectMock(as);

    const found = await body(await search(as("/v1/connectors/search", { json: { queries: [{ useCase: "write a note in the mock app" }] } })));
    expect(found.results[0].tools).toContain("MOCKAPP_CREATE_NOTE");
    expect(found.schemas.MOCKAPP_CREATE_NOTE.inputSchema.properties).toHaveProperty("connector_alias");
    expect(found.connections).toEqual([expect.objectContaining({ connector: "mockapp", connected: true })]);

    const policy = await body(await getPolicy(as("/api/v1/connectors/policy")));
    expect(policy.effective.mode).toBe("unrestricted");
    const saved = await body(
      await putPolicy(as("/api/v1/connectors/policy", { method: "PUT", json: { scope: "member", tools: { mockapp: ["MOCKAPP_CREATE_NOTE"] }, expectedRevision: policy.layers[0]?.revision ?? "initial" } })),
    );
    expect(saved.revision).toBeTruthy();
    const stale = await putPolicy(as("/api/v1/connectors/policy", { method: "PUT", json: { scope: "member", disabledConnectors: ["mockapp"], expectedRevision: "initial" } }));
    expect(stale.status).toBe(409);

    const blocked = await run(as, "MOCKAPP_CREATE_NOTE", { text: "x" });
    expect(blocked.status).toBe(403);
    expect(await body(blocked)).toMatchObject({ code: "TOOL_NOT_ALLOWED" });
    const sch = await body(await schemas(as("/v1/connectors/schemas", { json: { tools: ["MOCKAPP_CREATE_NOTE", "MOCKAPP_WHOAMI"] } })));
    expect(Object.keys(sch.schemas)).toEqual(["MOCKAPP_WHOAMI"]);
    expect(sch.notFound).toEqual(["MOCKAPP_CREATE_NOTE"]);
    expect((await body(await list(as("/v1/connectors")))).items[0].disabledTools).toEqual(["MOCKAPP_CREATE_NOTE"]);

    const tools = await tokenTools(as("/api/v1/connectors/mockapp/tools"), ctx({ slug: "mockapp" }));
    const etag = tools.headers.get("etag") ?? "";
    expect((await body(tools)).tools.map((t: Json) => t.slug)).toContain("MOCKAPP_WHOAMI");
    const cached = await tokenTools(
      new Request(`${BASE}/api/v1/connectors/mockapp/tools`, { headers: { ...Object.fromEntries(as("/x").headers), "if-none-match": etag } }),
      ctx({ slug: "mockapp" }),
    );
    expect(cached.status).toBe(304);
  });

  it("asks for a reconnect when the grant is revoked, and revokes it at the provider on disconnect", async () => {
    const { as } = await signedIn("rev@example.com");
    const { connectionId } = await connectMock(as);

    await fetch(`${mockUrl}/_test/revoke-all`, { method: "POST" });
    const lapsed = await run(as, "MOCKAPP_WHOAMI");
    expect(lapsed.status).toBe(409);
    const expired = await body(lapsed);
    expect(expired).toMatchObject({ code: "CONNECTION_EXPIRED", connectionId });
    const status = await body(await accountStatus(as(`/v1/connectors/accounts/${connectionId}`), ctx({ id: connectionId })));
    expect(status.status).toBe("expired");

    // Reconnecting through the link repairs the same account.
    const done = await authorize(expired.connectUrl);
    expect(done.searchParams.get("status")).toBe("connected");
    expect((await run(as, "MOCKAPP_WHOAMI")).status).toBe(200);

    const before = (await mockState()).revocations;
    const removed = await body(await deleteAccount(as(`/api/v1/connectors/accounts/${connectionId}`, { method: "DELETE" }), ctx({ id: connectionId })));
    expect(removed).toEqual({ connectionId, connector: "mockapp", status: "removed" });
    expect((await mockState()).revocations).toBe(before + 1);
    expect((await body(await portalAccounts(as("/api/v1/connectors/accounts")))).accounts).toEqual([]);
  });

  it("hands the agent's own tools a fresh token, honouring rules, with an audit trail", async () => {
    const owner = await signedIn("tok@example.com");
    const token = randomToken("vxi_");
    await getAgent(owner.as("/api/me/agent"));
    await getDb().update(instance).set({ instanceTokenHash: sha256Hex(token) }).where(eq(instance.userId, owner.userId));
    const agent = bearer(token);

    expect((await ask(agent)).status).toBe(404);
    expect((await ask(agent, "caldav")).status).toBe(404);
    // A browser session cannot read tokens.
    expect((await ask(owner.as)).status).toBe(401);

    const { connectionId } = await connectMock(agent);
    const res = await ask(agent);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const issued = await body(res);
    expect(issued).toMatchObject({ account: "ada@mock.test" });
    expect(issued.expires_at).toBeGreaterThan(Date.now() / 1000);
    // The token works at the provider.
    const me = await fetch(`${mockUrl}/api/me`, { headers: { authorization: `Bearer ${issued.access_token}` } });
    expect(await me.json()).toMatchObject({ email: "ada@mock.test" });

    const audit = await getDb().select().from(auditEvent).where(eq(auditEvent.userId, owner.userId));
    const entry = audit.find((a) => a.action === "connector.token");
    expect(entry?.data).toEqual({ service: "mockapp", connectionId, via: "instance" });
    expect(JSON.stringify(audit)).not.toContain(issued.access_token);

    expect((await ask(agent, "mockapp", "?account=nobody")).status).toBe(404);

    // Missing permission or a lapsed grant: reconnect (409).
    await getDb().update(connectorAccount).set({ scopes: ["profile"] }).where(eq(connectorAccount.id, connectionId));
    expect(await body(await ask(agent))).toMatchObject({ error: "reconnect_required" });
    await getDb().update(connectorAccount).set({ scopes: ["profile", "notes"], status: "expired" }).where(eq(connectorAccount.id, connectionId));
    expect((await ask(agent)).status).toBe(409);
    await getDb().update(connectorAccount).set({ status: "active" }).where(eq(connectorAccount.id, connectionId));

    // Turned off in the rules: 403, not a fallback.
    await putPolicy(owner.as("/api/v1/connectors/policy", { method: "PUT", json: { scope: "member", disabledConnectors: ["mockapp"] } }));
    expect(await body(await ask(agent))).toMatchObject({ error: "connector_disabled" });
  });
});
