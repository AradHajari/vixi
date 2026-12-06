// Document detection for the phone capture page (docs/education/CONTRACT.md §7): pure TS on RGBA ImageData-like
// buffers, so it runs in the browser, React Native and node tests. Grayscale → blur → (bright region | Sobel edges)
// → largest component → convex hull → best 4-corner quad → perspective warp.

export interface ImageLike { data: Uint8ClampedArray; width: number; height: number }
export type Point = { x: number; y: number };
/** Corners in order: top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Point, Point, Point, Point];
export interface Detection { quad: Quad; score: number; confidence: number }
export interface DetectOptions {
  /** Longest side of the working copy (default 256). */
  maxSide?: number;
  /** Minimum quad area as a fraction of the frame (default 0.15). */
  minArea?: number;
  /** Blur radius on the working copy (default 2). */
  blurRadius?: number;
}

/** Downscale (area average) to `maxSide` and convert to luminance. `scale` = full-res pixels per working pixel. */
export function toGray(img: ImageLike, maxSide = 256): { gray: Float32Array; width: number; height: number; scale: number } {
  const { width: W, height: H, data } = img;
  const scale = Math.max(1, Math.max(W, H) / maxSide);
  const w = Math.max(1, Math.round(W / scale));
  const h = Math.max(1, Math.round(H / scale));
  const sx = W / w;
  const sy = H / h;
  const sum = new Float32Array(w * h);
  const cnt = new Uint32Array(w * h);
  const colOf = new Int32Array(W);
  for (let x = 0; x < W; x++) colOf[x] = Math.min(w - 1, Math.floor(x / sx));
  for (let y = 0; y < H; y++) {
    const row = Math.min(h - 1, Math.floor(y / sy)) * w;
    let i = y * W * 4;
    for (let x = 0; x < W; x++, i += 4) {
      const o = row + colOf[x]!;
      sum[o] += 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
      cnt[o]++;
    }
  }
  for (let i = 0; i < sum.length; i++) sum[i] = cnt[i] ? sum[i]! / cnt[i]! : 0;
  return { gray: sum, width: w, height: h, scale: (sx + sy) / 2 };
}

function boxPass(src: Float32Array, dst: Float32Array, w: number, h: number, r: number, horizontal: boolean) {
  const n = horizontal ? w : h;
  const lines = horizontal ? h : w;
  const step = horizontal ? 1 : w;
  for (let l = 0; l < lines; l++) {
    const base = horizontal ? l * w : l;
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[base + Math.min(n - 1, Math.max(0, k)) * step]!;
    for (let k = 0; k < n; k++) {
      dst[base + k * step] = acc / (2 * r + 1);
      acc += src[base + Math.min(n - 1, k + r + 1) * step]! - src[base + Math.max(0, k - r) * step]!;
    }
  }
}

/** Separable box blur applied twice (≈ gaussian). */
export function blur(gray: Float32Array, w: number, h: number, radius = 2): Float32Array {
  if (radius <= 0) return Float32Array.from(gray);
  const a = Float32Array.from(gray);
  const b = new Float32Array(gray.length);
  for (let pass = 0; pass < 2; pass++) {
    boxPass(a, b, w, h, radius, true);
    boxPass(b, a, w, h, radius, false);
  }
  return a;
}

/** Sobel gradient magnitude and direction (radians). Border pixels are 0. */
export function sobel(gray: Float32Array, w: number, h: number): { mag: Float32Array; dir: Float32Array } {
  const mag = new Float32Array(w * h);
  const dir = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const tl = gray[i - w - 1]!, t = gray[i - w]!, tr = gray[i - w + 1]!;
      const l = gray[i - 1]!, r = gray[i + 1]!;
      const bl = gray[i + w - 1]!, b = gray[i + w]!, br = gray[i + w + 1]!;
      const gx = tr + 2 * r + br - tl - 2 * l - bl;
      const gy = bl + 2 * b + br - tl - 2 * t - tr;
      mag[i] = Math.hypot(gx, gy);
      dir[i] = Math.atan2(gy, gx);
    }
  }
  return { mag, dir };
}

