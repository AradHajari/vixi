// QA round 2c (edge): slow-body budget, queued-wake metrics, /u failed-credential limit, drain on close, tunnel keepalive.
import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { Client, FakeInstance, fakeControl, startEdge, token, until } from "./helpers.ts";

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function setup(over: Parameters<typeof startEdge>[1] = {}) {
  const control = await fakeControl();
  cleanups.push(() => control.close());
  for (const u of ["u1", "u2"]) control.tokens.set(`inst-tok-${u}`, { userId: u, instanceId: `i-${u}` });
  const E = await startEdge(control, over);
  cleanups.push(() => E.edge.close());
  return { control, E };
}

/** A POST that declares `declared` bytes and sends only `sent`, then keeps the socket open. Resolves with the status (or null). */
function trickle(port: number, auth: string, declared: number, sent: number) {
  const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/u/api/sessions", headers: { authorization: auth, "content-type": "application/json", "content-length": String(declared) } });
  const status = new Promise<number | null>((resolve) => {
    req.on("response", (r) => { r.resume(); resolve(r.statusCode ?? null); });
    req.on("error", () => resolve(null));
  });
  req.write("x".repeat(sent));
  cleanups.push(() => req.destroy());
  return { req, status };
}

describe("request body budget", () => {
  it("one user's slow uploads neither hold the global budget nor block another user's POST; a stalled body gets 408", async () => {
    // Budget: 16 x 10 MiB declared would take the whole 160 MiB if the declared length were reserved up front.
    const { E } = await setup({ bodyBudgetBytes: 160 * 1024 * 1024, bodyUserBudgetBytes: 20 * 1024 * 1024, bodyIdleMs: 600 });
    for (const u of ["u1", "u2"]) {
      const inst = new FakeInstance();
      await inst.connect(E.ws, `inst-tok-${u}`);
      cleanups.push(() => inst.close());
    }
    await until(() => E.edge.state.tunnels.size === 2);
    const attacker = `Bearer ${await token("u1", "d1")}`;
    const slow = Array.from({ length: 16 }, () => trickle(E.port, attacker, 10 * 1024 * 1024, 4));
    await sleep(100);
    const victim = await fetch(`${E.http}/u/api/sessions`, { method: "POST", headers: { authorization: `Bearer ${await token("u2", "d2")}`, "content-type": "application/json" }, body: "{}" });
    expect(victim.status).toBe(200);
    // The stalled bodies are cut by the idle timeout instead of staying open indefinitely.
    const statuses = await Promise.all(slow.map((s) => s.status));
    expect(statuses.every((s) => s === 408)).toBe(true);
  });

  it("caps the bytes one user may have buffered at once", async () => {
    const { E } = await setup({ bodyUserBudgetBytes: 1024, bodyIdleMs: 2_000 });
    const inst = new FakeInstance(() => { /* holds every request, so its body stays buffered */ });
    await inst.connect(E.ws, "inst-tok-u1");
    cleanups.push(() => inst.close());
    await until(() => E.edge.state.tunnels.has("u1"));
    const auth = `Bearer ${await token("u1", "d1")}`;
    const ac = new AbortController();
    cleanups.push(() => ac.abort());
    void fetch(`${E.http}/u/api/sessions`, { method: "POST", headers: { authorization: auth }, body: "x".repeat(800), signal: ac.signal }).catch(() => null);
    await inst.waitFor((f) => f.t === "req");
    const second = await fetch(`${E.http}/u/api/sessions`, { method: "POST", headers: { authorization: auth }, body: "x".repeat(800) });
    expect(second.status).toBe(503);
  });
});

describe("wake metrics", () => {
  it("a capacity 429 counts as queued, not as a wake failure, and leaves no cached presence behind", async () => {
    const { control, E } = await setup();
    control.setWakeStatus(429, "30");
    const r = await fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token("u1", "d1")}` } });
    expect(r.status).toBe(429);
    expect(E.edge.metrics.wakesQueued).toBe(1);
    expect(E.edge.metrics.wakeFailures).toBe(0);
    expect(E.logs.some((l) => l.msg === "wake_failed")).toBe(false);
    expect(E.edge.state.presence.has("u1")).toBe(false);
    const m = await (await fetch(`${E.http}/metrics`, { headers: { authorization: "Bearer test-edge-shared-secret" } })).text();
    expect(m).toContain("edge_wakes_queued_total 1");
  });
});

describe("/u failed credentials", () => {
  it("an IP presenting bad tokens gets 429 past the limit; a valid token still goes through", async () => {
    const { E } = await setup({ authFailPerMin: 3 });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await fetch(`${E.http}/u/api/sessions`, { method: "POST", headers: { authorization: "Bearer bad" } })).status);
    expect(codes).toEqual([401, 401, 401, 429, 429]);
    const inst = new FakeInstance();
    await inst.connect(E.ws, "inst-tok-u1");
    cleanups.push(() => inst.close());
    await until(() => E.edge.state.tunnels.has("u1"));
    expect((await fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token("u1", "d1")}` } })).status).toBe(200);
  });
});

