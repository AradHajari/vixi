// W3.6 connections, OAuth, Codex device code, Claude Code paste token, secrets, coding engine, settings.
import { CONNECTIONS, DEFAULT_SETTINGS } from "@hermes/protocol";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { audit, connections as connectionsTable, connectionFlows, devices, settings as settingsTable } from "../src/db/schema";
import { loadEnv } from "../src/env";
import { expireConnectionFlows, grantedScopes, missingScopes } from "../src/services/connections";
import { signAccess } from "../src/lib/auth";
import { sha256 } from "../src/lib/crypto";
import { grantPlan, instanceToken, instHeaders, json, makeApp, signup, TEST_SECRETS, type TestApp } from "./helpers";

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const fakeJwt = (claims: object) => `${b64({ alg: "none" })}.${b64(claims)}.sig`;
const ACCESS = fakeJwt({ "https://api.openai.com/profile": { email: "coder@example.com" }, "https://api.openai.com/auth": { chatgpt_plan_type: "plus", chatgpt_account_id: "acct_1" } });

const SLACK_SCOPES = CONNECTIONS.find((c) => c.id === "slack")!.access!.find((a) => a.id === "slack_read")!.scopes;
const TEST_ENV_MIN = { DATABASE_URL: "postgres://x/y", REDIS_URL: "redis://x", ...TEST_SECRETS };
let slackGrant = "chat:write";
let codexApproved = false;
let spotifyRevoked = false;
let githubDown = false;
let githubToken = "gho_token";
let t: TestApp;
beforeAll(async () => {
  t = await makeApp({
    env: { MAX_AWAKE_INSTANCES: "100", SLACK_CLIENT_ID: "sl-id", SLACK_CLIENT_SECRET: "sl-secret", GITHUB_CLIENT_ID: "gh-id", GITHUB_CLIENT_SECRET: "gh-secret", SPOTIFY_CLIENT_ID: "sp-id", SPOTIFY_CLIENT_SECRET: "sp-secret", CODEX_ISSUER: "https://auth.fake-openai.test" },
    fetch: async (url, init) => {
      if (url === "https://auth.fake-openai.test/api/accounts/deviceauth/usercode") {
        expect(JSON.parse(String(init.body))).toEqual({ client_id: "app_EMoamEEZ73f0CkXaXp7hrann" });
        return json(200, { user_code: "ABCD-1234", device_auth_id: "dev-auth-1", interval: "5", expires_in: 900 });
      }
      if (url === "https://auth.fake-openai.test/api/accounts/deviceauth/token") {
        return codexApproved ? json(200, { authorization_code: "auth-code", code_verifier: "verifier" }) : json(403, { error: "authorization_pending" });
      }
      if (url === "https://auth.fake-openai.test/oauth/token") {
        const p = new URLSearchParams(String(init.body));
        expect(p.get("redirect_uri")).toBe("https://auth.fake-openai.test/deviceauth/callback");
        expect(p.get("code_verifier")).toBe("verifier");
        return json(200, { access_token: ACCESS, refresh_token: "codex-refresh", id_token: "codex-id" });
      }
      if (url === "https://github.com/login/oauth/access_token") {
        const p = new URLSearchParams(String(init.body));
        if (p.get("code") !== "good-code" || !p.get("code_verifier")) return json(400, { error: "bad_verification_code" });
        return json(200, { access_token: githubToken, scope: "repo,read:user", token_type: "bearer" });
      }
      if (url === "https://api.github.com/user") return json(200, { login: "octo-alex" });
      if (url === "https://api.github.com/applications/gh-id/token" && init.method === "DELETE") {
        if (githubDown) throw new Error("connect ECONNREFUSED");
        return new Response(null, { status: 204 });
      }
      if (url === "https://slack.com/api/oauth.v2.access") return json(200, { ok: true, scope: "", authed_user: { id: "U1", scope: slackGrant, access_token: "xoxp-user", token_type: "user" }, team: { id: "T1", name: "Alex Hermes" } });
      if (url === "https://accounts.spotify.com/api/token") {
        const p = new URLSearchParams(String(init.body));
        if (p.get("grant_type") === "authorization_code") return json(200, { access_token: "sp-access-1", refresh_token: "sp-refresh", expires_in: 3600, token_type: "Bearer" });
        if (p.get("grant_type") === "refresh_token" && p.get("refresh_token") === "sp-refresh") {
          if (spotifyRevoked) return json(400, { error: "invalid_grant" });
          return json(200, { access_token: "sp-access-2", expires_in: 3600, token_type: "Bearer" });
        }
        return json(400, { error: "invalid_request" });
      }
      return json(404, {});
    },
  });
});
afterAll(async () => { await t?.close(); });

const conn = async (h: Record<string, string>, id: string) => ((await t.app.inject({ method: "GET", url: "/v1/connections", headers: h })).json() as Array<{ id: string; state: string; account?: string; configured: boolean }>).find((c) => c.id === id)!;

describe("registry", () => {
  it("lists every def from connections.json with state and configured flag", async () => {
    const s = await signup(t);
    const list = (await t.app.inject({ method: "GET", url: "/v1/connections", headers: s.headers })).json();
    expect(list.map((c: { id: string }) => c.id)).toEqual(CONNECTIONS.map((c) => c.id));
    const byId = Object.fromEntries(list.map((c: { id: string }) => [c.id, c]));
    expect(byId.google).toMatchObject({ kind: "oauth", state: "not_connected", configured: false });
    expect(byId.github.configured).toBe(true);
    expect(byId.codex).toMatchObject({ kind: "device_code", configured: true });
    expect(byId.telegram).toMatchObject({ kind: "telegram_bot", configured: true });
    expect(byId.telegram.fields).toBeUndefined();
    expect(byId.whatsapp).toMatchObject({ kind: "qr_link", configured: true, state: "not_connected" });
    expect(byId.signal).toMatchObject({ kind: "qr_link", configured: false });
  });
});

describe("oauth", () => {
  it("unconfigured providers return 501 in plain words (no internal task ids)", async () => {
    const s = await signup(t);
    const r = await t.app.inject({ method: "POST", url: "/v1/connections/google/start", headers: s.headers, payload: {} });
    expect(r.statusCode).toBe(501);
    expect(r.json().error).toMatchObject({ code: "not_configured" });
    expect(r.json().error.message).toBe("Google isn't available on this Vixi AI server yet.");
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/microsoft/start", headers: s.headers, payload: {} })).json().error.message).not.toMatch(/\bG-\d|Part G/);
  });
  it("auth-code + PKCE start/callback stores tokens in the vault", async () => {
    const s = await signup(t);
    const r = await t.app.inject({ method: "POST", url: "/v1/connections/github/start", headers: s.headers, payload: {} });
    expect(r.json().kind).toBe("oauth");
    const u = new URL(r.json().url);
    expect(u.origin + u.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(u.searchParams.get("client_id")).toBe("gh-id");
    expect(u.searchParams.get("scope")).toBe("read:user"); // read-only first; private repos are asked for when needed
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("redirect_uri")).toBe("https://api.test/v1/oauth/callback/github");
    // "Connecting…" is the client's own while its dialog is open: the stored card keeps its state.
    expect((await conn(s.headers, "github")).state).toBe("not_connected");
    const state = u.searchParams.get("state")!;
    const bad = await t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?code=good-code&state=wrong` });
    expect(bad.statusCode).toBe(400);
    const cb = await t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?code=good-code&state=${state}` });
    expect(cb.statusCode).toBe(200);
    expect(cb.headers["content-type"]).toContain("text/html");
    expect(cb.body).toContain("GitHub connected");
    // Security audit 2026-11-11: the page names the (masked) Vixi account that was linked, and the owner is told.
    expect(cb.body).toContain(`now linked to the Vixi account ${s.email.slice(0, 2)}***@`);
    expect(cb.body).not.toContain(s.email);
    await vi.waitFor(() => expect(t.email.notices.some((n) => n.to === s.email && n.kind === "connection_connected" && n.subject === "GitHub connected")).toBe(true));
    expect(await conn(s.headers, "github")).toMatchObject({ state: "connected", account: "octo-alex" });
    const replay = await t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?code=good-code&state=${state}` });
    expect(replay.statusCode).toBe(400);
    const tok = instanceToken(t, s.auth.user.id);
    const v = await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:github", headers: instHeaders(tok) });
    expect(v.json().values.access_token).toBe("gho_token");
    expect(t.logs.join("")).not.toContain("good-code");
  });
});

describe("slack user token", () => {
  it("stores the nested authed_user token as access_token and labels the workspace", async () => {
    const s = await signup(t);
    const st = await t.app.inject({ method: "POST", url: "/v1/connections/slack/start", headers: s.headers, payload: {} });
    const u = new URL(st.json().url);
    expect(u.searchParams.get("user_scope")).toBe(SLACK_SCOPES.join(","));
    expect((await t.app.inject({ method: "GET", url: `/v1/oauth/callback/slack?code=c&state=${u.searchParams.get("state")}` })).statusCode).toBe(200);
    // The fake grant has only chat:write: read access shows as off (neutral "some access off"), never "reconnect".
    const c = await conn(s.headers, "slack") as unknown as { state: string; account: string; needsReconnect?: boolean; limited?: boolean; access?: unknown };
    expect(c).toMatchObject({ state: "connected", account: "Alex Hermes", limited: true });
    expect(c.access).toEqual([{ id: "slack_read", on: false, write: false }, { id: "slack_send", on: true, write: true }]);
    expect(c.needsReconnect).toBeUndefined();
    const v = await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:slack", headers: instHeaders(instanceToken(t, s.auth.user.id)) });
    expect(v.json().values.access_token).toBe("xoxp-user");
  });
});

describe("granted scopes", () => {
  it("a full grant needs no reconnect; GitHub's comma list counts", async () => {
    slackGrant = SLACK_SCOPES.join(",");
    try {
      const s = await signup(t);
      const st = await t.app.inject({ method: "POST", url: "/v1/connections/slack/start", headers: s.headers, payload: {} });
      await t.app.inject({ method: "GET", url: `/v1/oauth/callback/slack?code=c&state=${new URL(st.json().url).searchParams.get("state")}` });
      const c = await conn(s.headers, "slack") as unknown as Record<string, unknown>;
      expect(c.state).toBe("connected");
      expect(c.limited).toBeUndefined();
      expect(c.access).toEqual([{ id: "slack_read", on: true, write: false }, { id: "slack_send", on: false, write: true }]);
    } finally { slackGrant = "chat:write"; }
  });
  it("older connections without recorded scopes are read once from the stored token", async () => {
    const s = await signup(t);
    const st = await t.app.inject({ method: "POST", url: "/v1/connections/slack/start", headers: s.headers, payload: {} });
    await t.app.inject({ method: "GET", url: `/v1/oauth/callback/slack?code=c&state=${new URL(st.json().url).searchParams.get("state")}` });
    await t.ctx.db.update(connectionsTable).set({ scopes: null }).where(eq(connectionsTable.userId, s.auth.user.id));
    expect((await conn(s.headers, "slack") as unknown as Record<string, unknown>).limited).toBe(true);
    const [row] = await t.ctx.db.select().from(connectionsTable).where(eq(connectionsTable.userId, s.auth.user.id));
    expect(row!.scopes).toEqual(["chat:write"]);
  });
  it("normalizes Google/Microsoft scope URLs", () => {
    expect(grantedScopes({ scope: "openid https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/userinfo.email" })).toEqual(["gmail.modify", "openid", "userinfo.email"]);
  });
});

describe("TST-conn0-w-004: the instance reports a rejected credential", () => {
  it("a connected card turns into needs_attention; nothing else changes", async () => {
    const s = await signup(t);
    const u = new URL((await t.app.inject({ method: "POST", url: "/v1/connections/github/start", headers: s.headers, payload: {} })).json().url);
    await t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?code=good-code&state=${u.searchParams.get("state")}` });
    const h = instHeaders(instanceToken(t, s.auth.user.id));
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/connections/github/auth-failed", headers: h, payload: {} })).json()).toEqual({ state: "needs_attention" });
    expect(await conn(s.headers, "github")).toMatchObject({ state: "needs_attention", account: "octo-alex" });
    // a connection the user never connected is left alone, and unknown / device-only ones are refused
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/connections/spotify/auth-failed", headers: h, payload: {} })).json()).toEqual({ state: "not_connected" });
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/connections/computers/auth-failed", headers: h, payload: {} })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/connections/github/auth-failed", headers: s.headers, payload: {} })).statusCode).toBe(401);
  });
});

