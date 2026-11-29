// Pure maths of the document viewer: page geometry, which pages are on screen, scroll anchors (the thing that keeps the view
// still when page sizes are learned, the zoom changes or the window resizes), zoom steps and a cost-bounded LRU for rendered
// pages. No DOM and no React here, so every rule is unit-tested (layout.test.ts).

export const GAP = 12;
export const PAD = 16;
export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 4;
/** Fit-to-width never goes wider than this (readable line length on big desktops). */
export const FIT_MAX_WIDTH = 960;

export interface PageSize { w: number; h: number }

export interface Layout {
  /** Top edge (px, inside the scroller) of every page. */
  tops: number[];
  heights: number[];
  /** Rendered width of every page (the same for all: pages are scaled to the common width, like a browser's PDF viewer). */
  pageW: number;
  total: number;
}

/** Width of one page at `zoom` in a scroller `viewW` wide (zoom 1 = fit to width). */
export function pageWidth(viewW: number, zoom: number): number {
  const fit = Math.min(Math.max(0, viewW - 2 * PAD), FIT_MAX_WIDTH);
  return Math.max(120, Math.round(fit * zoom));
}

/** `sizes[i]` is the size of page i + 1 in PDF points once known; unknown pages take `fallback` (the first page's). */
export function buildLayout(sizes: ReadonlyArray<PageSize | undefined>, fallback: PageSize, pageW: number): Layout {
  const tops: number[] = [];
  const heights: number[] = [];
  let y = PAD;
  for (const s of sizes) {
    const size = s ?? fallback;
    const h = Math.max(1, Math.round((pageW * size.h) / size.w));
    tops.push(y);
    heights.push(h);
    y += h + GAP;
  }
  return { tops, heights, pageW, total: y - GAP + PAD };
}

/** Index of the page whose box contains (or is nearest above) content-y `y`. */
export function pageAt(l: Layout, y: number): number {
  let lo = 0, hi = l.tops.length - 1;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (l.tops[mid]! <= y) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** First and last page (inclusive) intersecting [scrollTop - overscan, scrollTop + viewH + overscan]. */
export function visibleRange(l: Layout, scrollTop: number, viewH: number, overscan = 0): [number, number] {
  if (!l.tops.length) return [0, -1];
  const a = scrollTop - overscan, b = scrollTop + viewH + overscan;
  let first = pageAt(l, a);
  if (l.tops[first]! + l.heights[first]! < a && first < l.tops.length - 1) first++;
  let last = pageAt(l, b);
  if (l.tops[last]! > b && last > first) last--;
  return [first, Math.max(first, last)];
}

/** Pages to put in the DOM: none until the renderer is ready (a page mounted earlier finds no renderer and stays blank forever). */
export function pagesToMount(ready: boolean, win: [number, number], count: number): number[] {
  const out: number[] = [];
  if (!ready) return out;
  for (let i = Math.max(0, win[0]); i <= Math.min(win[1], count - 1); i++) out.push(i);
  return out;
}

/** The page that "Page n of N" names: the one covering the most of the viewport (ties: the earlier). 0-based. */
export function currentPage(l: Layout, scrollTop: number, viewH: number): number {
  const [f, t] = visibleRange(l, scrollTop, viewH);
  let best = f, bestPx = -1;
  for (let i = f; i <= t; i++) {
    const px = Math.min(l.tops[i]! + l.heights[i]!, scrollTop + viewH) - Math.max(l.tops[i]!, scrollTop);
    if (px > bestPx + 0.5) { best = i; bestPx = px; }
  }
  return best;
}

/** A point in the document that survives any re-layout: a page and how far down it (0 = top edge, 1 = bottom edge). */
export interface Anchor { page: number; frac: number }

/** The anchor at viewport offset `offsetY` (0 = the top edge of the viewport) for a scroller at `scrollTop`. */
export function anchorAt(l: Layout, scrollTop: number, offsetY = 0): Anchor {
  const y = scrollTop + offsetY;
  const page = pageAt(l, y);
  return { page, frac: (y - l.tops[page]!) / l.heights[page]! };
}

/** The scrollTop that puts `a` at viewport offset `offsetY` in layout `l`, clamped to the scrollable range. */
export function scrollForAnchor(l: Layout, a: Anchor, offsetY = 0, viewH = 0): number {
  const page = Math.min(Math.max(0, a.page), Math.max(0, l.tops.length - 1));
  const y = (l.tops[page] ?? 0) + a.frac * (l.heights[page] ?? 0) - offsetY;
  return Math.min(Math.max(0, y), Math.max(0, l.total - viewH));
}

export const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100));
/** Keyboard/button zoom steps: ×1.25 in, ×0.8 out, 100 % snaps (fit width). */
export const stepZoom = (z: number, f: number) => {
  const n = clampZoom(z * f);
  return Math.abs(n - 1) < 0.06 ? 1 : n;
};

