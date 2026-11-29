// W3.3 orchestrator: provisioning, token rotation, tunnel auth, wake/sleep, LiteLLM keys, edge endpoints.
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { alerts, audit, instances, pushTokens } from "../src/db/schema";
import { CHANNEL_PREFIX } from "../src/lib/events";
import { edgeHeaders, grantPlan, instanceToken, json, listen, makeApp, signup, type TestApp } from "./helpers";

let t: TestApp;
const generated: Array<{ auth: string | null; body: unknown }> = [];
beforeAll(async () => {
  t = await makeApp({
    env: { MODEL_PROXY_URL: "http://litellm.internal:4000", HERMES_MODEL_PROXY_URL: "https://models.test", LITELLM_MASTER_KEY: "sk-master-test" },
    fetch: (url, init) => {
      if (url === "http://litellm.internal:4000/key/generate") {
        generated.push({ auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
        return json(200, { key: `sk-virtual-${generated.length}` });
      }
      return json(404, {});
    },
  });
});
afterAll(async () => { await t?.close(); });

const tunnelAuth = (token: string) => t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token } });

describe("provisioning", () => {
  it("signup creates the swarm service with env, LiteLLM key and hashed token", async () => {
    const s = await signup(t);
    const svc = [...t.driver.services.values()].find((x) => x.spec.userId === s.auth.user.id)!;
    const sid = s.auth.user.id.replace(/-/g, "").slice(0, 12);
    expect(svc.spec.serviceName).toBe(`hermes-u-${sid}`);
    expect(svc.spec.volumeName).toBe(`hermes-user-${sid}`);
    expect(Object.keys(svc.env).sort()).toEqual(["HERMES_ALLOWED_MODELS", "HERMES_API_URL", "HERMES_APPROVAL_MODE", "HERMES_DEFAULT_MODEL", "HERMES_EDGE_URL", "HERMES_FILES_TOKEN", "HERMES_FILES_URL", "HERMES_INSTANCE_ID", "HERMES_INSTANCE_TOKEN", "HERMES_MODEL_KEY", "HERMES_MODEL_PROXY_URL", "HERMES_MODEL_TIERS", "HERMES_RESUME_INTERRUPTED"]);
    // Free plan: everyday model by default, nothing else allowed (docs/BILLING.md).
    expect(svc.env.HERMES_DEFAULT_MODEL).toBe("gemini-3.8-flash");
    expect(svc.env.HERMES_ALLOWED_MODELS).toBe("gemini-3.8-flash");
    expect(svc.env.HERMES_MODEL_TIERS).toBe("fast=gemini-3.8-flash"); // Free: the only named option is Fast
    expect(svc.env.HERMES_MODEL_PROXY_URL).toBe("https://models.test");
    expect(svc.env.HERMES_APPROVAL_MODE).toBe("auto"); // the user's reviewMode (new accounts start in Auto), applied at boot by config_init
    expect(svc.env.HERMES_MODEL_KEY).toMatch(/^sk-virtual-/);
    const last = generated.at(-1)!;
    expect(last.auth).toBe("Bearer sk-master-test");
    // The plan's daily allowance is the key budget (QA-014); the key is limited to the plan's models.
    expect(last.body).toEqual({ models: ["gemini-3.8-flash", "gemini-nano-banana-2.1", "embed"], max_budget: 0.5, budget_duration: "1d", max_parallel_requests: 16, metadata: { userId: s.auth.user.id, plan: "free", defaultModel: "gemini-3.8-flash" }, allowed_routes: ["llm_api_routes"], user_id: s.auth.user.id, key_alias: expect.stringMatching(new RegExp(`^(test|agent|user):${s.auth.user.id}$`)) });
    const [row] = await t.ctx.db.select().from(instances).where(eq(instances.userId, s.auth.user.id));
    expect(row!.tokenHash).toBe(createHash("sha256").update(svc.env.HERMES_INSTANCE_TOKEN!).digest("hex"));
    expect(row!.status).toBe("provisioning");
    // The system key is not visible in the user's vault.
    expect((await t.app.inject({ method: "GET", url: "/v1/vault", headers: s.headers })).json()).toEqual([]);
  });

  it("tunnel-auth marks the instance running and returns ids; bad token 401; edge secret required", async () => {
    const s = await signup(t);
    const sub = await listen([`hermes:user:${s.auth.user.id}`]);
    try {
      const tok = instanceToken(t, s.auth.user.id);
      const r = await tunnelAuth(tok);
      expect(r.statusCode).toBe(200);
      expect(r.json().userId).toBe(s.auth.user.id);
      const st = (await t.app.inject({ method: "GET", url: "/v1/instance", headers: s.headers })).json();
      expect(st).toMatchObject({ status: "running", node: "fake-worker" });
      expect(st.wokeAt).not.toBeNull();
      const msg = await sub.waitFor((m) => JSON.parse(m.message).ch === "presence" && JSON.parse(m.message).body.status === "running");
      expect(JSON.parse(msg.message)).toMatchObject({ ch: "presence", kind: "instance" });
    } finally { sub.close(); }
    expect((await tunnelAuth("x".repeat(43))).statusCode).toBe(401);
    expect((await t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", payload: { token: "x".repeat(43) } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: { authorization: "Edge wrong-secret-123456" }, payload: { token: "x".repeat(43) } })).statusCode).toBe(401);
  });

  it("wake timing: env carries the user's approval mode; ready timing only for a waking row", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    await tunnelAuth(instanceToken(t, uid));
    expect((await t.app.inject({ method: "PATCH", url: "/v1/settings", headers: s.headers, payload: { reviewMode: "auto" } })).statusCode).toBe(200);
    await t.app.inject({ method: "POST", url: "/v1/instance/sleep", headers: s.headers, payload: { force: true } });
    await waitStatus(t, s.headers, "asleep");
    const mark = t.logs.length;
    await t.app.inject({ method: "POST", url: "/v1/instance/wake", headers: s.headers, payload: {} });
    const svc = [...t.driver.services.values()].find((x) => x.spec.userId === uid)!;
    expect(svc.env.HERMES_APPROVAL_MODE).toBe("auto");
    t.clock.advance(4_000);
    await tunnelAuth(instanceToken(t, uid));
    const lines = () => t.logs.slice(mark).flatMap((c) => c.split("\n")).flatMap((l) => {
      try { return [JSON.parse(l) as Record<string, unknown>]; } catch { return []; }
    });
    const wake = lines().find((l) => l.msg === "instance.wake.timing");
    expect(wake).toMatchObject({ userId: uid });
    expect(String(wake!.actor)).toMatch(/^(user|device:)/);
    expect(wake!.envMs).toBeGreaterThanOrEqual(0);
    const ready = lines().filter((l) => l.msg === "instance.ready.timing");
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ userId: uid, from: "waking" });
    expect(ready[0]!.readyMs).toBeGreaterThanOrEqual(4_000);
    await tunnelAuth(instanceToken(t, uid)); // already running: no second ready line
    expect(lines().filter((l) => l.msg === "instance.ready.timing")).toHaveLength(1);
  });

  it("provision failure → status error + alert; wake retries", async () => {
    t.driver.failNext = "create";
    const s = await signup(t);
    expect((await t.app.inject({ method: "GET", url: "/v1/instance", headers: s.headers })).json().status).toBe("error");
    const woke = await t.app.inject({ method: "POST", url: "/v1/instance/wake", headers: s.headers, payload: {} });
    expect(woke.json().status).toBe("waking");
    expect(t.driver.services.size).toBeGreaterThan(0);
  });

  it("re-uses the stored LiteLLM key on later wakes", async () => {
    const s = await signup(t);
    const before = generated.length;
    await tunnelAuth(instanceToken(t, s.auth.user.id));
    await t.app.inject({ method: "POST", url: "/v1/instance/sleep", headers: s.headers, payload: {} });
    await t.app.inject({ method: "POST", url: "/v1/instance/wake", headers: s.headers, payload: {} });
    expect(generated.length).toBe(before);
  });
});


