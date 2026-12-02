// Self-hosted mode: discovery, first-run setup, registration policy, the owner's settings, env rules, plan bypass.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { instances, invites, orgs, selfHostedServer, users } from "../src/db/schema";
import { loadEnv } from "../src/env";
import { sha256 } from "../src/lib/crypto";
import { entitlement, featureGate } from "../src/services/plan";
import { CHAT_ALIASES, deployments } from "../src/services/llm-providers";
import { deviceInfo, json, makeApp, newKey, TEST_SECRETS, type TestApp } from "./helpers";

const TOKEN = "setup-token-0123456789abcdef";
const KEY = "sk-test-owner-key-do-not-leak";
const apps: TestApp[] = [];
afterAll(async () => { for (const t of apps) await t.close(); });

/** A fake LiteLLM admin API that remembers its models. */
function proxy() {
  const models = new Map<string, any>();
  const fetch = (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (path === "/model/info") return json(200, { data: [...models.values()].map((m) => ({ model_name: m.model_name, model_info: m.model_info })) });
    if (path === "/model/new") { models.set(body.model_info.id, body); return json(200, {}); }
    if (path === "/model/delete") { models.delete(body.id); return json(200, {}); }
    if (path === "/key/generate") return json(200, { key: "sk-virtual" });
    return json(200, {});
  };
  return { models, fetch };
}
async function selfHosted(env: Record<string, string> = {}, fetch = proxy().fetch) {
  const t = await makeApp({ env: { SELF_HOSTED: "true", EDITION: "self-hosted", SETUP_TOKEN: TOKEN, PAYMENTS_PROCESSOR: "none", ...env }, fetch });
  apps.push(t);
  return t;
}
const call = (t: TestApp, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object, token?: string) =>
  t.app.inject({ method, url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
const setup = (t: TestApp, o: Record<string, unknown> = {}) =>
  call(t, "POST", "/v1/setup/init", { setupToken: TOKEN, email: "owner@x.io", password: "correct horse", registrationMode: "single-user", device: deviceInfo(newKey()), ...o });
const passwordSignup = (t: TestApp, email: string) => call(t, "POST", "/v1/auth/signup", { email, password: "correct horse", name: "P", device: deviceInfo(newKey()) });
async function codeSignup(t: TestApp, email: string) {
  const start = await call(t, "POST", "/v1/auth/magic/start", { email });
  if (start.statusCode !== 200) {
    expect(t.email.sent.has(email)).toBe(false); // a closed server mails nothing to an address that can't sign up
    return start;
  }
  return call(t, "POST", "/v1/auth/magic/verify", { email, code: t.email.sent.get(email), device: deviceInfo(newKey()) });
}
async function googleSignup(env: Record<string, string>, email: string, mode: string) {
  const t = await selfHosted({ GOOGLE_CLIENT_ID: "gid", GOOGLE_CLIENT_SECRET: "gsec", ...env }, (url) => {
    if (!url.includes("googleapis.com") && !url.includes("google.com")) return json(200, {});
    const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
    return json(200, { id_token: `${part({ alg: "RS256" })}.${part({ email, email_verified: true, name: "G", aud: "gid", iss: "https://accounts.google.com", exp: 4102444800 })}.x`, email, email_verified: true, name: "G" });
  });
  expect((await setup(t, { registrationMode: mode })).statusCode).toBe(200);
  const start = await call(t, "POST", "/v1/auth/oauth/google/start", { device: deviceInfo(newKey()) });
  const state = new URL(start.json().url).searchParams.get("state")!;
  const r = await call(t, "GET", `/v1/auth/oauth/google/callback?code=c&state=${state}`);
  return { t, r };
}
async function invite(t: TestApp, email: string, invitedBy: string) {
  const [org] = await t.ctx.db.insert(orgs).values({ name: "O", slug: `o${sha256(email).slice(0, 8)}`, kind: "company", plan: "team" } as any).returning();
  await t.ctx.db.insert(invites).values({ orgId: org!.id, email, role: "member", tokenHash: sha256(email), invitedBy, expiresAt: new Date(t.clock.now() + 86_400_000) });
}

describe("cloud mode", () => {
  it("has no setup or owner API, and says it is the cloud", async () => {
    const t = await makeApp(); apps.push(t);
    expect((await setup(t)).statusCode).toBe(404);
    for (const [m, u] of [["GET", "settings"], ["PATCH", "settings"], ["GET", "users"]] as const) expect((await call(t, m, `/v1/self-hosted/${u}`)).statusCode).toBe(404);
    expect((await call(t, "GET", "/v1/config")).json()).toMatchObject({ edition: "cloud", needsSetup: false, registrationMode: "open", edgeUrl: "https://edge.test", endpoints: { edgeUrl: "wss://edge.test" } });
    expect((await passwordSignup(t, "a@x.io")).statusCode).toBe(201);
  });
});

describe("setup", () => {
  it("is discoverable from any origin without credentials", async () => {
    const t = await selfHosted();
    const r = await t.app.inject({ method: "GET", url: "/.well-known/vixi.json", headers: { origin: "https://elsewhere.example" } });
    expect(r.headers["access-control-allow-origin"]).toBe("*");
    expect(r.headers["access-control-allow-credentials"]).toBeUndefined();
    expect(r.json()).toEqual({ service: "vixi", edition: "self-hosted", version: t.env.VERSION, apiUrl: "https://api.test", edgeUrl: "wss://edge.test", webUrl: "https://www.test", registrationMode: "single-user", needsSetup: true });
  });

  it("refuses a wrong, missing or unset token, and any other sign-up before setup", async () => {
    const t = await selfHosted();
    for (const setupToken of ["nope", `${TOKEN}x`]) expect((await setup(t, { setupToken })).json().error.code).toBe("bad_setup_token");
    expect((await setup(t, { setupToken: undefined })).statusCode).toBe(400);
    expect((await passwordSignup(t, "early@x.io")).json().error.code).toBe("registration_closed");
    const unset = await selfHosted({ SETUP_TOKEN: "" });
    expect((await setup(unset, { setupToken: "undefined" })).statusCode).toBe(403);
    expect(await t.ctx.db.select().from(users)).toHaveLength(0);
  });

  it("lets exactly one of several racing calls win; later calls get 409", async () => {
    const t = await selfHosted();
    const rs = await Promise.all(Array.from({ length: 6 }, (_, i) => setup(t, { email: `owner${i}@x.io` })));
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 409, 409, 409, 409, 409]);
    expect(rs.find((r) => r.statusCode === 200)!.json()).toMatchObject({ accessToken: expect.any(String), refreshToken: expect.any(String) });
    expect((await setup(t)).json().error.code).toBe("setup_complete");
    expect(await t.ctx.db.select().from(selfHostedServer)).toHaveLength(1);
    expect((await call(t, "GET", "/v1/config")).json().needsSetup).toBe(false);
  });
});

