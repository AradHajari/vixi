import { describe, expect, it, vi } from "vitest";
import { AccountEvents } from "./account-events";
import { isInstanceAsleep, normaliseTranscript, SwarmLiveApi, toSwarmAsk } from "./helper-live";
import { deviceKeyFromSeed, HermesApiError, HermesClient, memoryStore } from "./index";

type Call = { path: string; method?: string; json?: unknown; headers?: Record<string, string> };
function api(answer: (c: Call) => unknown, events?: AccountEvents) {
  const calls: Call[] = [];
  const live = new SwarmLiveApi(async (path, init) => {
    const c: Call = { path, method: init?.method, json: init?.json, headers: init?.headers as Record<string, string> | undefined };
    calls.push(c);
    return answer(c) as never;
  }, events ? () => events : undefined);
  return { live, calls };
}
const fail = (status: number, code: string) => () => { throw new HermesApiError(status, code, code); };

const ASK = { session_id: "s1", request_id: "r1", kind: "approval", swarm_run_id: "run_1", member_id: "sa1", path: [{ member_id: "sa1", goal: "Build" }], command: "make", at: 1 };

describe("SwarmLiveApi.asks", () => {
  it("never wakes the instance and normalises the rows", async () => {
    const { live, calls } = api(() => ({ asks: [ASK, null, "x", { request_id: "r2" }, { ...ASK, request_id: "r3", path: undefined }, ASK] }));
    const r = await live.asks();
    expect(calls).toEqual([{ path: "/u/hermes-cloud/swarm/asks", method: undefined, json: undefined, headers: { "x-hermes-no-wake": "1" } }]);
    expect(r.asleep).toBeUndefined();
    expect(r.asks.map((a) => a.request_id)).toEqual(["r1", "r3"]); // junk, a row without session_id and the duplicate dropped
    expect(r.asks[0]!.command).toBe("make");
    expect(r.asks[1]!.path).toEqual([]);
  });

  it("asleep (503, or an early edge's 409) → empty and asleep; 404 → empty; anything else throws", async () => {
    expect(await api(fail(503, "asleep")).live.asks()).toEqual({ asks: [], asleep: true });
    expect(await api(fail(409, "asleep")).live.asks()).toEqual({ asks: [], asleep: true });
    expect(await api(fail(404, "not_found")).live.asks()).toEqual({ asks: [] });
    await expect(api(fail(503, "instance_unavailable")).live.asks()).rejects.toMatchObject({ status: 503 });
    await expect(api(fail(500, "boom")).live.asks()).rejects.toMatchObject({ status: 500 });
    expect(await api(() => undefined).live.asks()).toEqual({ asks: [] });
  });

  it("through HermesClient: the header goes over the wire and the edge's 503 body becomes asleep", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const fake = (async (url: string, init?: RequestInit) => {
      seen.push({ url, headers: init?.headers as Record<string, string> });
      return new Response(JSON.stringify({ ok: false, error: { code: "asleep", message: "Vixi is asleep" } }), { status: 503 });
    }) as unknown as typeof fetch;
    const store = memoryStore();
    await store.set("hermes.tokens", JSON.stringify({ accessToken: "a1", refreshToken: "r1", deviceId: "d1", expiresAt: Date.now() + 600_000 }));
    const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32).fill(9)), device: { name: "t", platform: "web" }, fetch: fake });
    await c.restore();
    expect(c.swarm).toBeInstanceOf(SwarmLiveApi);
    expect(await c.swarm.asks()).toEqual({ asks: [], asleep: true });
    expect(seen[0]!.url).toBe("https://edge/u/hermes-cloud/swarm/asks");
    expect(seen[0]!.headers["x-hermes-no-wake"]).toBe("1");
    expect(seen[0]!.headers.authorization).toBe("Bearer a1");
    await expect(c.swarm.run("run_1", { noWake: true })).rejects.toSatisfy(isInstanceAsleep);
    expect(seen[1]!.headers["x-hermes-no-wake"]).toBe("1");
  });
});