async function waitStatus(t: { app: { inject: (o: object) => Promise<{ json: () => { status: string } }> } }, headers: Record<string, string>, want: string, ms = 5000) {
  const t0 = Date.now();
  for (;;) {
    const st = (await t.app.inject({ method: "GET", url: "/v1/instance", headers })).json().status;
    if (st === want) return st;
    if (Date.now() - t0 > ms) return st;
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("wake / sleep", () => {
  it("sleep stops the service; wake rotates the token; old token no longer authenticates", async () => {
    const s = await signup(t);
    const old = instanceToken(t, s.auth.user.id);
    await tunnelAuth(old);
    const slept = await t.app.inject({ method: "POST", url: "/v1/instance/sleep", headers: s.headers, payload: {} });
    expect(slept.json().status).toBe("draining");
    expect(await waitStatus(t, s.headers, "asleep")).toBe("asleep");
    const svc = [...t.driver.services.values()].find((x) => x.spec.userId === s.auth.user.id)!;
    expect(svc.replicas).toBe(0);
    expect((await tunnelAuth(old)).statusCode).toBe(401);
    const w1 = await t.app.inject({ method: "POST", url: "/v1/instance/wake", headers: s.headers, payload: {} });
    expect(w1.json().status).toBe("waking");
    expect(svc.replicas).toBe(1);
    const fresh = instanceToken(t, s.auth.user.id);
    expect(fresh).not.toBe(old);
    // idempotent
    const w2 = await t.app.inject({ method: "POST", url: "/v1/instance/wake", headers: s.headers, payload: {} });
    expect(w2.json().status).toBe("waking");
    expect(instanceToken(t, s.auth.user.id)).toBe(fresh);
    expect((await tunnelAuth(fresh)).statusCode).toBe(200);
  });

  it("user sleep respects active runs unless force", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const { instanceId } = (await tunnelAuth(tok)).json();
    const snap = { instanceId, at: new Date(t.clock.now()).toISOString(), lastUserActivityAt: null, activeRuns: 1, activeSubagents: 0, backgroundProcesses: 0,
      kanbanRunning: 0, browserBusy: false, voiceOpen: false, nextCronFireAt: null, pinnedAwakeUntil: null };
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/activity", headers: { authorization: `Instance ${tok}` }, payload: snap })).statusCode).toBe(204);
    const busy = await t.app.inject({ method: "POST", url: "/v1/instance/sleep", headers: s.headers, payload: {} });
    expect(busy.statusCode).toBe(409);
    const forced = await t.app.inject({ method: "POST", url: "/v1/instance/sleep", headers: s.headers, payload: { force: true } });
    expect(forced.json().status).toBe("draining");
    expect(await waitStatus(t, s.headers, "asleep")).toBe("asleep");
  });

  it("a turn cut off by the person's own forced sleep is not resumed on the next wake; a restart's is", async () => {
    const s = await signup(t);
    const svc = [...t.driver.services.values()].find((x) => x.spec.userId === s.auth.user.id)!;
    expect(svc.env.HERMES_RESUME_INTERRUPTED).toBe("1");
    await tunnelAuth(instanceToken(t, s.auth.user.id));
    await t.app.inject({ method: "POST", url: "/v1/instance/sleep", headers: s.headers, payload: { force: true } });
    expect(await waitStatus(t, s.headers, "asleep")).toBe("asleep");
    await t.app.inject({ method: "POST", url: "/v1/instance/wake", headers: s.headers, payload: {} });
    expect(svc.env.HERMES_RESUME_INTERRUPTED).toBe("0");
    await tunnelAuth(instanceToken(t, s.auth.user.id));
    await t.ctx.orchestrator.restart(s.auth.user.id, "admin:test");
    expect(svc.env.HERMES_RESUME_INTERRUPTED).toBe("1");
  });

  it("a wake requested while draining wakes again right after the drain", async () => {
    const s = await signup(t);
    await tunnelAuth(instanceToken(t, s.auth.user.id));
    const svcName = [...t.driver.services.values()].find((x) => x.spec.userId === s.auth.user.id)!.spec.serviceName;
    const origStop = t.driver.stop.bind(t.driver);
    t.driver.stop = async (name: string) => {
      const r = await t.app.inject({ method: "POST", url: "/internal/edge/wake", headers: edgeHeaders, payload: { userId: s.auth.user.id } });
      expect(r.json().status).toBe("draining");
      return origStop(name);
    };
    try {
      const r = await t.app.inject({ method: "POST", url: "/v1/instance/sleep", headers: s.headers, payload: { force: true } });
      expect(r.json().status).toBe("draining");
      expect(await waitStatus(t, s.headers, "waking")).toBe("waking");
      await t.ctx.orchestrator.idle(); // `waking` is marked under the capacity lock; the driver call follows outside it
      expect(t.driver.services.get(svcName)!.replicas).toBe(1);
    } finally { t.driver.stop = origStop; }
  });

  it("activity snapshot for another instance is refused; bad instance token 401", async () => {
    const s = await signup(t);
    const tok = instanceToken(t, s.auth.user.id);
    const snap = { instanceId: "00000000-0000-0000-0000-000000000000", at: new Date().toISOString(), lastUserActivityAt: null, activeRuns: 0, activeSubagents: 0,
      backgroundProcesses: 0, kanbanRunning: 0, browserBusy: false, voiceOpen: false, nextCronFireAt: null, pinnedAwakeUntil: null };
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/activity", headers: { authorization: `Instance ${tok}` }, payload: snap })).statusCode).toBe(403);
    expect((await t.app.inject({ method: "POST", url: "/internal/instance/activity", headers: { authorization: "Instance nope" }, payload: snap })).statusCode).toBe(401);
  });
});

describe("edge endpoints", () => {
  it("/internal/edge/tunnel connected → running; disconnected with service up → waking presence; scaled to 0 → asleep", async () => {
    const s = await signup(t);
    const userId = s.auth.user.id;
    const { instanceId } = (await tunnelAuth(instanceToken(t, userId))).json();
    const sub = await listen([`hermes:user:${userId}`]);
    try {
      const down = await t.app.inject({ method: "POST", url: "/internal/edge/tunnel", headers: edgeHeaders, payload: { userId, instanceId, connected: false } });
      expect(down.json().status).toBe("waking");
      await sub.waitFor((m) => JSON.parse(m.message).body?.status === "waking");
      expect((await t.app.inject({ method: "GET", url: `/internal/edge/instance/${userId}`, headers: edgeHeaders })).json().status).toBe("running");
      const svc = [...t.driver.services.values()].find((x) => x.spec.userId === userId)!;
      svc.replicas = 0;
      const gone = await t.app.inject({ method: "POST", url: "/internal/edge/tunnel", headers: edgeHeaders, payload: { userId, instanceId, connected: false } });
      expect(gone.json().status).toBe("asleep");
      svc.replicas = 1;
      const up = await t.app.inject({ method: "POST", url: "/internal/edge/tunnel", headers: edgeHeaders, payload: { userId, instanceId, connected: true } });
      expect(up.json().status).toBe("running");
    } finally { sub.close(); }
    expect((await t.app.inject({ method: "GET", url: `/internal/edge/instance/${userId}` })).statusCode).toBe(401);
  });

  it("/internal/edge/seen updates device lastSeen and foreground activity", async () => {
    const s = await signup(t);
    t.clock.advance(5000);
    const r = await t.app.inject({ method: "POST", url: "/internal/edge/seen", headers: edgeHeaders, payload: { userId: s.auth.user.id, deviceId: s.auth.device.id, foreground: true } });
    expect(r.statusCode).toBe(204);
    const [row] = await t.ctx.db.select().from(instances).where(eq(instances.userId, s.auth.user.id));
    expect(row!.lastForegroundAt!.getTime()).toBe(t.clock.now());
    // Foreground is stored as lastForegroundAt only; lastActiveAt is the instance's own "last user activity".
    expect((await t.app.inject({ method: "GET", url: "/v1/instance", headers: s.headers })).json().lastActiveAt).toBeNull();
  });

  it("foreground on a sleeping instance prewarms it", async () => {
    const s = await signup(t);
    await tunnelAuth(instanceToken(t, s.auth.user.id));
    await t.app.inject({ method: "POST", url: "/v1/instance/sleep", headers: s.headers, payload: { force: true } });
    expect(await waitStatus(t, s.headers, "asleep")).toBe("asleep");
    const r = await t.app.inject({ method: "POST", url: "/internal/edge/seen", headers: edgeHeaders, payload: { userId: s.auth.user.id, deviceId: s.auth.device.id, foreground: true } });
    expect(r.statusCode).toBe(204);
    expect((await t.app.inject({ method: "GET", url: "/v1/instance", headers: s.headers })).json().status).toBe("waking");
  });
});

describe("capacity cap", () => {
  it("defers provisioning beyond MAX_AWAKE_INSTANCES and puts wakes in line (202 + position), first come first served", async () => {
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1" } });
    try {
      const a = await signup(t2);
      expect((await t2.app.inject({ method: "GET", url: "/v1/instance", headers: a.headers })).json().status).toBe("provisioning");
      const b = await signup(t2);
      // A deferred signup is in line from second 0, even if no client ever polls.
      const bi = (await t2.app.inject({ method: "GET", url: "/v1/instance", headers: b.headers })).json();
      expect(bi.status).toBe("asleep");
      expect(bi.queue.position).toBe(1);
      // The line is ordered by when each person joined it. On the frozen test clock two joins share a millisecond and
      // fall back to a random id, so move the clock on between them.
      t2.clock.advance(1000);
      const c = await signup(t2);
      const w = await t2.app.inject({ method: "POST", url: "/v1/instance/wake", headers: b.headers, payload: {} });
      expect(w.statusCode).toBe(202);
      expect(w.json()).toMatchObject({ status: "asleep", wokeAt: null, queue: { position: 1 } });
      const w2 = await t2.app.inject({ method: "POST", url: "/v1/instance/wake", headers: c.headers, payload: {} });
      expect(w2.statusCode).toBe(202);
      expect(w2.json().queue.position).toBe(2);
      expect((await t2.app.inject({ method: "GET", url: "/v1/me", headers: c.headers })).json().instance.queue.position).toBe(2);
      // The edge's internal wake keeps the 429 (its held requests depend on it), with a Retry-After.
      const e = await t2.app.inject({ method: "POST", url: "/internal/edge/wake", headers: edgeHeaders, payload: { userId: c.auth.user.id } });
      expect(e.statusCode).toBe(429);
      expect(e.headers["retry-after"]).toBeTruthy();
      expect(e.json().error.details.queue.position).toBe(2);
    } finally { await t2.close(); }
  });

  it("freeing capacity lets the head of the line in first (admitQueued)", async () => {
    const GB = 1024 ** 3;
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1000" } });
    try {
      t2.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 14 * GB, holders: [] };
      const a = await signup(t2);
      t2.clock.advance(1000);
      const b = await signup(t2);
      expect((await t2.app.inject({ method: "GET", url: "/v1/instance", headers: b.headers })).json().queue.position).toBe(2);
      t2.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 12.5 * GB, holders: [] }; // room for exactly one
      expect(await t2.ctx.orchestrator.admitQueued()).toEqual([a.auth.user.id]);
      const ai = (await t2.app.inject({ method: "GET", url: "/v1/instance", headers: a.headers })).json();
      expect(ai.status).toBe("provisioning"); // a deferred signup's first start is a provision ("creating")
      expect(ai.queue).toBeNull();
      expect((await t2.app.inject({ method: "GET", url: "/v1/instance", headers: b.headers })).json().queue.position).toBe(1);
    } finally { await t2.close(); }
  });

  it("paid people go first, but a free person in line over CAPACITY_QUEUE_AGING_MS is not passed any more; test accounts come last", async () => {
    const GB = 1024 ** 3;
    // Test accounts are matched on an address none of these use, so the people here are "real".
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1000", CAPACITY_QUEUE_AGING_MS: "600000", TEST_ACCOUNT_EMAIL_RE: "^qa-" } });
    try {
      t2.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 14 * GB, holders: [] };
      const pos = async (u: { headers: Record<string, string> }) => (await t2.app.inject({ method: "GET", url: "/v1/instance", headers: u.headers })).json().queue.position;
      const qa = await signup(t2, { email: `qa-${Date.now()}@vixi.example` });
      t2.clock.advance(1000);
      const free = await signup(t2);
      t2.clock.advance(60_000);
      const paid = await signup(t2);
      await grantPlan(t2, paid.auth.user.id, "pro");
      expect([await pos(paid), await pos(free), await pos(qa)]).toEqual([1, 2, 3]);
      t2.clock.advance(10 * 60_000); // the free person has now waited 11 min (they keep asking, so they stay in line)
      for (const u of [qa, free, paid]) await t2.app.inject({ method: "POST", url: "/v1/instance/wake", headers: u.headers });
      expect([await pos(free), await pos(paid), await pos(qa)]).toEqual([1, 2, 3]);
    } finally { await t2.close(); }
  });

  it("the edge's instance read keeps `queue`, so a reconnect cannot drop a queued person out of line", async () => {
    const GB = 1024 ** 3;
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1000" } });
    try {
      t2.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 14 * GB, holders: [] };
      const q = await signup(t2);
      const r = await t2.app.inject({ method: "GET", url: `/internal/edge/instance/${q.auth.user.id}`, headers: edgeHeaders });
      expect(r.json().queue.position).toBe(1);
    } finally { await t2.close(); }
  });

  it("admitQueued staggers boots: at most MAX_CONCURRENT_WAKING starting at once, the rest on later passes", async () => {
    const GB = 1024 ** 3;
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1000", MAX_CONCURRENT_WAKING: "3" } });
    try {
      t2.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 14 * GB, holders: [] };
      const people: string[] = [];
      for (let i = 0; i < 6; i++) { people.push((await signup(t2)).auth.user.id); t2.clock.advance(1000); }
      await t2.ctx.orchestrator.idle();
      t2.driver.fakeCapacity = { totalBytes: 64 * GB, reservedBytes: 0, holders: [] };
      expect(await t2.ctx.orchestrator.admitQueued()).toHaveLength(3);
      expect(await t2.ctx.orchestrator.admitQueued()).toHaveLength(0); // still booting
      // The first three come up: the next three go in.
      await t2.ctx.db.update(instances).set({ status: "running" }).where(inArray(instances.status, ["waking", "provisioning"]));
      const second = await t2.ctx.orchestrator.admitQueued();
      expect(second).toHaveLength(3);
      expect(new Set(second)).toEqual(new Set(people.slice(3)));
    } finally { await t2.close(); }
  });

  it("admitQueued with nobody in line returns early", async () => {
    const t2 = await makeApp();
    try { expect(await t2.ctx.orchestrator.admitQueued()).toEqual([]); } finally { await t2.close(); }
  });

  it("a person who waited 1 min or more has a ready notice stored on admission, consumed once the instance is up", async () => {
    const t2 = await makeApp();
    try {
      const u = await signup(t2);
      const key = `${CHANNEL_PREFIX}:ready-notify:${u.auth.user.id}`;
      await t2.ctx.redis.set(key, new Date(t2.clock.now()).toISOString(), "PX", 60_000);
      await t2.ctx.db.update(instances).set({ status: "waking" }).where(eq(instances.userId, u.auth.user.id));
      await t2.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token: instanceToken(t2, u.auth.user.id) } });
      await t2.ctx.orchestrator.idle();
      expect(await t2.ctx.redis.get(key)).toBeNull(); // GETDEL by cameUp: told once
    } finally { await t2.close(); }
  });

  it("make room: sleeps an idle instance of this environment for someone waiting, never a busy one", async () => {
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "2" } });
    try {
      const auth = (uid: string) => t2.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token: instanceToken(t2, uid) } });
      const idle = await signup(t2);
      const busy = await signup(t2);
      await auth(idle.auth.user.id);
      await auth(busy.auth.user.id);
      t2.clock.advance(21 * 60_000); // past CAPACITY_EVICT_IDLE_MS (20 min)
      await t2.ctx.db.update(instances).set({
        lastSnapshot: { instanceId: "x", at: new Date(t2.clock.now()).toISOString(), lastUserActivityAt: null, activeRuns: 1, activeSubagents: 0, backgroundProcesses: 0, kanbanRunning: 0, browserBusy: false, voiceOpen: false, nextCronFireAt: null, pinnedAwakeUntil: null },
        lastSnapshotAt: new Date(t2.clock.now()),
      }).where(eq(instances.userId, busy.auth.user.id));
      const waiting = await signup(t2); // deferred: awake cap
      // Read the row directly: the clock moved past the access tokens' lifetime, so the HTTP read would be 401.
      const byUserId = async (u: { auth: { user: { id: string } } }) => { const [r] = await t2.ctx.db.select().from(instances).where(eq(instances.userId, u.auth.user.id)); return r!; };
      const byUser = byUserId;
      expect((await byUser(busy)).status).toBe("running");
      expect(["draining", "asleep"]).toContain((await byUser(idle)).status);
      const [ev] = await t2.ctx.db.select().from(audit).where(and(eq(audit.userId, idle.auth.user.id), eq(audit.action, "instance.sleep")));
      expect(ev!.actor).toBe("system:make-room");
      expect(ev!.meta).toMatchObject({ reason: "make_room" });
      // Once the drain finishes, the waiting account is let in without anyone polling.
      expect(await waitStatus(t2, waiting.headers, "provisioning")).toBe("provisioning");
    } finally { await t2.close(); }
  });

  it("first come first served without a capacity reason: a newcomer behind the line evicts nobody and the head is let in", async () => {
    const GB = 1024 ** 3;
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1000", CAPACITY_EVICT_IDLE_MS: "60000" } });
    try {
      const idle = await signup(t2);
      await t2.app.inject({ method: "POST", url: "/internal/edge/tunnel-auth", headers: edgeHeaders, payload: { token: instanceToken(t2, idle.auth.user.id) } });
      t2.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 14 * GB, holders: [] };
      const a = await signup(t2); // worker full; `idle` only just started, so nothing may be evicted
      expect((await t2.app.inject({ method: "GET", url: "/v1/instance", headers: a.headers })).json().queue.position).toBe(1);
      t2.clock.advance(2 * 60_000); // `idle` is evictable now, but memory frees up before anyone needs it
      t2.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 10 * GB, holders: [] };
      const b = await signup(t2); // memory is free, but `a` is ahead: in line ("queue"), not a capacity refusal
      expect(await waitStatus(t2, a.headers, "provisioning")).toBe("provisioning");
      expect(await waitStatus(t2, b.headers, "provisioning")).toBe("provisioning");
      expect((await t2.app.inject({ method: "GET", url: "/v1/instance", headers: idle.headers })).json().status).toBe("running");
      const evicted = await t2.ctx.db.select().from(audit).where(and(eq(audit.userId, idle.auth.user.id), eq(audit.action, "instance.sleep")));
      expect(evicted).toHaveLength(0);
    } finally { await t2.close(); }
  });

  it("QA-091: sleep on a queued never-provisioned instance takes it out of line (it is not provisioned later)", async () => {
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1" } });
    try {
      await signup(t2);
      const b = await signup(t2);
      expect((await t2.app.inject({ method: "GET", url: "/v1/instance", headers: b.headers })).json().queue.position).toBe(1);
      const r = await t2.app.inject({ method: "POST", url: "/v1/instance/sleep", headers: b.headers, payload: { force: true } });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ status: "asleep", queue: null });
      const [row] = await t2.ctx.db.select().from(instances).where(eq(instances.userId, b.auth.user.id));
      expect(row!.queuedAt).toBeNull();
      expect(row!.queueSeenAt).toBeNull();
    } finally { await t2.close(); }
  });

  it("drops a queue entry nobody asked about for CAPACITY_QUEUE_FORGET_MS", async () => {
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1" } });
    try {
      await signup(t2);
      const b = await signup(t2);
      t2.clock.advance(11 * 60_000);
      await t2.ctx.orchestrator.admitQueued();
      const [row] = await t2.ctx.db.select().from(instances).where(eq(instances.userId, b.auth.user.id));
      expect(row!.queuedAt).toBeNull();
      expect(row!.status).toBe("asleep");
    } finally { await t2.close(); }
  });

  it("the queue's own retries never keep a place: with the worker full, the head is dropped after CAPACITY_QUEUE_FORGET_MS", async () => {
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1" } });
    try {
      await signup(t2);
      const b = await signup(t2); // deferred signup, first in line, never comes back
      // The capacity-queue job every 15 s for 11 minutes: each pass retries the head (refused, the worker stays full).
      for (let i = 0; i < 44; i++) { t2.clock.advance(15_000); await t2.ctx.orchestrator.admitQueued(); }
      const [row] = await t2.ctx.db.select().from(instances).where(eq(instances.userId, b.auth.user.id));
      expect(row!.queuedAt).toBeNull();
      expect(row!.status).toBe("asleep");
      expect(row!.tokenHash).toBeNull(); // never provisioned for nobody
      const slept = await t2.ctx.db.select().from(audit).where(and(eq(audit.action, "instance.sleep"), eq(audit.actor, "system:make-room")));
      expect(slept).toHaveLength(0);
    } finally { await t2.close(); }
  });

  it("someone who can be notified keeps the place after closing the app, up to CAPACITY_QUEUE_NOTIFY_FORGET_MS", async () => {
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1" } });
    try {
      await signup(t2);
      const b = await signup(t2);
      const c = await signup(t2);
      await t2.ctx.db.insert(pushTokens).values({ deviceId: c.auth.device.id, userId: c.auth.user.id, provider: "webpush", token: "{\"endpoint\":\"https://push.test/1\"}" });
      for (let i = 0; i < 44; i++) { t2.clock.advance(15_000); await t2.ctx.orchestrator.admitQueued(); }
      const rowOf = async (userId: string) => (await t2.ctx.db.select().from(instances).where(eq(instances.userId, userId)))[0]!;
      expect((await rowOf(b.auth.user.id)).queuedAt).toBeNull(); // left, can't be told: dropped
      expect((await rowOf(c.auth.user.id)).queuedAt).not.toBeNull(); // "Notify me": still in line, now first
      const st = (await t2.app.inject({ method: "GET", url: "/v1/instance", headers: c.headers })).json();
      expect(st.queue).toMatchObject({ position: 1 });
      t2.clock.advance(6 * 3_600_000);
      await t2.ctx.orchestrator.admitQueued();
      expect((await rowOf(c.auth.user.id)).queuedAt).toBeNull();
    } finally { await t2.close(); }
  });

  it("foreground `seen` at capacity is 204, keeps the place in line and does not mark a never-started instance active", async () => {
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1" } });
    try {
      await t2.ctx.redis.del(`${CHANNEL_PREFIX}:capacity:alert`); // the alert window is per environment (Redis prefix), shared by test apps
      await signup(t2);
      const b = await signup(t2);
      const r = await t2.app.inject({ method: "POST", url: "/internal/edge/seen", headers: edgeHeaders, payload: { userId: b.auth.user.id, deviceId: b.auth.device.id, foreground: true } });
      expect(r.statusCode).toBe(204);
      const st = (await t2.app.inject({ method: "GET", url: "/v1/instance", headers: b.headers })).json();
      expect(st).toMatchObject({ status: "asleep", lastActiveAt: null, wokeAt: null, queue: { position: 1 } });
      // One capacity alert per window, not one per retry.
      for (let i = 0; i < 3; i++) await t2.app.inject({ method: "POST", url: "/v1/instance/wake", headers: b.headers, payload: {} });
      const rows = await t2.ctx.db.select().from(alerts).where(eq(alerts.kind, "capacity"));
      expect(rows.length).toBeLessThanOrEqual(1);
    } finally { await t2.close(); }
  });

  it("a line that never empties keeps one open capacity alert, refreshed each window (not one more per window)", async () => {
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1" } });
    try {
      await signup(t2);
      const b = await signup(t2);
      for (let i = 0; i < 3; i++) {
        // A new alert window (CAPACITY_ALERT_EVERY_MS, a Redis TTL) each time: 30+ minutes of someone waiting.
        await t2.ctx.redis.del(`${CHANNEL_PREFIX}:capacity:alert`);
        expect((await t2.app.inject({ method: "POST", url: "/v1/instance/wake", headers: b.headers, payload: {} })).statusCode).toBe(202);
      }
      const rows = await t2.ctx.db.select().from(alerts).where(and(eq(alerts.kind, "capacity"), isNull(alerts.resolvedAt)));
      expect(rows).toHaveLength(1);
      expect((rows[0]!.meta as { seen?: number }).seen).toBeGreaterThanOrEqual(3);
    } finally { await t2.close(); }
  });

  it("queues a wake when the worker's RAM is already reserved, even by another environment", async () => {
    const GB = 1024 ** 3;
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1000" } });
    try {
      t2.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 14 * GB }; // 16 GB - 2 GB headroom - 14 GB reserved: no room for 1 GB
      const a = await signup(t2); // provisioning is deferred to asleep
      expect((await t2.app.inject({ method: "GET", url: "/v1/instance", headers: a.headers })).json().status).toBe("asleep");
      const w = await t2.app.inject({ method: "POST", url: "/v1/instance/wake", headers: a.headers, payload: {} });
      expect(w.statusCode).toBe(202);
      t2.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 8 * GB };
      expect((await t2.app.inject({ method: "POST", url: "/v1/instance/wake", headers: a.headers, payload: {} })).statusCode).toBe(200);
    } finally { await t2.close(); }
  });

  it("a burst of wakes counts instances admitted but not yet placed by swarm, so memory is never over-committed", async () => {
    const GB = 1024 ** 3;
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "1000" } });
    try {
      // 16 GB - 2 GB headroom = 14 GB; 11.5 GB reserved leaves room for 2 more 1 GB instances, the cluster listing is stale (no holders yet).
      t2.driver.fakeCapacity = { totalBytes: 16 * GB, reservedBytes: 11.5 * GB, holders: [] };
      const users = [];
      for (let i = 0; i < 5; i++) users.push(await signup(t2));
      await t2.ctx.orchestrator.idle();
      const results = await Promise.all(users.map((u) => t2.app.inject({ method: "POST", url: "/v1/instance/wake", headers: u.headers, payload: {} })));
      const codes = results.map((r) => r.statusCode);
      expect(codes.filter((c) => c === 200).length).toBeLessThanOrEqual(2);
      expect(codes.every((c) => c === 200 || c === 202)).toBe(true); // admitted or in line, never a 5xx
    } finally { await t2.close(); }
  });

  it("concurrent signups beyond the cap are deferred, never over-admitted", async () => {
    const t2 = await makeApp({ env: { MAX_AWAKE_INSTANCES: "3" } });
    try {
      const users = await Promise.all(Array.from({ length: 8 }, () => signup(t2)));
      let live = 0;
      for (const u of users) {
        const st = (await t2.app.inject({ method: "GET", url: "/v1/instance", headers: u.headers })).json().status;
        if (st === "provisioning" || st === "running" || st === "waking") live++;
      }
      expect(live).toBeLessThanOrEqual(3);
    } finally { await t2.close(); }
  });
});

