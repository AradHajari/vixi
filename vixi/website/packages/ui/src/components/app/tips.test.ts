import { describe, expect, it } from "vitest";
import { tipSpot } from "./tips";

describe("tipSpot (where a control's label goes)", () => {
  it("sits above the control, centred on it", () => {
    expect(tipSpot({ left: 100, top: 300, bottom: 332, width: 32 })).toEqual({ x: 116, y: 294, below: false });
  });
  it("goes below a control at the top edge, where there is no room above", () => {
    expect(tipSpot({ left: 1390, top: 18, bottom: 50, width: 32 })).toEqual({ x: 1406, y: 56, below: true });
  });
});
