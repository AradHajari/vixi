// Multi-device placement on the runner routes (routes/runner.ts, docs/handoffs/multi-device.md §3): facts, standby,
// handoff, gen-fenced release, helper-env, placement view; old nodes without facts keep first come / runner_other.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Its own Redis prefix (as multi-device.test.ts): the edge presence marker written below would otherwise make every other
// test file on the shared Redis read its devices as offline for 10 min (chat-sessions, node-approval-events).
vi.hoisted(() => { process.env.REDIS_CHANNEL_PREFIX = `rptest${Math.random().toString(36).slice(2, 10)}`; });

import { presenceEdgeMarkerKey, presenceOnlineKey } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import { devices, instances } from "../src/db/schema";
import { CHANNEL_PREFIX } from "../src/lib/events";
import { grantPlan, json, makeApp, newKey, signup, type TestApp } from "./helpers";

let t: TestApp;
beforeAll(async () => {
  t = await makeApp({
    env: { MODEL_PROXY_URL: "http://litellm.internal:4000", HERMES_MODEL_PROXY_URL: "https://models.test", LITELLM_MASTER_KEY: "sk-master-test" },
    fetch: (url) => (url.endsWith("/key/generate") ? json(200, { key: "sk-virtual-helper" }) : json(404, {})),
  });
  await t.ctx.redis.set(presenceEdgeMarkerKey(CHANNEL_PREFIX), "1", "EX", 600);
});
afterAll(async () => { await t?.close(); });

type Owner = Awaited<ReturnType<typeof signup>>;
async function pair(owner: Owner, name: string) {
  await grantPlan(t, owner.auth.user.id, "pro").catch(() => undefined);   // more than one computer needs Pro
  const key = newKey();
  const { code, pairingId } = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/start", payload: { name, os: "macos", publicKey: key.publicKey } })).json();
  await t.app.inject({ method: "POST", url: "/v1/nodes/pair/approve", headers: owner.headers, payload: { code } });
  const p = (await t.app.inject({ method: "POST", url: "/v1/nodes/pair/poll", payload: { pairingId } })).json();
  await t.ctx.redis.set(presenceOnlineKey(CHANNEL_PREFIX, p.deviceId), "1", "EX", 600);
  return { deviceId: p.deviceId as string, headers: { authorization: `Bearer ${p.accessToken}` } };
}
const facts = (o: Record<string, unknown> = {}) => ({
  os: "macos", arch: "arm64", cores: 10, perf_cores: 4, mem_gb: 16, on_battery: false, battery_pct: null, thermal: "nominal",
  sandbox: "seatbelt", pack: true, pack_version: "1", app_version: "1", enabled: true, preferred: false, helper_host: true, ...o,
});
const sendFacts = (node: { headers: Record<string, string> }, o: Record<string, unknown> = {}) =>
  t.app.inject({ method: "POST", url: "/v1/runner/facts", headers: node.headers, payload: facts(o) });
const claim = (node: { headers: Record<string, string> }) => t.app.inject({ method: "POST", url: "/v1/runner/claim", headers: node.headers });
const row = async (userId: string) => (await t.ctx.db.select().from(instances).where(eq(instances.userId, userId)))[0]!;
/** A never-started account: nothing to save, so a claim goes straight through. */
const fresh = async (userId: string) => t.ctx.db.update(instances).set({ status: "asleep", wokeAt: null }).where(eq(instances.userId, userId));
const tunnelUp = async (userId: string) => t.ctx.db.update(instances).set({ runnerOnline: true }).where(eq(instances.userId, userId));

