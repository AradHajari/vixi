// W3.2 auth.
import { randomBytes } from "node:crypto";
import { refreshSigningString } from "@hermes/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { audit, devices } from "../src/db/schema";
import { userChannel } from "../src/lib/events";
import { LogTransport } from "../src/services/email";
import { deviceInfo, instanceToken, instHeaders, listen, makeApp, newKey, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => { t = await makeApp({ env: { ADMIN_EMAILS: "boss@example.com", MAGIC_DEV_ECHO: "1", CORS_ORIGINS: "https://vixi.example", CORS_ORIGIN_SUFFIXES: ".vixi.example" } }); });
afterAll(async () => { await t?.close(); });

const refreshBody = (deviceId: string, refreshToken: string, key: ReturnType<typeof newKey>, ts = Math.floor(t.clock.now() / 1000)) =>
  ({ deviceId, refreshToken, ts, sig: key.sign(refreshSigningString(deviceId, ts)) });

describe("public", () => {
  it("GET /healthz reports db and redis", async () => {
    const r = await t.app.inject({ method: "GET", url: "/healthz" });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ ok: true, db: true, redis: true });
  });
  it("GET /v1/config comes from env", async () => {
    const r = await t.app.inject({ method: "GET", url: "/v1/config" });
    expect(r.json()).toMatchObject({ apiUrl: "https://api.test", edgeUrl: "https://edge.test", webUrl: "https://www.test", features: { google: false, apple: false, magicLinkEmail: t.env.MAGIC_DEV_ECHO || t.ctx.email.name !== "log" } });
    // A transport that delivers (here: memory) offers email codes; the log-only transport doesn't (see public.ts).
    expect(t.ctx.email.name).toBe("memory");
    expect(r.json().features.magicLinkEmail).toBe(true);
  });
  it("CORS allows vixi.example (apex + subdomains) over https and configured origins only; the legacy example.net hosts are refused (QA-122)", async () => {
    for (const origin of ["https://vixi.example", "https://app.vixi.example", "https://www-staging.vixi.example"]) {
      const r = await t.app.inject({ method: "OPTIONS", url: "/v1/config", headers: { origin, "access-control-request-method": "GET" } });
      expect(r.headers["access-control-allow-origin"]).toBe(origin);
      expect(r.headers["access-control-max-age"]).toBe("7200");   // the preflight is cached
    }
    for (const origin of ["https://evilvixi.example", "https://vixi.example.evil.com", "http://vixi.example"]) {
      const r = await t.app.inject({ method: "OPTIONS", url: "/v1/config", headers: { origin, "access-control-request-method": "GET" } });
      expect(r.headers["access-control-allow-origin"]).toBeUndefined();
    }
    const ok = await t.app.inject({ method: "OPTIONS", url: "/v1/config", headers: { origin: "https://app.203-0-113-10.example.net", "access-control-request-method": "GET" } });
    expect(ok.headers["access-control-allow-origin"]).toBeUndefined();
    const http = await t.app.inject({ method: "OPTIONS", url: "/v1/config", headers: { origin: "http://app.203-0-113-10.example.net", "access-control-request-method": "GET" } });
    expect(http.headers["access-control-allow-origin"]).toBeUndefined();
    const evil = await t.app.inject({ method: "OPTIONS", url: "/v1/config", headers: { origin: "https://evil.example.com", "access-control-request-method": "GET" } });
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
  });
  it("unknown routes return the error envelope", async () => {
    const r = await t.app.inject({ method: "GET", url: "/nope" });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toEqual({ error: { code: "not_found", message: "Route not found" } });
  });
});