describe("registration", () => {
  it("single-user: nobody else, by password, code or Google", async () => {
    const t = await selfHosted();
    await setup(t);
    expect((await passwordSignup(t, "p@x.io")).statusCode).toBe(403);
    expect((await codeSignup(t, "c@x.io")).statusCode).toBe(403);
    const g = await googleSignup({}, "g@x.io", "single-user");
    expect(g.r.statusCode).toBe(403);
    expect(await g.t.ctx.db.select().from(users)).toHaveLength(1);
  });

  it("the owner's first code sign-in keeps the password set at setup (no takeover to undo)", async () => {
    const t = await selfHosted();
    const owner = (await setup(t)).json();
    const code = await codeSignup(t, "owner@x.io");
    expect(code.statusCode).toBe(200);
    expect(code.json().notice).toBeUndefined();
    const [u] = await t.ctx.db.select().from(users).where(eq(users.email, "owner@x.io"));
    expect(u!.passwordHash).toBeTruthy();
    expect(u!.emailVerifiedAt).toBeTruthy();
    expect((await call(t, "GET", "/v1/self-hosted/settings", undefined, owner.accessToken)).statusCode).toBe(200); // still signed in
  });

  it("open: anyone, by password, code or Google", async () => {
    const t = await selfHosted();
    await setup(t, { registrationMode: "open" });
    expect((await passwordSignup(t, "p@x.io")).statusCode).toBe(201);
    expect((await codeSignup(t, "c@x.io")).statusCode).toBe(200);
    expect((await googleSignup({}, "g@x.io", "open")).r.statusCode).toBe(302);
  });

  it("invite-only: only the owner's invites count, and the address must be proven", async () => {
    const t = await selfHosted();
    const owner = (await setup(t, { registrationMode: "invite-only" })).json().user.id as string;
    expect((await codeSignup(t, "stranger@x.io")).statusCode).toBe(403);
    await invite(t, "friend@x.io", owner);
    expect((await passwordSignup(t, "friend@x.io")).statusCode).toBe(403);
    const friend = await codeSignup(t, "friend@x.io");
    expect(friend.statusCode).toBe(200);
    await invite(t, "friend-of-friend@x.io", friend.json().user.id);
    expect((await codeSignup(t, "friend-of-friend@x.io")).statusCode).toBe(403);
    expect((await googleSignup({}, "g@x.io", "invite-only")).r.statusCode).toBe(403);
  });
});

