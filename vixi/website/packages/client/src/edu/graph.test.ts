import type { GraphSpec } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import {
  GRAPH_PALETTE, buildGraph, formatNumber, formatTick, nearestPoint, niceTicks, pan, resetView, toScreen, toWorld, zoom, type View,
} from "./graph.ts";

const W = 600, H = 400;
const spec = (items: GraphSpec["items"], extra: Partial<GraphSpec> = {}): GraphSpec => ({ version: 1, items, ...extra });

/** Parses "M1 2L3 4..." into [[x, y], ...]. */
function pts(d: string): [number, number][] {
  return [...d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
}

describe("niceTicks", () => {
  it("uses 1/2/5 × 10^k steps", () => {
    expect(niceTicks(-10, 10, 10).step).toBe(2);
    expect(niceTicks(0, 1, 5).step).toBeCloseTo(0.2);
    expect(niceTicks(0, 100, 4).step).toBe(50);
    expect(niceTicks(0, 7, 7).step).toBe(1);
    expect(niceTicks(-10, 10, 10).values).toEqual([-10, -8, -6, -4, -2, 0, 2, 4, 6, 8, 10]);
    const t = niceTicks(-0.3, 0.3, 6);
    expect(t.step).toBeCloseTo(0.1);
    expect(t.labels).toContain("0");
    expect(t.labels).toContain("0.1");
    expect(t.labels).toContain("-0.3");
  });
  it("handles degenerate ranges and extreme magnitudes", () => {
    expect(niceTicks(1, 1).values).toEqual([]);
    expect(niceTicks(0, NaN).values).toEqual([]);
    expect(formatTick(0.001, 0.0005)).toBe("0.0010");
    expect(formatTick(2e-5, 1e-5)).toBe("2e-5");
    expect(formatTick(3e7, 1e7)).toBe("3e7");
    expect(formatTick(5, 1)).toBe("5");
    expect(formatNumber(1 / 3)).toBe("0.33333");
    expect(formatNumber(1e-12)).toBe("0");
    expect(formatNumber(1.5e-7)).toBe("1.5e-7");
    expect(formatNumber(Infinity)).toBe("Infinity");
  });
});

describe("transforms", () => {
  const view: View = { x: [-10, 10], y: [-5, 5] };
  it("round-trips world ↔ screen", () => {
    const s = toScreen(view, W, H, 3, 2);
    expect(s).toEqual({ sx: 390, sy: 120 });
    const p = toWorld(view, W, H, s.sx, s.sy);
    expect(p.x).toBeCloseTo(3);
    expect(p.y).toBeCloseTo(2);
  });
  it("pans with the pointer", () => {
    const v = pan(view, 30, -40, W, H);
    // Content moved right/up: the world point that was at (300,200) is now at (330,160).
    const s = toScreen(v, W, H, 0, 0);
    expect(s.sx).toBeCloseTo(330);
    expect(s.sy).toBeCloseTo(160);
  });
  it("zooms around the cursor", () => {
    const before = toWorld(view, W, H, 450, 100);
    const v = zoom(view, 2, 450, 100, W, H);
    const after = toWorld(v, W, H, 450, 100);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
    expect(v.x[1] - v.x[0]).toBeCloseTo(10);
    expect(v.y[1] - v.y[0]).toBeCloseTo(5);
    const out = zoom(v, 0.5, 450, 100, W, H);
    expect(out.x[0]).toBeCloseTo(-10);
    expect(out.y[1]).toBeCloseTo(5);
  });
});

describe("buildGraph", () => {
  it("draws sin(x) as one smooth path inside the view", () => {
    const m = buildGraph(spec([{ kind: "fn", expr: "sin(x)" }], { x: [-10, 10], y: [-2, 2] }), { width: W, height: H });
    const it0 = m.items[0]!;
    expect(it0.paths).toHaveLength(1);
    expect(it0.color).toBe(GRAPH_PALETTE[0]);
    const p = pts(it0.paths[0]!);
    expect(p[0]![0]).toBe(0);
    expect(p[p.length - 1]![0]).toBe(600);
    for (const [, y] of p) expect(y).toBeGreaterThanOrEqual(99.9), expect(y).toBeLessThanOrEqual(300.1);
    expect(m.axisX).toBe(200);
    expect(m.axisY).toBe(300);
    expect(m.axisXInView && m.axisYInView).toBe(true);
    expect(m.grid && m.axes).toBe(true);
    expect(m.gridPath.startsWith("M")).toBe(true);
    expect(m.xTicks.values.length).toBe(m.xTicks.screen.length);
  });

  it("breaks tan(x) at its asymptotes without crossing them", () => {
    const m = buildGraph(spec([{ kind: "fn", expr: "tan(x)" }], { x: [-5, 5], y: [-6, 6] }), { width: W, height: H });
    const paths = m.items[0]!.paths;
    // Asymptotes at ±π/2 and ±3π/2 inside [-5, 5] → 5 branches.
    expect(paths.length).toBe(5);
    const asym = [-3, -1, 1, 3].map((k) => toScreen(m.view, W, H, (k * Math.PI) / 2, 0).sx);
    for (const d of paths) {
      const p = pts(d);
      for (let i = 1; i < p.length; i++) {
        for (const a of asym) expect((p[i - 1]![0] - a) * (p[i]![0] - a) > 0 || p[i - 1]![0] === p[i]![0]).toBe(true);
      }
      // No coordinate escapes the clip band.
      for (const [x, y] of p) { expect(Math.abs(x)).toBeLessThanOrEqual(2 * W); expect(y).toBeGreaterThanOrEqual(-H); expect(y).toBeLessThanOrEqual(2 * H); }
    }
  });

  it("breaks 1/x at 0 and skips where sqrt(x) is undefined", () => {
    const m = buildGraph(spec([{ kind: "fn", expr: "1/x" }, { kind: "fn", expr: "sqrt(x)" }], { x: [-4, 4], y: [-4, 4] }), { width: W, height: H });
    expect(m.items[0]!.paths).toHaveLength(2);
    const sq = m.items[1]!.paths;
    expect(sq).toHaveLength(1);
    const p = pts(sq[0]!);
    expect(p[0]![0]).toBeGreaterThanOrEqual(299.9);
    expect(p[0]![0]).toBeLessThan(300.5);
    expect(p[0]![1]).toBeCloseTo(200, 0);
  });

  it("respects fn domain and dashed", () => {
    const m = buildGraph(spec([{ kind: "fn", expr: "y = x", domain: [0, 2], dashed: true }], { x: [-4, 4], y: [-4, 4] }), { width: W, height: H });
    const it0 = m.items[0]!;
    expect(it0.dashed).toBe(true);
    const p = pts(it0.paths[0]!);
    expect(p[0]![0]).toBeCloseTo(300, 0);
    expect(p[p.length - 1]![0]).toBeCloseTo(450, 0);
    const none = buildGraph(spec([{ kind: "fn", expr: "x", domain: [20, 30] }], { x: [-4, 4], y: [-4, 4] }), { width: W, height: H });
    expect(none.items[0]!.paths).toEqual([]);
  });

  it("uses slider values (spec defaults, overridden by opts)", () => {
    const s = spec([{ kind: "fn", expr: "a sin(b x)" }], {
      x: [-5, 5], y: [-3, 3], sliders: [{ name: "a", min: 0, max: 5, value: 1 }, { name: "b", min: 0, max: 5, value: 1 }],
    });
    const maxY = (m: ReturnType<typeof buildGraph>) => Math.max(...m.items[0]!.points!.map((p) => p.y));
    expect(maxY(buildGraph(s, { width: W, height: H }))).toBeCloseTo(1, 2);
    const m2 = buildGraph(s, { width: W, height: H, sliders: { a: 2 } });
    expect(maxY(m2)).toBeCloseTo(2, 2);
    expect(m2.sliders).toEqual({ a: 2, b: 1 });
  });

  it("draws a parametric circle and a polar rose at equal aspect", () => {
    const m = buildGraph(spec([{ kind: "param", x: "cos(t)", y: "sin(t)", t: [0, 2 * Math.PI] }]), { width: W, height: H });
    const unitX = toScreen(m.view, W, H, 1, 0).sx - toScreen(m.view, W, H, 0, 0).sx;
    const unitY = toScreen(m.view, W, H, 0, 0).sy - toScreen(m.view, W, H, 0, 1).sy;
    expect(unitX).toBeCloseTo(unitY, 5);
    for (const p of m.items[0]!.points!) expect(Math.hypot(p.x, p.y)).toBeCloseTo(1, 6);
    expect(m.items[0]!.paths).toHaveLength(1);
    const rose = buildGraph(spec([{ kind: "polar", r: "r = cos(3theta)" }]), { width: W, height: H });
    const rp = rose.items[0]!.points!;
    expect(rp.length).toBeGreaterThan(100);
    for (const p of rp) expect(Math.hypot(p.x, p.y)).toBeLessThanOrEqual(1 + 1e-9);
    expect(Math.max(...rp.map((p) => p.x))).toBeCloseTo(1, 3);
  });

  it("shades inequalities on the right side with closed polygons", () => {
    const m = buildGraph(spec([{ kind: "ineq", expr: "x", op: ">" }, { kind: "ineq", expr: "x", op: "<=" }], { x: [-5, 5], y: [-5, 5] }), { width: W, height: H });
    const above = m.items[0]!, below = m.items[1]!;
    expect(above.fill!.endsWith("Z")).toBe(true);
    expect(above.dashed).toBe(true);
    expect(below.dashed).toBe(false);
    // Above y = x: polygon closes along the top edge (sy = 0).
    expect(above.fill).toMatch(/L600 0Z$/);
    expect(below.fill).toMatch(/L600 400Z$/);
    // tan(x) shading splits into one polygon per branch.
    const t = buildGraph(spec([{ kind: "ineq", expr: "tan(x)", op: "<" }], { x: [-3, 3], y: [-5, 5] }), { width: W, height: H });
    expect(t.items[0]!.fill!.split("Z").filter(Boolean)).toHaveLength(3);
  });

  it("draws points, segments, vectors and vlines", () => {
    const m = buildGraph(spec([
      { kind: "point", x: 1, y: "a + 1", label: "P" },
      { kind: "segment", from: [0, 0], to: [2, 2] },
      { kind: "vector", from: [0, 0], to: [3, 1] },
      { kind: "vline", x: 2, label: "x = 2" },
      { kind: "vline", x: 50 },
    ], { x: [-5, 5], y: [-5, 5], sliders: [{ name: "a", min: 0, max: 3, value: 2 }], grid: false }), { width: W, height: H });
    expect(m.grid).toBe(false);
    expect(m.items[0]!.points![0]).toMatchObject({ x: 1, y: 3, sx: 360, sy: 80 });
    expect(m.items[1]!.paths).toEqual(["M300 200L420 120"]);
    expect(m.items[2]!.fill!.endsWith("Z")).toBe(true);
    expect(m.items[3]!.paths).toEqual(["M420 0L420 400"]);
    expect(m.items[4]!.paths).toEqual([]);
  });

  it("reports bad expressions per item instead of throwing", () => {
    const m = buildGraph(spec([
      { kind: "fn", expr: "sin(x" }, { kind: "fn", expr: "x + q" }, { kind: "param", x: "t", y: "t +" , t: [0, 1] },
      { kind: "point", x: "zz", y: 1 }, { kind: "point", x: "1/0", y: 0 }, { kind: "fn", expr: "x^2" },
    ]), { width: W, height: H });
    expect(m.items[0]!.error).toMatch(/Can't read "sin\(x": Missing closing/);
    expect(m.items[1]!.error).toMatch(/Unknown variable "q"/);
    expect(m.items[2]!.error).toMatch(/t \+/);
    expect(m.items[3]!.error).toMatch(/Unknown variable/);
    expect(m.items[4]!.error).toMatch(/not a finite/);
    expect(m.items[5]!.error).toBeUndefined();
    expect(m.items[5]!.paths.length).toBe(1);
  });

  it("accepts LaTeX expressions", () => {
    const m = buildGraph(spec([{ kind: "fn", expr: "\\frac{1}{2}x^{2}" }], { x: [-2, 2], y: [-1, 3] }), { width: W, height: H });
    expect(Math.max(...m.items[0]!.points!.map((p) => p.y))).toBeCloseTo(2, 5);
  });

  it("auto-fits y to x^2 on [-3, 3] and ignores asymptote spikes", () => {
    const m = buildGraph(spec([{ kind: "fn", expr: "x^2" }], { x: [-3, 3] }), { width: W, height: H });
    expect(m.view.y[0]).toBeLessThanOrEqual(0);
    expect(m.view.y[0]).toBeGreaterThan(-1.5);
    expect(m.view.y[1]).toBeGreaterThan(9);
    expect(m.view.y[1]).toBeLessThan(11);
    const t = resetView(spec([{ kind: "fn", expr: "tan(x)" }]), W, H);
    expect(t.x).toEqual([-10, 10]);
    expect(t.y[1] - t.y[0]).toBeLessThan(100);
    // Nothing plottable: default square-ish view.
    const e = resetView(spec([{ kind: "fn", expr: "sqrt(-1 - x^2)" }]), W, H);
    expect(e.y[1]).toBeCloseTo((10 * H) / W);
    // Points widen the x range.
    const p = resetView(spec([{ kind: "point", x: 30, y: 4 }, { kind: "fn", expr: "1" }]), W, H);
    expect(p.x[1]).toBeGreaterThan(30);
    expect(p.y[1]).toBeGreaterThan(4);
  });

  it("finds the nearest point for hover", () => {
    const m = buildGraph(spec([{ kind: "fn", expr: "x", label: "f" }, { kind: "point", x: 4, y: -4 }], { x: [-5, 5], y: [-5, 5] }), { width: W, height: H });
    const s = toScreen(m.view, W, H, 1, 1);
    const hit = nearestPoint(m, s.sx + 2, s.sy + 2)!;
    expect(hit.itemIndex).toBe(0);
    expect(hit.x).toBeCloseTo(1, 1);
    expect(hit.label).toMatch(/^f \(/);
    const ps = toScreen(m.view, W, H, 4, -4);
    expect(nearestPoint(m, ps.sx, ps.sy)).toMatchObject({ itemIndex: 1, label: "(4, -4)" });
    expect(nearestPoint(m, 590, 390)).toBeNull();
  });

  it("is fast: 3 curves at 600 px", () => {
    const s = spec([{ kind: "fn", expr: "sin(x)" }, { kind: "fn", expr: "x^2" }, { kind: "fn", expr: "tan(x)" }]);
    for (let i = 0; i < 10; i++) buildGraph(s, { width: W, height: H });
    const n = 40;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) buildGraph(s, { width: W, height: H });
    const avg = (performance.now() - t0) / n;
    console.log(`buildGraph 3 curves @600px: ${avg.toFixed(2)} ms`);
    expect(avg).toBeLessThan(15);
  });
});

describe("formatCoord", () => {
  it("rounds to the resolution of the view", async () => {
    const { formatCoord } = await import("./graph");
    expect(formatCoord(0.023297, 12)).toBe("0.02");
    expect(formatCoord(-0.0004, 12)).toBe("0");
    expect(formatCoord(3.14159, 0.1)).toBe("3.1416");
    expect(formatCoord(1234.567, 5000)).toBe("1235");
    expect(formatCoord(NaN, 10)).toBe("NaN");
  });
});
