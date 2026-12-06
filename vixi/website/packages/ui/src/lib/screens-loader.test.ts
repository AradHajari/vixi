import { describe, expect, it } from "vitest";
import { HermesApiError } from "@hermes/client";
import type { ScreensView } from "@hermes/protocol";
import { ScreensViewMerger, loadScreensView, screensRetryDelay, screensUnsupported, type ScreensStatus } from "./screens-loader";

const view = (seq: number, ids: string[] = []): ScreensView => ({ version: 1, seq, devices: ids.map((deviceId) => ({ deviceId, name: deviceId, os: "macos", online: true, canView: true, sessions: [], activity: null, lastActivityAt: null })) });

describe("first read of the live screens", () => {
  it("one failed read does not turn the feature off: it is retried with backoff until it answers", async () => {
    let calls = 0;
    const waits: number[] = [];
    const statuses: ScreensStatus[] = [];
    const views: number[] = [];
    await loadScreensView({
      read: async () => { calls++; if (calls <= 3) throw calls === 2 ? new HermesApiError(503, "instance_unavailable", "waking") : new Error("network"); return view(4, ["mac"]); },
      signal: new AbortController().signal, onView: (v) => views.push(v.seq), onStatus: (s) => statuses.push(s),
      sleep: async (ms) => { waits.push(ms); },
    });
    expect(calls).toBe(4);
    expect(waits).toEqual([1000, 2000, 4000]);
    expect(statuses).toEqual(["loading", "retrying", "retrying", "retrying", "ready"]);
    expect(views).toEqual([4]);
  });

  it("only 404 / 405 mean this instance has no live screens", async () => {
    for (const status of [404, 405]) {
      const statuses: ScreensStatus[] = [];
      let calls = 0;
      await loadScreensView({ read: async () => { calls++; throw new HermesApiError(status, "not_found", "no"); }, signal: new AbortController().signal, onView: () => undefined, onStatus: (s) => statuses.push(s), sleep: async () => undefined });
      expect(statuses).toEqual(["loading", "unsupported"]);
      expect(calls).toBe(1);
    }
    expect(screensUnsupported(new HermesApiError(500, "x", "x"))).toBe(false);
    expect(screensUnsupported(new HermesApiError(429, "instance_unavailable", "x"))).toBe(false);
    expect(screensUnsupported(new TypeError("Failed to fetch"))).toBe(false);
  });

  it("stops retrying when the chat is left", async () => {
    const ac = new AbortController();
    let calls = 0;
    const statuses: ScreensStatus[] = [];
    await loadScreensView({ read: async () => { calls++; throw new Error("x"); }, signal: ac.signal, onView: () => undefined, onStatus: (s) => statuses.push(s), sleep: async () => { ac.abort(); } });
    expect(calls).toBe(1);
    expect(statuses).toEqual(["loading", "retrying"]);
  });

  it("backs off 1 s, 2 s, 4 s … capped at 15 s", () => {
    expect([1, 2, 3, 4, 5, 6, 9].map(screensRetryDelay)).toEqual([1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  });
});

describe("the read and the stream race", () => {
  it("a read that lands late never undoes what the stream already showed", () => {
    const m = new ScreensViewMerger();
    expect(m.fromStream(view(12, ["mac"])).seq).toBe(12);
    expect(m.fromRead(view(10)).seq).toBe(12);          // the late GET is older: ignored
    expect(m.view.devices.map((d) => d.deviceId)).toEqual(["mac"]);
    expect(m.fromRead(view(13, ["mac", "pc"])).seq).toBe(13);
    expect(m.fromStream(view(11)).seq).toBe(13);        // an out-of-order stream view too
  });
  it("the first view of every stream connection is taken as it is (seq starts over when the instance restarts)", () => {
    const m = new ScreensViewMerger();
    m.fromStream(view(40, ["mac"]));
    m.streamConnected();
    expect(m.fromStream(view(1)).seq).toBe(1);
    expect(m.fromStream(view(2, ["mac"])).seq).toBe(2);
    expect(m.reset().seq).toBe(0);
  });
});
