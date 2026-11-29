// SWARM.md §14.2: instance `{t:"event"}` frames reach every socket of the person (any edge replica) as `swarm.event`,
// checked for kind, size, rate and schema; `x-hermes-no-wake: 1` answers 503 `asleep` instead of waking the instance.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Bus, BusHandler } from "../src/bus.ts";
import { makeControl } from "../src/control.ts";
import { createEdge, type Edge } from "../src/server.ts";
import { Client, FakeInstance, fakeControl, startEdge, testConfig, token, until, type FakeControl } from "./helpers.ts";

let control: FakeControl;
let E: Awaited<ReturnType<typeof startEdge>>;
const cleanups: Array<() => unknown> = [];

beforeEach(async () => {
  control = await fakeControl();
  control.tokens.set("inst-tok-u1", { userId: "u1", instanceId: "i1" });
});
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  await E?.edge.close();
  await control.close();
});

async function edge(over = {}) { E = await startEdge(control, over); return E; }
async function instance(wsBase = E.ws, onReq?: ConstructorParameters<typeof FakeInstance>[0]) {
  const i = new FakeInstance(onReq);
  await i.connect(wsBase, "inst-tok-u1");
  cleanups.push(() => i.close());
  return i;
}
async function client(userId = "u1", deviceId = "d1", wsBase = E.ws) {
  const c = new Client();
  await c.open(`${wsBase}/v1/connect`, ["bearer", await token(userId, deviceId)]);
  cleanups.push(() => c.close());
  return c;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const swarmFrames = (c: Client) => c.frames.filter((f) => f.ch === "events" && f.kind === "swarm.event");
const ev = (i: number, extra: Record<string, unknown> = {}) => ({ sessionId: "api_root", event: { type: "subagent.tool", swarm_run_id: "sw_1", member_id: "m_1", tool_name: "terminal", n: i, ...extra } });

describe("instance event frames → swarm.event on every socket of the person", () => {
  it("reaches both sockets of the user (two devices), never another user's, with the body as sent", async () => {
    await edge();
    const inst = await instance();
    const a = await client("u1", "d1");
    const b = await client("u1", "d2");
    const stranger = await client("u2", "d9");
    await until(() => E.bus.subscribed("hermes:user:u1"));
    const t0 = performance.now();
    inst.send({ t: "event", kind: "swarm.event", body: ev(1) });
    const [fa, fb] = await Promise.all([a.waitFor((f) => f.kind === "swarm.event"), b.waitFor((f) => f.kind === "swarm.event")]);
    const ms = performance.now() - t0;
    expect(fa).toEqual({ ch: "events", kind: "swarm.event", body: ev(1) });
    expect(fb).toEqual(fa);
    expect(ms).toBeLessThan(300);
    await sleep(50);
    expect(swarmFrames(stranger)).toHaveLength(0);
    expect(E.edge.metrics.tunnelEvents).toBe(1);
  });

  it("drops unknown kinds, oversized frames, bad bodies and non-swarm event types (counted, logged once)", async () => {
    await edge({ tunnelEventMaxBytes: 2048 });
    const inst = await instance();
    const a = await client();
    await until(() => E.bus.subscribed("hermes:user:u1"));
    inst.send({ t: "event", kind: "session.activity", body: { sessionId: "x" } } as never);
    inst.send({ t: "event", kind: "swarm.event", body: ev(2, { blob: "x".repeat(4000) }) });
    inst.send({ t: "event", kind: "swarm.event", body: { event: { type: "swarm.run" } } });
    inst.send({ t: "event", kind: "swarm.event", body: { sessionId: "api_root", event: { type: "session.activity" } } });
    inst.send({ t: "event", kind: "swarm.event", body: { sessionId: "api_root", event: { type: "approval.request", request_id: "r1" } } });
    await a.waitFor((f) => f.kind === "swarm.event");
    await sleep(50);
    expect(swarmFrames(a).map((f) => f.body.event.type)).toEqual(["approval.request"]);
    expect(Object.fromEntries(E.edge.metrics.tunnelEventsDropped)).toEqual({ kind: 1, too_large: 1, invalid: 2 });
    expect(E.logs.filter((l) => l.msg === "tunnel_event_dropped").map((l) => l.fields?.reason)).toEqual(["kind", "too_large", "invalid"]);
    const m = await fetch(`${E.http}/metrics`, { headers: { authorization: "Bearer test-edge-shared-secret" } }).then((r) => r.text());
    expect(m).toContain('edge_tunnel_events_dropped_total{reason="invalid"} 2');
    expect(m).toContain("edge_tunnel_events_total 1");
  });

  it("a flooding instance is capped by its per-user token bucket (frames and bytes)", async () => {
    await edge({ tunnelEventRatePerSec: 5, tunnelEventBurst: 5 });
    const inst = await instance();
    const a = await client();
    await until(() => E.bus.subscribed("hermes:user:u1"));
    for (let i = 0; i < 50; i++) inst.send({ t: "event", kind: "swarm.event", body: ev(i) });
    await until(() => (E.edge.metrics.tunnelEventsDropped.get("rate") ?? 0) + E.edge.metrics.tunnelEvents >= 50);
    await sleep(50);
    expect(swarmFrames(a).length).toBeLessThanOrEqual(6); // the burst (+1 refilled while the frames arrive)
    expect(E.edge.metrics.tunnelEventsDropped.get("rate")).toBeGreaterThanOrEqual(44);
    expect(E.logs.filter((l) => l.msg === "tunnel_event_dropped")).toHaveLength(1);
    await E.edge.close();

    await edge({ tunnelEventBytesPerSec: 1024, tunnelEventMaxBytes: 2048 }); // byte bucket: 8 KB burst
    const inst2 = await instance();
    const b = await client();
    await until(() => E.bus.subscribed("hermes:user:u1"));
    for (let i = 0; i < 20; i++) inst2.send({ t: "event", kind: "swarm.event", body: ev(i, { pad: "y".repeat(1500) }) });
    await until(() => (E.edge.metrics.tunnelEventsDropped.get("rate") ?? 0) + E.edge.metrics.tunnelEvents >= 20);
    expect(E.edge.metrics.tunnelEvents).toBeLessThanOrEqual(6);
    await sleep(30);
    expect(swarmFrames(b).length).toBe(E.edge.metrics.tunnelEvents);
  });

  it("works across edge replicas: the tunnel on edge A, the person's sockets on edge B (published on the shared bus)", async () => {
    const hub = new Hub();
    const mk = async () => {
      const config = testConfig(control.url);
      const e = createEdge({ config, bus: hub.bus(), control: makeControl(config.controlUrl, config.edgeSharedSecret, config.controlTimeoutMs), log: () => {} });
      const port = await e.listen(0, "127.0.0.1");
      cleanups.push(() => e.close());
      return { e, ws: `ws://127.0.0.1:${port}` };
    };
    const A = await mk(), B = await mk();
    const inst = await instance(A.ws);
    const b1 = await client("u1", "d1", B.ws);
    const b2 = await client("u1", "d2", B.ws);
    await until(() => hub.subscribers("hermes:user:u1") === 1);
    inst.send({ t: "event", kind: "swarm.event", body: ev(7) });
    const [f1, f2] = await Promise.all([b1.waitFor((f) => f.kind === "swarm.event"), b2.waitFor((f) => f.kind === "swarm.event")]);
    expect(f1.body).toEqual(ev(7));
    expect(f2.body).toEqual(ev(7));
    expect(hub.published).toBe(1);
  });

  it("Redis publish failing: this edge's own sockets still get it", async () => {
    await edge();
    const inst = await instance();
    const a = await client();
    await until(() => E.bus.subscribed("hermes:user:u1"));
    E.bus.publish = () => { throw new Error("redis down"); };
    inst.send({ t: "event", kind: "swarm.event", body: ev(3) });
    expect((await a.waitFor((f) => f.kind === "swarm.event")).body).toEqual(ev(3));
    expect(E.logs.some((l) => l.msg === "tunnel_event_publish_failed")).toBe(true);
  });
});

describe("x-hermes-no-wake", () => {
  const get = async (path: string, headers: Record<string, string> = {}) =>
    fetch(`${E.http}/u${path}`, { headers: { authorization: `Bearer ${await token("u1", "d1")}`, ...headers } });

  it("asleep: 503 {ok:false, error:{code:'asleep'}} at once, and the instance is not woken", async () => {
    await edge();
    const r = await get("/hermes-cloud/swarm/asks", { "x-hermes-no-wake": "1" });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ ok: false, error: { code: "asleep", message: "Your Vixi is asleep." } });
    await sleep(50);
    expect(control.calls.filter((c) => c.path === "/internal/edge/wake")).toHaveLength(0);
    expect(E.edge.state.held.size).toBe(0);
    expect(E.edge.metrics.requestsAsleep).toBe(1);
  });

  it("awake: forwarded as usual and the header never reaches the instance; without it a sleeping instance still wakes", async () => {
    await edge();
    const seen: Array<Record<string, string>> = [];
    const inst = await instance(E.ws, (f, i) => { seen.push(f.headers); i.reply(f.id, 200, { "content-type": "application/json" }, JSON.stringify({ asks: [] })); });
    const r = await get("/hermes-cloud/swarm/asks", { "x-hermes-no-wake": "1" });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ asks: [] });
    expect(seen[0]!["x-hermes-no-wake"]).toBeUndefined();
    expect(seen[0]!["x-hermes-user"]).toBe("u1");
    inst.close();
    await until(() => E.edge.state.tunnels.size === 0);

    control.setOnWake(() => { void instance(E.ws, (f, i) => i.reply(f.id, 200, { "content-type": "application/json" }, "{}")); });
    const woke = await get("/hermes-cloud/swarm/runs?session=s1");
    expect(woke.status).toBe(200);
    expect(control.calls.filter((c) => c.path === "/internal/edge/wake")).toHaveLength(1);
  });
});

