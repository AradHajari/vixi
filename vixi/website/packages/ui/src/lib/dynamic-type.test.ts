import { describe, expect, it } from "vitest";
import { TYPE_SCALE_MAX, typeScaleFor } from "./dynamic-type";

describe("typeScaleFor", () => {
  it("keeps the designed size at the default text size and below", () => {
    expect(typeScaleFor(17)).toBe(1);
    expect(typeScaleFor(14)).toBe(1);
  });
  it("scales with the body size and caps at AX3", () => {
    expect(typeScaleFor(20)).toBe(1.18);
    expect(typeScaleFor(33)).toBe(1.94);
    expect(typeScaleFor(53)).toBe(TYPE_SCALE_MAX);
  });
  it("ignores a failed measurement", () => {
    expect(typeScaleFor(NaN)).toBe(1);
    expect(typeScaleFor(0)).toBe(1);
  });
});
