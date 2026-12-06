import { describe, expect, it, vi } from "vitest";
import {
  pagesToMount,
  CostLru, GAP, PAD, anchorAt, buildLayout, clampZoom, currentPage, loadPosition, pageAt, pageWidth, renderOrder, savePosition,
  scrollForAnchor, stepZoom, visibleRange, type PageSize,
} from "./layout";

const LETTER: PageSize = { w: 612, h: 792 };
const sizes = (n: number, s: PageSize | undefined = undefined) => Array.from({ length: n }, () => s);

describe("layout", () => {
  it("fit width: gutters and the readable cap, zoom scales it", () => {
    expect(pageWidth(1000, 1)).toBe(960 - 0); // 968 wide viewport inner, capped at 960
    expect(pageWidth(400, 1)).toBe(368);
    expect(pageWidth(400, 2)).toBe(736);
    expect(pageWidth(100, 0.5)).toBe(120); // never a sliver
  });

  it("stacks pages with gaps and a stable total", () => {
    const l = buildLayout(sizes(3), LETTER, 612);
    expect(l.heights).toEqual([792, 792, 792]);
    expect(l.tops).toEqual([PAD, PAD + 792 + GAP, PAD + 2 * (792 + GAP)]);
    expect(l.total).toBe(PAD + 3 * 792 + 2 * GAP + PAD);
  });

  it("pageAt / visibleRange find the pages on screen with overscan", () => {
    const l = buildLayout(sizes(60), LETTER, 612);
    expect(pageAt(l, 0)).toBe(0);
    expect(pageAt(l, l.tops[10]! + 5)).toBe(10);
    expect(visibleRange(l, 0, 800)).toEqual([0, 0]);
    const [f, t] = visibleRange(l, l.tops[20]! - 100, 900);
    expect(f).toBeLessThanOrEqual(19);
    expect(t).toBeGreaterThanOrEqual(20);
    const [of, ot] = visibleRange(l, l.tops[20]!, 800, 1600);
    expect(of).toBeLessThan(f + 1);
    expect(ot - of).toBeGreaterThan(t - f);
    expect(visibleRange(buildLayout([], LETTER, 600), 0, 800)).toEqual([0, -1]);
  });

  it("current page is the one covering most of the viewport", () => {
    const l = buildLayout(sizes(5), LETTER, 612);
    expect(currentPage(l, 0, 800)).toBe(0);
    expect(currentPage(l, l.tops[1]! - 100, 800)).toBe(1); // 100 px of page 0, 700 of page 1
    expect(currentPage(l, l.tops[1]! - 700, 800)).toBe(0);
  });

  it("the view stays put when a page above the anchor turns out taller (scroll anchoring)", () => {
    const small = sizes(10);
    const before = buildLayout(small, LETTER, 612);
    const scrollTop = before.tops[6]! + 300;
    const anchor = anchorAt(before, scrollTop);
    expect(anchor.page).toBe(6);
    // page 2 is really landscape-short, page 3 really tall: heights above the reader change
    const learned = [...small]; learned[2] = { w: 792, h: 612 }; learned[3] = { w: 612, h: 1000 };
    const after = buildLayout(learned, LETTER, 612);
    const next = scrollForAnchor(after, anchor, 0, 800);
    // The reader still sees the same point of page 6 at the top of the viewport.
    expect(next + 0 - after.tops[6]!).toBeCloseTo(scrollTop - before.tops[6]!, 0);
    expect(next).not.toBe(scrollTop);
  });

  it("zoom keeps the point under the pointer", () => {
    const l1 = buildLayout(sizes(20), LETTER, 600);
    const l2 = buildLayout(sizes(20), LETTER, 1200);
    const scroll = 5000, focus = 300;
    const a = anchorAt(l1, scroll, focus);
    const s2 = scrollForAnchor(l2, a, focus, 800);
    expect(anchorAt(l2, s2, focus).page).toBe(a.page);
    expect(anchorAt(l2, s2, focus).frac).toBeCloseTo(a.frac, 3);
  });

  it("anchors clamp to the scrollable range", () => {
    const l = buildLayout(sizes(2), LETTER, 612);
    expect(scrollForAnchor(l, { page: 99, frac: 5 }, 0, 800)).toBe(l.total - 800);
    expect(scrollForAnchor(l, { page: 0, frac: -4 }, 0, 800)).toBe(0);
  });

  it("zoom steps are clamped and snap to fit near 100 %", () => {
    expect(clampZoom(9)).toBe(4);
    expect(clampZoom(0.1)).toBe(0.5);
    expect(stepZoom(1, 1.25)).toBe(1.25);
    expect(stepZoom(1.25, 0.8)).toBe(1);
    expect(stepZoom(1.05, 0.97)).toBe(1);
  });

  it("render order: visible pages first, nearest the middle, then the pages ahead", () => {
    expect(renderOrder([10, 12], 11, 60, 2)).toEqual([11, 10, 12, 9, 13, 8, 14]);
    expect(renderOrder([0, 0], 0, 3, 2)).toEqual([0, 1, 2]);
  });
});

describe("CostLru", () => {
  it("evicts least recently used by total cost and frees the value", () => {
    const freed: string[] = [];
    const c = new CostLru<string>(10, (v) => freed.push(v));
    c.set("a", "A", 4); c.set("b", "B", 4);
    c.get("a"); // b is now the oldest
    c.set("c", "C", 4);
    expect(c.keys()).toEqual(["a", "c"]);
    expect(freed).toEqual(["B"]);
    expect(c.cost).toBe(8);
    c.set("a", "A2", 1); // replacing frees the old one
    expect(freed).toEqual(["B", "A"]);
    c.clear();
    expect(c.size).toBe(0);
  });
  it("never evicts the item just added, even when it alone is over budget", () => {
    const c = new CostLru<string>(5);
    c.set("big", "x", 50);
    expect(c.has("big")).toBe(true);
  });
});

describe("saved position", () => {
  it("round-trips through memory and survives a bad localStorage", () => {
    savePosition("f_one", { page: 7, frac: 0.25 }, 1.5);
    expect(loadPosition("f_one")).toEqual({ page: 7, frac: 0.25, zoom: 1.5 });
    expect(loadPosition("f_never")).toBeNull();
    // localStorage is mirrored, and a throwing one (quota, private mode) is ignored
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    savePosition("f_three", { page: 2, frac: 0.5 }, 2);
    expect(JSON.parse(store.get("vixi.pdfpos.f_three")!)).toEqual({ page: 2, frac: 0.5, zoom: 2 });
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("quota"); } });
    expect(() => savePosition("f_two", { page: 1, frac: 0 }, 1)).not.toThrow();
    expect(loadPosition("f_unknown")).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe("pagesToMount (QA-020 page 1 blank)", () => {
  it("mounts nothing until the renderer exists, then page 1 first", () => {
    expect(pagesToMount(false, [0, 0], 60)).toEqual([]);
    expect(pagesToMount(true, [0, 0], 60)).toEqual([0]);
    expect(pagesToMount(true, [0, 3], 2)).toEqual([0, 1]);
  });
});