const lastAudit = async (userId: string, action: string) =>
  (await t.ctx.db.select().from(audit).where(eq(audit.userId, userId))).filter((r) => r.action === action).at(-1);
async function connectGithub(h: Record<string, string>) {
  const u = new URL((await t.app.inject({ method: "POST", url: "/v1/connections/github/start", headers: h, payload: {} })).json().url);
  return t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?code=good-code&state=${u.searchParams.get("state")}` });
}
const githubRevokes = (from: number) => t.fetchCalls.slice(from).filter((c) => c.url.startsWith("https://api.github.com/applications/"));

describe("TST-CONN-003 / BUG-CONN-3: disconnect revokes only this token at GitHub", () => {
  it("calls DELETE …/token (never …/grant) and audits the outcome; a provider that is down still disconnects", async () => {
    const s = await signup(t);
    await connectGithub(s.headers);
    const before = t.fetchCalls.length;
    expect((await t.app.inject({ method: "DELETE", url: "/v1/connections/github", headers: s.headers })).statusCode).toBe(204);
    const calls = githubRevokes(before);
    expect(calls.map((c) => c.url)).toEqual(["https://api.github.com/applications/gh-id/token"]);
    expect(calls[0]!.init.method).toBe("DELETE");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ access_token: "gho_token" });
    expect((await conn(s.headers, "github")).state).toBe("not_connected");
    expect((await lastAudit(s.auth.user.id, "connection.disconnect"))?.meta).toEqual({ revoke: "revoked" });

    githubDown = true;
    try {
      await connectGithub(s.headers);
      expect((await t.app.inject({ method: "DELETE", url: "/v1/connections/github", headers: s.headers })).statusCode).toBe(204);
      expect((await conn(s.headers, "github")).state).toBe("not_connected");
      expect((await lastAudit(s.auth.user.id, "connection.disconnect"))?.meta).toEqual({ revoke: "failed" });
    } finally { githubDown = false; }
  });
  it("a reconnect that brings a new token revokes the replaced one (per token)", async () => {
    const s = await signup(t);
    await connectGithub(s.headers);
    githubToken = "gho_token_2";
    try {
      const before = t.fetchCalls.length;
      await connectGithub(s.headers);
      const calls = githubRevokes(before);
      expect(calls).toHaveLength(1);
      expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ access_token: "gho_token" });
      const v = await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:github", headers: instHeaders(instanceToken(t, s.auth.user.id)) });
      expect(v.json().values.access_token).toBe("gho_token_2");
      // the same token again (GitHub can return it) is not revoked
      const again = t.fetchCalls.length;
      await connectGithub(s.headers);
      expect(githubRevokes(again)).toHaveLength(0);
    } finally { githubToken = "gho_token"; }
  });
});

describe("UX-CONN-15: deleting a connection's credential in Saved credentials is a full disconnect", () => {
  it("revokes before the item is gone, disconnects the card and audits both", async () => {
    const s = await signup(t);
    await connectGithub(s.headers);
    const items = (await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json() as Array<{ id: string; service: string }>;
    const item = items.find((i) => i.service === "github")!;
    const before = t.fetchCalls.length;
    expect((await t.app.inject({ method: "DELETE", url: `/v1/vault/${item.id}`, headers: s.headers })).statusCode).toBe(204);
    expect(githubRevokes(before).map((c) => JSON.parse(String(c.init.body)))).toEqual([{ access_token: "gho_token" }]);
    expect((await conn(s.headers, "github")).state).toBe("not_connected");
    expect((await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json()).toEqual([]);
    const rows = (await t.ctx.db.select().from(audit).where(eq(audit.userId, s.auth.user.id))).filter((r) => r.action === "connection.disconnect" || r.action === "vault.delete");
    expect(rows.map((r) => [r.action, r.meta])).toEqual([["connection.disconnect", { revoke: "revoked" }], ["vault.delete", null]]);
    expect((await t.app.inject({ method: "DELETE", url: `/v1/vault/${item.id}`, headers: s.headers })).statusCode).toBe(404);
  });
});

describe("TST-CONN-004 / UX-CONN-14: \"Connecting…\" is client-local", () => {
  it("start leaves the card as it was; cancel returns it; an expired flow polls as not_connected/expired", async () => {
    const s = await signup(t);
    const start = (await t.app.inject({ method: "POST", url: "/v1/connections/github/start", headers: s.headers, payload: {} })).json();
    expect(start.flowId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await conn(s.headers, "github")).state).toBe("not_connected");
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/github/cancel", headers: s.headers, payload: { flowId: start.flowId } })).json()).toEqual({ state: "not_connected" });
    expect((await conn(s.headers, "github")).state).toBe("not_connected");
    const again = (await t.app.inject({ method: "POST", url: "/v1/connections/github/start", headers: s.headers, payload: {} })).json();
    expect(await expireConnectionFlows(t.ctx)).toBe(0); // fresh
    t.clock.advance(20 * 60_000);
    try {
      expect(await expireConnectionFlows(t.ctx)).toBeGreaterThanOrEqual(1);
      const [flow] = await t.ctx.db.select().from(connectionFlows).where(eq(connectionFlows.id, again.flowId));
      expect(flow).toMatchObject({ state: "expired", data: {} });
      // The 15-minute access token has expired on the advanced clock too: poll with a fresh one for the same device.
      const fresh = { authorization: `Bearer ${await signAccess(t.env, s.auth.user.id, s.auth.device.id, t.clock.now())}` };
      expect((await t.app.inject({ method: "POST", url: "/v1/connections/github/poll", headers: fresh, payload: { flowId: again.flowId } })).json()).toEqual({ state: "not_connected", error: "expired" });
      const [row] = await t.ctx.db.select().from(connectionsTable).where(eq(connectionsTable.userId, s.auth.user.id));
      expect(row?.state ?? "not_connected").toBe("not_connected");
    } finally { t.clock.advance(-20 * 60_000); }
  });
  it("cancelling a reconnect of a connected card keeps it connected", async () => {
    const s = await signup(t);
    await connectGithub(s.headers);
    const { flowId } = (await t.app.inject({ method: "POST", url: "/v1/connections/github/start", headers: s.headers, payload: {} })).json();
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/github/cancel", headers: s.headers, payload: { flowId } })).json()).toEqual({ state: "connected" });
  });
  it("poll answers the flow's outcome: connecting while pending (even on a connected card), connected, or the denial", async () => {
    const s = await signup(t);
    const poll = (flowId: string) => t.app.inject({ method: "POST", url: "/v1/connections/github/poll", headers: s.headers, payload: { flowId } }).then((r) => r.json());
    const first = (await t.app.inject({ method: "POST", url: "/v1/connections/github/start", headers: s.headers, payload: {} })).json();
    expect(await poll(first.flowId)).toEqual({ state: "connecting" });
    await t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?code=good-code&state=${new URL(first.url).searchParams.get("state")}` });
    expect(await poll(first.flowId)).toEqual({ state: "connected", account: "octo-alex" });
    const re = (await t.app.inject({ method: "POST", url: "/v1/connections/github/start", headers: s.headers, payload: {} })).json();
    expect(await poll(re.flowId)).toEqual({ state: "connecting" });
    await t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?error=access_denied&state=${new URL(re.url).searchParams.get("state")}` });
    expect(await poll(re.flowId)).toEqual({ state: "not_connected", error: "access_denied" });
    expect((await conn(s.headers, "github")).state).toBe("connected");
  });
  it("declining a secret sheet keeps the stored credential", async () => {
    const s = await signup(t);
    const r1 = (await t.app.inject({ method: "POST", url: "/v1/connections/sendgrid/start", headers: s.headers, payload: {} })).json();
    await t.app.inject({ method: "POST", url: `/v1/credential-requests/${r1.requestId}/fulfil`, headers: s.headers, payload: { values: { api_key: "SG.abcdefghij1234" } } });
    const r2 = (await t.app.inject({ method: "POST", url: "/v1/connections/sendgrid/start", headers: s.headers, payload: {} })).json();
    expect((await conn(s.headers, "sendgrid")).state).toBe("connected");
    expect((await t.app.inject({ method: "POST", url: `/v1/credential-requests/${r2.requestId}/decline`, headers: s.headers, payload: {} })).statusCode).toBe(204);
    expect((await conn(s.headers, "sendgrid")).state).toBe("connected");
    expect((await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json()).toHaveLength(1);
    const v = await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:sendgrid", headers: instHeaders(instanceToken(t, s.auth.user.id)) });
    expect(v.json().values.api_key).toBe("SG.abcdefghij1234");
  });
});

describe("BUG-CONN-3: shared Google grants are never ended under another connection", () => {
  let gIdx = 0;
  const googleApp = (env: Record<string, string> = {}) => makeApp({
    env: { MAX_AWAKE_INSTANCES: "100", GOOGLE_CLIENT_ID: "go-id", GOOGLE_CLIENT_SECRET: "go-secret", GITHUB_CLIENT_ID: "gh-id", GITHUB_CLIENT_SECRET: "gh-secret", ...env },
    fetch: async (url, init) => {
      if (url === "https://oauth2.googleapis.com/token") {
        const n = ++gIdx;
        return json(200, { access_token: `g-access-${n}`, refresh_token: `g-refresh-${n}`, id_token: fakeJwt({ sub: "g1", email: "Same@gmail.test" }), scope: "openid email", expires_in: 3600, token_type: "Bearer" });
      }
      if (url === "https://oauth2.googleapis.com/revoke") return json(200, {});
      if (url === "https://github.com/login/oauth/access_token") return json(200, { access_token: "gho_token", scope: "repo,read:user", token_type: "bearer" });
      if (url === "https://api.github.com/user") return json(200, { login: "octo-alex" });
      if (url === "https://api.github.com/applications/gh-id/token") return new Response(null, { status: 204 });
      return json(404, {});
    },
  });
  let g: TestApp;
  beforeAll(async () => { g = await googleApp(); });
  afterAll(async () => { await g.close(); });

  const connectOn = async (app: TestApp, h: Record<string, string>, id: string) => {
    const u = new URL((await app.app.inject({ method: "POST", url: `/v1/connections/${id}/start`, headers: h, payload: {} })).json().url);
    expect((await app.app.inject({ method: "GET", url: `/v1/oauth/callback/${id === "github" ? "github" : "google"}?code=c&state=${u.searchParams.get("state")}` })).statusCode).toBe(200);
  };
  const disconnect = (app: TestApp, h: Record<string, string>, id: string) => app.app.inject({ method: "DELETE", url: `/v1/connections/${id}`, headers: h });
  const revokes = (app: TestApp, from: number) => app.fetchCalls.slice(from).filter((c) => c.url === "https://oauth2.googleapis.com/revoke");
  const outcome = async (app: TestApp, userId: string) =>
    ((await app.ctx.db.select().from(audit).where(eq(audit.userId, userId))).filter((r) => r.action === "connection.disconnect").at(-1)?.meta as { revoke?: string } | null)?.revoke;
  const stateOf = async (app: TestApp, h: Record<string, string>, id: string) =>
    ((await app.app.inject({ method: "GET", url: "/v1/connections", headers: h })).json() as Array<{ id: string; state: string }>).find((c) => c.id === id)!.state;

  it("two Vixi accounts, same Google user: the first disconnect keeps the grant, the last one revokes it once", async () => {
    const x = await signup(g), y = await signup(g);
    await connectOn(g, x.headers, "google");
    await connectOn(g, y.headers, "google");
    const yItem = (await g.ctx.db.select().from(connectionsTable).where(eq(connectionsTable.userId, y.auth.user.id)))[0]!.vaultItemId!;
    const yRefresh = (await g.ctx.vault.get(y.auth.user.id, yItem)).values.refresh_token;
    let before = g.fetchCalls.length;
    expect((await disconnect(g, x.headers, "google")).statusCode).toBe(204);
    expect(revokes(g, before)).toHaveLength(0);
    expect(await outcome(g, x.auth.user.id)).toBe("skipped_shared");
    expect(await stateOf(g, y.headers, "google")).toBe("connected");
    expect((await g.app.inject({ method: "GET", url: "/internal/instance/vault/connection:google", headers: instHeaders(instanceToken(g, y.auth.user.id)) })).statusCode).toBe(200);
    before = g.fetchCalls.length;
    expect((await disconnect(g, y.headers, "google")).statusCode).toBe(204);
    const r = revokes(g, before);
    expect(r).toHaveLength(1);
    expect(new URLSearchParams(String(r[0]!.init.body)).get("token")).toBe(yRefresh);
    expect(await outcome(g, y.auth.user.id)).toBe("revoked");
  });

  it("same account, Google + YouTube: disconnecting Google keeps YouTube; YouTube's disconnect then revokes", async () => {
    const s = await signup(g);
    await connectOn(g, s.headers, "google");
    await connectOn(g, s.headers, "youtube");
    let before = g.fetchCalls.length;
    await disconnect(g, s.headers, "google");
    expect(revokes(g, before)).toHaveLength(0);
    expect(await outcome(g, s.auth.user.id)).toBe("skipped_shared");
    expect(await stateOf(g, s.headers, "youtube")).toBe("connected");
    before = g.fetchCalls.length;
    await disconnect(g, s.headers, "youtube");
    expect(revokes(g, before)).toHaveLength(1);
    expect(await outcome(g, s.auth.user.id)).toBe("revoked");
  });

  it("a holder with no account label counts as sharing (never revoke on doubt)", async () => {
    const x = await signup(g), y = await signup(g);
    await connectOn(g, x.headers, "google");
    await connectOn(g, y.headers, "google");
    await g.ctx.db.update(connectionsTable).set({ account: null }).where(eq(connectionsTable.userId, y.auth.user.id));
    const before = g.fetchCalls.length;
    await disconnect(g, x.headers, "google");
    expect(revokes(g, before)).toHaveLength(0);
    expect(await outcome(g, x.auth.user.id)).toBe("skipped_shared");
    await disconnect(g, y.headers, "google"); // clean up so later cases start without holders
  });

  it("OAUTH_REVOKE_SHARED_GRANTS=0 (staging): Google is never revoked, GitHub still is (per token)", async () => {
    const st = await googleApp({ OAUTH_REVOKE_SHARED_GRANTS: "0" });
    try {
      const s = await signup(st);
      await connectOn(st, s.headers, "google");
      await connectOn(st, s.headers, "github");
      const before = st.fetchCalls.length;
      await disconnect(st, s.headers, "google");
      expect(revokes(st, before)).toHaveLength(0);
      expect(await outcome(st, s.auth.user.id)).toBe("skipped_env");
      await disconnect(st, s.headers, "github");
      expect(st.fetchCalls.slice(before).filter((c) => c.url === "https://api.github.com/applications/gh-id/token")).toHaveLength(1);
      expect(await outcome(st, s.auth.user.id)).toBe("revoked");
    } finally { await st.close(); }
  });
});

describe("TST-CONN-001: a failed token exchange", () => {
  it("renders a closing page (not raw JSON) and doesn't flag a never-connected provider as needing attention", async () => {
    const s = await signup(t);
    const u = new URL((await t.app.inject({ method: "POST", url: "/v1/connections/github/start", headers: s.headers, payload: {} })).json().url);
    const cb = await t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?code=wrong-code&state=${u.searchParams.get("state")}` });
    expect(cb.statusCode).toBe(502);
    expect(cb.headers["content-type"]).toContain("text/html");
    expect(cb.body).toContain("could not be connected");
    expect(cb.body).toContain("window.close()");
    expect((await conn(s.headers, "github")).state).toBe("not_connected");
  });
});