describe("password auth", () => {
  it("signup returns AuthResult, provisions an instance; duplicate → 409", async () => {
    const s = await signup(t, { email: "alice@example.com" });
    expect(s.auth).toMatchObject({ user: { email: "alice@example.com", role: "user" }, device: { platform: "ios", current: true }, expiresIn: 900 });
    expect(s.auth.refreshToken.length).toBeGreaterThan(30);
    const me = await t.app.inject({ method: "GET", url: "/v1/me", headers: s.headers });
    expect(me.json().instance.status).toBe("provisioning");
    expect(me.json().settings.currency).toBe("CAD");
    const dup = await t.app.inject({ method: "POST", url: "/v1/auth/signup", payload: { email: "ALICE@example.com", password: "another password", name: "A", device: deviceInfo(newKey()) } });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().error.code).toBe("conflict");
  });
  it("validates input", async () => {
    const r = await t.app.inject({ method: "POST", url: "/v1/auth/signup", payload: { email: "bad", password: "short", name: "", device: {} } });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("invalid");
  });
  it("login works, wrong password → 401, same key reuses the device", async () => {
    const key = newKey();
    const s = await signup(t, { key });
    const ok = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: s.email, password: "correct horse battery", device: deviceInfo(key) } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().device.id).toBe(s.auth.device.id);
    const bad = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: s.email, password: "wrong password!", device: deviceInfo(key) } });
    expect(bad.statusCode).toBe(401);
    const nouser = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: "ghost@example.com", password: "whatever123", device: deviceInfo(key) } });
    expect(nouser.statusCode).toBe(401);
  });
  it("ADMIN_EMAILS promotes to admin", async () => {
    const s = await signup(t, { email: "boss@example.com" });
    expect(s.auth.user.role).toBe("admin");
  });
  it("rejects missing/invalid bearer tokens", async () => {
    expect((await t.app.inject({ method: "GET", url: "/v1/me" })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/v1/me", headers: { authorization: "Bearer nope" } })).statusCode).toBe(401);
  });
  it("access tokens expire after 15 min", async () => {
    const s = await signup(t);
    t.clock.advance(16 * 60_000);
    const r = await t.app.inject({ method: "GET", url: "/v1/me", headers: s.headers });
    expect(r.statusCode).toBe(401);
  });
});