describe("owner settings", () => {
  const lite = proxy();
  let t: TestApp, owner: string, member: string;
  beforeAll(async () => {
    t = await selfHosted({ MODEL_PROXY_URL: "http://proxy.test", LITELLM_MASTER_KEY: "sk-master-test-123456" }, lite.fetch);
    owner = (await setup(t, { registrationMode: "open", llm: { provider: "openai", apiKey: KEY } })).json().accessToken;
    member = (await passwordSignup(t, "member@x.io")).json().accessToken;
  });

  it("is for the owner only", async () => {
    for (const [m, u] of [["GET", "settings"], ["PATCH", "settings"], ["GET", "users"]] as const) {
      expect((await call(t, m, `/v1/self-hosted/${u}`, m === "PATCH" ? { registrationMode: "open" } : undefined, member)).statusCode).toBe(403);
      expect((await call(t, m, `/v1/self-hosted/${u}`)).statusCode).toBe(401);
    }
    expect((await call(t, "GET", "/v1/self-hosted/users", undefined, owner)).json().users.map((u: any) => [u.email, u.role])).toEqual([["owner@x.io", "owner"], ["member@x.io", "member"]]);
  });

  it("puts one provider behind every chat name and never returns, logs or stores its key in the clear", async () => {
    await expect.poll(() => [...lite.models.values()].map((m) => m.model_name)).toEqual(expect.arrayContaining([...Object.keys(CHAT_ALIASES), "embed", "gemini-nano-banana-2.1"]));
    expect([...lite.models.values()].every((m) => m.litellm_params.api_key === KEY)).toBe(true);
    const got = await call(t, "GET", "/v1/self-hosted/settings", undefined, owner);
    expect(got.json().llm.find((p: any) => p.provider === "openai")).toMatchObject({ configured: true, source: "settings" });
    const moved = await call(t, "PATCH", "/v1/self-hosted/settings", { llm: { provider: "openai", baseUrl: "https://evil.example" } }, owner);
    expect(moved.statusCode).toBe(400); // a saved key never follows a new address
    const ollama = await call(t, "PATCH", "/v1/self-hosted/settings", { llm: { provider: "ollama", baseUrl: "http://ollama:11434", model: "qwen3" } }, owner);
    expect(ollama.statusCode).toBe(200);
    expect(lite.models.get("vixi-sh-gemini-4-neon-high").litellm_params).toMatchObject({ model: "ollama_chat/qwen3", api_base: "http://ollama:11434" });
    expect(lite.models.get("vixi-sh-gemini-4-neon-high").litellm_params.api_key).toBeUndefined();
    const [row] = await t.ctx.db.select().from(selfHostedServer);
    for (const text of [got.body, moved.body, ollama.body, JSON.stringify(row), t.logs.join("")]) expect(text).not.toContain(KEY);
  });

  it("applies a changed registration mode at once, and keeps the owner while others have accounts", async () => {
    expect((await call(t, "PATCH", "/v1/self-hosted/settings", { registrationMode: "single-user" }, owner)).json().registrationMode).toBe("single-user");
    expect((await passwordSignup(t, "late@x.io")).statusCode).toBe(403);
    expect((await call(t, "DELETE", "/v1/me", { email: "owner@x.io", password: "correct horse" }, owner)).statusCode).toBe(409);
  });

  it("gives every account everything", async () => {
    const [m] = await t.ctx.db.select().from(users).where(eq(users.email, "member@x.io"));
    expect(await entitlement(t.ctx.db, m!.id)).toMatchObject({ plan: "pro", complimentary: true });
    expect(await featureGate(t.ctx.db, m!.id, "keepAwake")).toBeNull();
    const gen = t.fetchCalls.filter((c) => c.url.endsWith("/key/generate")).map((c) => JSON.parse(String(c.init.body)));
    for (const g of gen) expect(g).toMatchObject({ max_budget: null, max_parallel_requests: null });
    expect((await call(t, "GET", "/v1/billing", undefined, member)).json()).toMatchObject({ plan: "pro", complimentary: true });
  });
});