describe("TST-conn0-w-003: abandoned reconnects and Computers disconnect", () => {
  async function connectGithub() {
    const s = await signup(t);
    const u = new URL((await t.app.inject({ method: "POST", url: "/v1/connections/github/start", headers: s.headers, payload: {} })).json().url);
    await t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?code=good-code&state=${u.searchParams.get("state")}` });
    expect((await conn(s.headers, "github")).state).toBe("connected");
    return s;
  }
  it("a reconnect keeps the working account usable, and a denied one leaves it connected", async () => {
    const s = await connectGithub();
    const read = () => t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:github", headers: instHeaders(instanceToken(t, s.auth.user.id)) });
    const u = new URL((await t.app.inject({ method: "POST", url: "/v1/connections/github/start", headers: s.headers, payload: {} })).json().url);
    expect((await read()).statusCode).toBe(200); // popup open: Vixi still reads the token
    await t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?error=access_denied&state=${u.searchParams.get("state")}` });
    expect(await conn(s.headers, "github")).toMatchObject({ state: "connected", account: "octo-alex" });
    expect((await read()).statusCode).toBe(200);
    // ...and Disconnect really removes the token
    expect((await t.app.inject({ method: "DELETE", url: "/v1/connections/github", headers: s.headers })).statusCode).toBe(204);
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:github", headers: instHeaders(instanceToken(t, s.auth.user.id)) })).statusCode).toBe(404);
  });
  it("the instance can't read a connection's token while the card says not connected", async () => {
    const s = await connectGithub();
    const read = () => t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:github", headers: instHeaders(instanceToken(t, s.auth.user.id)) });
    expect((await read()).statusCode).toBe(200);
    await t.ctx.db.update(connectionsTable).set({ state: "not_connected" }).where(eq(connectionsTable.userId, s.auth.user.id));
    expect((await read()).statusCode).toBe(404);
  });
  it("Disconnect on Computers revokes the paired computers (not the platform's own runtime devices)", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    const [node] = await t.ctx.db.insert(devices).values({ userId: uid, name: "Alex's MacBook", platform: "node", os: "macos", publicKey: "A".repeat(43), createdAt: new Date() }).returning();
    await t.ctx.db.insert(devices).values({ userId: uid, name: "Vixi AI workflow runtime", platform: "node", publicKey: "platform-held", createdAt: new Date() });
    expect((await conn(s.headers, "computers")).state).toBe("connected");
    expect((await t.app.inject({ method: "DELETE", url: "/v1/connections/computers", headers: s.headers })).statusCode).toBe(204);
    const [after] = await t.ctx.db.select().from(devices).where(eq(devices.id, node!.id));
    expect(after!.revokedAt).not.toBeNull();
    expect((await conn(s.headers, "computers")).state).toBe("not_connected");
  });
});

describe("instance connection list", () => {
  it("returns every connection's state for the instance's user, never credentials", async () => {
    const s = await signup(t);
    await t.app.inject({ method: "POST", url: "/v1/connections/claude_code/complete", headers: s.headers, payload: { token: `sk-ant-api03-${"a".repeat(40)}` } });
    const h = instHeaders(instanceToken(t, s.auth.user.id));
    const r = await t.app.inject({ method: "GET", url: "/internal/instance/connections", headers: h });
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    const list = r.json() as Array<Record<string, unknown>>;
    expect(list.map((c) => c.id)).toEqual(CONNECTIONS.map((c) => c.id));
    const cc = list.find((c) => c.id === "claude_code")!;
    expect(cc).toEqual({
      id: "claude_code", name: "Claude Code", kind: "paste_token", state: "connected", account: "Anthropic API key",
      unlocks: ["Use your own Claude Code for coding tasks"], configured: true, credentialRev: expect.stringMatching(/^[0-9a-f]{16}$/),
      connectUrl: expect.stringMatching(/\/app\/connections\?connect=claude_code$/),
    });
    expect(list.find((c) => c.id === "codex")!.credentialRev).toBeUndefined();
    // Replacing the credential changes the rev (the instance re-reads the vault only then).
    await t.app.inject({ method: "POST", url: "/v1/connections/claude_code/complete", headers: s.headers, payload: { token: `sk-ant-api03-${"b".repeat(40)}` } });
    const again = (await t.app.inject({ method: "GET", url: "/internal/instance/connections", headers: h })).json() as Array<Record<string, unknown>>;
    expect(again.find((c) => c.id === "claude_code")!.credentialRev).not.toBe(cc.credentialRev);
    expect(r.body).not.toContain("sk-ant");
    expect(r.body).not.toContain("fields");
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/connections", headers: s.headers })).statusCode).toBe(401);
    const other = await signup(t);
    const ol = (await t.app.inject({ method: "GET", url: "/internal/instance/connections", headers: instHeaders(instanceToken(t, other.auth.user.id)) })).json() as Array<Record<string, unknown>>;
    expect(ol.find((c) => c.id === "claude_code")!.state).toBe("not_connected");
  });
});

describe("telegram account (qr_link, needs the deployment's Telegram API app)", () => {
  it("is not configured without TELEGRAM_API_ID/HASH", async () => {
    const s = await signup(t);
    expect(await conn(s.headers, "telegram_account")).toMatchObject({ kind: "qr_link", configured: false });
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/telegram_account/start", headers: s.headers, payload: {} })).statusCode).toBe(501);
    const svc = [...t.driver.services.values()].find((x) => x.spec.userId === s.auth.user.id)!;
    expect(svc.env.TELEGRAM_API_HASH).toBeUndefined();
  });
  it("with the app configured: edge path, instance env, instance-reported state", async () => {
    const tg = await makeApp({ env: { TELEGRAM_API_ID: "123456", TELEGRAM_API_HASH: "0123456789abcdef0123456789abcdef" } });
    try {
      const s = await signup(tg);
      const start = await tg.app.inject({ method: "POST", url: "/v1/connections/telegram_account/start", headers: s.headers, payload: {} });
      expect(start.json()).toMatchObject({ kind: "qr_link", via: "edge", path: "/u/hermes-cloud/telegram/link" });
      expect(start.json().message).toContain("Link Desktop Device");
      const svc = [...tg.driver.services.values()].find((x) => x.spec.userId === s.auth.user.id)!;
      expect(svc.env).toMatchObject({ TELEGRAM_API_ID: "123456", TELEGRAM_API_HASH: "0123456789abcdef0123456789abcdef" });
      const h = instHeaders(instanceToken(tg, s.auth.user.id));
      expect((await tg.app.inject({ method: "POST", url: "/internal/instance/connections/telegram_account/state", headers: h, payload: { state: "connected", account: "@alex" } })).statusCode).toBe(200);
      const list = (await tg.app.inject({ method: "GET", url: "/v1/connections", headers: s.headers })).json() as Array<{ id: string; state: string; account: string; configured: boolean }>;
      expect(list.find((c) => c.id === "telegram_account")).toMatchObject({ state: "connected", account: "@alex", configured: true });
      expect(tg.logs.join("")).not.toContain("0123456789abcdef0123456789abcdef");
    } finally { await tg.close(); }
  });
  it("rejects a malformed api hash", () => {
    expect(() => loadEnv({ ...TEST_ENV_MIN, TELEGRAM_API_ID: "1", TELEGRAM_API_HASH: "nothex" })).toThrow(/TELEGRAM_API/);
  });
});