/** Otsu threshold over a 256-bin histogram of `values` (range [0, max]). Returns a value in the input's units. */
export function otsu(values: Float32Array, max = 255): number {
  const bins = new Float64Array(256);
  const k = max > 0 ? 255 / max : 0;
  for (const v of values) bins[Math.min(255, Math.max(0, Math.round(v * k)))]++;
  const total = values.length;
  let sumAll = 0;
  for (let i = 0; i < 256; i++) sumAll += i * bins[i]!;
  let wB = 0, sumB = 0, best = -1, at = 0;
  for (let t = 0; t < 256; t++) {
    wB += bins[t]!;
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * bins[t]!;
    const mB = sumB / wB, mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; at = t; }
  }
  return k ? at / k : 0;
}

/** Largest 4-connected component of `mask` (1 = in), as a 0/1 mask and its size. */
function largestComponent(mask: Uint8Array, w: number, h: number): { comp: Uint8Array; size: number } {
  const label = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  let bestLabel = 0, bestSize = 0, next = 0;
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || label[s]) continue;
    next++;
    let sp = 0, size = 0;
    stack[sp++] = s;
    label[s] = next;
    while (sp) {
      const i = stack[--sp]!;
      size++;
      const x = i % w;
      if (x > 0 && mask[i - 1] && !label[i - 1]) { label[i - 1] = next; stack[sp++] = i - 1; }
      if (x < w - 1 && mask[i + 1] && !label[i + 1]) { label[i + 1] = next; stack[sp++] = i + 1; }
      if (i >= w && mask[i - w] && !label[i - w]) { label[i - w] = next; stack[sp++] = i - w; }
      if (i < w * (h - 1) && mask[i + w] && !label[i + w]) { label[i + w] = next; stack[sp++] = i + w; }
    }
    if (size > bestSize) { bestSize = size; bestLabel = next; }
  }
  const comp = new Uint8Array(w * h);
  if (bestLabel) for (let i = 0; i < comp.length; i++) comp[i] = label[i] === bestLabel ? 1 : 0;
  return { comp, size: bestSize };
}

