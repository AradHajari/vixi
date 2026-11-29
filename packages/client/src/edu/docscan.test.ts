import { describe, expect, it } from "vitest";
import {
  applyHomography, blur, convexHull, findDocument, homography, isConvex, orderCorners, otsu, polygonArea, scanDocument, sobel, toGray,
  warpPerspective, type ImageLike, type Point, type Quad,
} from "./docscan.ts";

/** Dark background (~30) with a light (~220) convex polygon, plus small deterministic noise. */
function synth(w: number, h: number, poly: Point[] | null, opts: { bg?: number; fg?: number; noise?: number } = {}): ImageLike {
  const { bg = 30, fg = 220, noise = 6 } = opts;
  const data = new Uint8ClampedArray(w * h * 4);
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
  const inside = (x: number, y: number) => {
    if (!poly) return false;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
      if ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) < 0) return false;
    }
    return true;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = (inside(x + 0.5, y + 0.5) ? fg : bg) + rnd() * noise * 2;
      const i = (y * w + x) * 4;
      data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

/** Corners of a w×h rectangle centred at (cx, cy), rotated by `deg` (clockwise on screen), in TL, TR, BR, BL order. */
function rotatedRect(cx: number, cy: number, w: number, h: number, deg: number): Quad {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  const pts = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]] as const;
  return pts.map(([x, y]) => ({ x: cx + x * c - y * s, y: cy + x * s + y * c })) as Quad;
}

const near = (q: Quad, truth: Quad, tol: number) => q.every((p, i) => Math.hypot(p.x - truth[i]!.x, p.y - truth[i]!.y) <= tol);
const maxErr = (q: Quad, truth: Quad) => Math.max(...q.map((p, i) => Math.hypot(p.x - truth[i]!.x, p.y - truth[i]!.y)));

