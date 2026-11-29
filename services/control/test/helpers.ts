// Test harness: a fresh Postgres database per app, the shared local Redis, FakeDriver, a mutable clock and log capture.
// Requires: docker run -d --rm -p 55432:5432 -e POSTGRES_PASSWORD=test pgvector/pgvector:pg16 ; docker run -d --rm -p 56379:6379 redis:7
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { type DeviceKey, deviceKeyFromSeed } from "@hermes/client";
import type { AuthResult, Platform } from "@hermes/protocol";
import { Redis } from "ioredis";
import postgres from "postgres";
import { buildApp } from "../src/app";
import type { Clock } from "../src/context";
import { FakeDriver } from "../src/drivers/fake";
import { loadEnv } from "../src/env";
import { connectDb, migrationsDir, runMigrations } from "../src/db";
import { MemoryTransport } from "../src/services/email";
import type { PaymentProcessor } from "../src/services/processor";
import { eq } from "drizzle-orm";
import { subscriptions, users } from "../src/db/schema";
import { applyEntitlements } from "../src/services/entitlements";
import type { KnowledgeDeps } from "../src/services/knowledge";
import { makeBlobStore, MemoryBlobDriver } from "../src/services/blobs";
import type { EduOverrides } from "../src/services/edu/deps";

export const PG_ADMIN = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://postgres:test@localhost:55432/postgres";
export const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:56379";

export class MutableClock implements Clock {
  constructor(public t = Date.parse("2026-10-15T12:00:00Z")) {}
  now() { return this.t; }
  advance(ms: number) { this.t += ms; }
  set(iso: string) { this.t = Date.parse(iso); }
}

export async function freshDatabase(): Promise<string> {
  const name = `ctl_${randomBytes(6).toString("hex")}`;
  const admin = postgres(PG_ADMIN, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);
  await admin.end();
  return PG_ADMIN.replace(/\/[^/]*$/, `/${name}`);
}

/**
 * A migrated database for one test app, copied from a per-migration-set template (CREATE DATABASE … TEMPLATE is a file
 * copy). Running all migrations for every app was the slow part of makeApp and, with many forks at once, exhausted the
 * server's lock table ("out of shared memory") and hook timeouts under load.
 */
export async function migratedDatabase(): Promise<string> {
  template ??= migratedTemplate().catch((err) => { template = null; throw err; });
  const tpl = await template;
  const name = `ctl_${randomBytes(6).toString("hex")}`;
  const admin = postgres(PG_ADMIN, { max: 1, onnotice: () => {} });
  try { await admin.unsafe(`create database ${name} template ${tpl}`); } finally { await admin.end(); }
  return PG_ADMIN.replace(/\/[^/]*$/, `/${name}`);
}
let template: Promise<string> | null = null;

async function migratedTemplate(): Promise<string> {
  const dir = migrationsDir();
  const h = createHash("sha256");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) h.update(f).update(readFileSync(join(dir, f)));
  h.update(readFileSync(join(dir, "meta/_journal.json")));
  const name = `ctl_tpl_${h.digest("hex").slice(0, 16)}`;
  const admin = postgres(PG_ADMIN, { max: 1, onnotice: () => {} });
  try {
    // One fork builds it; the others wait on the lock and then find it.
    await admin`select pg_advisory_lock(hashtext(${name}))`;
    const [hit] = await admin`select 1 from pg_database where datname = ${name}`;
    if (!hit) {
      const building = `${name}_b${randomBytes(3).toString("hex")}`;
      await admin.unsafe(`create database ${building}`);
      const { sql, db } = connectDb(PG_ADMIN.replace(/\/[^/]*$/, `/${building}`), { max: 1 });
      try { await runMigrations(db); } finally { await sql.end(); }
      await admin.unsafe(`alter database ${building} rename to ${name}`);
    }
  } finally {
    await admin`select pg_advisory_unlock(hashtext(${name}))`.catch(() => undefined);
    await admin.end();
  }
  return name;
}

/** Access-token keypair: control signs EdDSA with the private half, the edge verifies with TEST_JWT_PUBLIC. */
const TEST_JWT_KEYS = generateKeyPairSync("ed25519");
export const TEST_JWT_PUBLIC = TEST_JWT_KEYS.publicKey.export({ format: "der", type: "spki" }).toString("base64");
export const TEST_SECRETS = {
  JWT_SECRET: "test-jwt-secret-0123456789abcdef0123456789",
  JWT_PRIVATE_KEY: TEST_JWT_KEYS.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  EDGE_SHARED_SECRET: "test-edge-secret-0123456789",
  VAULT_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
};