const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Convex hull (Andrew's monotone chain), counter-clockwise in math coords (clockwise on screen), no duplicates. */
export function convexHull(points: Point[]): Point[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const lower: Point[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: Point[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Shoelace area (absolute). */
export function polygonArea(poly: Point[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

/** True when the polygon is strictly convex (all turns the same way). */
export function isConvex(poly: Point[]): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const c = cross(poly[i]!, poly[(i + 1) % poly.length]!, poly[(i + 2) % poly.length]!);
    if (Math.abs(c) < 1e-9) return false;
    const s = Math.sign(c);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

/** Largest-area quadrilateral with vertices on the hull (Visvalingam reduction to ≤ 16 points, then exhaustive). */
function bestQuad(hull: Point[]): Point[] | null {
  if (hull.length < 4) return null;
  const pts = [...hull];
  while (pts.length > 16) {
    let minA = Infinity, at = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = Math.abs(cross(pts[(i + pts.length - 1) % pts.length]!, pts[i]!, pts[(i + 1) % pts.length]!));
      if (a < minA) { minA = a; at = i; }
    }
    pts.splice(at, 1);
  }
  const n = pts.length;
  let best: Point[] | null = null, bestA = -1;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) {
    const q = [pts[a]!, pts[b]!, pts[c]!, pts[d]!];
    const area = polygonArea(q);
    if (area > bestA) { bestA = area; best = q; }
  }
  return best;
}

/** Hull of the pixel squares on the component's border, in working-image pixel units. */
function componentHull(comp: Uint8Array, w: number, h: number): Point[] {
  const pts: Point[] = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!comp[i]) continue;
      const border = x === 0 || y === 0 || x === w - 1 || y === h - 1 || !comp[i - 1] || !comp[i + 1] || !comp[i - w] || !comp[i + w];
      if (border) pts.push({ x, y }, { x: x + 1, y }, { x, y: y + 1 }, { x: x + 1, y: y + 1 });
    }
  }
  return convexHull(pts);
}

interface Candidate { quad: Point[]; fit: number; areaFrac: number; contrast: number }

function candidateFrom(comp: Uint8Array, size: number, gray: Float32Array, w: number, h: number, minArea: number): Candidate | null {
  if (!size) return null;
  const q = bestQuad(componentHull(comp, w, h));
  if (!q || !isConvex(q)) return null;
  const area = polygonArea(q);
  const areaFrac = area / (w * h);
  if (areaFrac < minArea || areaFrac > 0.98) return null;
  const fit = Math.min(size / area, area / size);
  if (fit < 0.8) return null;
  let inS = 0, inN = 0, outS = 0, outN = 0;
  for (let i = 0; i < comp.length; i++) {
    if (comp[i]) { inS += gray[i]!; inN++; } else { outS += gray[i]!; outN++; }
  }
  const contrast = outN && inN ? Math.abs(inS / inN - outS / outN) : 0;
  return { quad: q, fit, areaFrac, contrast };
}

/** Finds the page: the largest plausible convex quadrilateral, in full-resolution coordinates, or null. */
export function findDocument(img: ImageLike, opts: DetectOptions = {}): Detection | null {
  const minArea = opts.minArea ?? 0.15;
  const g = toGray(img, opts.maxSide ?? 256);
  const { width: w, height: h } = g;
  if (w < 8 || h < 8) return null;
  const sm = blur(g.gray, w, h, opts.blurRadius ?? 2);
  const cands: Candidate[] = [];

  // 1) Bright region (pages are usually lighter than the table).
  const t = otsu(sm);
  const bright = new Uint8Array(w * h);
  for (let i = 0; i < bright.length; i++) bright[i] = sm[i]! > t ? 1 : 0;
  const b = largestComponent(bright, w, h);
  const cb = candidateFrom(b.comp, b.size, sm, w, h, minArea);
  if (cb) cands.push(cb);

  // 2) Edges: region enclosed by strong Sobel edges (works for dark pages / busy tables).
  const { mag } = sobel(sm, w, h);
  let mmax = 0;
  for (const v of mag) if (v > mmax) mmax = v;
  if (mmax > 8) {
    const et = Math.max(otsu(mag, mmax), mmax * 0.1);
    const free = new Uint8Array(w * h);
    for (let i = 0; i < free.length; i++) free[i] = mag[i]! > et ? 0 : 1;
    // Flood the outside from the frame border; what stays free and unreached is enclosed.
    const outside = new Uint8Array(w * h);
    const stack = new Int32Array(w * h);
    let sp = 0;
    const seed = (i: number) => { if (free[i] && !outside[i]) { outside[i] = 1; stack[sp++] = i; } };
    for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (sp) {
      const i = stack[--sp]!;
      const x = i % w;
      if (x > 0) seed(i - 1);
      if (x < w - 1) seed(i + 1);
      if (i >= w) seed(i - w);
      if (i < w * (h - 1)) seed(i + w);
    }
    const inner = new Uint8Array(w * h);
    for (let i = 0; i < inner.length; i++) inner[i] = free[i] && !outside[i] ? 1 : 0;
    const e = largestComponent(inner, w, h);
    const ce = candidateFrom(e.comp, e.size, sm, w, h, minArea);
    if (ce) cands.push(ce);
  }

  if (!cands.length) return null;
  const scoreOf = (c: Candidate) => c.areaFrac * c.fit;
  cands.sort((x, y) => scoreOf(y) - scoreOf(x));
  const best = cands[0]!;
  const sx = img.width / w, sy = img.height / h;
  const quad = orderCorners(best.quad.map((p) => ({ x: p.x * sx, y: p.y * sy })));
  const confidence = Math.max(0, Math.min(1, (best.fit - 0.8) / 0.2)) * Math.min(1, best.contrast / 48);
  return { quad, score: scoreOf(best), confidence };
}

/** Orders 4 points as TL, TR, BR, BL (by angle around the centroid, starting from the top-left-most). */
export function orderCorners(points: Point[]): Quad {
  if (points.length !== 4) throw new Error(`orderCorners needs 4 points, got ${points.length}`);
  const cx = points.reduce((s, p) => s + p.x, 0) / 4;
  const cy = points.reduce((s, p) => s + p.y, 0) / 4;
  // Screen coords (y down): increasing atan2 goes clockwise: TL → TR → BR → BL.
  const sorted = [...points].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  let start = 0;
  for (let i = 1; i < 4; i++) if (sorted[i]!.x + sorted[i]!.y < sorted[start]!.x + sorted[start]!.y) start = i;
  return [0, 1, 2, 3].map((k) => ({ ...sorted[(start + k) % 4]! })) as Quad;
}

/** 3×3 homography (row-major, h[8] = 1) mapping `src[i]` → `dst[i]`. */
export function homography(src: Quad, dst: Quad): number[] {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i]!;
    const { x: u, y: v } = dst[i]!;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  // Gaussian elimination with partial pivoting on the 8×9 augmented matrix.
  for (let c = 0; c < 8; c++) {
    let piv = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[piv]![c]!)) piv = r;
    if (Math.abs(A[piv]![c]!) < 1e-12) throw new Error("Degenerate quadrilateral: cannot compute a homography.");
    [A[c], A[piv]] = [A[piv]!, A[c]!];
    const row = A[c]!;
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / row[c]!;
      if (!f) continue;
      for (let k = c; k < 9; k++) A[r]![k]! -= f * row[k]!;
    }
  }
  const hv = A.map((r, i) => r[8]! / r[i]!);
  return [...hv, 1];
}

