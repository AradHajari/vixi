import { describe, expect, it } from "vitest";
import { classifyGesture, dockStarting, hasLiveBrowser, sheetShowsPage, hostOf, scrollInput, tapInput, TAP_SLOP, typedInputs } from "./browserPane";

const box = { width: 400, height: 300 };
const frame = { w: 800, h: 600 };

describe("classifyGesture", () => {
  it("treats small movement as a tap and larger as a scroll", () => {
    expect(classifyGesture(0, 0)).toBe("tap");
    expect(classifyGesture(3, 4)).toBe("tap");
    expect(classifyGesture(TAP_SLOP + 1, 0)).toBe("scroll");
    expect(classifyGesture(-2, -20)).toBe("scroll");
  });
});

describe("tapInput", () => {
  it("maps a touch to the frame's own coordinate space", () => {
    expect(tapInput("T", { x: 200, y: 150 }, box, frame)).toEqual({ tab: "T", type: "click", x: 400, y: 300, w: 800, h: 600, button: "left" });
  });
  it("clamps touches outside the picture and ignores an unmeasured box", () => {
    expect(tapInput("T", { x: 999, y: -5 }, box, frame)).toMatchObject({ x: 800, y: 0 });
    expect(tapInput("T", { x: 1, y: 1 }, { width: 0, height: 0 }, frame)).toBeNull();
  });
});

describe("scrollInput", () => {
  it("dragging up scrolls the page down, scaled to page pixels", () => {
    expect(scrollInput("T", { x: 200, y: 150 }, box, frame, { dx: 0, dy: -50 })).toEqual({ tab: "T", type: "scroll", x: 400, y: 300, w: 800, h: 600, dx: 0, dy: 100 });
  });
  it("dragging down scrolls up and sideways drags scroll sideways", () => {
    expect(scrollInput("T", { x: 10, y: 10 }, box, frame, { dx: 10, dy: 20 })).toMatchObject({ dx: -20, dy: -40 });
  });
  it("sends nothing for no movement", () => {
    expect(scrollInput("T", { x: 10, y: 10 }, box, frame, { dx: 0, dy: 0 })).toBeNull();
  });
});

describe("typedInputs", () => {
  it("sends appended characters as text", () => {
    expect(typedInputs("T", "ab", "abc")).toEqual([{ tab: "T", type: "text", text: "c" }]);
    expect(typedInputs("T", "", "hi")).toEqual([{ tab: "T", type: "text", text: "hi" }]);
  });
  it("sends one Backspace per removed character", () => {
    expect(typedInputs("T", "abc", "a")).toEqual([{ tab: "T", type: "key", key: "Backspace" }, { tab: "T", type: "key", key: "Backspace" }]);
  });
  it("handles a replaced tail (autocorrect) and no-ops", () => {
    expect(typedInputs("T", "teh", "the")).toEqual([
      { tab: "T", type: "key", key: "Backspace" }, { tab: "T", type: "key", key: "Backspace" }, { tab: "T", type: "text", text: "he" },
    ]);
    expect(typedInputs("T", "same", "same")).toEqual([]);
  });
});

describe("hostOf", () => {
  it("shows the host, or the raw string when it is not a URL", () => {
    expect(hostOf("https://www.google.com/travel/flights?x=1")).toBe("www.google.com");
    expect(hostOf("about:blank")).toBe("about:blank");
  });
});

describe("dock wiring decisions", () => {
  it("shows the start-up spinner only before the first tab", () => {
    expect(dockStarting(true, 0)).toBe(true);
    expect(dockStarting(true, 1)).toBe(false);
    expect(dockStarting(false, 0)).toBe(false);
  });
  it("lets the live dock own the browser while open, tabbed or starting", () => {
    expect(hasLiveBrowser(false, 0, true)).toBe(true);
    expect(hasLiveBrowser(false, 2, false)).toBe(true);
    expect(hasLiveBrowser(true, 0, false)).toBe(true);
    expect(hasLiveBrowser(false, 0, false)).toBe(false);
  });
  it("tells the history sheet when there is no picture to draw", () => {
    expect(sheetShowsPage(0, false)).toBe(false);
    expect(sheetShowsPage(0, true)).toBe(true);
    expect(sheetShowsPage(3, false)).toBe(true);
  });
});
