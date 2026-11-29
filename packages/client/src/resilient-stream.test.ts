import { describe, expect, it } from "vitest";
import { resilientSse, resilientStream, streamBackoff, type StreamKick, type StreamState } from "./resilient-stream";

const enc = new TextEncoder();
/** An SSE response that sends `chunks` and then stays open (silent) until its signal aborts. */
function hanging(chunks: string[], signal: AbortSignal): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start(c) {
      for (const x of chunks) c.enqueue(enc.encode(x));
      signal.addEventListener("abort", () => { try { c.error(new DOMException("aborted", "AbortError")); } catch { /* closed */ } });
    },
  }));
}

describe("resilientSse", () => {
  it("silence -> reconnect: a connection with no bytes for silenceMs is replaced, with the last event id as resume point", async () => {
    const ac = new AbortController();
    const opened: Array<string | undefined> = [];
    const states: StreamState[] = [];
    const events: string[] = [];
    await resilientSse({
      signal: ac.signal, silenceMs: 40, minMs: 1, maxMs: 2, kicks: null, onState: (s) => states.push(s),
      open: async (c) => {
        opened.push(c.lastEventId);
        return opened.length === 1 ? hanging(["id: 7\nevent: a\ndata: 1\n\n"], c.signal) : hanging(["id: 8\nevent: b\ndata: 2\n\n"], c.signal);
      },
      onEvent: (e) => { events.push(`${e.event}:${e.id}`); if (e.event === "b") ac.abort(); },
    });
    expect(opened).toEqual([undefined, "7"]);
    expect(events).toEqual(["a:7", "b:8"]);
    expect(states).toEqual(["connecting", "connected", "reconnecting", "connected"]);
  });

  it("keepalive comments count as life: a quiet but beating stream is not replaced", async () => {
    const ac = new AbortController();
    let opens = 0;
    const p = resilientSse({
      signal: ac.signal, silenceMs: 60, minMs: 1, maxMs: 2, kicks: null,
      open: async (c) => {
        opens++;
        return new Response(new ReadableStream<Uint8Array>({
          start(ctl) {
            const iv = setInterval(() => { try { ctl.enqueue(enc.encode(": keepalive\n\n")); } catch { /* closed */ } }, 15);
            c.signal.addEventListener("abort", () => { clearInterval(iv); try { ctl.error(new DOMException("aborted", "AbortError")); } catch { /* closed */ } });
          },
        }));
      },
      onEvent: () => undefined,
    });
    await new Promise((r) => setTimeout(r, 220));
    ac.abort();
    await p;
    expect(opens).toBe(1);
  });

  it("the resume id starts from `lastEventId` and can be left to the caller (trackIds: false)", async () => {
    const ac = new AbortController();
    const opened: Array<string | undefined> = [];
    await resilientSse({
      signal: ac.signal, lastEventId: "41", trackIds: false, minMs: 1, maxMs: 1, kicks: null,
      open: async (c) => { opened.push(c.lastEventId); if (opened.length === 2) ac.abort(); return new Response("id: 99\nevent: a\ndata: 1\n\n"); },
      onEvent: () => undefined,
    });
    expect(opened).toEqual(["41", "41"]);
  });
});

describe("resilientStream", () => {
  it("backs off with jitter while it keeps failing, quick again after a healthy connection", async () => {
    const ac = new AbortController();
    const waits: number[] = [];
    let n = 0;
    await resilientStream({
      signal: ac.signal, minMs: 100, maxMs: 1000, kicks: null, random: () => 0.5,
      sleep: async (ms) => { waits.push(ms); if (waits.length === 7) ac.abort(); },
      run: async (c) => { n++; if (n === 6) { c.beat(); c.got(); return; } throw new Error("503"); },
    });
    expect(waits).toEqual([200, 400, 800, 1000, 1000, 100, 200]);
    expect(streamBackoff(1, 100, 1000, () => 0)).toBe(150);
    expect(streamBackoff(1, 100, 1000, () => 1)).toBe(250);
  });

  it("a 429/503 Retry-After is a floor under the backoff (capped at a minute)", async () => {
    const ac = new AbortController();
    const waits: number[] = [];
    const busy = (status: number, retryAfterMs?: number) => Object.assign(new Error("busy"), { status, retryAfterMs });
    const errs = [busy(429, 15_000), busy(503, 600_000), busy(500, 15_000), busy(429)];
    await resilientStream({
      signal: ac.signal, minMs: 100, maxMs: 5000, kicks: null, random: () => 0.5,
      sleep: async (ms) => { waits.push(ms); if (waits.length === errs.length) ac.abort(); },
      run: async () => { throw errs[waits.length]; },
    });
    expect(waits).toEqual([15_000, 60_000, 800, 1600]);
  });

  it("a kick ends the backoff wait at once, and replaces a connection that has been quiet", async () => {
    const ac = new AbortController();
    let kick: (why: StreamKick) => void = () => undefined;
    let now = 0;
    let runs = 0;
    const slept: number[] = [];
    await resilientStream({
      signal: ac.signal, kicks: (k) => { kick = k; return () => undefined; }, now: () => now, silenceMs: 35_000, minMs: 5_000, maxMs: 5_000,
      sleep: (ms, sig) => new Promise<void>((r) => { slept.push(ms); sig.addEventListener("abort", () => r()); queueMicrotask(() => kick("online")); }),
      run: (c) => new Promise<void>((resolve, reject) => {
        runs++;
        if (runs === 1) { reject(new Error("offline")); return; }           // -> backoff, cut short by the kick
        c.beat();
        c.signal.addEventListener("abort", () => reject(new Error("aborted")));
        if (runs === 2) queueMicrotask(() => { kick("visible"); now += 30_000; kick("visible"); }); // lively: left alone; quiet 30 s: replaced
        if (runs === 3) { ac.abort(); resolve(); }
      }),
    });
    expect(runs).toBe(3);
    expect(slept).toHaveLength(1);
  });

  it("a fatal error ends the loop with that error; stop() ends it quietly", async () => {
    const boom = new Error("404");
    await expect(resilientStream({ signal: new AbortController().signal, kicks: null, fatal: (e) => e === boom, run: async () => { throw boom; } })).rejects.toBe(boom);
    let runs = 0;
    await resilientStream({ signal: new AbortController().signal, kicks: null, run: async (c) => { runs++; c.stop(); } });
    expect(runs).toBe(1);
  });
});
