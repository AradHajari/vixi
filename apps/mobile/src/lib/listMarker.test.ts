import { describe, expect, it } from "vitest";
import { listMarkerWidth } from "./mdprep";

describe("iOS QA r2: ordered list marker column", () => {
  it("fits the widest number plus its period (no wrapped '.')", () => {
    expect(listMarkerWidth(1, 9)).toBe(22);
    expect(listMarkerWidth(1, 40)).toBe(31);   // "40." needs two digit widths
    expect(listMarkerWidth(95, 10)).toBe(40);  // "104."
    expect(listMarkerWidth(1, 10)).toBeGreaterThan(listMarkerWidth(1, 9));
  });
});
