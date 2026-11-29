import { describe, expect, it } from "vitest";
import { fmtDateTimeIn, otherZone } from "./zone";

describe("next-run zone (QA-065)", () => {
  it("names the automation's zone only when it differs from the device's", () => {
    expect(otherZone("UTC", "America/Toronto")).toBe("UTC");
    expect(otherZone("America/Toronto", "America/Toronto")).toBeNull();
    expect(otherZone(undefined, "America/Toronto")).toBeNull();
  });
  it("formats in the automation's zone with a zone label", () => {
    const at = Date.parse("2026-11-10T08:15:00Z");
    const s = fmtDateTimeIn(at, "UTC", "en-US");
    expect(s).toContain("8:15");
    expect(s).toMatch(/UTC/);
  });
  it("falls back to the device zone for a bad zone name", () => {
    expect(fmtDateTimeIn(Date.parse("2026-11-10T08:15:00Z"), "Not/AZone", "en-US")).toMatch(/Nov/);
  });
});