describe("magic link", () => {
  it("start echoes devCode only with MAGIC_DEV_ECHO, verify creates the user", async () => {
    const start = await t.app.inject({ method: "POST", url: "/v1/auth/magic/start", payload: { email: "Magic@Example.com" } });
    expect(start.statusCode).toBe(200);
    const { devCode } = start.json();
    expect(devCode).toMatch(/^\d{6}$/);
    expect(t.email.sent.get("magic@example.com")).toBe(devCode);
    const wrong = await t.app.inject({ method: "POST", url: "/v1/auth/magic/verify", payload: { email: "magic@example.com", code: devCode === "000000" ? "111111" : "000000", device: deviceInfo(newKey()) } });
    expect(wrong.statusCode).toBe(401);
    const ok = await t.app.inject({ method: "POST", url: "/v1/auth/magic/verify", payload: { email: "magic@example.com", code: devCode, device: deviceInfo(newKey()), name: "Mage" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user).toMatchObject({ email: "magic@example.com", name: "Mage" });
    const again = await t.app.inject({ method: "POST", url: "/v1/auth/magic/verify", payload: { email: "magic@example.com", code: devCode, device: deviceInfo(newKey()) } });
    expect(again.statusCode).toBe(401);
  });
  it("locks after 5 wrong attempts", async () => {
    const { devCode } = (await t.app.inject({ method: "POST", url: "/v1/auth/magic/start", payload: { email: "lock@example.com" } })).json();
    const bad = devCode === "123456" ? "654321" : "123456";
    for (let i = 0; i < 5; i++) await t.app.inject({ method: "POST", url: "/v1/auth/magic/verify", payload: { email: "lock@example.com", code: bad, device: deviceInfo(newKey()) } });
    const r = await t.app.inject({ method: "POST", url: "/v1/auth/magic/verify", payload: { email: "lock@example.com", code: devCode, device: deviceInfo(newKey()) } });
    expect(r.statusCode).toBe(401);
  });
  it("TST-SWP-003: concurrent wrong guesses can't exceed the attempt cap (atomic counter)", async () => {
    const t2 = await makeApp({ env: { MAGIC_DEV_ECHO: "1", RATE_LIMIT_AUTH_MAX: "1000" } });
    try {
      const { devCode } = (await t2.app.inject({ method: "POST", url: "/v1/auth/magic/start", payload: { email: "race@example.com" } })).json();
      const bad = devCode === "123456" ? "654321" : "123456";
      const rs = await Promise.all(Array.from({ length: 40 }, () => t2.app.inject({ method: "POST", url: "/v1/auth/magic/verify", payload: { email: "race@example.com", code: bad, device: deviceInfo(newKey()) } })));
      expect(rs.filter((r) => r.json().error?.message === "Wrong code").length).toBeLessThanOrEqual(5);
      const ok = await t2.app.inject({ method: "POST", url: "/v1/auth/magic/verify", payload: { email: "race@example.com", code: devCode, device: deviceInfo(newKey()) } });
      expect(ok.statusCode).toBe(401);
    } finally { await t2.close(); }
  });
  it("without MAGIC_DEV_ECHO no devCode; LogTransport never logs the code", async () => {
    const t2 = await makeApp();
    try {
      const transport = new LogTransport(t2.app.log);
      t2.ctx.email = transport;
      const r = await t2.app.inject({ method: "POST", url: "/v1/auth/magic/start", payload: { email: "quiet@example.com" } });
      expect(r.json()).toEqual({ sent: true });
      const lines: string[] = [];
      await new LogTransport({ info: ((o: object, m: string) => { lines.push(JSON.stringify(o) + m); }) as never }).sendMagicCode("quiet@example.com", "424242");
      expect(lines.join("")).not.toContain("424242");
      expect(lines.join("")).toContain("code not logged");
    } finally { await t2.close(); }
  });
});

describe("oauth sign-in", () => {
  it("returns 501 not_configured without provider env", async () => {
    for (const p of ["google", "apple"]) {
      const r = await t.app.inject({ method: "POST", url: `/v1/auth/oauth/${p}/start`, payload: {} });
      expect(r.statusCode).toBe(501);
      expect(r.json().error.code).toBe("not_configured");
    }
  });
  it("google start returns an auth URL with PKCE when configured", async () => {
    const t2 = await makeApp({ env: { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret" } });
    try {
      const r = await t2.app.inject({ method: "POST", url: "/v1/auth/oauth/google/start", payload: { device: deviceInfo(newKey(), "web") } });
      const u = new URL(r.json().url);
      expect(u.host).toBe("accounts.google.com");
      expect(u.searchParams.get("code_challenge_method")).toBe("S256");
      expect(u.searchParams.get("redirect_uri")).toBe("https://api.test/v1/auth/oauth/google/callback");
      expect((await t2.app.inject({ method: "GET", url: "/v1/config" })).json().features.google).toBe(true);
    } finally { await t2.close(); }
  });
});

describe("refresh, rotation, reuse detection, logout, devices", () => {
  it("rotates refresh tokens with a device signature", async () => {
    const s = await signup(t);
    t.clock.advance(1000);
    const r1 = await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: refreshBody(s.auth.device.id, s.auth.refreshToken, s.key) });
    expect(r1.statusCode).toBe(200);
    const next = r1.json();
    expect(next.refreshToken).not.toBe(s.auth.refreshToken);
    const r2 = await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: refreshBody(s.auth.device.id, next.refreshToken, s.key) });
    expect(r2.statusCode).toBe(200);
  });
  it("rejects a bad signature, another device's key and clock skew", async () => {
    const s = await signup(t);
    const other = newKey();
    expect((await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: refreshBody(s.auth.device.id, s.auth.refreshToken, other) })).statusCode).toBe(401);
    const old = Math.floor(t.clock.now() / 1000) - 121;
    expect((await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: refreshBody(s.auth.device.id, s.auth.refreshToken, s.key, old) })).statusCode).toBe(401);
    // still valid afterwards (nothing was rotated)
    expect((await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: refreshBody(s.auth.device.id, s.auth.refreshToken, s.key) })).statusCode).toBe(200);
  });
  it("reusing a rotated refresh token revokes the device and publishes revoke:<id>", async () => {
    const s = await signup(t);
    const sub = await listen(["hermes:revocations"]);
    try {
      const r1 = await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: refreshBody(s.auth.device.id, s.auth.refreshToken, s.key) });
      const fresh = r1.json();
      // A second tab racing the first (same device key, within the grace window) is refused but not revoked.
      const race = await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: refreshBody(s.auth.device.id, s.auth.refreshToken, s.key) });
      expect(race.statusCode).toBe(401);
      expect((await t.app.inject({ method: "GET", url: "/v1/me", headers: { authorization: `Bearer ${fresh.accessToken}` } })).statusCode).toBe(200);
      t.clock.advance(61_000);
      const reuse = await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: refreshBody(s.auth.device.id, s.auth.refreshToken, s.key) });
      expect(reuse.statusCode).toBe(401);
      await sub.waitFor((m) => m.message === `revoke:${s.auth.device.id}`);
      // the legitimately rotated token is dead too, and so is the access token
      expect((await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: refreshBody(s.auth.device.id, fresh.refreshToken, s.key) })).statusCode).toBe(401);
      expect((await t.app.inject({ method: "GET", url: "/v1/me", headers: { authorization: `Bearer ${fresh.accessToken}` } })).statusCode).toBe(401);
    } finally { sub.close(); }
  });
  it("logout revokes the calling device", async () => {
    const s = await signup(t);
    const r = await t.app.inject({ method: "POST", url: "/v1/auth/logout", headers: s.headers });
    expect(r.statusCode).toBe(204);
    expect((await t.app.inject({ method: "GET", url: "/v1/me", headers: s.headers })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "POST", url: "/v1/auth/refresh", payload: refreshBody(s.auth.device.id, s.auth.refreshToken, s.key) })).statusCode).toBe(401);
  });
  it("lists devices and revokes another one", async () => {
    const s = await signup(t);
    const k2 = newKey();
    const l2 = (await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: s.email, password: "correct horse battery", device: deviceInfo(k2, "web", "Browser") } })).json();
    const list = (await t.app.inject({ method: "GET", url: "/v1/devices", headers: s.headers })).json();
    expect(list).toHaveLength(2);
    expect(list.find((d: { id: string }) => d.id === s.auth.device.id).current).toBe(true);
    expect(list.find((d: { id: string }) => d.id === l2.device.id).current).toBe(false);
    const sub = await listen(["hermes:revocations"]);
    try {
      expect((await t.app.inject({ method: "DELETE", url: `/v1/devices/${l2.device.id}`, headers: s.headers })).statusCode).toBe(204);
      await sub.waitFor((m) => m.message === `revoke:${l2.device.id}`);
    } finally { sub.close(); }
    expect((await t.app.inject({ method: "GET", url: "/v1/me", headers: { authorization: `Bearer ${l2.accessToken}` } })).statusCode).toBe(401);
    const other = await signup(t);
    expect((await t.app.inject({ method: "DELETE", url: `/v1/devices/${other.auth.device.id}`, headers: s.headers })).statusCode).toBe(404);
    // a revoked device is history: hidden from the list unless asked for
    expect((await t.app.inject({ method: "GET", url: "/v1/devices", headers: s.headers })).json().map((d: { id: string }) => d.id)).toEqual([s.auth.device.id]);
    expect((await t.app.inject({ method: "GET", url: "/v1/devices?include=revoked", headers: s.headers })).json()).toHaveLength(2);
  });
  it("TST-api-p2-301: a device can be renamed by its owner only, not blank or with control characters", async () => {
    const s = await signup(t);
    const other = await signup(t);
    const r = await t.app.inject({ method: "PATCH", url: `/v1/devices/${s.auth.device.id}`, headers: s.headers, payload: { name: "  Work laptop " } });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json()).toMatchObject({ id: s.auth.device.id, name: "Work laptop", current: true });
    expect((await t.app.inject({ method: "GET", url: "/v1/devices", headers: s.headers })).json()[0].name).toBe("Work laptop");
    for (const name of ["", "   ", "evil‮name", "x".repeat(81)]) expect((await t.app.inject({ method: "PATCH", url: `/v1/devices/${s.auth.device.id}`, headers: s.headers, payload: { name } })).statusCode, name).toBe(400);
    expect((await t.app.inject({ method: "PATCH", url: `/v1/devices/${s.auth.device.id}`, headers: other.headers, payload: { name: "mine now" } })).statusCode).toBe(404);
  });
  it("a renamed computer reaches the instance by its new name; revoked and other users' computers stay out", async () => {
    const s = await signup(t);
    const other = await signup(t);
    const uid = s.auth.user.id;
    const [mac] = await t.ctx.db.insert(devices).values({ userId: uid, name: "alexs-mbp", platform: "node", os: "macos", publicKey: "pk-mac", createdAt: new Date() }).returning();
    const [gone] = await t.ctx.db.insert(devices).values({ userId: uid, name: "old-pc", platform: "node", os: "windows", publicKey: "pk-old", createdAt: new Date(), revokedAt: new Date() }).returning();
    const [theirs] = await t.ctx.db.insert(devices).values({ userId: other.auth.user.id, name: "their-mac", platform: "node", os: "macos", publicKey: "pk-theirs", createdAt: new Date() }).returning();
    const r = await t.app.inject({ method: "PATCH", url: `/v1/devices/${mac.id}`, headers: s.headers, payload: { name: "Lab Mac" } });
    expect(r.statusCode, r.body).toBe(200);
    expect((await t.app.inject({ method: "PATCH", url: `/v1/devices/${gone.id}`, headers: s.headers, payload: { name: "x" } })).statusCode).toBe(404);
    const list = await t.app.inject({ method: "GET", url: "/internal/instance/devices", headers: instHeaders(instanceToken(t, uid)) });
    expect(list.statusCode, list.body).toBe(200);
    const ids = list.json().devices.map((d: { id: string }) => d.id);
    expect(list.json().devices).toContainEqual({ id: mac.id, name: "Lab Mac", platform: "node" });
    expect(ids).not.toContain(gone.id);
    expect(ids).not.toContain(theirs.id);
    expect(ids).not.toContain(s.auth.device.id); // phones and browsers signed in to the app are not computers
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/devices", headers: s.headers })).statusCode).toBe(401);
  });
  it("sign out everywhere revokes every session of the account, and only that account", async () => {
    const s = await signup(t);
    const k2 = newKey();
    const l2 = (await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: s.email, password: "correct horse battery", device: deviceInfo(k2, "web", "Browser") } })).json();
    const other = await signup(t);
    expect((await t.app.inject({ method: "POST", url: "/v1/auth/logout-all", headers: s.headers })).statusCode).toBe(204);
    expect((await t.app.inject({ method: "GET", url: "/v1/me", headers: s.headers })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/v1/me", headers: { authorization: `Bearer ${l2.accessToken}` } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/v1/me", headers: other.headers })).statusCode).toBe(200);
  });
});

