import { describe, expect, it } from "vitest";
import { evalFn, keyPoints, matchTiles, nextIntervals, plot, rate, splitInterval, toPx } from "./logic";

const V = { xMin: -6, xMax: 6, yMin: -4, yMax: 4, width: 600, height: 400 };

describe("graph plotter", () => {
  it("maps the origin to the centre of the view", () => {
    expect(toPx(V, 0, 0)).toEqual([300, 200]);
  });

  it("draws a continuous sine and changes with the slider", () => {
    const p1 = plot("sin", 1, 1, V);
    const p2 = plot("sin", 3, 1, V);
    expect(p1.startsWith("M")).toBe(true);
    expect(p1.match(/M/g)?.length).toBe(1);
    expect(p1).not.toBe(p2);
  });

  it("breaks the cubic where it leaves the view instead of drawing off-canvas", () => {
    const p = plot("poly", 1, 1, V);
    for (const m of p.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)) {
      expect(Number(m[2])).toBeGreaterThanOrEqual(-40);
      expect(Number(m[2])).toBeLessThanOrEqual(440);
    }
  });

  it("finds the cubic's roots", () => {
    for (const k of keyPoints("poly", 2, 1)) expect(Math.abs(evalFn("poly", k.x, 2, 1))).toBeLessThan(1e-9);
    expect(keyPoints("sin", 2, 1)[0].y).toBe(2);
  });
});

describe("flashcard intervals", () => {
  it("uses learning steps for a new card and grows for a known one", () => {
    expect(nextIntervals({ stability: 0 })).toEqual({ again: 1, hard: 6, good: 10, easy: 5760 });
    const k = nextIntervals({ stability: 4 });
    expect(k.again).toBeLessThan(k.hard);
    expect(k.hard).toBeLessThan(k.good);
    expect(k.good).toBeLessThan(k.easy);
    expect(rate({ stability: 4 }, "good").stability).toBe(10);
  });

  it("formats intervals as a value and a unit", () => {
    expect(splitInterval(1)).toEqual([1, "min"]);
    expect(splitInterval(90)).toEqual([2, "h"]);
    expect(splitInterval(4 * 1440)).toEqual([4, "d"]);
    expect(splitInterval(90 * 1440)).toEqual([3, "mo"]);
  });
});

describe("match tiles", () => {
  it("holds every pair once and never puts a pair side by side", () => {
    const t = matchTiles(3);
    expect(t).toHaveLength(6);
    expect(new Set(t.map((x) => x.id)).size).toBe(6);
    for (let i = 1; i < t.length; i++) expect(t[i].pair === t[i - 1].pair && i % 2 === 1).toBe(false);
  });
});