describe("docscan", () => {
  it("detects a rotated white page on a dark background", () => {
    const truth = rotatedRect(320, 240, 360, 260, 15);
    const img = synth(640, 480, truth);
    const d = findDocument(img);
    expect(d).not.toBeNull();
    const diag = Math.hypot(640, 480);
    expect(maxErr(d!.quad, truth)).toBeLessThan(0.02 * diag);
    expect(d!.confidence).toBeGreaterThan(0.5);
    expect(d!.score).toBeGreaterThan(0.15);
  });

  it("detects a perspective (trapezoid) page", () => {
    const truth: Quad = [{ x: 150, y: 100 }, { x: 500, y: 120 }, { x: 560, y: 400 }, { x: 90, y: 380 }];
    const img = synth(640, 480, truth);
    const d = findDocument(img);
    expect(d).not.toBeNull();
    expect(near(d!.quad, truth, 0.02 * Math.hypot(640, 480))).toBe(true);
  });

  it("detects a dark page on a light table through edges", () => {
    const truth = rotatedRect(300, 250, 300, 220, -10);
    const img = synth(640, 480, truth, { bg: 200, fg: 60 });
    const d = findDocument(img);
    expect(d).not.toBeNull();
    expect(maxErr(d!.quad, truth)).toBeLessThan(0.03 * Math.hypot(640, 480));
  });

  it("returns null for a blank frame, a tiny blob and a tiny image", () => {
    expect(findDocument(synth(320, 240, null))).toBeNull();
    expect(findDocument(synth(320, 240, rotatedRect(160, 120, 30, 30, 0)))).toBeNull();
    expect(findDocument(synth(4, 4, null))).toBeNull();
    expect(scanDocument(synth(320, 240, null))).toBeNull();
  });

  it("is fast on a 1280×960 frame", () => {
    const img = synth(1280, 960, rotatedRect(640, 480, 800, 600, 12), { noise: 0 });
    findDocument(img);
    const t0 = performance.now();
    const d = findDocument(img);
    const ms = performance.now() - t0;
    expect(d).not.toBeNull();
    expect(ms).toBeLessThan(250);
  });

  it("orders shuffled corners TL, TR, BR, BL", () => {
    const q: Quad = [{ x: 10, y: 12 }, { x: 200, y: 5 }, { x: 210, y: 150 }, { x: 0, y: 160 }];
    for (const perm of [[2, 0, 3, 1], [3, 2, 1, 0], [1, 3, 0, 2]]) {
      expect(orderCorners(perm.map((i) => q[i]!))).toEqual(q);
    }
    const rot = rotatedRect(100, 100, 80, 60, 30);
    expect(orderCorners([rot[2], rot[0], rot[3], rot[1]])).toEqual(rot);
    expect(() => orderCorners(q.slice(0, 3))).toThrow(/4 points/);
  });

  it("computes homographies that map the corners exactly", () => {
    const sq: Quad = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
    const id = homography(sq, sq);
    [1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((v, i) => expect(id[i]).toBeCloseTo(v, 9));
    const dst: Quad = [{ x: 150, y: 100 }, { x: 500, y: 120 }, { x: 560, y: 400 }, { x: 90, y: 380 }];
    const H = homography(sq, dst);
    sq.forEach((p, i) => {
      const m = applyHomography(H, p);
      expect(m.x).toBeCloseTo(dst[i]!.x, 6);
      expect(m.y).toBeCloseTo(dst[i]!.y, 6);
    });
    const line: Quad = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }];
    expect(() => homography(line, sq)).toThrow(/Degenerate/);
  });

  it("warps the detected page into a mostly white upright image", () => {
    const truth = rotatedRect(320, 240, 360, 260, 15);
    const r = scanDocument(synth(640, 480, truth));
    expect(r).not.toBeNull();
    const { image } = r!;
    expect(image.width / image.height).toBeCloseTo(360 / 260, 1);
    let sum = 0;
    for (let i = 0; i < image.data.length; i += 4) sum += image.data[i]!;
    expect(sum / (image.width * image.height)).toBeGreaterThan(180);
  });

  it("honours explicit and capped output sizes", () => {
    const img = synth(64, 48, null, { bg: 100, noise: 0 });
    const q: Quad = [{ x: 0, y: 0 }, { x: 63, y: 0 }, { x: 63, y: 47 }, { x: 0, y: 47 }];
    const a = warpPerspective(img, q, 32, 16);
    expect([a.width, a.height]).toEqual([32, 16]);
    expect(a.data[0]).toBe(100);
    const b = warpPerspective(img, q, undefined, undefined, 20);
    expect(Math.max(b.width, b.height)).toBe(20);
  });

  it("exposes working primitives", () => {
    const g = toGray(synth(512, 256, null, { bg: 50, noise: 0 }), 128);
    expect([g.width, g.height, g.scale]).toEqual([128, 64, 4]);
    expect(g.gray[0]).toBeCloseTo(50, 3);
    const small = toGray(synth(10, 10, null, { noise: 0 }));
    expect(small.scale).toBe(1);
    const step = new Float32Array(16 * 16).map((_, i) => (i % 16 < 8 ? 0 : 255));
    expect(blur(step, 16, 16, 0)).toEqual(step);
    const bl = blur(step, 16, 16, 1);
    expect(bl[7]! > 0 && bl[7]! < 255).toBe(true);
    const { mag } = sobel(step, 16, 16);
    expect(mag[5 * 16 + 8]).toBeGreaterThan(0);
    expect(mag[5 * 16 + 2]).toBe(0);
    const t = otsu(new Float32Array([10, 10, 12, 200, 205, 210]));
    expect(t >= 12 && t < 200).toBe(true);
    expect(otsu(new Float32Array([5, 5]), 0)).toBe(0);
    const hull = convexHull([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 0, y: 2 }]);
    expect(hull).toHaveLength(4);
    expect(polygonArea(hull)).toBe(4);
    expect(isConvex(hull)).toBe(true);
    expect(isConvex([{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 0, y: 2 }])).toBe(false);
    expect(convexHull([{ x: 1, y: 1 }])).toHaveLength(1);
  });
});
