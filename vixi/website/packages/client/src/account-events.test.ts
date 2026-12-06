import { describe, expect, expectTypeOf, it, vi } from "vitest";
import type { SwarmAccountEvent, SwarmAskAccountEvent, SwarmAskDoneAccountEvent } from "@hermes/protocol";
import { AccountEvents } from "./account-events";
import { deviceKeyFromSeed, HermesClient, memoryStore } from "./index";

const ASK = { sessionId: "s1", ask: { request_id: "r1", kind: "approval", swarm_run_id: "run_1", member_id: "sa1", command: "rm -rf build", path: [] } };
const DONE = { sessionId: "s1", requestId: "r1", outcome: "allowed", choice: "once", via: "web" };
const EVENT = { sessionId: "s1", event: { type: "subagent.text", member_id: "sa1", delta: "hi" } };

describe("AccountEvents", () => {
  it("hands each kind its parsed, typed body", () => {
    const ev = new AccountEvents();
    const asks: SwarmAskAccountEvent[] = [];
    const done: SwarmAskDoneAccountEvent[] = [];
    const swarm: SwarmAccountEvent[] = [];
    ev.on("swarm.ask", (b) => { expectTypeOf(b).toEqualTypeOf<SwarmAskAccountEvent>(); asks.push(b); });
    ev.on("swarm.ask.done", (b) => { expectTypeOf(b.outcome).toEqualTypeOf<"allowed" | "denied" | "answered" | "expired">(); done.push(b); });
    ev.on("swarm.event", (b) => swarm.push(b));
    expect(ev.dispatch("swarm.ask", ASK)).toBe(true);
    expect(ev.dispatch("swarm.ask.done", DONE)).toBe(true);
    expect(ev.dispatch("swarm.event", EVENT)).toBe(true);
    expect(asks).toHaveLength(1);
    expect(asks[0]!.ask.request_id).toBe("r1");
    expect((asks[0]!.ask as Record<string, unknown>).command).toBe("rm -rf build"); // passthrough keeps the SwarmAsk extras
    expect(done[0]).toMatchObject({ requestId: "r1", outcome: "allowed", via: "web" });
    expect(swarm[0]!.event).toMatchObject({ type: "subagent.text", delta: "hi" });
  });

  it("works for every kind with a shared schema, not only swarm", () => {
    const ev = new AccountEvents();
    const got: number[] = [];
    ev.on("node_approval", (b) => got.push(b.pending));
    ev.dispatch("node_approval", { pending: 2, sessionId: "s1" });
    expect(got).toEqual([2]);
  });

  it("drops bodies that fail the schema, kinds without one, and kinds nobody listens to", () => {
    const ev = new AccountEvents();
    const cb = vi.fn();
    ev.on("swarm.ask", cb);
    expect(ev.dispatch("swarm.ask", { sessionId: "s1", ask: { request_id: "r1" } })).toBe(false); // ask lacks kind/run/member
    expect(ev.dispatch("swarm.ask", null)).toBe(false);
    expect(ev.dispatch("swarm.ask.done", { ...DONE, outcome: "maybe" })).toBe(false); // no listener anyway
    expect(ev.dispatch("credential_request", { id: "c1" })).toBe(false); // no shared schema
    expect(ev.dispatch("toString", {})).toBe(false); // not fooled by Object.prototype
    expect(cb).not.toHaveBeenCalled();
  });

  it("unsubscribe stops delivery and leaves no listener behind", () => {
    const ev = new AccountEvents();
    const a = vi.fn();
    const b = vi.fn();
    const offA = ev.on("swarm.ask", a);
    const offB = ev.on("swarm.ask", b);
    ev.dispatch("swarm.ask", ASK);
    offA();
    offA(); // twice is harmless
    ev.dispatch("swarm.ask", ASK);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
    offB();
    expect(ev.listenerCount()).toBe(0);
  });

  it("a throwing listener reaches neither the caller nor the other listeners", () => {
    const ev = new AccountEvents();
    const after = vi.fn();
    ev.on("swarm.ask", () => { throw new Error("ui bug"); });
    ev.on("swarm.ask", after);
    ev.onSocket("open", () => { throw new Error("ui bug"); });
    expect(() => ev.dispatch("swarm.ask", ASK)).not.toThrow();
    expect(after).toHaveBeenCalledTimes(1);
    expect(() => ev.socketOpened({ reconnect: false, downMs: 0 })).not.toThrow();
  });

  it("a listener may unsubscribe itself while being called", () => {
    const ev = new AccountEvents();
    const other = vi.fn();
    const off = ev.on("swarm.ask", () => off());
    ev.on("swarm.ask", other);
    ev.dispatch("swarm.ask", ASK);
    ev.dispatch("swarm.ask", ASK);
    expect(other).toHaveBeenCalledTimes(2);
    expect(ev.listenerCount("swarm.ask")).toBe(1);
  });

  it("socket signals track whether a socket is open", () => {
    const ev = new AccountEvents();
    const seen: string[] = [];
    ev.onSocket("open", (i) => seen.push(`open:${i.reconnect}:${i.downMs}`));
    ev.onSocket("closed", (i) => seen.push(`closed:${i.final}`));
    expect(ev.connected).toBe(false);
    ev.socketOpened({ reconnect: false, downMs: 0 });
    expect(ev.connected).toBe(true);
    ev.socketClosed({ final: false });
    ev.socketClosed({ final: false }); // never below zero
    expect(ev.connected).toBe(false);
    ev.socketOpened({ reconnect: true, downMs: 1200 });
    ev.socketOpened({ reconnect: false, downMs: 0 }); // a second connection
    ev.socketClosed({ final: true }, false); // the follow-up of a socket already down: not counted twice
    expect(ev.connected).toBe(true);
    expect(seen).toEqual(["open:false:0", "closed:false", "closed:false", "open:true:1200", "open:false:0", "closed:true"]);
  });

  it("instance signals carry the status and keep the latest; a final close of the last socket forgets it", () => {
    const ev = new AccountEvents();
    const seen: string[] = [];
    const off = ev.onSocket("instance", (i) => seen.push(i.status));
    expect(ev.instanceStatus).toBeNull();
    ev.socketOpened({ reconnect: false, downMs: 0 });
    ev.instanceUpdated({ status: "asleep" });
    ev.instanceUpdated({ status: "running" });
    expect(seen).toEqual(["asleep", "running"]);
    expect(ev.instanceStatus).toBe("running");
    expect(ev.connected).toBe(true); // `instance` never touches `connected`
    ev.socketClosed({ final: false });
    expect(ev.instanceStatus).toBe("running");
    ev.socketClosed({ final: true }, false);
    expect(ev.instanceStatus).toBeNull();
    off();
    expect(ev.listenerCount()).toBe(0);
  });
});