describe("oauth connect confirmation (OAUTH_CONNECT_CONFIRM, security audit 2026-11-11)", () => {
  it("asks which Vixi account is being linked and stores nothing until Continue", async () => {
    const s = await signup(t);
    const st = await t.app.inject({ method: "POST", url: "/v1/connections/github/start", headers: s.headers, payload: {} });
    const state = new URL(st.json().url).searchParams.get("state")!;
    t.ctx.env.OAUTH_CONNECT_CONFIRM = true;
    try {
      const before = t.fetchCalls.length;
      const ask = await t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?code=good-code&state=${state}` });
      expect(ask.statusCode).toBe(200);
      expect(ask.body).toContain("Connect GitHub?");
      expect(ask.body).toContain(`${s.email.slice(0, 2)}***@`);
      expect(ask.body).toContain(`state=${state}&#38;confirm=1`);
      expect(t.fetchCalls.length).toBe(before);   // no token exchange yet
      expect((await conn(s.headers, "github")).state).toBe("not_connected");
      const go = await t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?code=good-code&state=${state}&confirm=1` });
      expect(go.body).toContain("GitHub connected");
      expect((await conn(s.headers, "github")).state).toBe("connected");
    } finally { t.ctx.env.OAUTH_CONNECT_CONFIRM = false; }
  });

  it("skips the confirmation only for the browser that started the flow (binding cookie)", async () => {
    const s = await signup(t);
    const st = await t.app.inject({ method: "POST", url: "/v1/connections/github/start", headers: s.headers, payload: {} });
    const set = String(st.headers["set-cookie"] ?? "");
    expect(set).toMatch(/^vixi_oauth_bind=[A-Za-z0-9_-]+; Path=\/v1\/oauth\/callback; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/);
    const cookie = set.split(";")[0]!;
    const state = new URL(st.json().url).searchParams.get("state")!;
    t.ctx.env.OAUTH_CONNECT_CONFIRM = true;
    try {
      // Another browser (or a wrong cookie): the account question, nothing exchanged.
      const other = await t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?code=good-code&state=${state}`, headers: { cookie: "vixi_oauth_bind=forged" } });
      expect(other.body).toContain("Connect GitHub?");
      expect((await conn(s.headers, "github")).state).toBe("not_connected");
      const mine = await t.app.inject({ method: "GET", url: `/v1/oauth/callback/github?code=good-code&state=${state}`, headers: { cookie: `theme=dark; ${cookie}` } });
      expect(mine.body).toContain("GitHub connected");
      expect((await conn(s.headers, "github")).state).toBe("connected");
    } finally { t.ctx.env.OAUTH_CONNECT_CONFIRM = false; }
  });
});

describe("oauth token refresh", () => {
  it("TST-conn18-w-007: concurrent reads of an expired token refresh it once (single-use refresh tokens)", async () => {
    const s = await signup(t);
    const st = await t.app.inject({ method: "POST", url: "/v1/connections/spotify/start", headers: s.headers, payload: {} });
    await t.app.inject({ method: "GET", url: `/v1/oauth/callback/spotify?code=c&state=${new URL(st.json().url).searchParams.get("state")}` });
    const read = () => t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:spotify", headers: instHeaders(instanceToken(t, s.auth.user.id)) });
    t.clock.advance(59 * 60_000);
    const before = t.fetchCalls.length;
    const rs = await Promise.all([read(), read(), read(), read()]);
    expect(rs.map((r) => r.json().values.access_token)).toEqual(Array(4).fill("sp-access-2"));
    expect(t.fetchCalls.length - before).toBe(1);
  });
  it("refreshes an expired access token when the instance reads it, keeps the refresh token", async () => {
    const s = await signup(t);
    const st = await t.app.inject({ method: "POST", url: "/v1/connections/spotify/start", headers: s.headers, payload: {} });
    const state = new URL(st.json().url).searchParams.get("state")!;
    expect((await t.app.inject({ method: "GET", url: `/v1/oauth/callback/spotify?code=c&state=${state}` })).statusCode).toBe(200);
    const read = () => t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:spotify", headers: instHeaders(instanceToken(t, s.auth.user.id)) });
    expect((await read()).json().values.access_token).toBe("sp-access-1");
    const before = t.fetchCalls.length;
    t.clock.advance(59 * 60_000); // inside the 2-minute skew
    const r = (await read()).json().values;
    expect(r).toMatchObject({ access_token: "sp-access-2" });
    // Security audit 2026-11-11: the refresh token is kept (control refreshes with it) but never handed to the instance.
    expect(r).not.toHaveProperty("refresh_token");
    const [row] = (await t.ctx.db.select({ item: connectionsTable.vaultItemId, id: connectionsTable.connectionId }).from(connectionsTable).where(eq(connectionsTable.userId, s.auth.user.id))).filter((c) => c.id === "spotify");
    expect((await t.ctx.vault.get(s.auth.user.id, row!.item!)).values.refresh_token).toBe("sp-refresh");
    expect(t.fetchCalls.length - before).toBe(1);
    expect((await read()).json().values.access_token).toBe("sp-access-2"); // stored; no second refresh
    expect(t.fetchCalls.length - before).toBe(1);
    spotifyRevoked = true;
    t.clock.advance(61 * 60_000);
    expect((await read()).statusCode).toBe(200);
    const login = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: s.email, password: "correct horse battery", device: { name: "t", platform: "web", publicKey: s.key.publicKey } } });
    expect((await conn({ authorization: `Bearer ${login.json().accessToken}` }, "spotify")).state).toBe("needs_attention");
    spotifyRevoked = false;
  });
});

describe("codex device code", () => {
  it("start → poll (pending, interval respected) → approved → auth.json in vault", async () => {
    const s = await signup(t);
    codexApproved = false;
    const st = await t.app.inject({ method: "POST", url: "/v1/connections/codex/start", headers: s.headers, payload: {} });
    expect(st.json()).toMatchObject({ kind: "device_code", userCode: "ABCD-1234", verificationUri: "https://auth.fake-openai.test/codex/device", expiresIn: 900 });
    const { flowId } = st.json();
    const before = t.fetchCalls.length;
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/codex/poll", headers: s.headers, payload: { flowId } })).json()).toEqual({ state: "connecting" });
    // second poll inside the interval does not hit OpenAI
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/codex/poll", headers: s.headers, payload: { flowId } })).json()).toEqual({ state: "connecting" });
    expect(t.fetchCalls.length - before).toBe(1);
    codexApproved = true;
    t.clock.advance(5000);
    const done = await t.app.inject({ method: "POST", url: "/v1/connections/codex/poll", headers: s.headers, payload: { flowId } });
    expect(done.json()).toEqual({ state: "connected", account: "coder@example.com" });
    expect(await conn(s.headers, "codex")).toMatchObject({ state: "connected", account: "coder@example.com" });
    const v = await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:codex", headers: instHeaders(instanceToken(t, s.auth.user.id)) });
    const auth = JSON.parse(v.json().values["auth.json"]);
    expect(auth).toMatchObject({ OPENAI_API_KEY: null, tokens: { access_token: ACCESS, refresh_token: "codex-refresh", id_token: "codex-id", account_id: "acct_1" } });
  });
  it("TST-CONN-009: starting Codex sign-in is limited per person (each start opens a real OpenAI request)", async () => {
    const s = await signup(t);
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await t.app.inject({ method: "POST", url: "/v1/connections/codex/start", headers: s.headers, payload: {} })).statusCode);
    expect(codes.slice(0, 5).every((c) => c === 200)).toBe(true);
    expect(codes.slice(5)).toEqual([429, 429]);
  });
  it("cancel stops the flow", async () => {
    const s = await signup(t);
    const { flowId } = (await t.app.inject({ method: "POST", url: "/v1/connections/codex/start", headers: s.headers, payload: {} })).json();
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/codex/cancel", headers: s.headers, payload: { flowId } })).json()).toEqual({ state: "not_connected" });
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/codex/poll", headers: s.headers, payload: { flowId } })).json().state).toBe("not_connected");
    expect((await conn(s.headers, "codex")).state).toBe("not_connected");
    // A second cancel (the app and a late retry racing) is harmless and still tells the truth.
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/codex/cancel", headers: s.headers, payload: { flowId } })).json()).toEqual({ state: "not_connected" });
  });
});