describe("errored instances release their container", () => {
  it("the reaper scales a stuck (error) instance's service to 0", async () => {
    const t2 = await makeApp({});
    try {
      const a = await signup(t2);
      const row = (await t2.app.inject({ method: "GET", url: "/v1/instance", headers: a.headers })).json();
      expect(row.status).toBe("provisioning");
      t2.clock.advance(10 * 60_000);
      const { reapOnce } = await import("../src/services/reaper");
      await reapOnce(t2.ctx);
      const svc = [...t2.driver.services.values()].find((x) => x.spec.userId === a.auth.user.id)!;
      expect(svc.replicas).toBe(0);
    } finally { await t2.close(); }
  });
});

describe("TST-core-p2-004: concurrent wake/sleep", () => {
  it("parallel wakes start the instance once with the token that is stored; wake racing sleep ends consistent", async () => {
    const s = await signup(t);
    const uid = s.auth.user.id;
    await t.ctx.orchestrator.sleep(uid, { force: true, wait: true });
    const svc = () => [...t.driver.services.values()].find((x) => x.spec.userId === uid)!;
    const starts = () => t.driver.calls.filter((c) => c.op === "start" && c.service === svc().spec.serviceName).length;
    const before = starts();
    await Promise.all(Array.from({ length: 6 }, () => t.app.inject({ method: "POST", url: "/v1/instance/wake", headers: s.headers })));
    expect(starts() - before).toBe(1);
    const [row] = await t.ctx.db.select().from(instances).where(eq(instances.userId, uid));
    expect(row!.status).toBe("waking");
    expect(row!.tokenHash).toBe(createHash("sha256").update(svc().env.HERMES_INSTANCE_TOKEN!).digest("hex"));
    // wake racing a sleep: whichever order, the instance ends asleep-or-waking with a token that matches the container
    await Promise.all([t.ctx.orchestrator.sleep(uid, { force: true, wait: true }), t.ctx.orchestrator.wake(uid), t.ctx.orchestrator.wake(uid)]);
    await t.ctx.orchestrator.finishDrain(uid).catch(() => undefined);
    const [after] = await t.ctx.db.select().from(instances).where(eq(instances.userId, uid));
    expect(["asleep", "waking", "running"]).toContain(after!.status);
    if (after!.status !== "asleep") expect(after!.tokenHash).toBe(createHash("sha256").update(svc().env.HERMES_INSTANCE_TOKEN!).digest("hex"));
  });
});

