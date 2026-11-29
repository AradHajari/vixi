import { describe, expect, it } from "vitest";
import { dwellWait } from "./throttle";

describe("dwellWait (minimum dwell for live activity text)", () => {
  const up = { shown: "Searching the web", since: 1_000 };

  it("does nothing when the text is already shown", () => {
    expect(dwellWait(up, "Searching the web", 1_100, 800)).toBeNull();
  });

  it("shows a new text at once when the current one has been up long enough", () => {
    expect(dwellWait(up, "Reading a page", 1_800, 800)).toBe(0);
    expect(dwellWait(up, "Reading a page", 5_000, 800)).toBe(0);
  });

  it("waits out the rest of the dwell during a burst", () => {
    expect(dwellWait(up, "Reading a page", 1_100, 800)).toBe(700);
    expect(dwellWait(up, "Clicking Save", 1_750, 800)).toBe(50);
  });

  it("treats a zero dwell as no throttle", () => {
    expect(dwellWait(up, "Reading a page", 1_000, 0)).toBe(0);
  });
});