describe("claude code paste token, secrets, node pairing, disconnect", () => {
  it("paste_token accepts setup-token / API key and rejects junk", async () => {
    const s = await signup(t);
    const { flowId, kind } = (await t.app.inject({ method: "POST", url: "/v1/connections/claude_code/start", headers: s.headers, payload: {} })).json();
    expect(kind).toBe("paste_token");
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/claude_code/complete", headers: s.headers, payload: { flowId, token: "hello" } })).statusCode).toBe(400);
    const ok = await t.app.inject({ method: "POST", url: "/v1/connections/claude_code/complete", headers: s.headers, payload: { flowId, token: "sk-ant-oat01-" + "a".repeat(40) } });
    expect(ok.json()).toMatchObject({ id: "claude_code", state: "connected", account: "Claude subscription" });
    const v = await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:claude_code", headers: instHeaders(instanceToken(t, s.auth.user.id)) });
    expect(v.json().values).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-" + "a".repeat(40) });
    const api = await t.app.inject({ method: "POST", url: "/v1/connections/claude_code/complete", headers: s.headers, payload: { token: "sk-ant-api03-" + "b".repeat(40) } });
    expect(api.json().account).toBe("Anthropic API key");
    expect((await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json()).toHaveLength(1); // replaced, not duplicated
  });
  it("secret kinds create a credential request with the def's fields; fulfilling connects", async () => {
    const s = await signup(t);
    const r = (await t.app.inject({ method: "POST", url: "/v1/connections/readwise/start", headers: s.headers, payload: {} })).json();
    expect(r.kind).toBe("secret");
    const reqs = (await t.app.inject({ method: "GET", url: "/v1/credential-requests?status=pending", headers: s.headers })).json();
    expect(reqs[0]).toMatchObject({ id: r.requestId, service: "readwise", fields: [{ name: "token", label: "Readwise access token", secret: true }], scope: "connection:readwise" });
    expect((await conn(s.headers, "readwise")).state).toBe("not_connected");
    await t.app.inject({ method: "POST", url: `/v1/credential-requests/${r.requestId}/fulfil`, headers: s.headers, payload: { values: { token: "rw_token_123" } } });
    expect((await conn(s.headers, "readwise")).state).toBe("connected");
    const dl = await t.app.inject({ method: "DELETE", url: "/v1/connections/readwise", headers: s.headers });
    expect(dl.statusCode).toBe(204);
    expect((await conn(s.headers, "readwise")).state).toBe("not_connected");
    expect((await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json()).toEqual([]);
  });
  it("CONN-CANCEL: declining resets the card; pressing Connect twice leaves one pending request", async () => {
    const s = await signup(t);
    // A secret-sheet connection (Telegram moved to its own bot flow, which has no credential request).
    const start = async () => (await t.app.inject({ method: "POST", url: "/v1/connections/trello/start", headers: s.headers, payload: {} })).json();
    const list = async (status: string) => (await t.app.inject({ method: "GET", url: `/v1/credential-requests?status=${status}`, headers: s.headers })).json();
    const a = await start();
    const b = await start();
    expect(b.requestId).not.toBe(a.requestId);
    expect((await list("pending")).map((x: { id: string }) => x.id)).toEqual([b.requestId]);
    expect((await list("declined")).map((x: { id: string }) => x.id)).toEqual([a.requestId]);
    const d = await t.app.inject({ method: "POST", url: `/v1/credential-requests/${b.requestId}/decline`, headers: s.headers, payload: {} });
    expect(d.statusCode).toBeLessThan(300);
    expect(await list("pending")).toEqual([]);
    expect((await conn(s.headers, "trello")).state).toBe("not_connected");
  });
  it("TST-CONN-005: secret values are trimmed and checked before they are stored", async () => {
    const s = await signup(t);
    const complete = (id: string, values: Record<string, string>) => t.app.inject({ method: "POST", url: `/v1/connections/${id}/complete`, headers: s.headers, payload: { values } });
    expect((await complete("stripe", { api_key: "hello world" })).statusCode).toBe(400);
    expect((await complete("stripe", { api_key: "   " })).statusCode).toBe(400);
    expect((await complete("stripe", { api_key: "not-a-stripe-key" })).statusCode).toBe(400);
    expect((await complete("home_assistant", { url: "http://ha.local:8123", token: "abc" })).statusCode).toBe(400);
    expect((await complete("stripe", { api_key: "  rk_test_" + "a".repeat(20) + "  " })).json()).toMatchObject({ id: "stripe", state: "connected" });
    const z = await complete("zendesk", { subdomain: "https://acme.zendesk.com/agent", email: "a@acme.com", token: "tok123" });
    expect(z.json()).toMatchObject({ id: "zendesk", state: "connected", account: "acme · a@acme.com" });
  });
  it("TST-hand1-w-001: saved site logins keep one entry per site; the same site + username replaces; disconnect clears them all", async () => {
    const s = await signup(t);
    const complete = (values: Record<string, string>) => t.app.inject({ method: "POST", url: "/v1/connections/site_logins/complete", headers: s.headers, payload: { values } });
    expect((await complete({ site: "not a site!!", username: "me", password: "pw" })).statusCode).toBe(400);
    expect((await complete({ site: "https://Uber.com/login", username: "me", password: "pw1" })).statusCode).toBe(200);
    expect((await complete({ site: "lyft.com", username: "me", password: "pw2" })).statusCode).toBe(200);
    const vault = async () => (await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json() as Array<{ id: string; origin: string }>;
    expect((await vault()).map((v) => v.origin).sort()).toEqual(["https://lyft.com", "https://uber.com"]);
    expect((await complete({ site: "uber.com", username: "me", password: "pw3" })).statusCode).toBe(200);
    expect(await vault()).toHaveLength(2);
    const ih = instHeaders(instanceToken(t, s.auth.user.id));
    t.ctx.env.VAULT_BULK_SITE_LOGINS = true; // off by default; the hosted service turns it on
    const got = (await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:site_logins", headers: ih })).json();
    expect(JSON.parse(got.values.logins).map((l: { site: string; password: string }) => `${l.site}:${l.password}`).sort()).toEqual(["account.lyft.com:pw2", "auth.uber.com:pw3", "lyft.com:pw2", "m.uber.com:pw3", "uber.com:pw3"]);   // Uber and Lyft are site accounts: their sign-in hosts too
    // Security audit 2026-11-11: with ?origin= only that site's login is handed over (a store's sign-in host counts as the store).
    const forOrigin = (origin: string) => t.app.inject({ method: "GET", url: `/internal/instance/vault/connection:site_logins?origin=${encodeURIComponent(origin)}`, headers: ih });
    const uber = (await forOrigin("https://auth.uber.com/login")).json();
    expect(uber.values).toMatchObject({ site: "uber.com", password: "pw3" });
    expect(JSON.parse(uber.values.logins).map((l: { site: string; password: string }) => `${l.site}:${l.password}`).sort()).toEqual(["auth.uber.com:pw3", "m.uber.com:pw3", "uber.com:pw3"]);
    expect(JSON.stringify(uber)).not.toContain("pw2");
    expect((await forOrigin("https://uber.com.evil.example")).statusCode).toBe(404);
    // A site login read by its vault id must name the page it is for, and only its own site gets it.
    const uberId = (await vault()).find((v) => v.origin === "https://uber.com")!.id;
    const byId = (q = "") => t.app.inject({ method: "GET", url: `/internal/instance/vault/${uberId}${q}`, headers: ih });
    expect((await byId()).statusCode).toBe(400);
    expect((await byId(`?origin=${encodeURIComponent("https://lyft.com")}`)).statusCode).toBe(403);
    expect((await byId(`?origin=${encodeURIComponent("https://m.uber.com/x")}`)).json().values.password).toBe("pw3");
    // Every login handed over is its own audit row (the bulk read above: both sites).
    const reads = ((await t.app.inject({ method: "GET", url: "/v1/audit", headers: s.headers })).json() as Array<{ action: string; target: string }>).filter((a) => a.action === "vault.read");
    expect(new Set(reads.map((a) => a.target))).toEqual(new Set((await vault()).map((v) => v.id)));
    // VAULT_BULK_SITE_LOGINS=0 (once the image asks per origin): no origin, no logins.
    t.ctx.env.VAULT_BULK_SITE_LOGINS = false;
    try {
      expect((await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:site_logins", headers: ih })).statusCode).toBe(400);
      expect((await forOrigin("https://lyft.com")).json().values.password).toBe("pw2");
    } finally { t.ctx.env.VAULT_BULK_SITE_LOGINS = true; }
    await t.app.inject({ method: "DELETE", url: `/v1/vault/${(await vault()).find((v) => v.origin === "https://lyft.com")!.id}`, headers: s.headers });
    expect((await conn(s.headers, "site_logins")).state).toBe("connected");
    expect((await t.app.inject({ method: "DELETE", url: "/v1/connections/site_logins", headers: s.headers })).statusCode).toBe(204);
    expect(await vault()).toEqual([]);
  });
  it("shopping site accounts (docs/SHOPPING.md): connect opens a site-login sheet for the store, the card shows connected, the login is filled on every site of the store, disconnect removes only it", async () => {
    const s = await signup(t);
    const start = (await t.app.inject({ method: "POST", url: "/v1/connections/amazon/start", headers: s.headers, payload: {} })).json();
    expect(start).toMatchObject({ kind: "secret" });
    expect(start.fields.map((f: { name: string }) => f.name)).toEqual(["username", "password"]);
    const ok = await t.app.inject({ method: "POST", url: `/v1/credential-requests/${start.requestId}/fulfil`, headers: s.headers, payload: { values: { username: "shopper@x.com", password: "pw-amz" } } });
    expect(ok.statusCode).toBeLessThan(300);
    expect(await conn(s.headers, "amazon")).toMatchObject({ state: "connected", account: "shopper@x.com", kind: "site_account", category: "shopping" });
    expect((await conn(s.headers, "walmart")).state).toBe("not_connected");
    expect((await conn(s.headers, "site_logins")).state).toBe("connected");
    // an unrelated saved login keeps its own place
    await t.app.inject({ method: "POST", url: "/v1/connections/site_logins/complete", headers: s.headers, payload: { values: { site: "example.org", username: "me", password: "pw-ex" } } });
    // a Facebook login saved by the agent's sheet on facebook.com lights the Marketplace card too
    const fb = await t.app.inject({ method: "POST", url: "/v1/connections/site_logins/complete", headers: s.headers, payload: { values: { site: "https://www.facebook.com/login", username: "fbuser", password: "pw-fb" } } });
    expect(fb.statusCode).toBe(200);
    expect(await conn(s.headers, "facebook_marketplace")).toMatchObject({ state: "connected", account: "fbuser" });
    const ih = instHeaders(instanceToken(t, s.auth.user.id));
    const got = (await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:site_logins", headers: ih })).json();
    const sites = JSON.parse(got.values.logins).map((l: { site: string; password: string }) => `${l.site}:${l.password}`);
    expect(sites).toEqual(expect.arrayContaining(["www.amazon.com:pw-amz", "amazon.ca:pw-amz", "amazon.co.uk:pw-amz", "example.org:pw-ex", "m.facebook.com:pw-fb"]));
    // disconnecting Amazon removes only Amazon's login; the others stay usable
    expect((await t.app.inject({ method: "DELETE", url: "/v1/connections/amazon", headers: s.headers })).statusCode).toBe(204);
    expect((await conn(s.headers, "amazon")).state).toBe("not_connected");
    expect((await conn(s.headers, "site_logins")).state).toBe("connected");
    const after = (await t.app.inject({ method: "GET", url: "/internal/instance/vault/connection:site_logins", headers: ih })).json();
    expect(JSON.parse(after.values.logins).some((l: { site: string }) => l.site.includes("amazon"))).toBe(false);
    expect((await t.app.inject({ method: "DELETE", url: "/v1/connections/facebook_marketplace", headers: s.headers })).statusCode).toBe(204);
    const vault = (await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json() as Array<{ origin: string }>;
    expect(vault.map((v) => v.origin)).toEqual(["https://example.org"]);
  });
  it("node_pair returns instructions, signal is not configured, device_only is invalid", async () => {
    const s = await signup(t);
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/computers/start", headers: s.headers, payload: {} })).json()).toMatchObject({ kind: "node_pair" });
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/signal/start", headers: s.headers, payload: {} })).statusCode).toBe(501);
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/payment_methods/start", headers: s.headers, payload: {} })).statusCode).toBe(400);
    expect((await t.app.inject({ method: "POST", url: "/v1/connections/nope/start", headers: s.headers, payload: {} })).statusCode).toBe(404);
  });
});

describe("coding engine (B9) + settings", () => {
  const paste = (h: Record<string, string>) => t.app.inject({ method: "POST", url: "/v1/connections/claude_code/complete", headers: h, payload: { token: "sk-ant-oat01-" + "c".repeat(40) } });
  const codex = async (h: Record<string, string>) => {
    codexApproved = true;
    const { flowId } = (await t.app.inject({ method: "POST", url: "/v1/connections/codex/start", headers: h, payload: {} })).json();
    t.clock.advance(6000);
    await t.app.inject({ method: "POST", url: "/v1/connections/codex/poll", headers: h, payload: { flowId } });
  };
  const engine = async (h: Record<string, string>) => (await t.app.inject({ method: "GET", url: "/v1/coding/engine", headers: h })).json();

  it("neither → hermes; only claude → claude_code; both unsaved → needsChoice; saved → saved", async () => {
    const s = await signup(t);
    expect(await engine(s.headers)).toEqual({ engine: "hermes", needsChoice: false, connected: { claude_code: false, codex: false } });
    await paste(s.headers);
    expect(await engine(s.headers)).toMatchObject({ engine: "claude_code", needsChoice: false });
    await codex(s.headers);
    expect(await engine(s.headers)).toMatchObject({ engine: "claude_code", needsChoice: true, connected: { claude_code: true, codex: true } });
    await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: s.headers, payload: { codingDefaultEngine: "codex" } });
    expect(await engine(s.headers)).toMatchObject({ engine: "codex", needsChoice: false });
  });
  it("a default engine that is not connected is refused (400 engine_not_connected); null always works", async () => {
    const s = await signup(t);
    const patch = (payload: Record<string, unknown>) => t.app.inject({ method: "PATCH", url: "/v1/settings", headers: s.headers, payload });
    const r = await patch({ codingDefaultEngine: "codex", spendCapPerTxn: 50 });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatchObject({ code: "engine_not_connected", message: "Connect Codex first, then choose it as your default." });
    expect((await t.app.inject({ method: "GET", url: "/v1/settings", headers: s.headers })).json()).toMatchObject({ codingDefaultEngine: null, spendCapPerTxn: 100 });
    expect((await patch({ codingDefaultEngine: null })).statusCode).toBe(200);
    await codex(s.headers);
    expect((await patch({ codingDefaultEngine: "codex" })).statusCode).toBe(200);
    expect((await patch({ codingDefaultEngine: "claude_code" })).json().error).toMatchObject({ code: "engine_not_connected" });
  });
  it("only codex → codex", async () => {
    const s = await signup(t);
    await codex(s.headers);
    expect(await engine(s.headers)).toMatchObject({ engine: "codex", needsChoice: false });
  });
  it("settings get/patch validated by the Settings schema", async () => {
    const s = await signup(t);
    const g = (await t.app.inject({ method: "GET", url: "/v1/settings", headers: s.headers })).json();
    expect(g).toEqual({ ...DEFAULT_SETTINGS, paymentRoutes: ["network_token", "merchant_api", "merchant_account"] });
    // Best of two is a Pro feature: friendly upgrade error on Free, allowed on Pro.
    const gated = await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: s.headers, payload: { bestOfTwo: true } });
    expect(gated.statusCode).toBe(403);
    expect(gated.json().error).toMatchObject({ code: "upgrade_required", message: expect.stringMatching(/Upgrade to Pro/) });
    await grantPlan(t, s.auth.user.id, "pro");
    const p = await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: s.headers, payload: { bestOfTwo: true, spendCapPerTxn: 50 } });
    expect(p.json()).toMatchObject({ bestOfTwo: true, spendCapPerTxn: 50, currency: "CAD" });
    for (const bad of [{ reviewMode: "sometimes" }, { spendCapPerTxn: -1 }, { currency: "CA" }, { unknownKey: 1 }, { keepAwakeUntil: "tomorrow" }, { paymentRoutes: ["network_token"] }, { paymentRoutes: ["network_token", "hermes_charge", "merchant_api"] }]) {
      expect((await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: s.headers, payload: bad })).statusCode).toBe(400);
    }
    expect((await t.app.inject({ method: "GET", url: "/v1/settings", headers: s.headers })).json().spendCapPerTxn).toBe(50);
  });
  it("a brand-new account starts in Auto (QA-015) and a corrupt saved mode fails closed to Ask", async () => {
    const s = await signup(t);
    const get = async () => (await t.app.inject({ method: "GET", url: "/v1/settings", headers: s.headers })).json();
    expect(await get()).toMatchObject({ reviewMode: "auto", autoAllow: { all: true } });
  });

  it("approval mode: new values, legacy stored values and legacy PATCHes migrate", async () => {
    const s = await signup(t);
    const get = async () => (await t.app.inject({ method: "GET", url: "/v1/settings", headers: s.headers })).json();
    const patch = (body: object) => t.app.inject({ method: "PATCH", url: "/v1/settings", headers: s.headers, payload: body });
    for (const m of ["smart", "auto", "manual"]) expect((await patch({ reviewMode: m })).json().reviewMode).toBe(m);
    // an old client still sending the legacy names
    expect((await patch({ reviewMode: "never" })).json().reviewMode).toBe("auto");
    expect((await patch({ reviewMode: "always" })).json().reviewMode).toBe("manual");
    // rows written before the redesign keep every other setting
    await t.ctx.db.update(settingsTable).set({ data: { ...(await get()), reviewMode: "never", spendCapPerTxn: 42 } }).where(eq(settingsTable.userId, s.auth.user.id));
    expect(await get()).toMatchObject({ reviewMode: "auto", spendCapPerTxn: 42 });
    await t.ctx.db.update(settingsTable).set({ data: { reviewMode: "bogus", spendCapPerTxn: 43, currency: "EUR" } }).where(eq(settingsTable.userId, s.auth.user.id));
    expect(await get()).toMatchObject({ reviewMode: "manual", spendCapPerTxn: 43, currency: "EUR" });
  });
  it("the instance reads its approval mode (instance token only)", async () => {
    const s = await signup(t);
    const h = instHeaders(instanceToken(t, s.auth.user.id));
    const r = await t.app.inject({ method: "GET", url: "/internal/instance/settings", headers: h });
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.json()).toMatchObject({ approvalMode: "auto", plan: "free", model: "gemini-3.8-flash", models: ["gemini-3.8-flash"], timeZone: null });
    await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: s.headers, payload: { reviewMode: "smart", timeZone: "America/Toronto" } });
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/settings", headers: h })).json()).toMatchObject({ approvalMode: "smart", plan: "free", timeZone: "America/Toronto" });
    expect((await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: s.headers, payload: { timeZone: "Mars/Base" } })).statusCode).toBe(400);
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/settings", headers: s.headers })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/settings" })).statusCode).toBe(401);
  });
});

