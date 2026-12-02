// Regression guards for edge audit findings (held-wake marker, drained race, presence cache, readiness, seen beat).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InstanceState } from "@hermes/protocol";
import { MemoryBus } from "../src/bus.ts";
import { ControlError, type Control } from "../src/control.ts";
import { createEdge, READY_REDIS_GRACE_MS, spreadCalls } from "../src/server.ts";
import { Client, FakeInstance, fakeControl, startEdge, state, testConfig, token, until } from "./helpers.ts";
import { REVOCATIONS_CHANNEL } from "../src/server.ts";

const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); vi.useRealTimers(); vi.restoreAllMocks(); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A control stub whose wake is scripted per call. */
function stubControl(wake: (n: number) => Promise<InstanceState>): Control & { wakes: number } {
  const c = {
    wakes: 0,
    tunnelAuth: async () => { throw new ControlError(401, "no"); },
    wake: (_u: string) => wake(++c.wakes),
    seen: async () => {},
    instance: async () => state("asleep"),
    tunnel: async () => state("asleep"),
    fileLink: async () => { throw new ControlError(404, "no"); },
    tunnelCheck: async () => ({ valid: [] }),
  };
  return c;
}

describe("wake hold", () => {
  it("a wake refused after its only held request was aborted does not block the next request's wake", async () => {
    const control = stubControl((n) => n === 1
      ? new Promise((_r, rej) => setTimeout(() => rej(new ControlError(429, "full", 30)), 300))
      : Promise.reject(new ControlError(429, "full", 30)));
    const config = testConfig("http://127.0.0.1:1", { wakeHoldMs: 5_000 });
    const edge = createEdge({ config, control, bus: new MemoryBus(), log: () => {} });
    const port = await edge.listen(0, "127.0.0.1");
    cleanups.push(() => edge.close());
    const auth = { authorization: `Bearer ${await token("u1", "d1")}` };

    const ac = new AbortController();
    const first = fetch(`http://127.0.0.1:${port}/u/api/sessions`, { headers: auth, signal: ac.signal }).catch(() => null);
    await sleep(100);
    ac.abort();
    await first;
    await sleep(350); // the first wake is refused with nobody left in line

    const t0 = Date.now();
    const r = await fetch(`http://127.0.0.1:${port}/u/api/sessions`, { headers: auth });
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("30");
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(control.wakes).toBe(2);
  });
  it("a late failure of a wake whose requests all left does not fail a newer wake's held request", async () => {
    // Wake 1 fails (network) after its request left; wake 2 is accepted and its tunnel never comes: request 2 must wait
    // for its own hold (here 1.5 s), not get wake 1's 503 at ~300 ms.
    const control = stubControl((n) => n === 1
      ? new Promise((_r, rej) => setTimeout(() => rej(new Error("control down")), 300))
      : Promise.resolve(state("waking")));
    const config = testConfig("http://127.0.0.1:1", { wakeHoldMs: 1_500 });
    const edge = createEdge({ config, control, bus: new MemoryBus(), log: () => {} });
    const port = await edge.listen(0, "127.0.0.1");
    cleanups.push(() => edge.close());
    const auth = { authorization: `Bearer ${await token("u1", "d1")}` };

    const ac = new AbortController();
    const first = fetch(`http://127.0.0.1:${port}/u/api/sessions`, { headers: auth, signal: ac.signal }).catch(() => null);
    await sleep(50);
    ac.abort();
    await first;
    await sleep(20);
    const t0 = Date.now();
    const r = await fetch(`http://127.0.0.1:${port}/u/api/sessions`, { headers: auth });
    expect(control.wakes).toBe(2);
    expect(r.status).toBe(503);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1_400); // its own hold timed out, not wake 1's failure
  });
});

describe("passthrough", () => {
  it("does not send a request whose client left while the tunnel was backed up", async () => {
    const control = await fakeControl();
    cleanups.push(() => control.close());
    control.tokens.set("inst-tok-u1", { userId: "u1", instanceId: "i1" });
    const E = await startEdge(control);
    cleanups.push(() => E.edge.close());
    const inst = new FakeInstance(() => { /* never answers */ });
    await inst.connect(E.ws, "inst-tok-u1");
    cleanups.push(() => inst.close());
    await until(() => E.edge.state.tunnels.has("u1"));
    const tun = E.edge.state.tunnels.get("u1")!;
    let release: (() => void) | undefined;
    tun.drained = () => new Promise<void>((r) => { release = r; });

    const ac = new AbortController();
    const p = fetch(`${E.http}/u/hermes-cloud/sessions/s1/stream`, { headers: { authorization: `Bearer ${await token("u1", "d1")}` }, signal: ac.signal }).catch(() => null);
    await until(() => !!release);
    ac.abort();
    await p;
    await sleep(50);
    release!();
    await sleep(100);
    expect(inst.received.filter((f) => f.t === "req")).toHaveLength(0);
    expect((tun as unknown as { streams: Map<string, unknown> }).streams.size).toBe(0);
  });
});