describe("SwarmLiveApi reads", () => {
  it("run / runs send x-hermes-no-wake only when asked", async () => {
    const { live, calls } = api((c) => (c.path.includes("runs?") ? { runs: [{ id: "run_1" }] } : { run: { id: "run_1" }, members: [], board: [], messages: [] }));
    await live.run("run_1");
    await live.run("run_1", { noWake: true });
    expect(await live.runs("s 1", { noWake: true })).toEqual([{ id: "run_1" }]);
    expect(calls.map((c) => [c.path, c.headers?.["x-hermes-no-wake"]])).toEqual([
      ["/u/hermes-cloud/swarm/runs/run_1", undefined],
      ["/u/hermes-cloud/swarm/runs/run_1", "1"],
      ["/u/hermes-cloud/swarm/runs?session=s%201", "1"],
    ]);
    expect(await api(fail(404, "nf")).live.runs("s1")).toEqual([]);
    await expect(api(fail(503, "asleep")).live.runs("s1", { noWake: true })).rejects.toSatisfy(isInstanceAsleep);
  });

  it("snapshots() and load() of the base class still work through the overrides", async () => {
    const { live } = api((c) => (c.path.includes("runs?") ? { runs: [{ id: "run_1", root_session_id: "s1", title: "T", status: "running", created_at: 1, updated_at: 1, budget_usd: null, spent_usd: 0 }] } : { run: { id: "run_1", root_session_id: "s1", title: "T", status: "running", created_at: 1, updated_at: 1, budget_usd: null, spent_usd: 0 }, members: [], board: [], messages: [] }));
    const snaps = await live.snapshots("s1");
    expect(snaps).toHaveLength(1);
    expect(Object.keys((await live.load("s1")).runs)).toEqual(["run_1"]);
  });

  it("transcript passes `after` and returns the full reply", async () => {
    const reply = { session_id: "child_1", messages: [{ role: "assistant", content: "hi" }, null], cursor: "c42", source: "remote", live_text: "typing…", status: "running", truncated: true, extra: 1 };
    const { live, calls } = api(() => reply);
    const r = await live.transcript("run_1", "sa/1", { after: "c 41" });
    expect(calls[0]!.path).toBe("/u/hermes-cloud/swarm/members/sa%2F1/transcript?run=run_1&after=c%2041");
    expect(r).toEqual({ session_id: "child_1", messages: [{ role: "assistant", content: "hi" }], cursor: "c42", source: "remote", live_text: "typing…", status: "running", truncated: true });
    await live.transcript("run_1", "sa1", { after: null });
    await live.transcript("run_1", "sa1");
    expect(calls.slice(1).map((c) => c.path)).toEqual(["/u/hermes-cloud/swarm/members/sa1/transcript?run=run_1", "/u/hermes-cloud/swarm/members/sa1/transcript?run=run_1"]);
  });

  it("transcript keeps the old-instance shapes and drops wrongly typed fields", async () => {
    const rows = [{ role: "user", content: "x" }];
    expect(await api(() => rows).live.transcript("r", "m")).toEqual({ messages: rows });
    expect(await api(() => ({ data: rows })).live.transcript("r", "m")).toEqual({ messages: rows });
    expect(await api(() => undefined).live.transcript("r", "m")).toEqual({ messages: [] });
    expect(normaliseTranscript({ messages: rows, cursor: 7, source: "elsewhere", status: "sleeping", live_text: 3, truncated: "yes", session_id: 1 })).toEqual({ messages: rows, cursor: "7" });
    expect(normaliseTranscript({ messages: [], cursor: null, live_text: null })).toEqual({ messages: [], cursor: null, live_text: null });
  });

  it("transcript keeps the live text's position (live_gen / live_end) and drops wrongly typed ones", () => {
    expect(normaliseTranscript({ messages: [], live_text: "lo", live_gen: 1763500000123, live_end: 5 })).toEqual({ messages: [], live_text: "lo", live_gen: 1763500000123, live_end: 5 });
    expect(normaliseTranscript({ messages: [], live_text: null, live_gen: null, live_end: 0 })).toEqual({ messages: [], live_text: null, live_gen: null, live_end: 0 });
    expect(normaliseTranscript({ messages: [], live_gen: "7", live_end: -1 })).toEqual({ messages: [] });
    expect(normaliseTranscript({ messages: [], live_gen: 1.5, live_end: Number.NaN })).toEqual({ messages: [] });
  });
});

