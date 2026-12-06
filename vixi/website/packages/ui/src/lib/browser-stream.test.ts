import { describe, expect, it } from "vitest";
import type { BrowserView } from "@hermes/protocol";
import { RECONNECT_MAX_MS, RECONNECT_MIN_MS, runBrowserStream, type BrowserStreamClient } from "./browser-stream";

const view = (seq: number): BrowserView => ({ version: 1, state: "ready", epoch: "e", seq, tabs: [], pointer: null, pointerEvents: [] });

describe("runBrowserStream", () => {
  it("asks for the tabs on screen at each connect and reconnects quickly after a healthy stream", async () => {
    const asked: Array<string[] | undefined> = [];
    const waits: number[] = [];
    const ac = new AbortController();
    let watch = ["a"];
    const client: BrowserStreamClient = {
      async browserStream(o) {
        asked.push(o.tabs);
        o.onView?.(view(asked.length));
        watch = ["b"];
        if (asked.length === 2) ac.abort();
      },
    };
    const views: number[] = [];
    await runBrowserStream(client, { watch: () => watch, signal: ac.signal, onView: (v) => views.push(v.seq), onFrame: () => {}, sleep: async (ms) => { waits.push(ms); }, random: () => 0.5, kicks: null });
    expect(asked).toEqual([["a"], ["b"]]);
    expect(views).toEqual([1, 2]);
    expect(waits).toEqual([RECONNECT_MIN_MS]);
  });

  it("backs off while the stream keeps failing, up to a cap, and stops on abort", async () => {
    const waits: number[] = [];
    const ac = new AbortController();
    const client: BrowserStreamClient = { async browserStream() { throw new Error("503"); } };
    await runBrowserStream(client, {
      watch: () => [], signal: ac.signal, onView: () => {}, onFrame: () => {},
      sleep: async (ms) => { waits.push(ms); if (waits.length === 8) ac.abort(); }, random: () => 0.5, kicks: null,
    });
    expect(waits.slice(0, 3)).toEqual([RECONNECT_MIN_MS * 2, RECONNECT_MIN_MS * 4, RECONNECT_MIN_MS * 8]);
    expect(Math.max(...waits)).toBe(RECONNECT_MAX_MS);
  });

  it("a stream that goes silent (no events, no keepalive) is replaced; one that keeps beating is not", async () => {
    const ac = new AbortController();
    let opens = 0;
    const states: string[] = [];
    await runBrowserStream({
      browserStream: (o) => new Promise<void>((resolve, reject) => {
        opens++;
        o.onActivity?.();
        // First connection: dead air. Second: keepalives. It must only be the first that gets replaced.
        const iv = opens === 2 ? setInterval(() => o.onActivity?.(), 10) : undefined;
        if (opens === 2) setTimeout(() => { ac.abort(); resolve(); }, 150);
        o.signal?.addEventListener("abort", () => { if (iv) clearInterval(iv); reject(new Error("aborted")); });
      }),
    }, { watch: () => [], signal: ac.signal, onView: () => {}, onFrame: () => {}, onState: (s) => states.push(s), silenceMs: 40, sleep: async () => {}, kicks: null });
    expect(opens).toBe(2);
    expect(states).toEqual(["connected", "reconnecting", "connected"]);
  });

  it("reports connection state and never starts once aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    let calls = 0;
    await runBrowserStream({ async browserStream() { calls++; } }, { watch: () => [], signal: ac.signal, onView: () => {}, onFrame: () => {} });
    expect(calls).toBe(0);
  });
});
