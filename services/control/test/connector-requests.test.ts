// W5 connector request hub: user + instance create (one row per user and service), own list, admin counts, catalogue fields.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { audit, connectorRequests } from "../src/db/schema";
import { catalogMatch, requestNotify, sweepAvailableRequests } from "../src/routes/connector-requests";
import { LogTransport } from "../src/services/email";
import { instHeaders, instanceToken, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp({ env: { ADMIN_EMAILS: "alex@example.com" } }); });
afterAll(async () => { await t?.close(); });

describe("connector requests", () => {
  it("creates once per user and service, lists own, instance can file one, admin sees counts", async () => {
    const u = await signup(t);
    const post = (payload: Record<string, unknown>, headers: Record<string, string> = u.headers) => t.app.inject({ method: "POST", url: "/v1/connector-requests", headers, payload });
    const a = await post({ service: "Air Canada", reason: "check my flights" });
    expect(a.statusCode, a.body).toBe(201);
    expect(a.json()).toMatchObject({ service: "air canada", reason: "check my flights", status: "requested", url: null });
    const again = await post({ service: "air  canada", url: "https://aircanada.com", reason: "again" });
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(a.json().id);
    expect((await post({ service: "", reason: "x" })).statusCode).toBe(400);
    expect((await post({ service: "x", reason: "y", url: "not a url" })).statusCode).toBe(400);
    expect((await post({ service: "x", reason: "y" }, {})).statusCode).toBe(401);
    // the user's instance files one through the internal route (the `connectors` tool)
    t.clock.advance(1000); // newest first: a later request must carry a later createdAt on the fake clock
    const inst = instHeaders(instanceToken(t, u.auth.user.id));
    const fromInstance = await t.app.inject({ method: "POST", url: "/internal/instance/connector-requests", headers: inst, payload: { service: "Porter", reason: "book trains" } });
    expect(fromInstance.statusCode, fromInstance.body).toBe(201);
    const mine = (await t.app.inject({ method: "GET", url: "/v1/connector-requests", headers: u.headers })).json();
    expect(mine.map((r: { service: string }) => r.service)).toEqual(["porter", "air canada"]);
    // a second user asking for the same service counts as another vote
    const v = await signup(t);
    expect((await post({ service: "AIR CANADA", reason: "miles" }, v.headers)).statusCode).toBe(201);
    expect((await t.app.inject({ method: "GET", url: "/v1/admin/connector-requests", headers: u.headers })).statusCode).toBe(403);
    const admin = await signup(t, { email: "alex@example.com" });
    const counts = (await t.app.inject({ method: "GET", url: "/v1/admin/connector-requests", headers: admin.headers })).json();
    expect(counts[0]).toMatchObject({ service: "air canada", votes: 2, latestReason: "miles", status: "requested" });
    expect(counts.map((c: { service: string }) => c.service)).toEqual(["air canada", "porter"]);
  });

  it("matches catalog names, tells the instance whether Vixi will email, and the sweep notifies once", async () => {
    expect(catalogMatch(t.ctx, "Duffel")?.id).toBe("duffel");
    expect(catalogMatch(t.ctx, "custom-api")?.id).toBe("custom_api");
    expect(catalogMatch(t.ctx, "bear")).toBeNull();
    const u = await signup(t);
    const inst = instHeaders(instanceToken(t, u.auth.user.id));
    const filed = await t.app.inject({ method: "POST", url: "/internal/instance/connector-requests", headers: inst, payload: { service: "Duffel", reason: "flights" } });
    expect(filed.json()).toMatchObject({ service: "duffel", status: "requested", notify: "email" });
    await t.app.inject({ method: "POST", url: "/internal/instance/connector-requests", headers: inst, payload: { service: "Bear", reason: "notes" } });
    const before = t.email.notices.length;
    expect(await sweepAvailableRequests(t.ctx)).toBeGreaterThanOrEqual(1);
    const mine = await t.ctx.db.select().from(connectorRequests).where(eq(connectorRequests.userId, u.auth.user.id));
    expect(Object.fromEntries(mine.map((r) => [r.service, r.status]))).toEqual({ duffel: "available", bear: "requested" });
    const sent = t.email.notices.slice(before).filter((n) => n.to === u.email);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "connector_available", subject: "Connect Duffel in Vixi" });
    expect(sent[0]!.url).toMatch(/\/app\/connections\?connect=duffel$/);
    await sweepAvailableRequests(t.ctx);
    expect(t.email.notices.slice(before).filter((n) => n.to === u.email)).toHaveLength(1);
  });

  it("promises email only when a real email provider is configured (the log transport sends nothing)", () => {
    expect(requestNotify(t.ctx)).toBe("email");
    expect(requestNotify({ email: new LogTransport({ info: () => {} }) })).toBeNull();
  });

  it("custom_api values are validated (https base URL, header template with {secret} once)", async () => {
    const u = await signup(t);
    const complete = (values: Record<string, string>) => t.app.inject({ method: "POST", url: "/v1/connections/custom_api/complete", headers: u.headers, payload: { values } });
    const good = { name: "Weather", base_url: "https://api.weather.test/v1/", header: "X-API-Key: {secret}", api_key: "abc123def456" };
    expect((await complete({ ...good, base_url: "http://api.weather.test" })).statusCode).toBe(400);
    expect((await complete({ ...good, header: "Authorization: Bearer token" })).statusCode).toBe(400);
    expect((await complete({ ...good, header: "{secret} {secret}" })).statusCode).toBe(400);
    const ok = await complete(good);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ id: "custom_api", state: "connected", account: "Weather" });
    // the instance reads every custom API as `apis`, the newest also as plain fields, with the base URL normalised
    const inst = instHeaders(instanceToken(t, u.auth.user.id));
    const v = (await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:custom_api", headers: inst })).json();
    expect(v.values.base_url).toBe("https://api.weather.test/v1");
    expect(JSON.parse(v.values.apis)).toEqual([{ name: "Weather", base_url: "https://api.weather.test/v1", header: "X-API-Key: {secret}", api_key: "abc123def456" }]);
  });

  it("Connect on Custom API: name, base URL and header are plain text (catalog), the key masked; a name with spaces is accepted", async () => {
    const u = await signup(t);
    const start = await t.app.inject({ method: "POST", url: "/v1/connections/custom_api/start", headers: u.headers, payload: {} });
    expect(start.statusCode, start.body).toBe(200);
    const requestId = start.json().requestId as string;
    const reqs = (await t.app.inject({ method: "GET", url: "/v1/credential-requests?status=pending", headers: u.headers })).json() as Array<{ id: string; fields: Array<{ name: string; secret: boolean }> }>;
    const flags = Object.fromEntries(reqs.find((r) => r.id === requestId)!.fields.map((f) => [f.name, f.secret]));
    expect(flags).toEqual({ name: false, base_url: false, header: false, api_key: true });
    const r = await t.app.inject({ method: "POST", url: `/v1/credential-requests/${requestId}/fulfil`, headers: u.headers,
      payload: { values: { name: "My API", base_url: "https://api.example.com/v1", header: "Authorization: Bearer {secret}", api_key: "sk-abc123def456" } } });
    expect(r.statusCode, r.body).toBeLessThan(300);
    const conn = (await t.app.inject({ method: "GET", url: "/v1/connections", headers: u.headers })).json() as Array<{ id: string; state: string; account?: string | null }>;
    expect(conn.find((c) => c.id === "custom_api")).toMatchObject({ state: "connected", account: "My API" });
  });

  it("closing a Connections sheet the person opened logs no ask or decline; an agent's ask still logs both", async () => {
    const u = await signup(t);
    const actions = async () => (await t.ctx.db.select().from(audit).where(eq(audit.userId, u.auth.user.id))).map((a) => a.action);
    const start = await t.app.inject({ method: "POST", url: "/v1/connections/custom_api/start", headers: u.headers, payload: {} });
    const own = start.json().requestId as string;
    expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${own}/decline`, headers: u.headers })).statusCode).toBe(204);
    expect(await actions()).not.toEqual(expect.arrayContaining(["credential_request.create"]));
    expect(await actions()).not.toEqual(expect.arrayContaining(["credential_request.decline"]));
    const inst = instHeaders(instanceToken(t, u.auth.user.id));
    const asked = await t.app.inject({ method: "POST", url: "/internal/instance/credential-requests", headers: inst,
      payload: { kind: "site_login", origin: "https://shop.example.com", service: "shop", fields: [{ name: "username", label: "Email", secret: false }], reason: "Sign in to shop", scope: "x" } });
    expect(asked.statusCode, asked.body).toBeLessThan(300);
    expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${asked.json().id}/decline`, headers: u.headers })).statusCode).toBe(204);
    expect(await actions()).toEqual(expect.arrayContaining(["credential_request.create", "credential_request.decline"]));
  });
});