describe("presence cache", () => {
  it("is not re-filled after a tunnel closes when no socket or held request follows the user", async () => {
    const control = await fakeControl();
    cleanups.push(() => control.close());
    control.tokens.set("inst-tok-u1", { userId: "u1", instanceId: "i1" });
    const E = await startEdge(control);
    cleanups.push(() => E.edge.close());
    const inst = new FakeInstance();
    await inst.connect(E.ws, "inst-tok-u1");
    await until(() => E.edge.state.tunnels.has("u1"));
    inst.close();
    await until(() => control.calls.some((c) => c.path === "/internal/edge/tunnel" && c.body.connected === false));
    await sleep(100);
    expect(E.edge.state.presence.has("u1")).toBe(false);
  });
});

describe("readiness", () => {
  it("/readyz turns 503 once Redis has been down for the grace period; /healthz stays 200", async () => {
    const bus = new MemoryBus();
    let up = true;
    bus.ready = () => up;
    const config = testConfig("http://127.0.0.1:1", { redisUrl: "redis://test" });
    const edge = createEdge({ config, control: stubControl(async () => state("waking")), bus, log: () => {} });
    const port = await edge.listen(0, "127.0.0.1");
    cleanups.push(() => edge.close());
    const get = (p: string) => fetch(`http://127.0.0.1:${port}${p}`);

    expect((await get("/readyz")).status).toBe(200);
    up = false;
    expect((await get("/readyz")).status).toBe(200); // a blip is not an outage
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + READY_REDIS_GRACE_MS + 1_000);
    const r = await get("/readyz");
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ ok: false, redis: false });
    expect((await get("/healthz")).status).toBe(200);
    up = true;
    expect((await get("/readyz")).status).toBe(200);
  });
});

describe("seen beat", () => {
  it("spreads the per-device calls across the window instead of one burst", () => {
    vi.useFakeTimers();
    const fired: number[] = [];
    const timers = new Set<NodeJS.Timeout>();
    const rands = [0, 0.5, 0.99];
    spreadCalls([1, 2, 3], 1_000, (x) => fired.push(x), timers, () => rands.shift()!);
    expect(timers.size).toBe(3);
    vi.advanceTimersByTime(1);
    expect(fired).toEqual([1]);
    vi.advanceTimersByTime(500);
    expect(fired).toEqual([1, 2]);
    vi.advanceTimersByTime(500);
    expect(fired).toEqual([1, 2, 3]);
    expect(timers.size).toBe(0);
  });
});

describe("runner tunnels (computer running the agent)", () => {
  const RUNNER = "runner:11111111-1111-4111-8111-111111111111";
  async function setup() {
    const control = await fakeControl();
    cleanups.push(() => control.close());
    control.tokens.set("runner-tok", { userId: "u1", instanceId: RUNNER, deviceId: "dev-mac", gen: 4 } as never);
    const E = await startEdge(control);
    cleanups.push(() => E.edge.close());
    const inst = new FakeInstance();
    await inst.connect(E.ws, "runner-tok");
    cleanups.push(() => inst.close());
    await until(() => E.edge.state.tunnels.has("u1"));
    const userCh = `${process.env.REDIS_CHANNEL_PREFIX || "hermes"}:user:u1`;
    return { control, E, inst, userCh };
  }
  it("a revoked computer's tunnel closes at once (4003), without a client socket from it", async () => {
    const { E, inst } = await setup();
    expect(E.edge.state.tunnels.get("u1")!.deviceId).toBe("dev-mac");
    E.bus.publish(REVOCATIONS_CHANNEL, "revoke:other-device");
    await sleep(50);
    expect(E.edge.state.tunnels.has("u1")).toBe(true);
    E.bus.publish(REVOCATIONS_CHANNEL, "revoke:dev-mac");
    await until(() => inst.closeCode !== null);
    expect(inst.closeCode).toBe(4003);
    expect(E.edge.state.tunnels.has("u1")).toBe(false);
  });
  it("a newer runner generation closes the older computer's tunnel; the same generation does not", async () => {
    const { E, inst } = await setup();
    E.bus.publish(REVOCATIONS_CHANNEL, "runner:u1:4");
    await sleep(50);
    expect(E.edge.state.tunnels.has("u1")).toBe(true);
    E.bus.publish(REVOCATIONS_CHANNEL, "runner:u1:5");
    await until(() => inst.closeCode !== null);
    expect(inst.closeCode).toBe(4003);
    expect(E.edge.state.tunnels.has("u1")).toBe(false);
  });
  it("a late container draining/asleep presence does not close a runner tunnel", async () => {
    const { E, inst, userCh } = await setup();
    const c = new Client();
    await c.open(`${E.ws}/v1/connect`, ["hermes.v1", `bearer.${await token("u1", "d1")}`]);
    cleanups.push(() => c.close());
    await until(() => E.bus.subscribed(userCh));
    E.bus.publish(userCh, JSON.stringify({ ch: "presence", kind: "instance", body: state("draining") }));
    E.bus.publish(userCh, JSON.stringify({ ch: "presence", kind: "instance", body: state("asleep") }));
    await sleep(100);
    expect(inst.closeCode).toBeNull();
    expect(E.edge.state.tunnels.get("u1")?.closed).toBe(false);
  });
  it("an older generation never takes the tunnel back: not after the newer claim was announced, nor over a newer tunnel", async () => {
    const { control, E, inst } = await setup();
    control.tokens.set("runner-old", { userId: "u1", instanceId: RUNNER, deviceId: "dev-old", gen: 3 } as never);
    const old = new FakeInstance();
    await old.connect(E.ws, "runner-old");
    cleanups.push(() => old.close());
    await until(() => old.closeCode !== null);
    expect(old.closeCode).toBe(4003); // gen 3 over the live gen 4 tunnel
    expect(E.edge.state.tunnels.get("u1")?.gen).toBe(4);
    expect(inst.closeCode).toBeNull();
    // Claim to gen 5 announced (the gen 4 tunnel closes); a gen 4 auth that was in flight then must not open.
    E.bus.publish(REVOCATIONS_CHANNEL, "runner:u1:5");
    await until(() => inst.closeCode !== null);
    const late = new FakeInstance();
    await late.connect(E.ws, "runner-tok");
    cleanups.push(() => late.close());
    await until(() => late.closeCode !== null);
    expect(late.closeCode).toBe(4003);
    expect(E.edge.state.tunnels.has("u1")).toBe(false);
    control.tokens.set("runner-new", { userId: "u1", instanceId: RUNNER, deviceId: "dev-new", gen: 5 } as never);
    const fresh = new FakeInstance();
    await fresh.connect(E.ws, "runner-new");
    cleanups.push(() => fresh.close());
    await until(() => E.edge.state.tunnels.get("u1")?.gen === 5);
    expect(fresh.closeCode).toBeNull();
  });
});

