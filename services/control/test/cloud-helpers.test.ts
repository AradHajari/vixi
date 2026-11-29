// Fair cloud helper leases: the algorithm (services/cloud-helpers.ts, pure) and the routes (routes/helpers.ts, real
// Postgres + Redis harness), incl. the admin capacity numbers.
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { users } from "../src/db/schema";
import { emptyState, HELPER_TTL_MS, lease, release, renew, stats, type HelperState, type LeaseReq } from "../src/services/cloud-helpers";
import { parsePerUser } from "../src/routes/helpers";
import { grantPlan, instanceToken, instHeaders, makeApp, newKey, signup, type TestApp } from "./helpers";

const T0 = 1_000_000;
function sim(globalMax: number) {
  let s: HelperState = emptyState();
  let now = T0;
  const req = (user: string, member: string, o: Partial<LeaseReq> = {}) => {
    const r = lease(s, { user, member, run: "r", paid: false, cap: 3, globalMax, now, ...o });
    s = r.state;
    return r.out;
  };
  return {
    req,
    rel: (user: string, member: string) => { s = release(s, user, member, now).state; },
    renew: (user: string, members: string[]) => { const r = renew(s, user, members, now); s = r.state; return r.out; },
    tick: (ms: number) => { now += ms; },
    held: (user: string) => Object.values(s.leases).filter((l) => l.user === user).length,
    get state() { return s; },
    get now() { return now; },
  };
}

describe("fair helper leases (pure)", () => {
  it("grants up to the user's cap, then user_cap with a FIFO position", () => {
    const h = sim(24);
    for (const m of ["a", "b", "c"]) expect(h.req("u1", m).granted).toBe(true);
    expect(h.req("u1", "d")).toMatchObject({ granted: false, reason: "user_cap", position: 1 });
    expect(h.req("u1", "e")).toMatchObject({ granted: false, reason: "user_cap", position: 2 });
    // re-asking keeps the place (since is kept)
    expect(h.req("u1", "d")).toMatchObject({ position: 1 });
    h.rel("u1", "a");
    // e asks first, but d is older: d gets the slot, e still waits
    expect(h.req("u1", "e").granted).toBe(false);
    expect(h.req("u1", "d").granted).toBe(true);
  });

  it("an existing lease re-asked is renewed, not double-counted", () => {
    const h = sim(2);
    expect(h.req("u1", "a").granted).toBe(true);
    expect(h.req("u1", "a").granted).toBe(true);
    expect(h.held("u1")).toBe(1);
  });

  it("global cap: reason global; max-min fair share across users with waiters", () => {
    const h = sim(4);
    // u1 grabs 3 (its cap) while nobody else wants any
    for (const m of ["a", "b", "c"]) expect(h.req("u1", m, { cap: 8 }).granted).toBe(true);
    expect(h.req("u2", "x").granted).toBe(true);           // 4/4 used
    expect(h.req("u1", "d", { cap: 8 })).toMatchObject({ granted: false, reason: "global" });
    expect(h.req("u2", "y")).toMatchObject({ granted: false, reason: "global" });
    expect(h.req("u3", "z")).toMatchObject({ granted: false, reason: "global" });
    // u3 (holds 0) is first in line, then u2 (holds 1), then u1 (holds 3)
    expect(h.req("u3", "z")).toMatchObject({ position: 1 });
    expect(h.req("u2", "y")).toMatchObject({ position: 2 });
    expect(h.req("u1", "d", { cap: 8 })).toMatchObject({ position: 3 });
    // nothing is revoked; a freed slot goes to the user holding the fewest
    h.rel("u1", "a");
    expect(h.req("u1", "d", { cap: 8 }).granted).toBe(false);   // u1 asks first but is not next
    expect(h.req("u3", "z").granted).toBe(true);
    // now 1/1/1 held: a tie on count goes to the longest waiter (u1's d asked before u2's y)
    h.rel("u1", "b");
    expect(h.req("u2", "y").granted).toBe(false);
    expect(h.req("u1", "d", { cap: 8 }).granted).toBe(true);
    expect([h.held("u1"), h.held("u2"), h.held("u3")]).toEqual([2, 1, 1]);
  });

  it("paid users break ties first, then the longest waiter", () => {
    const h = sim(1);
    expect(h.req("hold", "h").granted).toBe(true);
    expect(h.req("free1", "a").granted).toBe(false);
    h.tick(1000);
    expect(h.req("paid1", "b", { paid: true }).granted).toBe(false);
    h.tick(1000);
    expect(h.req("free2", "c").granted).toBe(false);
    expect(h.req("paid1", "b", { paid: true })).toMatchObject({ position: 1 });
    expect(h.req("free1", "a")).toMatchObject({ position: 2 });   // older than free2
    expect(h.req("free2", "c")).toMatchObject({ position: 3 });
    h.rel("hold", "h");
    expect(h.req("free1", "a").granted).toBe(false);
    expect(h.req("paid1", "b", { paid: true }).granted).toBe(true);
  });

  it("leases expire 90 s after the last renew; waiters are forgotten 90 s after their last poll", () => {
    const h = sim(1);
    expect(h.req("u1", "a").granted).toBe(true);
    expect(h.req("u2", "b").granted).toBe(false);
    h.tick(HELPER_TTL_MS - 1000);
    expect(h.renew("u1", ["a", "nope"])).toEqual({ renewed: ["a"], lost: ["nope"] });
    h.renew("u2", ["b"]);                                   // a waiter keeps its place by renewing too
    h.tick(HELPER_TTL_MS - 1000);
    expect(stats(h.state, h.now)).toEqual({ used: 1, waiting: 1 });
    h.tick(2000);                                           // a: 90 s since renew -> expired
    expect(stats(h.state, h.now)).toEqual({ used: 0, waiting: 0 });   // b too: 90 s since its renew
    expect(h.req("u3", "c").granted).toBe(true);
  });

  it("a plan change applies to the user's waiters at the next poll", () => {
    const h = sim(24);
    for (const m of ["a", "b", "c"]) h.req("u1", m);
    expect(h.req("u1", "d")).toMatchObject({ reason: "user_cap" });
    expect(h.req("u1", "d", { cap: 8, paid: true }).granted).toBe(true);
  });

  it("parses per-user caps", () => {
    expect(parsePerUser("free=3,plus=4,pro=8,org=10")).toEqual({ free: 3, plus: 4, pro: 8, org: 10 });
    expect(parsePerUser("free=2, junk, pro=x")).toEqual({ free: 2 });
  });
});