export function applyHomography(H: number[], p: Point): Point {
  const w = H[6]! * p.x + H[7]! * p.y + H[8]!;
  return { x: (H[0]! * p.x + H[1]! * p.y + H[2]!) / w, y: (H[3]! * p.x + H[4]! * p.y + H[5]!) / w };
}

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** Rectifies `quad` of `img` into an upright image (bilinear). Size defaults to the quad's edge lengths, ≤ `maxSide`. */
export function warpPerspective(img: ImageLike, quad: Quad, outW?: number, outH?: number, maxSide = 2000): ImageLike {
  let w = outW ?? Math.max(dist(quad[0], quad[1]), dist(quad[3], quad[2]));
  let h = outH ?? Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2]));
  if (outW === undefined && outH === undefined) {
    const k = Math.min(1, maxSide / Math.max(w, h));
    w *= k; h *= k;
  }
  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));
  const rect: Quad = [{ x: 0, y: 0 }, { x: w - 1, y: 0 }, { x: w - 1, y: h - 1 }, { x: 0, y: h - 1 }];
  const H = homography(rect, quad);
  const out = new Uint8ClampedArray(w * h * 4);
  const { data, width: W, height: Hh } = img;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = H[6]! * x + H[7]! * y + H[8]!;
      const sx = Math.min(W - 1, Math.max(0, (H[0]! * x + H[1]! * y + H[2]!) / d));
      const sy = Math.min(Hh - 1, Math.max(0, (H[3]! * x + H[4]! * y + H[5]!) / d));
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(Hh - 1, y0 + 1);
      const fx = sx - x0, fy = sy - y0;
      const i00 = (y0 * W + x0) * 4, i10 = (y0 * W + x1) * 4, i01 = (y1 * W + x0) * 4, i11 = (y1 * W + x1) * 4;
      const o = (y * w + x) * 4;
      for (let c = 0; c < 4; c++) {
        const top = data[i00 + c]! + (data[i10 + c]! - data[i00 + c]!) * fx;
        const bot = data[i01 + c]! + (data[i11 + c]! - data[i01 + c]!) * fx;
        out[o + c] = top + (bot - top) * fy;
      }
    }
  }
  return { data: out, width: w, height: h };
}

/** Detects the page and returns it rectified, or null when no page was found. */
export function scanDocument(img: ImageLike, opts: DetectOptions & { maxOutSide?: number } = {}): { image: ImageLike; detection: Detection } | null {
  const detection = findDocument(img, opts);
  if (!detection) return null;
  return { image: warpPerspective(img, detection.quad, undefined, undefined, opts.maxOutSide ?? 2000), detection };
}
