import { describe, expect, it, vi } from "vitest";
import { AccountEvents, type HermesClient, type SwarmAsk } from "@hermes/client";
import { helperAsks, REARM_MS } from "./wire";

const ask = (sid: string, id: string): SwarmAsk => ({ request_id: id, session_id: sid, kind: "approval", swarm_run_id: "run_abc123", member_id: "m1" } as SwarmAsk);
const fake = (rows: () => { asks: SwarmAsk[]; asleep?: boolean }) => {
  const events = new AccountEvents();
  const asks = vi.fn(async () => rows());
  return { client: { events, swarm: { asks } } as unknown as HermesClient, events, asks };
};
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("helper asks per chat (§14.2, the sidebar's needs-you mark)", () => {
  it("seeds from GET asks, follows swarm.ask / swarm.ask.done, re-reads on socket open and when a chat starts", async () => {
    let rows = [ask("s1", "a1")];
    const { client, events, asks } = fake(() => ({ asks: rows }));
    const store = helperAsks(client);
    const seen = vi.fn();
    const offSeed = store.onSeed(seen);
    const off = store.subscribe(() => undefined);
    await flush(); await flush();
    expect([...store.map.keys()]).toEqual(["s1"]);
    expect(seen).toHaveBeenCalledTimes(1);
    events.dispatch("swarm.ask", { sessionId: "s2", ask: { request_id: "a2", kind: "question", swarm_run_id: "run_abc123", member_id: "m2" } });
    expect(store.map.get("s2")?.has("a2")).toBe(true);
    events.dispatch("swarm.ask.done", { sessionId: "s1", requestId: "a1", outcome: "allowed" });
    expect(store.map.has("s1")).toBe(false);
    rows = [ask("s3", "a3")];
    events.socketOpened({ reconnect: true, downMs: 2000 });
    await flush(); await flush();
    expect([...store.map.keys()]).toEqual(["s3"]);
    events.dispatch("session.activity", { sessionId: "s4", runState: "running", runId: "r", lastSeq: 1, title: null, devices: [], lastActive: 1, origin: { kind: "cloud", deviceId: null, name: "Vixi", os: null } });
    await flush(); await flush();
    expect(asks).toHaveBeenCalledTimes(3);
    off(); offSeed();
    events.socketOpened({ reconnect: true, downMs: 1 });
    await flush();
    expect(asks).toHaveBeenCalledTimes(3);   // nobody listens: no reads
  });
  it("an asleep instance keeps what was shown (unknown, not empty)", async () => {
    let asleep = false;
    const { client, events } = fake(() => (asleep ? { asks: [], asleep: true } : { asks: [ask("s1", "a1")] }));
    const store = helperAsks(client);
    const off = store.subscribe(() => undefined);
    await flush(); await flush();
    asleep = true;
    events.socketOpened({ reconnect: true, downMs: 5000 });
    await flush(); await flush();
    expect(store.map.get("s1")?.has("a1")).toBe(true);
    off();
  });
  it("re-reads when the instance reports running (asks raised while it slept)", async () => {
    const { client, events, asks } = fake(() => ({ asks: [] }));
    const store = helperAsks(client);
    const off = store.subscribe(() => undefined);
    await flush(); await flush();
    const n = asks.mock.calls.length;
    events.instanceUpdated({ status: "asleep" });
    await flush(); await flush();
    expect(asks.mock.calls.length).toBe(n);
    events.instanceUpdated({ status: "running" });
    await flush(); await flush();
    expect(asks.mock.calls.length).toBe(n + 1);
    off();
  });
  it("S12 F5: a read in flight is aborted quietly when nobody listens or the page goes away", async () => {
    const signals: AbortSignal[] = [];
    const events = new AccountEvents();
    // a read that only ends when it is aborted (as fetch rejects with AbortError)
    const asks = vi.fn((o?: { signal?: AbortSignal }) => new Promise<{ asks: SwarmAsk[] }>((_, rej) => {
      signals.push(o!.signal!);
      o!.signal!.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }));
    const client = { events, swarm: { asks } } as unknown as HermesClient;
    const target = new EventTarget();
    vi.stubGlobal("window", target);
    try {
      const store = helperAsks(client);
      const seen = vi.fn();
      const offSeed = store.onSeed(seen);
      const off = store.subscribe(() => undefined);
      await flush();
      expect(signals).toHaveLength(1);
      target.dispatchEvent(new Event("pagehide"));   // a navigation away (WebKit would log the cancelled read)
      expect(signals[0]!.aborted).toBe(true);
      await flush(); await flush();
      expect(seen).not.toHaveBeenCalled();
      events.socketOpened({ reconnect: true, downMs: 1 });   // back (bfcache): reads again
      await flush();
      expect(signals).toHaveLength(2);
      // WebKit cancels a cross-origin read before pagehide and logs it; beforeunload comes first (seen locally)
      target.dispatchEvent(new Event("beforeunload"));
      expect(signals[1]!.aborted).toBe(true);
      await flush(); await flush();
      events.socketOpened({ reconnect: true, downMs: 1 });   // the navigation was cancelled: reads again
      await flush();
      expect(signals).toHaveLength(3);
      off(); offSeed();   // the last listener leaves: the read is aborted, nothing is left running
      expect(signals[2]!.aborted).toBe(true);
      await flush(); await flush();
      expect(seen).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("S12 F5 repair: a page that stays after beforeunload (download link, cancelled leave) or comes back reads its asks again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const signals: AbortSignal[] = [];
    const events = new AccountEvents();
    let answer: ((v: { asks: SwarmAsk[] }) => void) | null = null;
    const asks = vi.fn((o?: { signal?: AbortSignal }) => new Promise<{ asks: SwarmAsk[] }>((res, rej) => {
      signals.push(o!.signal!);
      answer = res;
      o!.signal!.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }));
    const client = { events, swarm: { asks } } as unknown as HermesClient;
    const target = new EventTarget();
    const added: string[] = [];
    const add = target.addEventListener.bind(target);
    target.addEventListener = ((t: string, ...rest: unknown[]) => { added.push(t); return (add as (...a: unknown[]) => void)(t, ...rest); }) as typeof target.addEventListener;
    const listening = { beforeunload: 0 };
    const rm = target.removeEventListener.bind(target);
    target.removeEventListener = ((t: string, ...rest: unknown[]) => { if (t === "beforeunload") listening.beforeunload--; return (rm as (...a: unknown[]) => void)(t, ...rest); }) as typeof target.removeEventListener;
    vi.stubGlobal("window", target);
    try {
      const store = helperAsks(client);
      const seen = vi.fn();
      const offSeed = store.onSeed(seen);
      const off = store.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(1);
      expect(signals).toHaveLength(1);
      expect(added.filter((t) => t === "beforeunload")).toHaveLength(1);   // only while the read is in flight
      // a client-side route change keeps the subscriber (the sidebar): the read is NOT aborted and lands normally
      answer!({ asks: [ask("s1", "r1")] });
      await vi.advanceTimersByTimeAsync(1);
      expect(signals[0]!.aborted).toBe(false);
      expect(seen).toHaveBeenCalledTimes(1);
      expect(store.map.get("s1")?.has("r1")).toBe(true);
      // the read finished: no beforeunload listener is left (it would keep the page out of the back/forward cache)
      expect(added.filter((t) => t === "beforeunload").length + listening.beforeunload).toBe(0);
      events.socketOpened({ reconnect: true, downMs: 1 });
      await vi.advanceTimersByTimeAsync(1);
      expect(signals).toHaveLength(2);
      target.dispatchEvent(new Event("beforeunload"));   // a download link: the page stays
      expect(signals[1]!.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(REARM_MS + 5);  // no socket event needed: the page is still here
      expect(signals).toHaveLength(3);
      answer!({ asks: [ask("s1", "r1"), ask("s2", "r2")] });
      await vi.advanceTimersByTimeAsync(1);
      expect(store.map.get("s2")?.has("r2")).toBe(true);   // cards and badges are back
      // back from the back/forward cache after pagehide: reads again at once
      events.socketOpened({ reconnect: true, downMs: 1 });
      await vi.advanceTimersByTimeAsync(1);
      target.dispatchEvent(new Event("pagehide"));
      const n = signals.length;
      const show = Object.assign(new Event("pageshow"), { persisted: true });
      target.dispatchEvent(show);
      await vi.advanceTimersByTimeAsync(1);
      expect(signals.length).toBe(n + 1);
      off(); offSeed();
      await vi.advanceTimersByTimeAsync(REARM_MS + 5);
      expect(signals.length).toBe(n + 1);   // nobody listens: nothing re-arms
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