describe("whatsapp (qr_link through the instance)", () => {
  it("start points the client at the edge; the instance reports link and unlink", async () => {
    const s = await signup(t);
    const start = await t.app.inject({ method: "POST", url: "/v1/connections/whatsapp/start", headers: s.headers, payload: {} });
    expect(start.statusCode).toBe(200);
    expect(start.json()).toMatchObject({ kind: "qr_link", via: "edge", path: "/u/hermes-cloud/whatsapp/link" });
    expect(start.json().message).toContain("Linked devices");
    expect((await conn(s.headers, "whatsapp")).state).toBe("not_connected"); // nothing claimed until the phone scans

    const h = instHeaders(instanceToken(t, s.auth.user.id));
    const report = (body: object, id = "whatsapp") => t.app.inject({ method: "POST", url: `/internal/instance/connections/${id}/state`, headers: h, payload: body });
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/connections/whatsapp", headers: h })).json()).toEqual({ state: "not_connected", account: null });
    const r = await report({ state: "connected", account: "+15551234567" });
    expect(r.statusCode).toBe(200);
    expect(await conn(s.headers, "whatsapp")).toMatchObject({ state: "connected", account: "+15551234567" });
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/connections/whatsapp", headers: h })).json()).toEqual({ state: "connected", account: "+15551234567" });
    const audit = (await t.app.inject({ method: "GET", url: "/v1/audit", headers: s.headers })).json() as Array<{ action: string; target: string; actor: string }>;
    expect(audit.some((a) => a.action === "connection.connect" && a.target === "whatsapp" && a.actor.startsWith("instance:"))).toBe(true);

    // only qr_link connections, only with an instance token, only valid states
    expect((await report({ state: "connected", account: "x" }, "github")).statusCode).toBe(403);
    expect((await report({ state: "connected" }, "nope")).statusCode).toBe(404);
    expect((await report({ state: "bogus" })).statusCode).toBe(400);
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/connections/whatsapp/state", headers: s.headers, payload: { state: "connected" } })).statusCode).toBe(401);

    // another user's instance can't touch this user's card
    const other = await signup(t);
    await t.app.inject({ method: "POST", url: "/internal/instance/connections/whatsapp/state", headers: instHeaders(instanceToken(t, other.auth.user.id)), payload: { state: "not_connected" } });
    expect((await conn(s.headers, "whatsapp")).state).toBe("connected");

    expect((await report({ state: "not_connected", account: "+1" })).json()).toEqual({ state: "not_connected", account: null });
    expect(await conn(s.headers, "whatsapp")).toMatchObject({ state: "not_connected", account: null });
  });
});

describe("more oauth providers (token auth styles, account labels)", () => {
  let m: TestApp;
  const calls: Array<{ url: string; init: RequestInit }> = [];
  beforeAll(async () => {
    m = await makeApp({
      env: { NOTION_CLIENT_ID: "no-id", NOTION_CLIENT_SECRET: "no-secret", LINEAR_CLIENT_ID: "li-id", LINEAR_CLIENT_SECRET: "li-secret",
        ZOOM_CLIENT_ID: "zo-id", ZOOM_CLIENT_SECRET: "zo-secret", ATLASSIAN_CLIENT_ID: "at-id", ATLASSIAN_CLIENT_SECRET: "at-secret",
        STRAVA_CLIENT_ID: "st-id", STRAVA_CLIENT_SECRET: "st-secret", QUICKBOOKS_CLIENT_ID: "qb-id", QUICKBOOKS_CLIENT_SECRET: "qb-secret",
        SALESFORCE_CLIENT_ID: "sf-id", SALESFORCE_CLIENT_SECRET: "sf-secret", GOOGLE_CLIENT_ID: "go-id", GOOGLE_CLIENT_SECRET: "go-secret" },
      fetch: async (url, init) => {
        calls.push({ url, init });
        if (url === "https://api.notion.com/v1/oauth/token") return json(200, { access_token: "ntn_x", workspace_name: "Alex's Notion", owner: { type: "user" } });
        if (url === "https://api.linear.app/oauth/token") return json(200, { access_token: "lin_x", scope: ["read", "write"], expires_in: 86399 });
        if (url === "https://api.linear.app/graphql") return json(200, { data: { viewer: { email: "alex@example.com", name: "Alex" } } });
        if (url === "https://zoom.us/oauth/token") return json(200, { access_token: "zm_x", refresh_token: "zm_r", expires_in: 3600 });
        if (url === "https://api.zoom.us/v2/users/me") return json(200, { email: "alex@zoom.example" });
        if (url === "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer") return json(200, { access_token: "qb_x", refresh_token: "qb_r", expires_in: 3600 });
        if (url === "https://login.salesforce.com/services/oauth2/token") return json(200, { access_token: "sf_x", refresh_token: "sf_r", instance_url: "https://acme.my.salesforce.com" });
        if (url === "https://login.salesforce.com/services/oauth2/userinfo") return json(200, { email: "alex@acme.com" });
        if (url === "https://www.strava.com/oauth/token") return json(200, { access_token: "sv_x", athlete: { username: null, firstname: "Alex" } });
        if (url === "https://oauth2.googleapis.com/token") return json(200, { access_token: "ya29.x", refresh_token: "1//r", expires_in: 3600 });
        return json(404, {});
      },
    });
  });
  afterAll(async () => { await m.close(); });

  const connect = async (id: string) => {
    const s = await signup(m);
    const r = await m.app.inject({ method: "POST", url: `/v1/connections/${id}/start`, headers: s.headers, payload: {} });
    const u = new URL(r.json().url);
    const cb = await m.app.inject({ method: "GET", url: `/v1/oauth/callback/${id}?code=c1&state=${u.searchParams.get("state")}` });
    expect(cb.statusCode).toBe(200);
    const c = ((await m.app.inject({ method: "GET", url: "/v1/connections", headers: s.headers })).json() as Array<{ id: string; state: string; account?: string; needsReconnect?: boolean }>).find((x) => x.id === id)!;
    return { u, c, token: calls.filter((x) => /oauth\/token|access_token/.test(x.url)).at(-1)! };
  };

  it("youtube shares Google's callback URL, so only one Google redirect URI has to be registered", async () => {
    const s = await signup(m);
    const r = await m.app.inject({ method: "POST", url: "/v1/connections/youtube/start", headers: s.headers, payload: {} });
    const u = new URL(r.json().url);
    expect(u.searchParams.get("redirect_uri")).toBe("https://api.test/v1/oauth/callback/google");
    const state = u.searchParams.get("state");
    // youtube has no callback URL of its own (connectionsForCallback("youtube") is empty), so its path is unknown
    expect((await m.app.inject({ method: "GET", url: `/v1/oauth/callback/youtube?code=c1&state=${state}` })).statusCode).toBe(404);
    expect((await m.app.inject({ method: "GET", url: `/v1/oauth/callback/google?code=c1&state=${state}` })).statusCode).toBe(200);
    const tok = calls.filter((x) => x.url === "https://oauth2.googleapis.com/token").at(-1)!;
    expect(new URLSearchParams(String(tok.init.body)).get("redirect_uri")).toBe("https://api.test/v1/oauth/callback/google");
    const list = (await m.app.inject({ method: "GET", url: "/v1/connections", headers: s.headers })).json() as Array<{ id: string; state: string }>;
    expect(list.find((x) => x.id === "youtube")?.state).toBe("connected");
  });

  it("notion: owner=user, no scope param, Basic client auth with a JSON body, workspace as the account", async () => {
    const { u, c, token } = await connect("notion");
    expect(u.searchParams.get("owner")).toBe("user");
    expect(u.searchParams.has("scope")).toBe(false);
    const h = token.init.headers as Record<string, string>;
    expect(h.authorization).toBe(`Basic ${Buffer.from("no-id:no-secret").toString("base64")}`);
    const body = JSON.parse(String(token.init.body));
    expect(body).toMatchObject({ grant_type: "authorization_code", code: "c1" });
    expect(body.client_secret).toBeUndefined();
    expect(c).toMatchObject({ state: "connected", account: "Alex's Notion" });
  });

  it("linear: comma scopes, form body with the secret, GraphQL viewer as the account, array scope grant tolerated", async () => {
    const { u, c, token } = await connect("linear");
    expect(u.searchParams.get("scope")).toBe("read"); // write is asked for when Vixi first needs it
    expect(new URLSearchParams(String(token.init.body)).get("client_secret")).toBe("li-secret");
    expect(calls.find((x) => x.url === "https://api.linear.app/graphql")!.init.method).toBe("POST");
    expect(c).toMatchObject({ state: "connected", account: "alex@example.com" });
    expect(c.needsReconnect).toBeUndefined();
  });

  it("zoom: Basic auth, profile email; atlassian asks for offline_access and the api audience", async () => {
    const { c, token } = await connect("zoom");
    expect((token.init.headers as Record<string, string>).authorization).toMatch(/^Basic /);
    expect(c.account).toBe("alex@zoom.example");
    const s = await signup(m);
    const at = new URL((await m.app.inject({ method: "POST", url: "/v1/connections/atlassian/start", headers: s.headers, payload: {} })).json().url);
    expect(at.searchParams.get("audience")).toBe("api.atlassian.com");
    expect(at.searchParams.get("scope")).toContain("offline_access");
  });

  it("strava: athlete name from the token response when the username is empty", async () => {
    expect((await connect("strava")).c.account).toBe("Alex");
  });

  it("quickbooks keeps the callback's realmId; salesforce gets an assumed expiry so it is refreshed", async () => {
    const s = await signup(m);
    const read = async (id: string) => (await m.app.inject({ method: "GET", url: `/internal/instance/vault/connection:${id}`, headers: instHeaders(instanceToken(m, s.auth.user.id)) })).json().values;
    for (const id of ["quickbooks", "salesforce"]) {
      const u = new URL((await m.app.inject({ method: "POST", url: `/v1/connections/${id}/start`, headers: s.headers, payload: {} })).json().url);
      const extra = id === "quickbooks" ? "&realmId=9341" : "";
      expect((await m.app.inject({ method: "GET", url: `/v1/oauth/callback/${id}?code=c1&state=${u.searchParams.get("state")}${extra}` })).statusCode).toBe(200);
    }
    expect(await read("quickbooks")).toMatchObject({ access_token: "qb_x", realmId: "9341" });
    expect(await read("salesforce")).toMatchObject({ instance_url: "https://acme.my.salesforce.com", expires_in: "3600" });
  });
});