export type FakeFetch = (url: string, init: RequestInit) => Promise<Response> | Response;
export const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export async function makeApp(o: { env?: Record<string, string>; fetch?: FakeFetch; clock?: MutableClock; processor?: PaymentProcessor | null; edu?: EduOverrides; eduGrader?: boolean; knowledge?: Partial<KnowledgeDeps> } = {}) {
  const logs: string[] = [];
  const logStream = new Writable({ write(chunk, _enc, cb) { logs.push(chunk.toString()); cb(); } });
  const env = loadEnv({
    DATABASE_URL: await migratedDatabase(), REDIS_URL, ...TEST_SECRETS, LOG_LEVEL: "trace", INSTANCE_DRIVER: "fake",
    RATE_LIMIT_AUTH_MAX: "1000", HERMES_API_URL: "https://api.test", HERMES_EDGE_URL: "https://edge.test", HERMES_WEB_URL: "https://www.test",
    EDU_GRADING_QUEUE: `edu:grading:test:${randomBytes(4).toString("hex")}`,
    OAUTH_CONNECT_CONFIRM: "false", // connections.test.ts turns it on where it tests the confirmation / browser binding
    ...o.env,
  });
  const driver = new FakeDriver();
  const clock = o.clock ?? new MutableClock();
  const email = new MemoryTransport();
  const fetchCalls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    fetchCalls.push({ url, init });
    if (!o.fetch) throw new Error(`unexpected fetch ${url}`);
    return o.fetch(url, init);
  }) as typeof fetch;
  const edu: EduOverrides = { ...o.edu };
  const built = await buildApp({ env, driver, clock, email, fetch: fetchImpl, logStream, jobs: false, processor: o.processor, blobs: makeBlobStore(env, () => clock.now(), new MemoryBlobDriver()), knowledge: { ...o.knowledge }, rateLimitNamespace: `rl-${randomBytes(4).toString("hex")}-`, edu, eduGrader: o.eduGrader });
  return { ...built, env, driver, clock, email, logs, fetchCalls };
}
export type TestApp = Awaited<ReturnType<typeof makeApp>>;

export function newKey(): DeviceKey { return deviceKeyFromSeed(randomBytes(32)); }

export function deviceInfo(key: DeviceKey, platform: Platform = "ios", name = "Test phone") {
  return { name, platform, publicKey: key.publicKey };
}

let n = 0;
export async function signup(t: TestApp, opts: { email?: string; key?: DeviceKey; platform?: Platform; unverified?: boolean } = {}) {
  const key = opts.key ?? newKey();
  const email = opts.email ?? `user${++n}-${randomBytes(3).toString("hex")}@example.com`;
  const res = await t.app.inject({ method: "POST", url: "/v1/auth/signup", payload: { email, password: "correct horse battery", name: "Test User", device: deviceInfo(key, opts.platform) } });
  if (res.statusCode !== 201) throw new Error(`signup failed ${res.statusCode} ${res.body}`);
  await t.ctx.orchestrator.idle();
  const auth = res.json() as AuthResult;
  // A password sign-up proves nothing about the address; most tests are not about that, so they get a verified user.
  if (!opts.unverified) await t.ctx.db.update(users).set({ emailVerifiedAt: new Date(t.clock.now()) }).where(eq(users.id, auth.user.id));
  return { auth, key, email, headers: { authorization: `Bearer ${auth.accessToken}` } };
}

/** Signs in (creating the account when new) with an emailed code: this proves the address, unlike the password sign-up. */
export async function magicSignin(t: TestApp, email: string, key: DeviceKey = newKey()) {
  const start = await t.app.inject({ method: "POST", url: "/v1/auth/magic/start", payload: { email } });
  const code = t.email.sent.get(email.toLowerCase()) ?? start.json().devCode;
  const res = await t.app.inject({ method: "POST", url: "/v1/auth/magic/verify", payload: { email, code, device: deviceInfo(key), name: "Test User" } });
  if (res.statusCode !== 200) throw new Error(`magic sign-in failed ${res.statusCode} ${res.body}`);
  await t.ctx.orchestrator.idle();
  const auth = res.json() as AuthResult;
  return { auth, key, email, headers: { authorization: `Bearer ${auth.accessToken}` } };
}

/** Puts a user on a paid plan directly in the DB (an active subscription row), for tests of plan gates. */
export async function grantPlan(t: TestApp, userId: string, plan: "plus" | "pro", interval: "month" | "year" = "month") {
  const now = new Date(t.clock.now());
  await t.ctx.db.insert(subscriptions).values({
    userId, processor: "test", processorSubscriptionId: `sub_test_${randomBytes(6).toString("hex")}`, customerId: "cus_test", plan, interval,
    status: "active", currentPeriodStart: now, currentPeriodEnd: new Date(now.getTime() + 30 * 86_400_000), createdAt: now,
  });
  await applyEntitlements(t.ctx, userId, "test");
}

/** Subscribes to Redis channels and collects messages. */
export async function listen(channels: string[]) {
  const sub = new Redis(REDIS_URL);
  const messages: Array<{ channel: string; message: string }> = [];
  sub.on("message", (channel, message) => messages.push({ channel, message }));
  await sub.subscribe(...channels);
  return {
    messages,
    async waitFor(pred: (m: { channel: string; message: string }) => boolean, ms = 2000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const hit = messages.find(pred);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error("timed out waiting for redis message");
    },
    close: () => sub.disconnect(),
  };
}

/** Instance token from the fake driver env (what the container would receive). */
export function instanceToken(t: TestApp, userId: string): string {
  const svc = [...t.driver.services.values()].find((s) => s.spec.userId === userId);
  if (!svc) throw new Error("no service");
  return svc.env.HERMES_INSTANCE_TOKEN!;
}

export const instHeaders = (token: string) => ({ authorization: `Instance ${token}` });
export const edgeHeaders = { authorization: `Edge ${TEST_SECRETS.EDGE_SHARED_SECRET}` };
