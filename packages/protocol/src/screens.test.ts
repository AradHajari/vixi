import { describe, expect, it } from "vitest";
import { ScreenInput, parseScreenFrame, parseScreensView } from "./screens.ts";

const act = { sessionId: "s1", callId: "c1", tool: "browser.click", kind: "browser", title: "Clicking “Sign in”", detail: null, app: null, state: "running", startedAt: 1, endedAt: null };
const base = { deviceId: "n1", name: "Alex's Mac", os: "macos", online: true, canView: true, sessions: [], activity: null, lastActivityAt: null };
const frame = { deviceId: "n1:browser:chrome", id: 1, w: 480, h: 300, screenW: 960, screenH: 600, at: 1, data: "AAAA", cursor: null, agentCursor: { x: 70, y: 30 } };

describe("screens: browser screens are backwards compatible", () => {
  it("an old view (no kind / browser) still parses", () => {
    const v = parseScreensView({ version: 1, seq: 1, devices: [base] });
    expect(v.devices[0]!.kind).toBeUndefined();
    expect(v.devices[0]!.browser).toBeUndefined();
  });
  it("a browser screen carries its browser, the tab and whether the user took it over", () => {
    const v = parseScreensView({ version: 1, seq: 2, devices: [{ ...base, deviceId: "n1:browser:chrome", name: "Chrome — Sign in", os: "chrome", kind: "browser", activity: act,
      browser: { kind: "chrome", nodeId: "n1", tab: "7", title: "Sign in", url: "https://x.test/login", takenOver: false } }] });
    expect(v.devices[0]!.browser).toMatchObject({ kind: "chrome", tab: "7", takenOver: false });
    expect(v.devices[0]!.activity!.kind).toBe("browser");
  });
  it("rejects an unknown screen kind", () => {
    expect(() => parseScreensView({ version: 1, seq: 1, devices: [{ ...base, kind: "phone" }] })).toThrow();
  });
  it("a frame may name the viewport it shows; an old frame without it parses", () => {
    expect(parseScreenFrame(frame).viewport).toBeUndefined();
    expect(parseScreenFrame({ ...frame, viewport: { w: 960, h: 600 } }).viewport).toEqual({ w: 960, h: 600 });
    expect(() => parseScreenFrame({ ...frame, viewport: { w: 0, h: 600 } })).toThrow();
  });
  it("a frame says when the page's own AI cursor is already in the picture (no second cursor on top)", () => {
    expect(parseScreenFrame(frame).cursorInFrame).toBeUndefined();
    expect(parseScreenFrame({ ...frame, cursorInFrame: true, agentCursor: null }).cursorInFrame).toBe(true);
  });
});

describe("screens: paused (the Safari tab is in the background)", () => {
  it("old frames and devices without `paused` parse as not paused", () => {
    expect(parseScreenFrame(frame).paused).toBeUndefined();
    expect(parseScreensView({ version: 1, seq: 1, devices: [base] }).devices[0]!.paused).toBeUndefined();
  });
  it("a frame and a device can say the tab is in the background", () => {
    expect(parseScreenFrame({ ...frame, paused: "background" }).paused).toBe("background");
    expect(parseScreensView({ version: 1, seq: 1, devices: [{ ...base, paused: "background" }] }).devices[0]!.paused).toBe("background");
  });
  it("an unknown reason is ignored instead of breaking the stream", () => {
    expect(parseScreenFrame({ ...frame, paused: "sleeping" }).paused).toBeUndefined();
    expect(parseScreensView({ version: 1, seq: 1, devices: [{ ...base, paused: 7 }] }).devices[0]!.paused).toBeUndefined();
  });
});

describe("ScreenInput (steering)", () => {
  it("accepts fractions, scroll, text, keys and navigation", () => {
    for (const i of [{ type: "click", fx: 0.5, fy: 0.25 }, { type: "scroll", dy: 300 }, { type: "text", text: "hi" }, { type: "key", key: "Enter" }, { type: "navigate", action: "back" }, { type: "navigate", url: "https://a.test" }]) {
      expect(ScreenInput.safeParse(i).success).toBe(true);
    }
  });
  it("refuses positions outside the picture, empty text and unknown types", () => {
    for (const i of [{ type: "click", fx: 1.2, fy: 0 }, { type: "text", text: "" }, { type: "scroll", dy: 99999 }, { type: "drag" }, { type: "navigate", action: "sideways" }]) {
      expect(ScreenInput.safeParse(i).success).toBe(false);
    }
  });
});