describe("UX-CONN-6: read-only first, write access on demand", () => {
  let g: TestApp;
  let grant = "";
  let email = "alex@example.com";
  let deny = false;
  beforeAll(async () => {
    g = await makeApp({
      env: { GOOGLE_CLIENT_ID: "go-id", GOOGLE_CLIENT_SECRET: "go-secret", SLACK_CLIENT_ID: "sl-id", SLACK_CLIENT_SECRET: "sl-secret" },
      fetch: async (url) => {
        if (url === "https://oauth2.googleapis.com/token") {
          if (deny) return json(400, { error: "invalid_grant" });
          return json(200, { access_token: `ya29.${grant.length}`, refresh_token: "1//r", expires_in: 3600, scope: grant, id_token: fakeJwt({ email }) });
        }
        return json(404, {});
      },
    });
  });
  afterAll(async () => { await g.close(); });
  const G = "https://www.googleapis.com/auth/";
  const READ = `openid ${G}userinfo.email ${G}gmail.readonly ${G}calendar.readonly ${G}drive.readonly`;
  const list = async (h: Record<string, string>) => (await g.app.inject({ method: "GET", url: "/v1/connections", headers: h })).json() as Array<Record<string, unknown>>;
  const google = async (h: Record<string, string>) => (await list(h)).find((c) => c.id === "google")!;
  const start = async (h: Record<string, string>, payload: object = {}) => (await g.app.inject({ method: "POST", url: "/v1/connections/google/start", headers: h, payload })).json();
  const callback = async (url: string, q = "code=c1") => g.app.inject({ method: "GET", url: `/v1/oauth/callback/google?${q}&state=${new URL(url).searchParams.get("state")}` });
  const connectRead = async () => {
    const s = await signup(g);
    const r = await start(s.headers);
    grant = READ; email = "alex@example.com"; deny = false;
    expect((await callback(r.url)).statusCode).toBe(200);
    return s;
  };

  it("first connect asks Google only for read scopes", async () => {
    const s = await signup(g);
    const r = await start(s.headers);
    expect(new URL(r.url).searchParams.get("scope")).toBe(`openid email ${G}gmail.readonly ${G}calendar.readonly ${G}drive.readonly`);
    expect(r.upgrade).toBeUndefined();
  });
  it("first connect for calendar access asks for calendar.readonly alone (QA-078)", async () => {
    const s = await signup(g);
    const r = await start(s.headers, { access: "calendar_read" });
    expect(new URL(r.url).searchParams.get("scope")).toBe(`openid email ${G}calendar.readonly`);
  });
  it("a full read grant is connected with write capabilities off, never needsReconnect", async () => {
    const s = await connectRead();
    const c = await google(s.headers);
    expect(c).toMatchObject({ state: "connected", account: "alex@example.com" });
    expect(c.needsReconnect).toBeUndefined();
    expect(c.limited).toBeUndefined();
    expect((c.access as Array<{ id: string; on: boolean }>).filter((a) => a.on).map((a) => a.id)).toEqual(["gmail_read", "calendar_read", "drive_read"]);
    for (const x of await list(s.headers)) if (x.kind === "oauth") expect(x.needsReconnect).toBeUndefined();
  });
  it("a partial first grant (Drive unticked) is limited, not amber", async () => {
    const s = await signup(g);
    const r = await start(s.headers);
    grant = `openid ${G}gmail.readonly ${G}calendar.readonly`;
    await callback(r.url);
    expect(await google(s.headers)).toMatchObject({ state: "connected", limited: true });
    // Allow on the Permissions sheet re-asks for just the missing read access, as an upgrade.
    const up = await start(s.headers);
    expect(up.upgrade).toBe(true);
    expect(new URL(up.url).searchParams.get("scope")).toBe(`openid email ${G}drive.readonly`);
    // unticked again: nothing was allowed, so the popup says so and the card stays limited
    expect((await callback(up.url)).body).toContain("No changes made");
    expect(await google(s.headers)).toMatchObject({ state: "connected", limited: true });
  });
  it("an upgrade asks only for the new scope, keeps the card connected, and records the union", async () => {
    const s = await connectRead();
    const r = await start(s.headers, { access: "gmail_send" });
    const u = new URL(r.url);
    expect(r.upgrade).toBe(true);
    expect(u.searchParams.get("scope")).toBe(`openid email ${G}gmail.compose`);
    expect(u.searchParams.get("include_granted_scopes")).toBe("true");
    expect((await google(s.headers)).state).toBe("connected");
    grant = `${READ} ${G}gmail.compose`;
    const cb = await callback(r.url);
    expect(cb.statusCode).toBe(200);
    const c = await google(s.headers);
    expect((c.access as Array<{ id: string; on: boolean }>).find((a) => a.id === "gmail_send")!.on).toBe(true);
    const v = await g.app.inject({ method: "GET", url: "/internal/instance/vault/connection:google", headers: instHeaders(instanceToken(g, s.auth.user.id)) });
    expect(v.json().values.scope).toContain("gmail.compose");
    const inst = (await g.app.inject({ method: "GET", url: "/internal/instance/connections", headers: instHeaders(instanceToken(g, s.auth.user.id)) })).json() as Array<Record<string, unknown>>;
    expect(inst.find((x) => x.id === "google")!.access).toEqual(c.access);
  });
  it("a denied upgrade, a narrower grant or another account changes nothing", async () => {
    const s = await connectRead();
    const before = (await g.app.inject({ method: "GET", url: "/internal/instance/vault/connection:google", headers: instHeaders(instanceToken(g, s.auth.user.id)) })).json().values.access_token;
    const denied = await start(s.headers, { access: "gmail_send" });
    const d = await callback(denied.url, "error=access_denied");
    expect(d.body).toContain("No changes made");
    const narrower = await start(s.headers, { access: "gmail_send" });
    grant = `openid ${G}gmail.readonly ${G}gmail.compose`;
    expect((await callback(narrower.url)).body).toContain("No changes made");
    // granular consent: the user unticked the permission being asked for, so the old scope set comes back
    const unticked = await start(s.headers, { access: "gmail_send" });
    grant = READ;
    const u = await callback(unticked.url);
    expect(u.statusCode).toBe(400);
    expect(u.body).toContain("No changes made");
    expect((await g.ctx.db.select().from(audit).where(eq(audit.userId, s.auth.user.id))).some((r) => r.action === "connection.upgrade")).toBe(false);
    const other = await start(s.headers, { access: "gmail_send" });
    grant = `${READ} ${G}gmail.compose`; email = "someone@else.com";
    expect((await callback(other.url)).body).toContain("different account");
    // cancelling an upgrade from the client leaves it alone too
    const cancelled = await start(s.headers, { access: "calendar_edit" });
    expect((await g.app.inject({ method: "POST", url: "/v1/connections/google/cancel", headers: s.headers, payload: { flowId: cancelled.flowId } })).json().state).toBe("connected");
    const c = await google(s.headers);
    expect(c).toMatchObject({ state: "connected", account: "alex@example.com" });
    expect((c.access as Array<{ id: string; on: boolean; write: boolean }>).some((a) => a.write && a.on)).toBe(false);
    const after = (await g.app.inject({ method: "GET", url: "/internal/instance/vault/connection:google", headers: instHeaders(instanceToken(g, s.auth.user.id)) })).json().values.access_token;
    expect(after).toBe(before);
  });
  it("old broad grants count as all on (no prompt); unknown capability ids are refused", async () => {
    const s = await connectRead();
    await g.ctx.db.update(connectionsTable).set({ scopes: ["gmail.modify", "calendar", "drive.readonly"] }).where(eq(connectionsTable.userId, s.auth.user.id));
    const c = await google(s.headers);
    // Tasks (todo sync) came later than those grants: the one capability still off, and a write, so not "limited".
    expect((c.access as Array<{ id: string; on: boolean }>).filter((a) => a.id !== "tasks_edit").every((a) => a.on)).toBe(true);
    expect((c.access as Array<{ id: string; on: boolean }>).find((a) => a.id === "tasks_edit")?.on).toBe(false);
    expect(c.limited).toBeUndefined();
    expect((await g.app.inject({ method: "POST", url: "/v1/connections/google/start", headers: s.headers, payload: { access: "nope" } })).statusCode).toBe(400);
  });
  it("slack (not incremental) re-asks for read + writes already on + the new one", async () => {
    const s = await signup(g);
    await g.ctx.db.insert(connectionsTable).values({ userId: s.auth.user.id, connectionId: "slack", state: "connected", account: "HQ",
      vaultItemId: await g.ctx.vault.put(s.auth.user.id, { service: "slack", name: "HQ", values: { access_token: "xoxp" } }), scopes: [...SLACK_SCOPES] });
    const r = await (await g.app.inject({ method: "POST", url: "/v1/connections/slack/start", headers: s.headers, payload: { access: "slack_send" } })).json();
    expect(r.upgrade).toBe(true);
    expect(new URL(r.url).searchParams.get("user_scope")).toBe([...SLACK_SCOPES, "chat:write"].join(","));
  });
});

