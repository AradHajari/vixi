import { describe, expect, it } from "vitest";
import { GRAPH_PALETTE } from "@hermes/client/edu";
import { chartHeight, clampView, formatSlider, graphHeight, legendItems, pinchFactor, sliderDefaults, svgMarkup, themedColor, wheelFactor } from "./logic";

describe("graph logic", () => {
  it("wheel and pinch factors zoom in on negative delta / spread fingers", () => {
    expect(wheelFactor(-100)).toBeGreaterThan(1);
    expect(wheelFactor(100)).toBeLessThan(1);
    expect(wheelFactor(0)).toBe(1);
    expect(wheelFactor(-3, 1)).toBeCloseTo(wheelFactor(-48));
    expect(wheelFactor(-10_000)).toBeCloseTo(wheelFactor(-300));
    expect(pinchFactor(100, 150)).toBe(1.5);
    expect(pinchFactor(100, 1000)).toBe(2);
    expect(pinchFactor(0, 10)).toBe(1);
  });
  it("clampView rejects degenerate views", () => {
    expect(clampView({ x: [-1, 1], y: [-1, 1] })).not.toBeNull();
    expect(clampView({ x: [0, 1e-9], y: [-1, 1] })).toBeNull();
    expect(clampView({ x: [0, NaN], y: [-1, 1] })).toBeNull();
    expect(clampView({ x: [-1e8, 1e8], y: [-1, 1] })).toBeNull();
  });
  it("sliders: defaults and labels", () => {
    expect(sliderDefaults({ version: 1, items: [{ kind: "fn", expr: "a x" }], sliders: [{ name: "a", min: 0, max: 2, value: 1 }] })).toEqual({ a: 1 });
    expect(formatSlider(2, 0.1)).toBe("2.0");
    expect(formatSlider(1.25, 0.05)).toBe("1.25");
    expect(formatSlider(3, 1)).toBe("3");
    expect(formatSlider(-0.001, 0.1)).toBe("0.0");
  });
  it("themes default colours but keeps explicit ones", () => {
    const pal = ["#a", "#b", "#c"];
    expect(themedColor(undefined, GRAPH_PALETTE[1], 0, pal)).toBe("#b");
    expect(themedColor("#123456", GRAPH_PALETTE[1], 0, pal)).toBe("#123456");
    expect(themedColor(undefined, "#zzz", 4, pal)).toBe("#b");
  });
  it("legend lists labelled items only", () => {
    expect(legendItems({ version: 1, items: [{ kind: "fn", expr: "x", label: "y = x" }, { kind: "fn", expr: "x^2" }, { kind: "point", x: 1, y: 1, label: "P" }] }))
      .toEqual([{ index: 0, label: "y = x" }, { index: 2, label: "P" }]);
  });
  it("heights and export markup", () => {
    expect(graphHeight(300)).toBe(220);
    expect(graphHeight(600)).toBe(372);
    expect(graphHeight(2000)).toBe(420);
    expect(graphHeight(600, true, 900)).toBe(680);
    expect(svgMarkup("<path/>", 10, 20, "#fff")).toContain('xmlns="http://www.w3.org/2000/svg"');
  });
});

describe("chart logic", () => {
  it("keeps chart boxes calm", () => {
    expect(chartHeight(560)).toBe(graphHeight(560));
    expect(chartHeight(300, false, 800, "pie")).toBe(186);
    expect(chartHeight(2000, false, 800, "pie")).toBe(320);
    expect(chartHeight(100, false, 800, "pie")).toBe(180);
    expect(chartHeight(560, true, 300)).toBe(240);
    expect(chartHeight(560, true, 1000)).toBe(740);
  });
});