describe("SwarmLiveApi watch", () => {
  it("watch POSTs and unwatch DELETEs the member's watch route, both never waking the instance", async () => {
    const { live, calls } = api((c) => (c.method === "POST" ? { ok: true, ttl_s: 20 } : { ok: true }));
    expect(await live.watch("run_1", "sa 1")).toEqual({ ok: true, ttl_s: 20 });
    expect(await live.unwatch("run_1", "sa 1")).toEqual({ ok: true });
    expect(calls.map((c) => [c.method, c.path, c.json, c.headers?.["x-hermes-no-wake"]])).toEqual([
      ["POST", "/u/hermes-cloud/swarm/runs/run_1/members/sa%201/watch", {}, "1"],
      ["DELETE", "/u/hermes-cloud/swarm/runs/run_1/members/sa%201/watch", undefined, "1"],
    ]);
    await expect(api(fail(503, "asleep")).live.watch("r", "m")).rejects.toSatisfy(isInstanceAsleep);
    expect(await api(() => ({ ok: true })).live.watch("r", "m")).toEqual({ ok: true, ttl_s: 20 }); // no ttl: the 20 s default
  });

  it("watchLoop renews at ttl_s - 5, and stop sends unwatch once", async () => {
    vi.useFakeTimers();
    try {
      const { live, calls } = api((c) => (c.method === "POST" ? { ok: true, ttl_s: 12 } : { ok: true }));
      const stop = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(6_999);
      expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls.filter((c) => c.method === "POST")).toHaveLength(2);
      stop();
      stop();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls.map((c) => c.method)).toEqual(["POST", "POST", "DELETE"]);
    } finally { vi.useRealTimers(); }
  });

  it("watchLoop: errors are reported and retried at 15 s; 404 stops renewing; stop during a renewal unwatches after it", async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      const errors: unknown[] = [];
      const { live, calls } = api((c) => {
        if (c.method !== "POST") throw new HermesApiError(500, "x", "x"); // unwatch errors are swallowed
        n++;
        if (n === 1) throw new HermesApiError(502, "bad_gateway", "x");
        return { ok: true, ttl_s: 20 };
      });
      const stop = live.watchLoop("run_1", "sa1", { onError: (e) => errors.push(e) });
      await vi.advanceTimersByTimeAsync(0);
      expect(errors).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(n).toBe(2);
      stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.map((c) => c.method)).toEqual(["POST", "POST", "DELETE"]);

      const old = api(fail(404, "not_found"));
      old.live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(120_000);
      expect(old.calls).toHaveLength(1);

      let release: (v: unknown) => void = () => undefined;
      const slow = api((c) => (c.method === "POST" ? new Promise((r) => { release = r; }) : { ok: true }));
      const stopSlow = slow.live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      stopSlow(); // the first watch is still in flight
      expect(slow.calls.map((c) => c.method)).toEqual(["POST"]);
      release({ ok: true, ttl_s: 20 });
      await vi.advanceTimersByTimeAsync(0);
      expect(slow.calls.map((c) => c.method)).toEqual(["POST", "DELETE"]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(slow.calls).toHaveLength(2); // no renewal after stop
    } finally { vi.useRealTimers(); }
  });
});