describe("scheduled-job notice", () => {
  it("the instance can announce a finished reminder, nothing else is relayed", async () => {
    const t2 = await makeApp({});
    try {
      const s = await signup(t2);
      const h = { authorization: `Instance ${instanceToken(t2, s.auth.user.id)}` };
      const ok = await t2.app.inject({ method: "POST", url: "/internal/instance/events", headers: h, payload: { kind: "reminder_done", body: { sessionId: "cron_1", summary: "Stretch!" } } });
      expect(ok.statusCode).toBe(200);
      const bad = await t2.app.inject({ method: "POST", url: "/internal/instance/events", headers: h, payload: { kind: "payment", body: {} } });
      expect(bad.statusCode).toBe(400);
    } finally { await t2.close(); }
  });
});


describe("model key guard", () => {
  it("refuses to start an instance that would have no model key, and raises an alert", async () => {
    // The public model URL is handed to instances but the control service itself cannot reach the proxy (MODEL_PROXY_URL
    // unset): ensureModelKey returns null. Booting would give "LiteLLM Virtual Key expected, received no-key-required".
    const blind = await makeApp({ env: { HERMES_MODEL_PROXY_URL: "https://models.test" } });
    try {
      const s = await signup(blind);
      const alerts = await blind.ctx.db.query.alerts.findMany();
      expect(alerts.some((a) => a.kind === "model_key_missing")).toBe(true);
      expect([...blind.driver.services.values()].some((x) => x.spec.userId === s.auth.user.id)).toBe(false);   // nothing was started
    } finally { await blind.close(); }
  });
});