describe("revocation delivery", () => {
  it("TST-sw3-w-012: a revocation is published again after 2 s, so an edge that missed the first one still gets it", async () => {
    const s = await signup(t);
    const sub = await listen(["hermes:revocations"]);
    try {
      await t.ctx.events.revokeDevice(s.auth.device.id);
      await sub.waitFor((m) => m.message === `revoke:${s.auth.device.id}`);
      await new Promise((r) => setTimeout(r, 2300));
      expect(sub.messages.filter((m) => m.message === `revoke:${s.auth.device.id}`).length).toBeGreaterThanOrEqual(2);
    } finally { sub.close(); }
  });
});

describe("magic code sends are throttled per address", () => {
  it("TST-API-008: the 6th code for one address inside 15 minutes is refused, with Retry-After; other addresses are unaffected", async () => {
    const email = `flood-${Date.now()}@example.com`;
    const start = (e: string) => t.app.inject({ method: "POST", url: "/v1/auth/magic/start", payload: { email: e } });
    for (let i = 0; i < 5; i++) expect((await start(email)).statusCode).toBe(200);
    const r = await start(email);
    expect(r.statusCode).toBe(429);
    expect(r.json().error.code).toBe("rate_limited");
    expect(Number(r.headers["retry-after"])).toBeGreaterThan(0);
    expect((await start(`other-${Date.now()}@example.com`)).statusCode).toBe(200);
    t.clock.advance(16 * 60_000);
    expect((await start(email)).statusCode).toBe(200);
  });
});