describe("runner placement", () => {
  it("old nodes (no facts) keep first come and runner_other", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    await fresh(uid);
    const a = await pair(owner, "Old A"); const b = await pair(owner, "Old B");
    expect((await claim(a)).statusCode).toBe(200);
    await tunnelUp(uid);
    const r = await claim(b);
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("runner_other");
    // the holder's heartbeat now carries handoff: null
    expect((await t.app.inject({ method: "POST", url: "/v1/runner/heartbeat", headers: a.headers, payload: { gen: (await row(uid)).runnerGen } })).json().handoff).toBeNull();
  });

  it("a holder whose tunnel blipped keeps the lease for the reconnect grace", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    await fresh(uid);
    const a = await pair(owner, "Blip A"); const b = await pair(owner, "Blip B");
    expect((await claim(a)).statusCode).toBe(200);
    // The edge reported the tunnel down just now.
    await t.ctx.db.update(instances).set({ runnerOnline: false, runnerSeenAt: new Date(t.clock.now()) }).where(eq(instances.userId, uid));
    let r = await claim(b);
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("runner_other");
    expect(r.json().error.details.retryAfterSec).toBeGreaterThan(0);
    // A computer that reports facts is held off too (the holder is still live for placement).
    await sendFacts(b, { preferred: true });
    expect((await claim(b)).statusCode).toBe(409);
    t.clock.advance(16_000);
    r = await claim(b);
    expect(r.statusCode).toBe(200);
    expect((await row(uid)).runnerDeviceId).toBe(b.deviceId);
  });

  it("facts: stored, validated, answered with a role", async () => {
    const owner = await signup(t);
    const a = await pair(owner, "Mac A");
    expect((await t.app.inject({ method: "POST", url: "/v1/runner/facts", headers: owner.headers, payload: facts() })).statusCode).toBe(403);   // a phone
    expect((await sendFacts(a, { sandbox: "chroot" })).statusCode).toBe(400);
    const r = await sendFacts(a);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ role: "primary", reason: "best", primary: { kind: "device", deviceId: a.deviceId }, handoff: null });
    const [d] = await t.ctx.db.select().from(devices).where(eq(devices.id, a.deviceId));
    expect(d!.runnerFacts).toMatchObject({ sandbox: "seatbelt", perf_cores: 4 });
    expect(d!.runnerFactsAt).not.toBeNull();
    expect((await sendFacts(a, { on_battery: true, battery_pct: 10 })).json()).toMatchObject({ role: "ineligible", reason: "low_battery", primary: { kind: "cloud", deviceId: null } });
  });

  it("standby, handoff when the preferred computer appears, graceful handoff release, busy holds it", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    await fresh(uid);
    const weak = await pair(owner, "Weak"); const strong = await pair(owner, "Strong");
    await sendFacts(weak);
    await sendFacts(strong, { perf_cores: 12, mem_gb: 64 });

    // the weaker one is told to stand by (it helps); the strong one claims
    let r = await claim(weak);
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("runner_standby");
    expect(r.json().error.details ?? r.json().error).toMatchObject({ primary: { kind: "device", deviceId: strong.deviceId }, retryAfterSec: 30 });
    r = await claim(strong);
    expect(r.statusCode).toBe(200);
    const gen = r.json().gen as number;
    await tunnelUp(uid);

    // helper-env: the helper host gets model access only; the primary itself is refused
    const he = await t.app.inject({ method: "GET", url: "/v1/runner/helper-env", headers: weak.headers });
    expect(he.statusCode).toBe(200);
    expect(he.json().env).toMatchObject({ HERMES_MODEL_KEY: "sk-virtual-helper", HERMES_HELPER_PRIMARY_GEN: String(gen) });
    expect(he.json().env.HERMES_INSTANCE_TOKEN).toBeUndefined();
    expect(he.json().env.HERMES_FILES_TOKEN).toBeUndefined();
    const heP = await t.app.inject({ method: "GET", url: "/v1/runner/helper-env", headers: strong.headers });
    expect(heP.statusCode).toBe(409);
    expect(heP.json().error.code).toBe("not_eligible");

    // the weak one becomes preferred, but the primary is busy: no move
    await t.ctx.db.update(instances).set({ lastSnapshot: { activeRuns: 1, activeSubagents: 0, lastUserActivityAt: null }, lastSnapshotAt: new Date(t.clock.now()) }).where(eq(instances.userId, uid));
    expect((await sendFacts(weak, { preferred: true })).json()).toMatchObject({ role: "helper", primary: { deviceId: strong.deviceId }, handoff: null });
    r = await claim(weak);
    expect(r.json().error.code).toBe("runner_standby");
    expect(JSON.stringify(r.json())).toContain('"retryAfterSec":15');

    // idle again: the claim asks for a handoff; the holder sees it in its heartbeat and facts replies
    await t.ctx.db.update(instances).set({ lastSnapshot: { activeRuns: 0, activeSubagents: 0, lastUserActivityAt: null } }).where(eq(instances.userId, uid));
    r = await claim(weak);
    expect(r.statusCode).toBe(409);
    expect(r.json().error.code).toBe("runner_handoff");
    expect((await row(uid)).runnerHandoffTo).toBe(weak.deviceId);
    expect((await t.app.inject({ method: "POST", url: "/v1/runner/heartbeat", headers: strong.headers, payload: { gen } })).json().handoff).toBe(weak.deviceId);
    expect((await sendFacts(strong, { perf_cores: 12, mem_gb: 64 })).json().handoff).toBe(weak.deviceId);
    // a stale gen cannot release
    expect((await t.app.inject({ method: "POST", url: "/v1/runner/release", headers: strong.headers, payload: { gen: gen - 1, reason: "handoff" } })).json().kind).toBe("device");
    // graceful release for the handoff clears it; then the weak (preferred) computer's claim wins
    const rel = await t.app.inject({ method: "POST", url: "/v1/runner/release", headers: strong.headers, payload: { gen, reason: "handoff" } });
    expect(rel.json().kind).toBe("cloud");
    expect((await row(uid)).runnerHandoffTo).toBeNull();
    r = await claim(weak);
    expect(r.statusCode).toBe(200);
    expect(r.json().gen).toBe(gen + 2);

    // the placement view, from the phone
    await tunnelUp(uid);
    const pl = (await t.app.inject({ method: "GET", url: "/v1/runner/placement", headers: owner.headers })).json();
    expect(pl.primary).toEqual({ kind: "device", deviceId: weak.deviceId, name: "Weak" });
    const byId = Object.fromEntries(pl.devices.map((d: { id: string }) => [d.id, d]));
    expect(byId[weak.deviceId]).toMatchObject({ role: "primary", online: true, platform: "node" });
    expect(byId[strong.deviceId]).toMatchObject({ role: "helper" });
    expect(pl.devices.find((d: { platform: string }) => d.platform !== "node")).toMatchObject({ role: "ineligible", reason: "not_computer" });
  });

  it("a stale handoff target is dropped from the heartbeat", async () => {
    const owner = await signup(t);
    const uid = owner.auth.user.id;
    await fresh(uid);
    const a = await pair(owner, "A"); const b = await pair(owner, "B");
    await sendFacts(a, { perf_cores: 12 });
    await sendFacts(b);
    const gen = (await claim(a)).json().gen as number;
    await tunnelUp(uid);
    await sendFacts(b, { preferred: true });
    expect((await claim(b)).json().error.code).toBe("runner_handoff");
    // b goes offline before a released: a no longer has to hand off
    await t.ctx.redis.del(presenceOnlineKey(CHANNEL_PREFIX, b.deviceId));
    expect((await t.app.inject({ method: "POST", url: "/v1/runner/heartbeat", headers: a.headers, payload: { gen } })).json().handoff).toBeNull();
    expect((await row(uid)).runnerHandoffTo).toBeNull();
  });
});