describe("held requests while control queues the user (item 111)", () => {
  it("a queued presence answers the held requests with 429 + the queue ETA instead of a 503 after the hold", async () => {
    const control = await fakeControl();
    cleanups.push(() => control.close());
    const E = await startEdge(control, { wakeHoldMs: 10_000 });
    cleanups.push(() => E.edge.close());
    const userCh = `${process.env.REDIS_CHANNEL_PREFIX || "hermes"}:user:u1`;
    const t0 = Date.now();
    const p = fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token("u1", "d1")}` } });
    await until(() => E.edge.state.held.has("u1"));
    // The edge only hears the user's channel while someone follows it: subscribe as a client of that user would.
    await E.bus.subscribe(userCh);
    E.bus.publish(userCh, JSON.stringify({ ch: "presence", kind: "instance", body: { ...state("asleep"), queue: { position: 2, etaSec: 40, since: new Date().toISOString() } } }));
    const r = await p;
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("40");
    expect(Date.now() - t0).toBeLessThan(2_000);
  });
  it("hears the queued presence with no socket of the user on this edge (follows the user's channel while holding)", async () => {
    const control = await fakeControl();
    cleanups.push(() => control.close());
    const E = await startEdge(control, { wakeHoldMs: 10_000 });
    cleanups.push(() => E.edge.close());
    const userCh = `${process.env.REDIS_CHANNEL_PREFIX || "hermes"}:user:u1`;
    const p = fetch(`${E.http}/u/api/sessions`, { headers: { authorization: `Bearer ${await token("u1", "d1")}` } });
    await until(() => E.edge.state.held.has("u1") && E.bus.subscribed(userCh));
    E.bus.publish(userCh, JSON.stringify({ ch: "presence", kind: "instance", body: { ...state("asleep"), queue: { position: 1, etaSec: null, since: new Date().toISOString() } } }));
    const r = await p;
    expect(r.status).toBe(429);
    expect(r.headers.get("retry-after")).toBe("30");
    await until(() => !E.bus.subscribed(userCh)); // nobody waits and no socket: unfollowed
  });
});

describe("small edge contracts", () => {
  it("GET /version answers the build commit", async () => {
    const control = await fakeControl();
    cleanups.push(() => control.close());
    const E = await startEdge(control);
    cleanups.push(() => E.edge.close());
    const r = await fetch(`${E.http}/version`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ service: "edge", commit: process.env.GIT_SHA || "unknown" });
  });
  it("a frame that is JSON but not a valid frame gets an error echoing its ch and id", async () => {
    const control = await fakeControl();
    cleanups.push(() => control.close());
    const E = await startEdge(control);
    cleanups.push(() => E.edge.close());
    const c = new Client();
    await c.open(`${E.ws}/v1/connect`, ["hermes.v1", `bearer.${await token("u1", "d1")}`]);
    cleanups.push(() => c.close());
    c.ws.send(JSON.stringify({ ch: "hands", id: "req-7", kind: 42 }));
    expect(await c.waitFor((f) => f.kind === "error" && f.id === "req-7")).toMatchObject({ ch: "hands", id: "req-7", body: { code: "invalid" } });
    c.ws.send("not json");
    expect(await c.waitFor((f) => f.kind === "error" && f.ch === "rpc" && !f.id)).toBeTruthy();
  });
});