describe("rate limiting", () => {
  it("returns 429 rate_limited on auth endpoints", async () => {
    const t2 = await makeApp({ env: { RATE_LIMIT_AUTH_MAX: "3" } });
    try {
      const codes: number[] = [];
      // A fresh address each run: the per-account throttle (login-fail:<email>) outlives the app on the shared Redis.
      const email = `rl-${randomBytes(4).toString("hex")}@example.com`;
      for (let i = 0; i < 5; i++) codes.push((await t2.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: "whatever123", device: deviceInfo(newKey()) } })).statusCode);
      expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
      expect(codes[4]).toBe(429);
      const r = await t2.app.inject({ method: "POST", url: "/v1/auth/login", payload: {} });
      expect(r.json().error.code).toBe("rate_limited");
    } finally { await t2.close(); }
  });
});

describe("magic devCode echo key", () => {
  it("echoes only to callers with x-hermes-dev-key when MAGIC_DEV_ECHO_KEY is set", async () => {
    const t2 = await makeApp({ env: { MAGIC_DEV_ECHO: "1", MAGIC_DEV_ECHO_KEY: "k".repeat(24) } });
    try {
      const anon = await t2.app.inject({ method: "POST", url: "/v1/auth/magic/start", payload: { email: "x@hermes.test" } });
      expect(anon.json()).toEqual({ sent: true });
      const keyed = await t2.app.inject({ method: "POST", url: "/v1/auth/magic/start", headers: { "x-hermes-dev-key": "k".repeat(24) }, payload: { email: "x@hermes.test" } });
      expect(keyed.json().devCode).toMatch(/^\d{6}$/);
    } finally { await t2.close(); }
  });
});