describe("helper lease routes", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await makeApp({ env: { CLOUD_HELPERS_MAX: "3", ADMIN_EMAILS: "helpers-admin@example.com" } });
    // A clean state for this environment's key (the shared test Redis keeps keys between runs).
    await t.ctx.redis.del(`${(await import("../src/lib/events")).CHANNEL_PREFIX}:helpers:v1`);
  });
  afterAll(async () => { await t?.close(); });

  const post = (token: string, path: string, payload: object) => t.app.inject({ method: "POST", url: `/internal/instance/helpers/${path}`, headers: instHeaders(token), payload });

  it("cloud container: plan caps, global cap, renew, release, admin numbers; a computer runner never counts", async () => {
    const a = await signup(t); const b = await signup(t);
    await grantPlan(t, b.auth.user.id, "pro");
    const ta = instanceToken(t, a.auth.user.id), tb = instanceToken(t, b.auth.user.id);
    const run = randomBytes(4).toString("hex");
    for (const m of ["a1", "a2"]) expect((await post(ta, "lease", { member_id: m, run_id: run })).json()).toEqual({ granted: true, ttl_s: 90 });
    expect((await post(tb, "lease", { member_id: "b1", run_id: run })).json().granted).toBe(true);   // 3/3
    const waitA = (await post(ta, "lease", { member_id: "a3", run_id: run })).json();
    expect(waitA).toMatchObject({ granted: false, reason: "global" });
    const waitB = (await post(tb, "lease", { member_id: "b2", run_id: run })).json();
    expect(waitB).toMatchObject({ granted: false, reason: "global", position: 1 });   // b holds fewer
    expect(waitB.eta_s).toBeGreaterThan(0);

    expect((await post(ta, "renew", { member_ids: ["a1", "zz"] })).json()).toEqual({ renewed: ["a1"], lost: ["zz"], ttl_s: 90 });
    expect((await post(ta, "release", { member_id: "a1" })).json()).toEqual({ ok: true, released: true });
    expect((await post(ta, "lease", { member_id: "a3", run_id: run })).json().granted).toBe(false);
    expect((await post(tb, "lease", { member_id: "b2", run_id: run })).json().granted).toBe(true);

    // admin capacity: helpers block
    const admin = await signup(t, { email: "helpers-admin@example.com" });
    await t.ctx.db.update(users).set({ role: "admin" }).where(eq(users.id, admin.auth.user.id));
    const cap = await t.app.inject({ method: "GET", url: "/v1/admin/capacity", headers: admin.headers });
    expect(cap.statusCode).toBe(200);
    expect(cap.json().helpers).toMatchObject({ global_used: 3, global_max: 3, waiting: 1 });
    expect(Object.keys(cap.json().helpers.by_env).length).toBeGreaterThanOrEqual(1);

    // A computer running the agent: its runner token is answered locally and changes nothing.
    const c = await signup(t);
    const key = newKey();
    const { code, pairingId } = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name: "Mac", os: "macos", publicKey: key.publicKey } })).json();
    await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: c.headers, payload: { code } });
    const node = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId } })).json();
    await t.ctx.orchestrator.runnerAssign(await t.ctx.orchestrator.ensure(c.auth.user.id), node.deviceId, "runner-token-helpers");
    expect((await post("runner-token-helpers", "lease", { member_id: "m", run_id: run })).json()).toEqual({ granted: true, local: true });
    expect((await post("runner-token-helpers", "renew", { member_ids: ["m"] })).json()).toMatchObject({ local: true, renewed: ["m"] });
    // ...and the container token of an instance a computer now runs is refused.
    expect((await post(instanceToken(t, c.auth.user.id), "lease", { member_id: "m", run_id: run })).statusCode).toBe(409);
    const cap2 = await t.app.inject({ method: "GET", url: "/v1/admin/capacity", headers: admin.headers });
    expect(cap2.json().helpers.global_used).toBe(3);
  });
});