describe("connect() feeds client.events", () => {
  class FakeWS {
    static all: FakeWS[] = [];
    readyState = 0;
    onopen: (() => void) | null = null;
    onclose: ((e: { code: number }) => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    sent: string[] = [];
    constructor(public url: string, public protocols: string[]) { FakeWS.all.push(this); }
    send(d: string) { this.sent.push(d); }
    close() { this.readyState = 3; }
    open() { this.readyState = 1; this.onopen?.(); }
    drop(code: number) { this.readyState = 3; this.onclose?.({ code }); }
    frame(f: unknown) { this.onmessage?.({ data: typeof f === "string" ? f : JSON.stringify(f) }); }
  }
  async function setup() {
    FakeWS.all = [];
    const store = memoryStore();
    await store.set("hermes.tokens", JSON.stringify({ accessToken: "a1", refreshToken: "r1", deviceId: "d1", expiresAt: Date.now() + 600_000 }));
    const fake = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
    const c = new HermesClient({
      apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32).fill(5)),
      device: { name: "t", platform: "web" }, fetch: fake, WebSocketImpl: FakeWS as unknown as typeof WebSocket,
    });
    await c.restore();
    return c;
  }

  it("dispatches events frames to typed listeners and still calls onFrame", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const c = await setup();
      const frames: Array<{ ch: string; kind: string }> = [];
      const asks: SwarmAskAccountEvent[] = [];
      const done = vi.fn();
      c.events.on("swarm.ask", (b) => asks.push(b));
      c.events.on("swarm.ask.done", done);
      const conn = c.connect({ isForeground: () => true, onFrame: (f) => frames.push(f) });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      const ws = FakeWS.all[0]!;
      ws.open();
      ws.frame({ ch: "events", kind: "swarm.ask", body: ASK });
      ws.frame({ ch: "events", kind: "swarm.ask.done", body: { sessionId: "s1" } }); // invalid: dropped for typed listeners
      ws.frame({ ch: "presence", kind: "swarm.ask", body: ASK }); // not an events frame
      ws.frame("not json");
      expect(frames.map((f) => `${f.ch}/${f.kind}`)).toEqual(["events/swarm.ask", "events/swarm.ask.done", "presence/swarm.ask"]);
      expect(asks).toHaveLength(1);
      expect(asks[0]!.sessionId).toBe("s1");
      expect(done).not.toHaveBeenCalled();
      conn.close();
    } finally { vi.useRealTimers(); }
  });

  it("a throwing onFrame or listener keeps the socket and the other listeners going", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const c = await setup();
      const states: string[] = [];
      const got = vi.fn();
      c.events.on("swarm.event", () => { throw new Error("ui bug"); });
      c.events.on("swarm.event", got);
      const conn = c.connect({ isForeground: () => true, onState: (s) => states.push(s), onFrame: () => { throw new Error("app bug"); } });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      const ws = FakeWS.all[0]!;
      ws.open();
      ws.frame({ ch: "events", kind: "swarm.event", body: EVENT });
      ws.frame({ ch: "events", kind: "swarm.event", body: EVENT });
      expect(got).toHaveBeenCalledTimes(2);
      expect(states.at(-1)).toBe("open");
      expect(FakeWS.all).toHaveLength(1);
      conn.close();
    } finally { vi.useRealTimers(); }
  });

  it("signals open (first and reconnect, with downMs) and closed (final: false on a drop, true after close())", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
    try {
      const c = await setup();
      const seen: Array<string> = [];
      c.events.onSocket("open", (i) => seen.push(`open:${i.reconnect}:${i.downMs > 0}`));
      c.events.onSocket("closed", (i) => seen.push(`closed:${i.final}`));
      const conn = c.connect({ isForeground: () => true });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      FakeWS.all[0]!.open();
      expect(c.events.connected).toBe(true);
      FakeWS.all[0]!.drop(1006);
      expect(c.events.connected).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(2));
      FakeWS.all[1]!.open();
      FakeWS.all[1]!.onmessage?.({ data: JSON.stringify({ ch: "events", kind: "subscribed" }) });
      expect(seen).toEqual(["open:false:false", "closed:false", "open:true:true"]);
      conn.close(); // closing the connection reports the open socket down once, for good
      FakeWS.all[1]!.drop(1000);
      expect(seen).toEqual(["open:false:false", "closed:false", "open:true:true", "closed:true"]);
      expect(c.events.connected).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it("close() while the socket is down after a drop sends one closed with final: true", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const c = await setup();
      const seen: boolean[] = [];
      c.events.onSocket("closed", (i) => seen.push(i.final));
      const conn = c.connect({ isForeground: () => true });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      FakeWS.all[0]!.open();
      FakeWS.all[0]!.drop(1006);
      expect(seen).toEqual([false]);
      conn.close(); // the reconnect was still pending: the fallback poll started on the drop must stop now
      conn.close();
      expect(seen).toEqual([false, true]);
      expect(c.events.connected).toBe(false);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(FakeWS.all).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("a loop that stops for good after a drop (no tokens) sends closed with final: true", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const c = await setup();
      const seen: boolean[] = [];
      const states: string[] = [];
      c.events.onSocket("closed", (i) => seen.push(i.final));
      c.connect({ isForeground: () => true, onState: (s) => states.push(s) });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      FakeWS.all[0]!.open();
      await c.clear(); // signed out elsewhere: the next dial finds no tokens and stops
      FakeWS.all[0]!.drop(1006);
      expect(seen).toEqual([false]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(seen).toEqual([false, true]);
      expect(states.at(-1)).toBe("closed");
      expect(FakeWS.all).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("fires the instance signal for every presence instance frame (not for other presence frames)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      const c = await setup();
      const seen: string[] = [];
      c.events.onSocket("instance", (i) => seen.push(i.status));
      const conn = c.connect({ isForeground: () => true });
      await vi.waitFor(() => expect(FakeWS.all).toHaveLength(1));
      const ws = FakeWS.all[0]!;
      ws.open();
      ws.frame({ ch: "presence", kind: "instance", body: { status: "asleep", lastActiveAt: null, connId: "c1" } });
      ws.frame({ ch: "presence", kind: "instance", body: { status: "waking" } });
      ws.frame({ ch: "presence", kind: "instance", body: { status: "running" } });
      ws.frame({ ch: "presence", kind: "instance", body: { status: "running" } }); // every frame, repeats too
      ws.frame({ ch: "presence", kind: "instance", body: { state: "running" } }); // no status: ignored
      ws.frame({ ch: "presence", kind: "instance", body: null });
      ws.frame({ ch: "presence", kind: "device", body: { status: "running" } });
      ws.frame({ ch: "events", kind: "instance", body: { status: "running" } });
      expect(seen).toEqual(["asleep", "waking", "running", "running"]);
      expect(c.events.instanceStatus).toBe("running");
      expect(c.events.connected).toBe(true);
      conn.close();
    } finally { vi.useRealTimers(); }
  });
});