describe("shutdown", () => {
  it("close(drainMs) lets an in-flight request finish before connections are cut", async () => {
    const { E } = await setup();
    const inst = new FakeInstance((f, i) => { setTimeout(() => i.reply(f.id, 200, { "content-type": "text/plain" }, "done"), 300); });
    await inst.connect(E.ws, "inst-tok-u1");
    cleanups.push(() => inst.close());
    await until(() => E.edge.state.tunnels.has("u1"));
    const pending = fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token("u1", "d1")}` } }).then(async (r) => [r.status, await r.text()]);
    await inst.waitFor((f) => f.t === "req");
    const closed = E.edge.close(3_000);
    expect(await pending).toEqual([200, "done"]);
    await closed;
  });
});

describe("tunnel keepalive", () => {
  it("the edge sends no ping of its own while the instance's own pings keep the line busy", async () => {
    const { E } = await setup({ tunnelPingMs: 150, tunnelDeadMs: 600 });
    const inst = new FakeInstance();
    await inst.connect(E.ws, "inst-tok-u1");
    cleanups.push(() => inst.close());
    let wsPings = 0;
    inst.ws.on("ping", () => { wsPings++; });
    const beat = setInterval(() => inst.send({ t: "ping" }), 50);
    cleanups.push(() => clearInterval(beat));
    await sleep(700);
    expect(inst.received.filter((f) => f.t === "ping")).toHaveLength(0);
    expect(wsPings).toBe(0);
    expect(E.edge.state.tunnels.has("u1")).toBe(true);
  });
});

describe("per-user state after a socket storm", () => {
  it("is released once every socket of every user has closed", async () => {
    const { E } = await setup({ presenceDebounceMs: 50 });
    const clients: Client[] = [];
    for (let i = 0; i < 40; i++) {
      const c = new Client();
      await c.open(`${E.ws}/v1/connect`, ["bearer", await token(`su${i % 8}`, `sd${i % 16}`)]);
      clients.push(c);
    }
    await until(() => clients.every((c) => c.frames.some((f) => f.ch === "presence" && f.kind === "instance")));
    expect(E.edge.state.clientsByUser.size).toBe(8);
    for (const c of clients) c.close();
    await until(() => E.edge.state.clientsByUser.size === 0 && E.edge.state.clientsByDevice.size === 0);
    await until(() => Array.from({ length: 16 }, (_, i) => `sd${i}`).every((d) => !E.edge.state.devicePresence.isOnline(d)));
    expect(E.edge.state.presence.size).toBe(0);
    expect(E.edge.state.inflight.size).toBe(0);
    expect(E.edge.state.held.size).toBe(0);
  });
});

describe("round 2c review", () => {
  it("a genuine but expired token always gets 401 (the client refreshes on it), never the failed-credential 429", async () => {
    const { E } = await setup({ authFailPerMin: 2 });
    const expired = `Bearer ${await token("u1", "d1", { exp: "-1m" })}`;
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await fetch(`${E.http}/u/api/sessions`, { headers: { authorization: expired } })).status);
    expect(codes).toEqual([401, 401, 401, 401, 401]);
    // A forged token is still counted.
    const forged = [];
    for (let i = 0; i < 3; i++) forged.push((await fetch(`${E.http}/u/api/sessions`, { headers: { authorization: "Bearer bad" } })).status);
    expect(forged).toEqual([401, 401, 429]);
  });

  it("a wake that times out for an HTTP-only user leaves no cached presence behind", async () => {
    const { E } = await setup({ wakeHoldMs: 200 });
    const r = await fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token("u1", "d1")}` } });
    expect(r.status).toBe(503);
    await until(() => !E.edge.state.presence.has("u1"));
    expect(E.edge.state.held.size).toBe(0);
  });

  it("draining answers a held request at once with a retryable 503 instead of holding it until the cut", async () => {
    const { E } = await setup({ wakeHoldMs: 5_000 });
    const pending = fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token("u1", "d1")}` } });
    await until(() => E.edge.state.held.size === 1);
    const t0 = Date.now();
    const closed = E.edge.close(3_000);
    const r = await pending;
    expect(r.status).toBe(503);
    expect(r.headers.get("retry-after")).toBe("1");
    await closed;
    expect(Date.now() - t0).toBeLessThan(1_500);
  });
});