/** A pub/sub server shared by several edges (Redis across replicas). */
class Hub {
  private subs = new Map<string, Set<HubBus>>();
  published = 0;
  bus(): HubBus { return new HubBus(this); }
  sub(ch: string, b: HubBus) { let s = this.subs.get(ch); if (!s) this.subs.set(ch, s = new Set()); s.add(b); }
  unsub(ch: string, b: HubBus) { this.subs.get(ch)?.delete(b); }
  subscribers(ch: string) { return this.subs.get(ch)?.size ?? 0; }
  publish(ch: string, msg: string) {
    this.published++;
    const s = [...(this.subs.get(ch) ?? [])];
    for (const b of s) setImmediate(() => b.deliver(ch, msg));
    return s.length;
  }
}
class HubBus implements Bus {
  private handlers: BusHandler[] = [];
  constructor(private hub: Hub) {}
  async subscribe(ch: string) { this.hub.sub(ch, this); }
  async unsubscribe(ch: string) { this.hub.unsub(ch, this); }
  onMessage(h: BusHandler) { this.handlers.push(h); }
  publish(ch: string, msg: string) { return this.hub.publish(ch, msg); }
  deliver(ch: string, msg: string) { for (const h of this.handlers) h(ch, msg); }
  ready() { return true; }
  async revoked() { return []; }
  async close() {}
}
export type { Edge };