describe("SwarmLiveApi watchLoop: asleep, fatal statuses, remounts", () => {
  const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST").length;
  const deletes = (calls: Call[]) => calls.filter((c) => c.method === "DELETE").length;
  /** An instance that sleeps until `awake.v` is set. */
  function sleepy(events?: AccountEvents) {
    const awake = { v: false };
    const t = api((c) => {
      if (!awake.v) throw new HermesApiError(503, "asleep", "Vixi is asleep");
      return c.method === "POST" ? { ok: true, ttl_s: 20 } : { ok: true };
    }, events);
    return { ...t, awake };
  }

  it("asleep pauses with no renewals (even after minutes); instance running resumes with exactly one renewal", async () => {
    vi.useFakeTimers();
    try {
      const ev = new AccountEvents();
      const errors: unknown[] = [];
      const { live, calls, awake } = sleepy(ev);
      const stop = live.watchLoop("run_1", "sa1", { onError: (e) => errors.push(e) });
      await vi.advanceTimersByTimeAsync(0);
      expect(posts(calls)).toBe(1);
      expect(errors).toHaveLength(1);
      expect(isInstanceAsleep(errors[0])).toBe(true);
      expect(ev.listenerCount()).toBe(2); // open + instance, only while paused
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(posts(calls)).toBe(1);
      ev.instanceUpdated({ status: "waking" }); // not yet
      await vi.advanceTimersByTimeAsync(60_000);
      expect(posts(calls)).toBe(1);
      awake.v = true;
      ev.instanceUpdated({ status: "running" });
      ev.instanceUpdated({ status: "running" }); // a repeat does not send a second renewal
      ev.socketOpened({ reconnect: true, downMs: 10 });
      await vi.advanceTimersByTimeAsync(0);
      expect(posts(calls)).toBe(2);
      expect(ev.listenerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(posts(calls)).toBe(2);
      await vi.advanceTimersByTimeAsync(1); // back on the normal 15 s beat
      expect(posts(calls)).toBe(3);
      stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toBe(1);
      expect(calls.every((c) => c.headers?.["x-hermes-no-wake"] === "1")).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it("asleep: the account socket reopening resumes with one renewal; asleep again pauses again", async () => {
    vi.useFakeTimers();
    try {
      const ev = new AccountEvents();
      const { live, calls, awake } = sleepy(ev);
      const stop = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      ev.socketClosed({ final: false });
      ev.socketOpened({ reconnect: true, downMs: 5_000 }); // still asleep: one cheap no-wake try
      await vi.advanceTimersByTimeAsync(0);
      expect(posts(calls)).toBe(2);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(posts(calls)).toBe(2);
      awake.v = true;
      ev.socketOpened({ reconnect: true, downMs: 1_000 });
      await vi.advanceTimersByTimeAsync(0);
      expect(posts(calls)).toBe(3);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(posts(calls)).toBe(4);
      stop();
      expect(ev.listenerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("reported running but the edge still says asleep (no tunnel yet): retried every 60 s until a non-running status", async () => {
    vi.useFakeTimers();
    try {
      const ev = new AccountEvents();
      const { live, calls, awake } = sleepy(ev);
      live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      ev.instanceUpdated({ status: "running" }); // the bus said running before the tunnel opened
      await vi.advanceTimersByTimeAsync(0);
      expect(posts(calls)).toBe(2);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(posts(calls)).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(posts(calls)).toBe(3);
      ev.instanceUpdated({ status: "asleep" }); // went back to sleep: no more timer
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(posts(calls)).toBe(3);
      awake.v = true;
      ev.instanceUpdated({ status: "running" });
      await vi.advanceTimersByTimeAsync(0);
      expect(posts(calls)).toBe(4);
    } finally { vi.useRealTimers(); }
  });

  it("standalone (no events source): asleep is retried every 60 s", async () => {
    vi.useFakeTimers();
    try {
      const { live, calls, awake } = sleepy();
      const stop = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      expect(posts(calls)).toBe(1);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(posts(calls)).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(posts(calls)).toBe(2);
      awake.v = true;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(posts(calls)).toBe(3);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(posts(calls)).toBe(4);
      stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it("stop while paused unsubscribes and never renews again", async () => {
    vi.useFakeTimers();
    try {
      const ev = new AccountEvents();
      const { live, calls, awake } = sleepy(ev);
      const stop = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      expect(ev.listenerCount()).toBe(2);
      stop();
      expect(ev.listenerCount()).toBe(0);
      awake.v = true;
      ev.instanceUpdated({ status: "running" });
      ev.socketOpened({ reconnect: true, downMs: 1 });
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(posts(calls)).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it.each([401, 403, 404, 405])("%i stops renewing (and stop sends no unwatch)", async (status) => {
    vi.useFakeTimers();
    try {
      const { live, calls } = api(fail(status, "nope"));
      const stop = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(calls).toHaveLength(1);
      stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("remount: loop 2 starts before loop 1 stops → loop 1 sends no unwatch; loop 2's stop sends one", async () => {
    vi.useFakeTimers();
    try {
      const { live, calls } = api((c) => (c.method === "POST" ? { ok: true, ttl_s: 20 } : { ok: true }));
      const stop1 = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      const stop2 = live.watchLoop("run_1", "sa1");
      const other = live.watchLoop("run_1", "sa2"); // another member is independent
      await vi.advanceTimersByTimeAsync(0);
      stop1();
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toBe(0);
      await vi.advanceTimersByTimeAsync(15_000); // loop 2 keeps renewing
      expect(calls.filter((c) => c.method === "POST" && c.path.includes("/sa1/")).length).toBe(3);
      stop2();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual(["/u/hermes-cloud/swarm/runs/run_1/members/sa1/watch"]);
      other();
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toBe(2);
    } finally { vi.useRealTimers(); }
  });

  it("remount while loop 1's renewal is in flight: its delayed unwatch is skipped too", async () => {
    vi.useFakeTimers();
    try {
      const pending: Array<(v: unknown) => void> = [];
      const { live, calls } = api((c) => (c.method === "POST" ? new Promise((r) => { pending.push(r); }) : { ok: true }));
      const stop1 = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      stop1(); // its POST is still in flight
      const stop2 = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      for (const r of pending.splice(0)) r({ ok: true, ttl_s: 20 });
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toBe(0);
      stop2();
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it("through HermesClient: watchLoop pauses on asleep and resumes on the socket's instance frame", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      let awake = false;
      const seen: Array<{ method: string; noWake: string | undefined }> = [];
      const fake = (async (url: string, init?: RequestInit) => {
        if (!url.includes("/watch")) return new Response("{}", { status: 404 });
        seen.push({ method: String(init?.method), noWake: (init?.headers as Record<string, string>)["x-hermes-no-wake"] });
        return awake ? new Response(JSON.stringify({ ok: true, ttl_s: 20 }), { status: 200 })
          : new Response(JSON.stringify({ ok: false, error: { code: "asleep", message: "Vixi is asleep" } }), { status: 503 });
      }) as unknown as typeof fetch;
      const store = memoryStore();
      await store.set("hermes.tokens", JSON.stringify({ accessToken: "a1", refreshToken: "r1", deviceId: "d1", expiresAt: Date.now() + 600_000 }));
      const c = new HermesClient({ apiUrl: "https://api", edgeUrl: "https://edge", store, deviceKey: async () => deviceKeyFromSeed(new Uint8Array(32).fill(9)), device: { name: "t", platform: "web" }, fetch: fake });
      await c.restore();
      const stop = c.swarm.watchLoop("run_1", "sa1");
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(seen).toHaveLength(1);
      awake = true;
      c.events.instanceUpdated({ status: "running" }); // what connect() calls for a presence instance frame
      await vi.waitFor(() => expect(seen).toHaveLength(2));
      stop();
      await vi.waitFor(() => expect(seen).toHaveLength(3));
      expect(seen).toEqual([{ method: "POST", noWake: "1" }, { method: "POST", noWake: "1" }, { method: "DELETE", noWake: "1" }]);
    } finally { vi.useRealTimers(); }
  });
});

describe("SwarmLiveApi watchLoop: one lease per screen (watch_id, §14.3)", () => {
  const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST");
  const deletes = (calls: Call[]) => calls.filter((c) => c.method === "DELETE").map((c) => c.path);
  const W = "/u/hermes-cloud/swarm/runs/run_1/members/sa1/watch";
  /** A current instance: a POST without watch_id starts a lease `w<n>`; one with it renews that lease. */
  function leases(ttl = 20) {
    let n = 0;
    return api((c) => {
      if (c.method !== "POST") return { ok: true };
      const id = (c.json as { watch_id?: string } | undefined)?.watch_id ?? `w${++n}`;
      return { ok: true, ttl_s: ttl, watch_id: id };
    });
  }

  it("watch sends the lease back and returns it; unwatch ends only that lease", async () => {
    const { live, calls } = leases();
    expect(await live.watch("run_1", "sa1")).toEqual({ ok: true, ttl_s: 20, watch_id: "w1" });
    expect(await live.watch("run_1", "sa1", "w1")).toEqual({ ok: true, ttl_s: 20, watch_id: "w1" });
    await live.unwatch("run_1", "sa1", "w/1 x");
    expect(calls.map((c) => [c.method, c.path, c.json])).toEqual([
      ["POST", W, {}], ["POST", W, { watch_id: "w1" }], ["DELETE", `${W}?watch_id=w%2F1%20x`, undefined],
    ]);
    expect(calls.every((c) => c.headers?.["x-hermes-no-wake"] === "1")).toBe(true);
    // A watch_id of the wrong type is left out (an older instance's reply shape).
    expect(await api(() => ({ ok: true, ttl_s: 9, watch_id: 3 })).live.watch("r", "m")).toEqual({ ok: true, ttl_s: 9 });
  });

  it("renews its own lease at ttl_s - 5 (the ttl the reply says is left) and stop releases exactly it", async () => {
    vi.useFakeTimers();
    try {
      let ttl = 20;
      const { live, calls } = api((c) => (c.method === "POST" ? { ok: true, ttl_s: ttl, watch_id: "w7" } : { ok: true }));
      const stop = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      expect(posts(calls).map((c) => c.json)).toEqual([{}]);
      ttl = 12; // a fresh renewal answers what is left of the lease
      await vi.advanceTimersByTimeAsync(15_000);
      expect(posts(calls).map((c) => c.json)).toEqual([{}, { watch_id: "w7" }]);
      await vi.advanceTimersByTimeAsync(6_999);
      expect(posts(calls)).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(posts(calls).map((c) => c.json)).toEqual([{}, { watch_id: "w7" }, { watch_id: "w7" }]);
      stop();
      stop();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(deletes(calls)).toEqual([`${W}?watch_id=w7`]);
      expect(posts(calls)).toHaveLength(3);
    } finally { vi.useRealTimers(); }
  });

  it("a renewal answered with a new lease (the old one lapsed) keeps the new one", async () => {
    vi.useFakeTimers();
    try {
      let id = "w1";
      const { live, calls } = api((c) => (c.method === "POST" ? { ok: true, ttl_s: 20, watch_id: id } : { ok: true }));
      const stop = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      id = "w2";
      await vi.advanceTimersByTimeAsync(15_000);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(posts(calls).map((c) => c.json)).toEqual([{}, { watch_id: "w1" }, { watch_id: "w2" }]);
      stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toEqual([`${W}?watch_id=w2`]);
    } finally { vi.useRealTimers(); }
  });

  it("two screens on one member: each renews and releases only its own lease, whatever the other does", async () => {
    vi.useFakeTimers();
    try {
      const { live, calls } = leases();
      const stop1 = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      const stop2 = live.watchLoop("run_1", "sa1"); // a second view (or a remount that starts before the old one stops)
      await vi.advanceTimersByTimeAsync(0);
      expect(posts(calls).map((c) => c.json)).toEqual([{}, {}]);
      stop1(); // the other view still watches: its own lease is released anyway, never the other's
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toEqual([`${W}?watch_id=w1`]);
      await vi.advanceTimersByTimeAsync(15_000); // loop 2 keeps renewing its own lease
      expect(posts(calls).slice(2).map((c) => c.json)).toEqual([{ watch_id: "w2" }]);
      stop2();
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toEqual([`${W}?watch_id=w1`, `${W}?watch_id=w2`]);
    } finally { vi.useRealTimers(); }
  });

  it("stop while its first watch is in flight: the lease that reply starts is released after it", async () => {
    vi.useFakeTimers();
    try {
      let release: (v: unknown) => void = () => undefined;
      const { live, calls } = api((c) => (c.method === "POST" ? new Promise((r) => { release = r; }) : { ok: true }));
      const other = live.watchLoop("run_1", "sa1"); // another screen's loop (still in flight too) must not stop the release
      const stop = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      stop();
      expect(deletes(calls)).toEqual([]);
      release({ ok: true, ttl_s: 20, watch_id: "w9" });
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toEqual([`${W}?watch_id=w9`]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(posts(calls)).toHaveLength(2); // no renewal of the stopped loop
      other();
    } finally { vi.useRealTimers(); }
  });

  it("404 not_running (the member no longer works) stops the loop: no renewals, and stop sends nothing", async () => {
    vi.useFakeTimers();
    try {
      let running = true;
      const errors: unknown[] = [];
      const { live, calls } = api((c) => {
        if (c.method !== "POST") return { ok: true };
        if (!running) throw new HermesApiError(404, "not_running", "not running");
        return { ok: true, ttl_s: 20, watch_id: "w1" };
      });
      const stop = live.watchLoop("run_1", "sa1", { onError: (e) => errors.push(e) });
      await vi.advanceTimersByTimeAsync(0);
      running = false;
      await vi.advanceTimersByTimeAsync(15_000);
      expect(errors).toMatchObject([{ status: 404, code: "not_running" }]);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(posts(calls)).toHaveLength(2);
      stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it("asleep: the paused loop renews its own lease when the instance runs again, and releases it on stop", async () => {
    vi.useFakeTimers();
    try {
      const ev = new AccountEvents();
      let awake = true;
      const { live, calls } = api((c) => {
        if (!awake) throw new HermesApiError(503, "asleep", "Vixi is asleep");
        return c.method === "POST" ? { ok: true, ttl_s: 20, watch_id: "w1" } : { ok: true };
      }, ev);
      const stop = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      awake = false;
      await vi.advanceTimersByTimeAsync(15_000);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(posts(calls)).toHaveLength(2);
      awake = true;
      ev.instanceUpdated({ status: "running" });
      await vi.advanceTimersByTimeAsync(0);
      expect(posts(calls).map((c) => c.json)).toEqual([{}, { watch_id: "w1" }, { watch_id: "w1" }]);
      stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toEqual([`${W}?watch_id=w1`]);
    } finally { vi.useRealTimers(); }
  });

  it("an older instance (no watch_id): renewals carry none and stop sends the plain unwatch, only when no other loop watches", async () => {
    vi.useFakeTimers();
    try {
      const { live, calls } = api((c) => (c.method === "POST" ? { ok: true, ttl_s: 20 } : { ok: true }));
      const stop1 = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(0);
      const stop2 = live.watchLoop("run_1", "sa1");
      await vi.advanceTimersByTimeAsync(15_000);
      expect(posts(calls).every((c) => JSON.stringify(c.json) === "{}")).toBe(true);
      stop1();
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toEqual([]);
      stop2();
      await vi.advanceTimersByTimeAsync(0);
      expect(deletes(calls)).toEqual([W]);
    } finally { vi.useRealTimers(); }
  });
});

describe("helpers", () => {
  it("toSwarmAsk takes a swarm.ask event's ask with its sessionId", () => {
    const a = toSwarmAsk({ request_id: "r1", kind: "question", swarm_run_id: "run_1", member_id: "sa1", message_id: 4, options: ["a", "b"] }, "s9");
    expect(a).toMatchObject({ session_id: "s9", request_id: "r1", kind: "question", path: [], options: ["a", "b"] });
    expect(toSwarmAsk([], "s1")).toBeNull();
    expect(toSwarmAsk({ request_id: "" , session_id: "s1" })).toBeNull();
  });

  it("isInstanceAsleep is duck-typed on status + code", () => {
    expect(isInstanceAsleep(new HermesApiError(503, "asleep", "z"))).toBe(true);
    expect(isInstanceAsleep({ status: 503, code: "asleep" })).toBe(true);
    expect(isInstanceAsleep({ status: 503, code: "instance_unavailable" })).toBe(false);
    expect(isInstanceAsleep(null)).toBe(false);
    expect(isInstanceAsleep("asleep")).toBe(false);
  });
});