describe("env shape (admin diagnostic)", () => {
  it("reports variable names and value lengths, never values", async () => {
    const s = await signup(t);
    const shape = await t.ctx.orchestrator.envShape(s.auth.user.id);
    expect(shape!.lengths.HERMES_MODEL_KEY).toBeGreaterThan(8);
    expect(JSON.stringify(shape)).not.toContain("sk-virtual");
    expect(shape!.duplicates).toEqual([]);
  });
});

describe("transient driver errors (docker proxy restarting)", () => {
  it("retries within the call, then the person's next GET and the reaper restart a row left in error", async () => {
    const o = await import("../src/services/orchestrator");
    const saved = [...o.TRANSIENT_RETRY_MS];
    o.TRANSIENT_RETRY_MS.splice(0, saved.length, 0, 0);
    const t2 = await makeApp({});
    try {
      const svcOf = (uid: string) => [...t2.driver.services.values()].find((x) => x.spec.userId === uid);
      const rowOf = async (uid: string) => (await t2.ctx.db.select().from(instances).where(eq(instances.userId, uid)))[0]!;
      // A blip shorter than the retries: the signup just works.
      t2.driver.proxyDownCalls = 2;
      const a = await signup(t2);
      expect((await rowOf(a.auth.user.id)).status).toBe("provisioning");
      expect(svcOf(a.auth.user.id)).toBeTruthy();

      // Down for the whole call: the row ends in error...
      t2.driver.proxyDownCalls = 3;
      const b = await signup(t2);
      expect(await rowOf(b.auth.user.id)).toMatchObject({ status: "error", error: "provision: fetch failed" });
      expect(o.isTransientErrorText("provision: fetch failed")).toBe(true);
      // ...a GET right away does not hammer the proxy; after TRANSIENT_RETRY_AFTER_MS the person's GET starts it again.
      expect((await t2.app.inject({ method: "GET", url: "/v1/instance", headers: b.headers })).json().status).toBe("error");
      t2.clock.advance(o.TRANSIENT_RETRY_AFTER_MS);
      expect((await t2.app.inject({ method: "GET", url: "/v1/instance", headers: b.headers })).json().status).toBe("waking");
      await t2.ctx.orchestrator.idle();   // the background wake: marked under the lock, then started
      expect((await rowOf(b.auth.user.id)).status).toBe("waking");
      expect(svcOf(b.auth.user.id)?.replicas).toBe(1);

      // The reaper does the same for a wake that failed while nobody looks.
      const c = await signup(t2);
      await t2.ctx.db.update(instances).set({ status: "asleep" }).where(eq(instances.userId, c.auth.user.id));
      t2.driver.proxyDownCalls = 3;
      await t2.ctx.orchestrator.wake(c.auth.user.id, "user");
      expect(await rowOf(c.auth.user.id)).toMatchObject({ status: "error", error: "wake: fetch failed" });
      t2.clock.advance(o.TRANSIENT_RETRY_AFTER_MS);
      const { reapOnce } = await import("../src/services/reaper");
      await reapOnce(t2.ctx);
      expect((await rowOf(c.auth.user.id)).status).toBe("waking");

      // A real failure is left for a person.
      t2.driver.failNext = "create";
      const d = await signup(t2);
      expect((await rowOf(d.auth.user.id)).error).toBe("provision: fake create failure");
      t2.clock.advance(o.TRANSIENT_RETRY_AFTER_MS);
      expect((await t2.app.inject({ method: "GET", url: "/v1/instance", headers: d.headers })).json().status).toBe("error");
      expect(o.isTransientDriverError(Object.assign(new Error("docker POST /services/x/update: 502 bad gateway"), { status: 502 }))).toBe(true);
      expect(o.isTransientDriverError(new Error("docker POST /services/create: 409 name conflicts"))).toBe(false);
    } finally {
      o.TRANSIENT_RETRY_MS.splice(0, 2, ...saved);
      await t2.close();
    }
  });
});
