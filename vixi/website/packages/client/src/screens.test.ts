import { describe, expect, it } from "vitest";
import { ScreensApi } from "./screens";

describe("steering a browser screen", () => {
  it("takeover and input POST to the screen's routes (the id is escaped), with the body as given", async () => {
    const calls: Array<[string, unknown]> = [];
    const api = new ScreensApi({ get: async () => ({}), stream: async () => new Response(""), edgeUrl: () => "http://edge", post: async (p, b) => { calls.push([p, b]); return { ok: true, takenOver: true }; } });
    expect(await api.takeover("n1:browser:chrome", true)).toEqual({ ok: true, takenOver: true });
    await api.input("n1:browser:chrome", { type: "click", fx: 0.5, fy: 0.25 });
    expect(calls).toEqual([
      ["/u/hermes-cloud/screens/n1%3Abrowser%3Achrome/takeover", { on: true }],
      ["/u/hermes-cloud/screens/n1%3Abrowser%3Achrome/input", { type: "click", fx: 0.5, fy: 0.25 }],
    ]);
  });
  it("says so when the transport cannot post", async () => {
    const api = new ScreensApi({ get: async () => ({}), stream: async () => new Response(""), edgeUrl: () => "http://edge" });
    await expect(api.takeover("x", true)).rejects.toThrow(/not available/);
  });
});

describe("paused frames", () => {
  it("a frame and a view that say the Safari tab is in the background reach the callbacks; an older one without `paused` still does", async () => {
    const f = { deviceId: "n1:browser:safari", id: 3, w: 480, h: 300, screenW: 960, screenH: 600, at: 1, data: "AAAA", cursor: null, agentCursor: null };
    const dev = { deviceId: "n1:browser:safari", name: "Safari", os: "safari", online: true, canView: true, sessions: [], activity: null, lastActivityAt: null, kind: "browser", paused: "background" };
    const sse = [`event: view\ndata: ${JSON.stringify({ version: 1, seq: 1, devices: [dev] })}\n\n`, `event: frame\ndata: ${JSON.stringify({ ...f, paused: "background" })}\n\n`,
      `event: frame\ndata: ${JSON.stringify({ ...f, id: 4 })}\n\n`].join("");
    const api = new ScreensApi({ get: async () => ({}), stream: async () => new Response(sse), edgeUrl: () => "http://edge" });
    const frames: Array<string | undefined> = []; let viewPaused: string | undefined;
    await api.streamOnce({ signal: new AbortController().signal, onView: (v) => { viewPaused = v.devices[0]!.paused; }, onFrame: (fr) => frames.push(fr.paused) });
    expect(viewPaused).toBe("background");
    expect(frames).toEqual(["background", undefined]);
  });
});