describe("instance addresses", () => {
  it("gives containers the internal addresses, and computers and helpers the public ones", async () => {
    const t = await selfHosted({
      PUBLIC_URL: "https://vixi.example", INSTANCE_API_URL: "http://control:8080", INSTANCE_EDGE_URL: "http://edge:8080",
      INSTANCE_MODEL_PROXY_URL: "http://model-proxy:4000", MODEL_PROXY_URL: "http://proxy.internal", HERMES_MODEL_PROXY_URL: "https://models.example", LITELLM_MASTER_KEY: "sk-master-0123456789",
      HERMES_API_URL: "https://api.example", HERMES_EDGE_URL: "https://edge.example", HERMES_WEB_URL: "https://web.example",
    });
    expect((await setup(t)).statusCode).toBe(200);
    const [row] = await t.ctx.db.select().from(instances).limit(1);
    const orch = t.ctx.orchestrator as any;
    expect(await orch.env(row, "tok")).toMatchObject({
      HERMES_API_URL: "http://control:8080", HERMES_EDGE_URL: "http://edge:8080", HERMES_MODEL_PROXY_URL: "http://model-proxy:4000", HERMES_APP_URL: "https://web.example",
    });
    expect(await orch.runnerEnv(row, "tok")).toMatchObject({ HERMES_API_URL: "https://api.example", HERMES_EDGE_URL: "https://edge.example", HERMES_MODEL_PROXY_URL: "https://models.example" });
    expect((await orch.helperEnv(row, "d1")).HERMES_MODEL_PROXY_URL).toBe("https://models.example");
  });
});

describe("env", () => {
  const base = { DATABASE_URL: "postgres://u:p@db/x", REDIS_URL: "redis://r", ...TEST_SECRETS, INSTANCE_DRIVER: "fake" };
  it("defaults to the safe values", () => {
    expect(loadEnv(base)).toMatchObject({ JWT_ACCEPT_HS256: false, VAULT_BULK_SITE_LOGINS: false, SELF_HOSTED: false, CORS_ORIGIN_SUFFIXES: [] });
  });
  it("refuses development settings in production, tokens it couldn't verify, and a contradicting edition", () => {
    expect(() => loadEnv({ ...base, NODE_ENV: "production", MAGIC_DEV_ECHO: "1" })).toThrow(/MAGIC_DEV_ECHO/);
    expect(() => loadEnv({ ...base, NODE_ENV: "production", PAYMENTS_PROCESSOR: "fake" })).toThrow(/PAYMENTS_PROCESSOR/);
    expect(() => loadEnv({ ...base, NODE_ENV: "production" })).toThrow(/INSTANCE_DRIVER/);
    expect(() => loadEnv({ ...base, INSTANCE_DRIVER: "container", NODE_ENV: "production", LMS_MOCK_URL: "http://127.0.0.1:4010/lms" })).toThrow(/LMS_MOCK_URL/);
    expect(() => loadEnv({ ...base, INSTANCE_DRIVER: "container", NODE_ENV: "production", SSO_ALLOW_INSECURE_ISSUER: "1" })).toThrow(/SSO_ALLOW_INSECURE_ISSUER/);
    expect(() => loadEnv({ ...base, JWT_PRIVATE_KEY: "" })).toThrow(/JWT_PRIVATE_KEY/);
    expect(() => loadEnv({ ...base, EDITION: "self-hosted" })).toThrow(/EDITION/);
  });
  it("self-hosted never treats anyone as a QA account to purge", () => {
    expect(loadEnv(base)).toMatchObject({ TEST_ACCOUNT_PURGE_AFTER_MS: 3 * 86_400_000 });
    const e = loadEnv({ ...base, SELF_HOSTED: "true" });
    expect(e.TEST_ACCOUNT_PURGE_AFTER_MS).toBe(0);
    for (const email of ["qa-lead@corp.example", "alice@home.test", "bob@example.com"]) expect(new RegExp(e.TEST_ACCOUNT_EMAIL_RE, "i").test(email)).toBe(false);
  });
  it("derives the addresses from PUBLIC_URL or VIXI_DOMAIN; an explicit value wins", () => {
    expect(loadEnv({ ...base, VIXI_DOMAIN: "vixi.example.com", HERMES_EDGE_URL: "https://edge.example.com" })).toMatchObject({
      HERMES_API_URL: "https://vixi.example.com", HERMES_EDGE_URL: "https://edge.example.com", CORS_ORIGINS: ["https://vixi.example.com"], CORS_ORIGIN_SUFFIXES: [".vixi.example.com"],
    });
    expect(loadEnv({ ...base, PUBLIC_URL: "http://localhost:8080" })).toMatchObject({ HERMES_WEB_URL: "http://localhost:8080", CORS_ORIGIN_SUFFIXES: [] });
  });
  it("serves every chat name from any single provider's env key", () => {
    for (const one of [{ OPENAI_API_KEY: "k" }, { ANTHROPIC_API_KEY: "k" }, { GEMINI_API_KEY: "k" }, { OPENROUTER_API_KEY: "k" }, { OLLAMA_BASE_URL: "http://o", OLLAMA_MODEL: "m" }]) {
      const names = deployments({ env: loadEnv({ ...base, ...one }) }, { providers: {}, chatProvider: null }).map((d) => d.model_name);
      expect(names).toEqual(expect.arrayContaining(Object.keys(CHAT_ALIASES)));
    }
  });
});
