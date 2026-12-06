import { describe, expect, it } from "vitest";
import { ICON_STROKE, ICON_STROKE_SM, iconStroke } from "./icon-stroke";

describe("iconStroke", () => {
  it("uses 1.7 for rail-size icons and 1.6 for small inline ones", () => {
    expect(iconStroke("size-5")).toBe(ICON_STROKE);
    expect(iconStroke("size-[22px]")).toBe(ICON_STROKE);
    expect(iconStroke(undefined)).toBe(ICON_STROKE);
    expect(iconStroke("size-4 text-muted")).toBe(ICON_STROKE_SM);
    expect(iconStroke("shrink-0 size-3.5")).toBe(ICON_STROKE_SM);
    expect(iconStroke(undefined, 16)).toBe(ICON_STROKE_SM);
    expect(iconStroke(undefined, 22)).toBe(ICON_STROKE);
  });
  it("keeps the two values", () => {
    expect([ICON_STROKE, ICON_STROKE_SM]).toEqual([1.7, 1.6]);
  });
});