describe("authz fixes", () => {
  it("TST-api-p2-213: keyless MAGIC_DEV_ECHO never echoes outside development and tests (production refuses it at boot)", async () => {
    const t2 = await makeApp({ env: { MAGIC_DEV_ECHO: "1", NODE_ENV: "staging" } });
    try {
      const r = await t2.app.inject({ method: "POST", url: "/v1/auth/magic/start", payload: { email: "victim@hermes.test" } });
      expect(r.json()).toEqual({ sent: true });
    } finally { await t2.close(); }
  });
  it("TST-multi0-w-001: sign-in rejects platform node/browser", async () => {
    for (const platform of ["node", "browser"]) {
      const r = await t.app.inject({ method: "POST", url: "/v1/auth/signup", payload: { email: `${platform}@example.com`, password: "correct horse battery", name: "N", device: { ...deviceInfo(newKey()), platform } } });
      expect(r.statusCode).toBe(400);
    }
    const ok = await t.app.inject({ method: "POST", url: "/v1/auth/signup", payload: { email: "desk@example.com", password: "correct horse battery", name: "N", device: deviceInfo(newKey(), "desktop") } });
    expect(ok.statusCode).toBe(201);
  });
});

describe("TST-AUTH-007 / TST-authweb-003: age confirmation", () => {
  const signupWith = (tt: TestApp, email: string, extra: object) =>
    tt.app.inject({ method: "POST", url: "/v1/auth/signup", payload: { email, password: "correct horse battery", name: "A", device: deviceInfo(newKey()), ...extra } });
  const signupMeta = async (tt: TestApp, userId: string) =>
    (await tt.ctx.db.select().from(audit).where(and(eq(audit.userId, userId), eq(audit.action, "user.signup"))))[0]!.meta;
  it("an explicit false is refused; true and (for now) absent are accepted and recorded", async () => {
    expect((await signupWith(t, "young@example.com", { ageConfirmed: false })).statusCode).toBe(400);
    const yes = await signupWith(t, "adult@example.com", { ageConfirmed: true });
    expect(yes.statusCode).toBe(201);
    expect(await signupMeta(t, yes.json().user.id)).toEqual({ ageConfirmed: true });
    const unknown = await signupWith(t, "legacy@example.com", {});
    expect(unknown.statusCode).toBe(201);
    expect(await signupMeta(t, unknown.json().user.id)).toEqual({ ageConfirmed: null });
  });
  it("magic-link first sign-in follows the same rule; existing users are unaffected", async () => {
    const start = async (email: string) => (await t.app.inject({ method: "POST", url: "/v1/auth/magic/start", payload: { email } })).json().devCode as string;
    const verify = (email: string, code: string, extra: object) => t.app.inject({ method: "POST", url: "/v1/auth/magic/verify", payload: { email, code, device: deviceInfo(newKey()), ...extra } });
    expect((await verify("kid@example.com", await start("kid@example.com"), { ageConfirmed: false })).statusCode).toBe(400);
    expect((await verify("grown@example.com", await start("grown@example.com"), { ageConfirmed: true })).statusCode).toBe(200);
    expect((await verify("grown@example.com", await start("grown@example.com"), { ageConfirmed: false })).statusCode).toBe(200);
  });
  it("REQUIRE_AGE_CONFIRMED refuses new accounts that don't confirm", async () => {
    const t2 = await makeApp({ env: { REQUIRE_AGE_CONFIRMED: "1" } });
    try {
      expect((await signupWith(t2, "noage@example.com", {})).statusCode).toBe(400);
      expect((await signupWith(t2, "age@example.com", { ageConfirmed: true })).statusCode).toBe(201);
    } finally { await t2.close(); }
  });
});

