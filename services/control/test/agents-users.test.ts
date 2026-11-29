// Vixi AI for Work E0.3: agent users (users.kind='agent') never sign in and never use a seat.
import type { OrgCurrent } from "@hermes/protocol";
import { generateKeyPairSync } from "node:crypto";
import argon2 from "argon2";
import { decodeProtectedHeader } from "jose";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { memberships, orgConnections, users } from "../src/db/schema";
import { loadEnv } from "../src/env";
import { edKey, signAccess, verifyAccess } from "../src/lib/auth";
import { AGENT_EMAIL_DOMAIN, createAgentUser, seatsUsed } from "../src/lib/org";
import { deviceInfo, makeApp, newKey, signup, TEST_SECRETS, type TestApp } from "./helpers";

let t: TestApp;
let org: OrgCurrent;
let owner: Awaited<ReturnType<typeof signup>>;

beforeAll(async () => {
  t = await makeApp({ env: { MAGIC_DEV_ECHO: "true" } });
  owner = await signup(t, { email: "boss@globex.test" });
  org = (await t.app.inject({ method: "POST", url: "/v1/orgs", headers: owner.headers, payload: { name: "Globex" } })).json();
});
afterAll(async () => { await t?.close(); });

describe("agent users", () => {
  it("createAgentUser makes a kind=agent member with an unusable password and a work.vixi.example address", async () => {
    const a = await createAgentUser(t.ctx.db, org.org.id, "Sales Scout");
    expect(a).toMatchObject({ kind: "agent", orgId: org.org.id, email: `sales-scout.globex@${AGENT_EMAIL_DOMAIN}` });
    await expect(argon2.verify(a.passwordHash!, "anything").catch(() => false)).resolves.toBe(false);
    const [m] = await t.ctx.db.select().from(memberships).where(and(eq(memberships.orgId, org.org.id), eq(memberships.userId, a.id)));
    expect(m).toMatchObject({ role: "member", status: "active" });
    const b = await createAgentUser(t.ctx.db, org.org.id, "Sales Scout");
    expect(b.email).toBe(`sales-scout-2.globex@${AGENT_EMAIL_DOMAIN}`);
  });

  it("agents never count as seats", async () => {
    const before = await seatsUsed(t.ctx.db, org.org.id, new Date(t.clock.now()));
    for (let i = 0; i < 3; i++) await createAgentUser(t.ctx.db, org.org.id, `Helper ${i}`);
    expect(await seatsUsed(t.ctx.db, org.org.id, new Date(t.clock.now()))).toBe(before);
    expect(before).toBe(1);
    const cur = (await t.app.inject({ method: "GET", url: "/v1/orgs/current", headers: owner.headers })).json() as OrgCurrent;
    expect(cur.usage.agents).toBeGreaterThanOrEqual(6);
    expect(cur.seats.used).toBe(1);
  });

  it("can't sign in with a password, a magic code, or be signed up / invited", async () => {
    const a = await createAgentUser(t.ctx.db, org.org.id, "Locked Out");
    const login = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: a.email, password: "!agent", device: deviceInfo(newKey()) } });
    expect(login.statusCode).toBe(401);
    // Even with a real password hash set, kind='agent' refuses.
    await t.ctx.db.update(users).set({ passwordHash: await argon2.hash("correct horse battery") }).where(eq(users.id, a.id));
    const login2 = await t.app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: a.email, password: "correct horse battery", device: deviceInfo(newKey()) } });
    expect(login2.statusCode).toBe(401);
    const start = await t.app.inject({ method: "POST", url: "/v1/auth/magic/start", payload: { email: a.email } });
    const code = start.json().devCode as string;
    const verify = await t.app.inject({ method: "POST", url: "/v1/auth/magic/verify", payload: { email: a.email, code, device: deviceInfo(newKey()) } });
    expect(verify.statusCode).toBe(401);
    const sign = await t.app.inject({ method: "POST", url: "/v1/auth/signup", payload: { email: `fake.globex@${AGENT_EMAIL_DOMAIN}`, password: "correct horse battery", name: "X", device: deviceInfo(newKey()) } });
    expect(sign.statusCode).toBe(400);
    const inv = await t.app.inject({ method: "POST", url: "/v1/orgs/current/invites", headers: owner.headers, payload: { emails: [a.email], role: "viewer" } });
    expect(inv.json().skipped).toEqual([{ email: a.email, reason: "agent" }]);
  });

  it("JWT kind claim round-trips (agent tokens are minted only by the platform)", async () => {
    const tok = await signAccess(TEST_SECRETS.JWT_SECRET, "u1", "d1", t.clock.now(), { org: org.org.id, kind: "agent" });
    expect(await verifyAccess(TEST_SECRETS.JWT_SECRET, tok, t.clock.now())).toEqual({ userId: "u1", deviceId: "d1", org: org.org.id, kind: "agent" });
    const legacy = await signAccess(TEST_SECRETS.JWT_SECRET, "u1", "d1", t.clock.now());
    expect(await verifyAccess(TEST_SECRETS.JWT_SECRET, legacy, t.clock.now())).toMatchObject({ org: null, kind: "person" });
  });

  it("access tokens are EdDSA by kid; legacy HS256 ones verify only while JWT_ACCEPT_HS256 is on", async () => {
    const now = t.clock.now();
    const ed = await signAccess(t.env, "u1", "d1", now);
    expect(decodeProtectedHeader(ed)).toMatchObject({ alg: "EdDSA", kid: (await edKey(t.env.JWT_PRIVATE_KEY!)).kid });
    expect(await verifyAccess(t.env, ed, now)).toMatchObject({ userId: "u1", deviceId: "d1" });
    const hs = await signAccess(t.env.JWT_SECRET, "u1", "d1", now);
    expect(decodeProtectedHeader(hs).alg).toBe("HS256");
    expect(await verifyAccess(t.env, hs, now)).toMatchObject({ userId: "u1" }); // transition: still accepted
    const off = { ...t.env, JWT_ACCEPT_HS256: false };
    expect(await verifyAccess(off, hs, now)).toBeNull();
    expect(await verifyAccess(off, ed, now)).toMatchObject({ userId: "u1" });
    // A token signed with another Ed25519 key (or claiming another kid) is refused.
    const other = { ...t.env, JWT_PRIVATE_KEY: generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" }).toString("base64") };
    expect(await verifyAccess(t.env, await signAccess(other, "u1", "d1", now), now)).toBeNull();
    expect(await verifyAccess(t.env, ed, now + 16 * 60_000)).toBeNull(); // expired
    expect(loadEnv({ ...TEST_SECRETS, DATABASE_URL: "postgres://x", REDIS_URL: "redis://x", JWT_ACCEPT_HS256: "0" }).JWT_ACCEPT_HS256).toBe(false);
    expect(loadEnv({ ...TEST_SECRETS, DATABASE_URL: "postgres://x", REDIS_URL: "redis://x" }).JWT_ACCEPT_HS256).toBe(false);
    expect(() => loadEnv({ ...TEST_SECRETS, DATABASE_URL: "postgres://x", REDIS_URL: "redis://x", JWT_PRIVATE_KEY: "bm90LWEta2V5" })).toThrow(/JWT_PRIVATE_KEY/);
  });

  it("org_connections rows belong to the org", async () => {
    const [sys] = await t.ctx.db.select().from(users).where(and(eq(users.orgId, org.org.id), eq(users.kind, "agent"), eq(users.name, "Globex system")));
    expect(sys).toBeTruthy();
    const [c] = await t.ctx.db.insert(orgConnections).values({ orgId: org.org.id, provider: "slack", installedBy: owner.auth.user.id, scopes: ["chat:write"] }).returning();
    expect(c).toMatchObject({ status: "active", provider: "slack" });
  });
});