/** Pages to render first: the visible ones nearest the viewport middle, then the overscan pages, nearest first. */
export function renderOrder(visible: [number, number], mid: number, count: number, ahead = 2): number[] {
  const [f, t] = visible;
  const all: number[] = [];
  for (let i = Math.max(0, f - ahead); i <= Math.min(count - 1, t + ahead); i++) all.push(i);
  const inView = (i: number) => (i >= f && i <= t ? 0 : 1);
  return all.sort((a, b) => inView(a) - inView(b) || Math.abs(a - mid) - Math.abs(b - mid) || a - b);
}

/** An LRU bounded by total cost (pixels of rendered canvases), not by count. `onEvict` frees the value. */
export class CostLru<V> {
  private m = new Map<string, { v: V; cost: number }>();
  private sum = 0;
  constructor(private budget: number, private onEvict: (v: V) => void = () => {}) {}
  get size() { return this.m.size; }
  get cost() { return this.sum; }
  get(k: string): V | undefined {
    const e = this.m.get(k);
    if (!e) return undefined;
    this.m.delete(k);
    this.m.set(k, e);
    return e.v;
  }
  has(k: string) { return this.m.has(k); }
  set(k: string, v: V, cost: number) {
    this.delete(k);
    this.m.set(k, { v, cost });
    this.sum += cost;
    for (const [key, e] of this.m) {
      if (this.sum <= this.budget || key === k) break;
      this.delete(key);
      void e;
    }
  }
  delete(k: string) {
    const e = this.m.get(k);
    if (!e) return;
    this.m.delete(k);
    this.sum -= e.cost;
    this.onEvict(e.v);
  }
  keys() { return [...this.m.keys()]; }
  clear() { for (const k of [...this.m.keys()]) this.delete(k); }
}

/** Where the reader was in each file, kept for the session and mirrored to localStorage (reopen, remount, reload, restart). */
const mem = new Map<string, Anchor & { zoom: number }>();
export function savePosition(id: string, a: Anchor, zoom: number) {
  mem.set(id, { ...a, zoom });
  if (mem.size > 50) mem.delete(mem.keys().next().value as string);
  // localStorage: the place survives closing the tab and restarting the app (an index keeps the newest 60 files).
  try {
    localStorage.setItem(`vixi.pdfpos.${id}`, JSON.stringify({ ...a, zoom }));
    const idx = (JSON.parse(localStorage.getItem("vixi.pdfpos.index") ?? "[]") as string[]).filter((k) => k !== id);
    idx.push(id);
    while (idx.length > 60) localStorage.removeItem(`vixi.pdfpos.${idx.shift()}`);
    localStorage.setItem("vixi.pdfpos.index", JSON.stringify(idx));
  } catch { /* private mode, quota */ }
}
export function loadPosition(id: string): (Anchor & { zoom: number }) | null {
  const hit = mem.get(id);
  if (hit) return hit;
  try {
    const raw = localStorage.getItem(`vixi.pdfpos.${id}`);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<Anchor & { zoom: number }>;
    if (typeof p.page === "number" && typeof p.frac === "number" && p.page >= 0 && Number.isFinite(p.frac)) return { page: p.page, frac: p.frac, zoom: clampZoom(p.zoom ?? 1) };
  } catch { /* unreadable */ }
  return null;
}