describe("signed-out computers", () => {
  const pairNode = async (u: Awaited<ReturnType<typeof signup>>) => {
    const key = newKey();
    const { code, pairingId } = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name: "QA Mac", os: "macos", publicKey: key.publicKey } })).json();
    await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: u.headers, payload: { code } });
    const p = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId } })).json();
    return { deviceId: p.deviceId as string, headers: { authorization: `Bearer ${p.accessToken}` } };
  };

  it("logging a computer out refreshes the Computers card and drops it from the instance's device list", async () => {
    const u = await signup(t);
    const node = await pairNode(u);
    const inst = instHeaders(instanceToken(t, u.auth.user.id));
    const listed = async () => (await t.app.inject({ method: "GET", url: "/internal/instance/devices", headers: inst })).json().devices as Array<{ id: string }>;
    expect((await listed()).map((d) => d.id)).toContain(node.deviceId);
    const sub = await listen([userChannel(u.auth.user.id)]);
    try {
      expect((await t.app.inject({ method: "POST", url: "/v1/auth/logout", headers: node.headers })).statusCode).toBe(204);
      await sub.waitFor((m) => m.message.includes('"kind":"connection"') && m.message.includes('"id":"computers"'));
    } finally { sub.close(); }
    expect((await listed()).map((d) => d.id)).not.toContain(node.deviceId);
  });

  it("GET /internal/instance/devices needs the instance token and never lists other users' devices", async () => {
    const a = await signup(t);
    const b = await signup(t);
    const nodeB = await pairNode(b);
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/devices" })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "GET", url: "/internal/instance/devices", headers: a.headers })).statusCode).toBe(401);
    const r = await t.app.inject({ method: "GET", url: "/internal/instance/devices", headers: instHeaders(instanceToken(t, a.auth.user.id)) });
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.json().devices.map((d: { id: string }) => d.id)).not.toContain(nodeB.deviceId);
  });
});