describe("UX-CONN-7: Telegram bot without a token paste or pairing code", () => {
  const MANAGER = "7000000001:" + "M".repeat(35);
  const NEW_TOKEN = "7000000002:" + "N".repeat(35);
  const OWN = "7000000003:" + "O".repeat(35);
  const tgCalls: Array<{ token: string; method: string; body: Record<string, unknown> }> = [];
  let updates: unknown[] = [];
  let tokenGate: Promise<void> | undefined; // holds getManagedBotToken open (a claim in flight)
  let tokenFails = false;
  const fake = async (url: string, init: RequestInit) => {
    const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(url);
    if (!m) return json(404, {});
    const [, token, method] = m;
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    tgCalls.push({ token: token!, method: method!, body });
    if (method === "getMe") {
      if (token === MANAGER) return json(200, { ok: true, result: { id: 7000000001, is_bot: true, username: "VixiManagerBot", can_manage_bots: true } });
      if (token === OWN) return json(200, { ok: true, result: { id: 7000000003, is_bot: true, username: "my_vixi_bot" } });
      return json(401, { ok: false, description: "Unauthorized" });
    }
    if (method === "getManagedBotToken") {
      await tokenGate;
      return tokenFails ? json(200, { ok: false, description: "Bad Request: nope" }) : json(200, { ok: true, result: NEW_TOKEN });
    }
    if (method === "getUpdates") return json(200, { ok: true, result: updates });
    return json(200, { ok: true, result: true });
  };
  let mt: TestApp;
  let ot: TestApp;
  beforeAll(async () => {
    mt = await makeApp({ env: { TELEGRAM_MANAGER_BOT_TOKEN: MANAGER }, fetch: fake });
    ot = await makeApp({ fetch: fake });
  });
  afterAll(async () => { await mt.close(); await ot.close(); });
  const tgConn = async (a: TestApp, h: Record<string, string>) => ((await a.app.inject({ method: "GET", url: "/v1/connections", headers: h })).json() as Array<{ id: string; state: string; account?: string }>).find((c) => c.id === "telegram")!;
  const hook = (payload: object, secret?: string) => mt.app.inject({ method: "POST", url: "/v1/telegram/manager/webhook", payload, headers: secret === undefined ? {} : { "x-telegram-bot-api-secret-token": secret } });
  const SECRET = () => sha256(`tg-webhook:${MANAGER}`).slice(0, 48);
  const vaultOf = async (a: TestApp, userId: string) => (await a.app.inject({ method: "GET", url: "/internal/instance/vault/connection:telegram", headers: instHeaders(instanceToken(a, userId)) })).json().values;

  it("managed: one link, Create in Telegram, connected with the owner, welcome sent", async () => {
    const s = await signup(mt);
    const r = (await mt.app.inject({ method: "POST", url: "/v1/connections/telegram/start", headers: s.headers, payload: {} })).json();
    expect(r).toMatchObject({ kind: "telegram_bot", mode: "managed" });
    expect(r.suggested).toMatch(/^vixi_[a-z2-7]{8}_bot$/);
    expect(r.link).toBe(`https://t.me/newbot/VixiManagerBot/${r.suggested}?name=Vixi`);
    expect(r.claimLink).toMatch(/^https:\/\/t\.me\/VixiManagerBot\?start=[A-Za-z0-9_-]+$/);
    expect((await hook({ update_id: 1 }, "wrong")).statusCode).toBe(401);
    expect((await hook({ update_id: 1 })).statusCode).toBe(401);
    const ok = await hook({ update_id: 2, managed_bot: { user: { id: 555, first_name: "Alex" }, bot: { id: 9001, is_bot: true, username: r.suggested } } }, SECRET());
    expect(ok.statusCode).toBe(200);
    expect(await tgConn(mt, s.headers)).toMatchObject({ state: "connected", account: `@${r.suggested}` });
    expect(await vaultOf(mt, s.auth.user.id)).toMatchObject({ bot_token: NEW_TOKEN, owner_id: "555", managed: "1", bot_id: "9001" });
    expect(tgCalls.find((c) => c.method === "getManagedBotToken")!.body).toEqual({ user_id: 9001 });
    expect(tgCalls.find((c) => c.method === "setManagedBotAccessSettings")!.body).toEqual({ user_id: 9001, is_access_restricted: true });
    expect(tgCalls.find((c) => c.method === "sendMessage" && c.token === NEW_TOKEN)!.body).toMatchObject({ chat_id: 555 });
    const poll = (await mt.app.inject({ method: "POST", url: "/v1/connections/telegram/poll", headers: s.headers, payload: { flowId: r.flowId } })).json();
    expect(poll).toMatchObject({ state: "connected", account: `@${r.suggested}` });
    // disconnect replaces the token so any copy stops working
    expect((await mt.app.inject({ method: "DELETE", url: "/v1/connections/telegram", headers: s.headers })).statusCode).toBe(204);
    expect(tgCalls.find((c) => c.method === "replaceManagedBotToken")!.body).toEqual({ user_id: 9001 });
  });
  it("managed: /poll says connecting (never the old or an empty account) while the claim is in flight, and not_connected if it fails", async () => {
    const s = await signup(mt);
    const poll = async (flowId: string) => (await mt.app.inject({ method: "POST", url: "/v1/connections/telegram/poll", headers: s.headers, payload: { flowId } })).json();
    const start = async () => (await mt.app.inject({ method: "POST", url: "/v1/connections/telegram/start", headers: s.headers, payload: {} })).json();
    // a first bot is connected, then the user connects again
    const first = await start();
    await hook({ update_id: 30, managed_bot: { user: { id: 3131 }, bot: { id: 9201, is_bot: true, username: first.suggested } } }, SECRET());
    expect(await tgConn(mt, s.headers)).toMatchObject({ state: "connected", account: `@${first.suggested}` });
    const second = await start();
    let release!: () => void;
    tokenGate = new Promise<void>((r) => { release = r; });
    const claim = hook({ update_id: 31, managed_bot: { user: { id: 3131 }, bot: { id: 9202, is_bot: true, username: second.suggested } } }, SECRET());
    await vi.waitFor(() => expect(tgCalls.filter((c) => c.method === "getManagedBotToken" && (c.body as { user_id: number }).user_id === 9202)).toHaveLength(1));
    expect(await poll(second.flowId)).toEqual({ state: "connecting" });
    release(); tokenGate = undefined;
    expect((await claim).statusCode).toBe(200);
    expect(await poll(second.flowId)).toEqual({ state: "connected", account: `@${second.suggested}` });
    // a claim that fails after the user tapped Create is reported as failed, never as connected
    const third = await start();
    tokenFails = true;
    await hook({ update_id: 32, managed_bot: { user: { id: 3131 }, bot: { id: 9203, is_bot: true, username: third.suggested } } }, SECRET());
    tokenFails = false;
    expect(await poll(third.flowId)).toMatchObject({ state: "not_connected", error: expect.stringContaining("nope") });
    expect(await tgConn(mt, s.headers)).toMatchObject({ state: "connected", account: `@${second.suggested}` });
  });
  it("managed: a renamed bot is linked through /start <code> and the holding entry", async () => {
    const s = await signup(mt);
    const r = (await mt.app.inject({ method: "POST", url: "/v1/connections/telegram/start", headers: s.headers, payload: {} })).json();
    await hook({ update_id: 3, managed_bot: { user: { id: 777 }, bot: { id: 9002, is_bot: true, username: "my_renamed_bot" } } }, SECRET());
    expect((await tgConn(mt, s.headers)).state).toBe("not_connected"); // held until the /start link names the flow
    const code = new URL(r.claimLink).searchParams.get("start");
    await hook({ update_id: 4, message: { message_id: 1, text: `/start ${code}`, from: { id: 777 }, chat: { id: 777, type: "private" } } }, SECRET());
    expect(await tgConn(mt, s.headers)).toMatchObject({ state: "connected", account: "@my_renamed_bot" });
  });
  it("managed: an owner change in @BotFather disconnects", async () => {
    const s = await signup(mt);
    const r = (await mt.app.inject({ method: "POST", url: "/v1/connections/telegram/start", headers: s.headers, payload: {} })).json();
    await hook({ update_id: 5, managed_bot: { user: { id: 888 }, bot: { id: 9003, is_bot: true, username: r.suggested } } }, SECRET());
    expect((await tgConn(mt, s.headers)).state).toBe("connected");
    await hook({ update_id: 6, managed_bot: { user: { id: 999 }, bot: { id: 9003, is_bot: true, username: r.suggested } } }, SECRET());
    expect((await tgConn(mt, s.headers)).state).toBe("not_connected");
  });
  it("managed: reconnecting releases the old bot, whose later updates can't touch the new connection", async () => {
    const s = await signup(mt);
    const make = async (botId: number, update: number) => {
      const r = (await mt.app.inject({ method: "POST", url: "/v1/connections/telegram/start", headers: s.headers, payload: {} })).json();
      await hook({ update_id: update, managed_bot: { user: { id: 1234 }, bot: { id: botId, is_bot: true, username: r.suggested } } }, SECRET());
      return r.suggested as string;
    };
    await make(9101, 20);
    const before = tgCalls.length;
    const second = await make(9102, 21);
    expect(await tgConn(mt, s.headers)).toMatchObject({ state: "connected", account: `@${second}` });
    expect(tgCalls.slice(before).find((c) => c.method === "replaceManagedBotToken")!.body).toEqual({ user_id: 9101 });
    // The old bot's token change or owner change in @BotFather is no longer this user's business.
    await hook({ update_id: 22, managed_bot: { user: { id: 1234 }, bot: { id: 9101, is_bot: true, username: "old_bot" } } }, SECRET());
    await hook({ update_id: 23, managed_bot: { user: { id: 4321 }, bot: { id: 9101, is_bot: true, username: "old_bot" } } }, SECRET());
    expect(await tgConn(mt, s.headers)).toMatchObject({ state: "connected", account: `@${second}` });
    expect(await vaultOf(mt, s.auth.user.id)).toMatchObject({ bot_id: "9102" });
  });
  it("own bot: bad token refused, Start in the bot connects without a code, cancel clears the token", async () => {
    const s = await signup(ot);
    const r = (await ot.app.inject({ method: "POST", url: "/v1/connections/telegram/start", headers: s.headers, payload: {} })).json();
    expect(r).toMatchObject({ kind: "telegram_bot", mode: "own", botFatherUrl: "https://t.me/BotFather" });
    const bad = await ot.app.inject({ method: "POST", url: "/v1/connections/telegram/token", headers: s.headers, payload: { flowId: r.flowId, token: "123:nope" } });
    expect(bad.statusCode).toBe(400);
    const ok = (await ot.app.inject({ method: "POST", url: "/v1/connections/telegram/token", headers: s.headers, payload: { flowId: r.flowId, token: OWN } })).json();
    expect(ok.bot).toBe("my_vixi_bot");
    const code = new URL(ok.startLink).searchParams.get("start");
    updates = [{ update_id: 10, message: { message_id: 1, text: `/start ${code}`, from: { id: 4242 }, chat: { id: 4242, type: "private" } } }];
    const p = (await ot.app.inject({ method: "POST", url: "/v1/connections/telegram/poll", headers: s.headers, payload: { flowId: r.flowId } })).json();
    expect(p).toMatchObject({ state: "connected", account: "@my_vixi_bot" });
    expect(await vaultOf(ot, s.auth.user.id)).toMatchObject({ bot_token: OWN, owner_id: "4242" });
    updates = [];
    // a second attempt that is cancelled drops its parked token and leaves the working bot alone
    const s2 = await signup(ot);
    const r2 = (await ot.app.inject({ method: "POST", url: "/v1/connections/telegram/start", headers: s2.headers, payload: {} })).json();
    await ot.app.inject({ method: "POST", url: "/v1/connections/telegram/token", headers: s2.headers, payload: { flowId: r2.flowId, token: OWN } });
    expect((await ot.app.inject({ method: "GET", url: "/v1/vault", headers: s2.headers })).json()).toHaveLength(1);
    await ot.app.inject({ method: "POST", url: "/v1/connections/telegram/cancel", headers: s2.headers, payload: { flowId: r2.flowId } });
    expect((await ot.app.inject({ method: "GET", url: "/v1/vault", headers: s2.headers })).json()).toEqual([]);
    expect((await tgConn(ot, s2.headers)).state).toBe("not_connected");
  });
});
