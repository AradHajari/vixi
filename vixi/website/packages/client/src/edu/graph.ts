// Interactive graph blocks (contract §3, §4): GraphSpec → a render model of SVG path strings, independent of React.
// Web and mobile draw the model; pan/zoom/hover math lives here too.
import type { GraphItem, GraphSpec } from "@hermes/protocol";
import { ExprError, compile, parseMath, type Compiled, type Scope } from "./expr.ts";

export type View = { x: [number, number]; y: [number, number] };
export interface Ticks { values: number[]; step: number; labels: string[] }
export interface AxisTicks extends Ticks { /** Screen coordinate of each value (sx for x ticks, sy for y ticks). */ screen: number[] }
export interface CurvePoint { x: number; y: number; sx: number; sy: number }
export interface RenderItem {
  kind: GraphItem["kind"];
  color: string;
  label?: string;
  dashed?: boolean;
  /** Stroked SVG path `d` strings in screen px (one per continuous piece). */
  paths: string[];
  /** Sampled points (curves) or the point itself (points), for hover. */
  points?: CurvePoint[];
  /** Filled path: the shaded region of an inequality, or a vector's arrowhead. */
  fill?: string;
  error?: string;
}
export interface GraphModel {
  width: number; height: number; view: View; title?: string;
  grid: boolean; axes: boolean;
  xTicks: AxisTicks; yTicks: AxisTicks;
  /** All grid lines as one path. */
  gridPath: string;
  /** Screen y of the x-axis and screen x of the y-axis, clamped to the edges when the origin is off-screen. */
  axisX: number; axisY: number;
  /** Whether the real axis lines are inside the view (false = clamped to an edge). */
  axisXInView: boolean; axisYInView: boolean;
  items: RenderItem[];
  sliders: Record<string, number>;
}
export interface BuildOptions { width: number; height: number; sliders?: Record<string, number>; view?: View }

export const GRAPH_PALETTE = ["#2563eb", "#dc2626", "#16a34a", "#9333ea", "#ea580c", "#0891b2"] as const;
const DEFAULT_X: [number, number] = [-10, 10];

// ── transforms ────────────────────────────────────────────────────────────────
export function toScreen(view: View, w: number, h: number, x: number, y: number): { sx: number; sy: number } {
  return {
    sx: ((x - view.x[0]) / (view.x[1] - view.x[0])) * w,
    sy: h - ((y - view.y[0]) / (view.y[1] - view.y[0])) * h,
  };
}
export function toWorld(view: View, w: number, h: number, sx: number, sy: number): { x: number; y: number } {
  return {
    x: view.x[0] + (sx / w) * (view.x[1] - view.x[0]),
    y: view.y[0] + ((h - sy) / h) * (view.y[1] - view.y[0]),
  };
}
/** Drag by (dx, dy) screen px: the content follows the pointer. */
export function pan(view: View, dxPx: number, dyPx: number, w: number, h: number): View {
  const dx = (dxPx / w) * (view.x[1] - view.x[0]);
  const dy = (dyPx / h) * (view.y[1] - view.y[0]);
  return { x: [view.x[0] - dx, view.x[1] - dx], y: [view.y[0] + dy, view.y[1] + dy] };
}
/** factor > 1 zooms in; the world point under (sx, sy) stays put. */
export function zoom(view: View, factor: number, sx: number, sy: number, w: number, h: number): View {
  const p = toWorld(view, w, h, sx, sy);
  const spanX = (view.x[1] - view.x[0]) / factor;
  const spanY = (view.y[1] - view.y[0]) / factor;
  const x0 = p.x - (sx / w) * spanX;
  const y1 = p.y + (sy / h) * spanY;
  return { x: [x0, x0 + spanX], y: [y1 - spanY, y1] };
}

// ── ticks ─────────────────────────────────────────────────────────────────────
/** Nice tick values (steps of 1, 2 or 5 × 10^k) covering [min, max] with at most ~maxCount ticks. */
export function niceTicks(min: number, max: number, maxCount = 8): Ticks {
  if (!(max > min) || !Number.isFinite(min) || !Number.isFinite(max)) return { values: [], step: 0, labels: [] };
  const raw = (max - min) / Math.max(1, maxCount);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const values: number[] = [];
  for (let v = Math.ceil(min / step - 1e-9) * step; v <= max + step * 1e-9; v += step) {
    values.push(Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(12)));
  }
  return { values, step, labels: values.map((v) => formatTick(v, step)) };
}
export function formatTick(v: number, step: number): string {
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a >= 1e6 || step < 1e-4) {
    const digits = Math.max(0, Math.min(6, Math.round(Math.log10(a) - Math.log10(step))));
    return v.toExponential(digits).replace(/\.?0+e/, "e").replace("e+", "e");
  }
  const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  return v.toFixed(decimals);
}
/** Short number for hover labels. */
export function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  if (Math.abs(v) < 1e-10) return "0";
  if (Math.abs(v) >= 1e6 || Math.abs(v) < 1e-4) return v.toExponential(3).replace(/\.?0+e/, "e").replace("e+", "e");
  return String(Number(v.toPrecision(5)));
}

/** A coordinate rounded to what the current zoom can resolve (~1/200 of the visible span), e.g. 0.0233 → "0.02" on a ±6 view. */
export function formatCoord(v: number, span: number): string {
  if (!Number.isFinite(v) || !(span > 0)) return formatNumber(v);
  const decimals = Math.min(6, Math.max(0, Math.ceil(-Math.log10(span / 200))));
  const r = Number(v.toFixed(decimals));
  return formatNumber(Object.is(r, -0) ? 0 : r);
}

// ── compiling items ───────────────────────────────────────────────────────────
const FN_PREFIX = /^\s*(?:y|f\s*\(\s*x\s*\))\s*=/;
const POLAR_PREFIX = /^\s*r\s*(?:\(\s*(?:theta|θ|t)\s*\))?\s*=/;

function compileExpr(src: string, vars: string[]): Compiled {
  return compile(parseMath(src, { vars }), vars);
}
function errorText(e: unknown, src: string): string {
  if (e instanceof ExprError) return `Can't read "${src}": ${e.message}`;
  return `Can't read "${src}": ${e instanceof Error ? e.message : String(e)}`;
}

type Prepared =
  | { kind: "fn" | "ineq"; f: Compiled; domain?: [number, number] }
  | { kind: "param"; fx: Compiled; fy: Compiled; t: [number, number] }
  | { kind: "polar"; r: Compiled; theta: [number, number] }
  | { kind: "point"; x: number; y: number }
  | { kind: "segment" | "vector"; from: [number, number]; to: [number, number] }
  | { kind: "vline"; x: number }
  | { kind: "error"; error: string };

function sliderValues(spec: GraphSpec, override?: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of spec.sliders ?? []) out[s.name] = s.value;
  for (const [k, v] of Object.entries(override ?? {})) if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  return out;
}

function prepare(item: GraphItem, names: string[], scope: Scope): Prepared {
  let src = "";
  try {
    switch (item.kind) {
      case "fn": src = item.expr; return { kind: "fn", f: compileExpr(src.replace(FN_PREFIX, ""), ["x", ...names]), domain: item.domain };
      case "ineq": src = item.expr; return { kind: "ineq", f: compileExpr(src.replace(FN_PREFIX, ""), ["x", ...names]) };
      case "param": {
        src = item.x; const fx = compileExpr(src, ["t", ...names]);
        src = item.y; const fy = compileExpr(src, ["t", ...names]);
        return { kind: "param", fx, fy, t: item.t };
      }
      case "polar": src = item.r; return { kind: "polar", r: compileExpr(src.replace(POLAR_PREFIX, ""), ["theta", "t", ...names]), theta: item.theta ?? [0, 2 * Math.PI] };
      case "point": {
        const val = (v: number | string) => {
          if (typeof v === "number") return v;
          src = v;
          return compileExpr(v, names)(scope);
        };
        return { kind: "point", x: val(item.x), y: val(item.y) };
      }
      case "segment": case "vector": return { kind: item.kind, from: item.from, to: item.to };
      case "vline": return { kind: "vline", x: item.x };
    }
  } catch (e) {
    return { kind: "error", error: errorText(e, src) };
  }
  return { kind: "error", error: "Unknown graph item." };
}

// ── adaptive sampling ─────────────────────────────────────────────────────────
interface P { x: number; y: number; sx: number; sy: number; ok: boolean }
const MAX_DEPTH = 7;
const EDGE_DEPTH = 14;

/**
 * Samples u ∈ [u0, u1] → (x, y) adaptively in screen space. Returns continuous runs; a run ends where the curve is
 * undefined (NaN/∞) or jumps across an asymptote.
 */
function sampleCurve(ev: (u: number) => [number, number], u0: number, u1: number, n: number, view: View, w: number, h: number): CurvePoint[][] {
  const kx = w / (view.x[1] - view.x[0]), ky = h / (view.y[1] - view.y[0]);
  const jump = Math.max(w, h);
  const at = (u: number): P => {
    const [x, y] = ev(u);
    const sx = (x - view.x[0]) * kx, sy = h - (y - view.y[0]) * ky;
    return { x, y, sx, sy, ok: Number.isFinite(sx) && Number.isFinite(sy) };
  };
  const runs: CurvePoint[][] = [];
  let cur: CurvePoint[] = [];
  const brk = () => { if (cur.length) runs.push(cur); cur = []; };
  const add = (p: P) => cur.push({ x: p.x, y: p.y, sx: p.sx, sy: p.sy });
  const between = (a: number, m: number, b: number) => m >= Math.min(a, b) - 1e-9 && m <= Math.max(a, b) + 1e-9;
  const refine = (ua: number, a: P, ub: number, b: P, d: number): void => {
    if (!a.ok && !b.ok) return;
    const um = (ua + ub) / 2;
    if (a.ok !== b.ok) {
      // Find the edge of the defined region (sqrt(x) near 0) before breaking.
      if (d < EDGE_DEPTH) { const m = at(um); refine(ua, a, um, m, d + 1); refine(um, m, ub, b, d + 1); return; }
      if (b.ok) { brk(); add(b); } else brk();
      return;
    }
    const m = at(um);
    if (!m.ok) { refine(ua, a, um, m, d + 1); refine(um, m, ub, b, d + 1); return; }
    const big = Math.abs(b.sy - a.sy) > jump || Math.abs(b.sx - a.sx) > jump;
    if (d >= MAX_DEPTH) {
      if (big && !(between(a.sy, m.sy, b.sy) && between(a.sx, m.sx, b.sx))) { brk(); add(b); } else add(b);
      return;
    }
    const dev = Math.hypot(m.sx - (a.sx + b.sx) / 2, m.sy - (a.sy + b.sy) / 2);
    if (dev > 0.5 || big) { refine(ua, a, um, m, d + 1); refine(um, m, ub, b, d + 1); } else add(b);
  };
  let pu = u0, prev = at(u0);
  if (prev.ok) add(prev);
  for (let i = 1; i <= n; i++) {
    const u = u0 + ((u1 - u0) * i) / n;
    const p = at(u);
    refine(pu, prev, u, p, 0);
    pu = u; prev = p;
  }
  brk();
  return runs;
}

// ── paths ─────────────────────────────────────────────────────────────────────
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Liang–Barsky clip of a segment to a rectangle; null when fully outside. */
function clipSegment(x0: number, y0: number, x1: number, y1: number, R: [number, number, number, number]): [number, number, number, number] | null {
  let t0 = 0, t1 = 1;
  const dx = x1 - x0, dy = y1 - y0;
  const edges: [number, number][] = [[-dx, x0 - R[0]], [dx, R[2] - x0], [-dy, y0 - R[1]], [dy, R[3] - y0]];
  for (const [p, q] of edges) {
    if (p === 0) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

/** Stroke paths for runs, clipped to a band around the view so no path carries huge coordinates. */
function runsToPaths(runs: CurvePoint[][], w: number, h: number): string[] {
  const R: [number, number, number, number] = [-w, -h, 2 * w, 2 * h];
  const out: string[] = [];
  for (const run of runs) {
    let d = "";
    let open = false;
    let lastX = NaN, lastY = NaN;
    for (let i = 1; i < run.length; i++) {
      const a = run[i - 1]!, b = run[i]!;
      const c = clipSegment(a.sx, a.sy, b.sx, b.sy, R);
      if (!c) { if (open && d) { out.push(d); d = ""; } open = false; continue; }
      const sx = r1(c[0]), sy = r1(c[1]), ex = r1(c[2]), ey = r1(c[3]);
      if (!open || sx !== lastX || sy !== lastY) {
        if (open && d) out.push(d);
        d = `M${sx} ${sy}`;
        open = true;
        lastX = sx; lastY = sy;
      }
      if (ex !== lastX || ey !== lastY || d.indexOf("L") < 0) d += `L${ex} ${ey}`;
      lastX = ex; lastY = ey;
      // The end was clipped: the curve leaves the band here.
      if (c[2] !== b.sx || c[3] !== b.sy) { out.push(d); d = ""; open = false; }
    }
    if (open && d) out.push(d);
  }
  return out;
}

/** Shaded region between each run and the top (above) or bottom (below) edge of the view. */
function ineqFill(runs: CurvePoint[][], above: boolean, w: number, h: number): string {
  const edge = above ? 0 : h;
  const clampX = (v: number) => r1(Math.min(w, Math.max(0, v)));
  const clampY = (v: number) => r1(Math.min(h, Math.max(0, v)));
  let d = "";
  for (const run of runs) {
    if (run.length < 2) continue;
    d += `M${clampX(run[0]!.sx)} ${edge}`;
    for (const p of run) d += `L${clampX(p.sx)} ${clampY(p.sy)}`;
    d += `L${clampX(run[run.length - 1]!.sx)} ${edge}Z`;
  }
  return d;
}

// ── views ─────────────────────────────────────────────────────────────────────
function percentile(sorted: number[], q: number): number {
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[i]!;
}

function autoView(spec: GraphSpec, prepared: Prepared[], scope: Scope, w: number, h: number): View {
  const xs: number[] = [], ys: number[] = [];
  const curveXs: number[] = [], curveYs: number[] = [];
  let hasFn = false;
  for (const p of prepared) {
    if (p.kind === "point") { xs.push(p.x); ys.push(p.y); }
    else if (p.kind === "segment" || p.kind === "vector") { xs.push(p.from[0], p.to[0]); ys.push(p.from[1], p.to[1]); }
    else if (p.kind === "vline") xs.push(p.x);
    else if (p.kind === "param" || p.kind === "polar") {
      for (let i = 0; i <= 200; i++) {
        let x: number, y: number;
        if (p.kind === "param") {
          const t = p.t[0] + ((p.t[1] - p.t[0]) * i) / 200;
          const s = { ...scope, t };
          x = p.fx(s); y = p.fy(s);
        } else {
          const th = p.theta[0] + ((p.theta[1] - p.theta[0]) * i) / 200;
          const r = p.r({ ...scope, theta: th, t: th });
          x = r * Math.cos(th); y = r * Math.sin(th);
        }
        if (Number.isFinite(x) && Number.isFinite(y)) { curveXs.push(x); curveYs.push(y); }
      }
    } else if (p.kind === "fn" || p.kind === "ineq") hasFn = true;
  }
  const fin = (a: number[]) => a.filter(Number.isFinite);
  let xr: [number, number];
  if (spec.x) xr = spec.x;
  else {
    const all = fin([...xs, ...curveXs]);
    if (!all.length) xr = DEFAULT_X;
    else {
      let lo = Math.min(...all), hi = Math.max(...all);
      if (hasFn) { lo = Math.min(lo, DEFAULT_X[0]); hi = Math.max(hi, DEFAULT_X[1]); }
      const pad = (hi - lo) * 0.1 || 1;
      xr = [lo - pad, hi + pad];
    }
  }
  if (spec.y) return { x: xr, y: spec.y };
  // y from sampled function values (robust to asymptotes) plus every other item.
  const fys: number[] = [];
  const scopeX: Scope = { ...scope, x: 0 };
  for (const p of prepared) {
    if (p.kind !== "fn" && p.kind !== "ineq") continue;
    const a = Math.max(xr[0], p.kind === "fn" && p.domain ? p.domain[0] : -Infinity);
    const b = Math.min(xr[1], p.kind === "fn" && p.domain ? p.domain[1] : Infinity);
    if (!(b > a)) continue;
    for (let i = 0; i <= 200; i++) {
      scopeX.x = a + ((b - a) * i) / 200;
      const y = p.f(scopeX);
      if (Number.isFinite(y)) fys.push(y);
    }
  }
  const others = fin([...ys, ...curveYs]);
  let lo = Infinity, hi = -Infinity;
  if (fys.length) {
    const s = fys.sort((a, b) => a - b);
    const pLo = percentile(s, 0.03), pHi = percentile(s, 0.97);
    const span = Math.max(pHi - pLo, 1e-9);
    // Use the true extremes unless they are far outside the bulk (asymptotes).
    lo = s[0]! >= pLo - span * 2 ? s[0]! : pLo;
    hi = s[s.length - 1]! <= pHi + span * 2 ? s[s.length - 1]! : pHi;
  }
  for (const y of others) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    const half = ((xr[1] - xr[0]) / 2) * (h / w);
    return equalize({ x: xr, y: [-half, half] }, w, h, !spec.x);
  }
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const span = hi - lo;
  // Keep the x-axis in view when it is close.
  if (lo > 0 && lo < span * 0.25) lo = 0;
  if (hi < 0 && -hi < span * 0.25) hi = 0;
  const pad = (hi - lo) * 0.08;
  const view: View = { x: xr, y: [lo - pad, hi + pad] };
  // Curves without functions (circles, roses) read best at equal aspect.
  return !hasFn && !spec.x ? equalize(view, w, h, true) : view;
}

/** Widens the smaller span so one unit is the same length on both axes. */
function equalize(view: View, w: number, h: number, allowX: boolean): View {
  const sx = (view.x[1] - view.x[0]) / w, sy = (view.y[1] - view.y[0]) / h;
  if (sx > sy) {
    const half = (sx * h) / 2, c = (view.y[0] + view.y[1]) / 2;
    return { x: view.x, y: [c - half, c + half] };
  }
  if (!allowX) return view;
  const half = (sy * w) / 2, c = (view.x[0] + view.x[1]) / 2;
  return { x: [c - half, c + half], y: view.y };
}

/** The view a spec opens with (also the "reset view" button). */
export function resetView(spec: GraphSpec, w: number, h: number, sliders?: Record<string, number>): View {
  const values = sliderValues(spec, sliders);
  const names = Object.keys(values);
  return autoView(spec, spec.items.map((it) => prepare(it, names, values)), values, w, h);
}

// ── build ─────────────────────────────────────────────────────────────────────
export function buildGraph(spec: GraphSpec, opts: BuildOptions): GraphModel {
  const w = opts.width, h = opts.height;
  const sliders = sliderValues(spec, opts.sliders);
  const names = Object.keys(sliders);
  const prepared = spec.items.map((it) => prepare(it, names, sliders));
  const view = opts.view ?? autoView(spec, prepared, sliders, w, h);
  const scr = (x: number, y: number) => toScreen(view, w, h, x, y);
  const spanX = view.x[1] - view.x[0];

  const items: RenderItem[] = spec.items.map((item, i) => {
    const p = prepared[i]!;
    const base: RenderItem = {
      kind: item.kind, color: item.color ?? GRAPH_PALETTE[i % GRAPH_PALETTE.length]!,
      ...("label" in item && item.label ? { label: item.label } : {}), paths: [],
    };
    if (p.kind === "error") return { ...base, error: p.error };
    switch (p.kind) {
      case "fn": case "ineq": {
        const a = Math.max(view.x[0], p.kind === "fn" && p.domain ? p.domain[0] : -Infinity);
        const b = Math.min(view.x[1], p.kind === "fn" && p.domain ? p.domain[1] : Infinity);
        if (!(b > a)) return { ...base, points: [] };
        const scope: Scope = { ...sliders, x: 0 };
        const n = Math.max(4, Math.ceil((((b - a) / spanX) * w) / 2.5));
        const runs = sampleCurve((x) => { scope.x = x; return [x, p.f(scope)]; }, a, b, n, view, w, h);
        const out: RenderItem = { ...base, paths: runsToPaths(runs, w, h), points: runs.flat() };
        if (item.kind === "fn" && item.dashed) out.dashed = true;
        if (item.kind === "ineq") {
          out.fill = ineqFill(runs, item.op === ">" || item.op === ">=", w, h);
          out.dashed = item.op === "<" || item.op === ">";
        }
        return out;
      }
      case "param": {
        const scope: Scope = { ...sliders, t: 0 };
        const runs = sampleCurve((t) => { scope.t = t; return [p.fx(scope), p.fy(scope)]; }, p.t[0], p.t[1], 300, view, w, h);
        return { ...base, paths: runsToPaths(runs, w, h), points: runs.flat() };
      }
      case "polar": {
        const scope: Scope = { ...sliders, theta: 0, t: 0 };
        const runs = sampleCurve((th) => {
          scope.theta = th; scope.t = th;
          const r = p.r(scope);
          return [r * Math.cos(th), r * Math.sin(th)];
        }, p.theta[0], p.theta[1], 360, view, w, h);
        return { ...base, paths: runsToPaths(runs, w, h), points: runs.flat() };
      }
      case "point": {
        const s = scr(p.x, p.y);
        if (!Number.isFinite(s.sx) || !Number.isFinite(s.sy)) return { ...base, error: "This point is not a finite number." };
        return { ...base, points: [{ x: p.x, y: p.y, sx: s.sx, sy: s.sy }] };
      }
      case "segment": case "vector": {
        const a = scr(p.from[0], p.from[1]), b = scr(p.to[0], p.to[1]);
        const out: RenderItem = {
          ...base,
          paths: runsToPaths([[{ x: p.from[0], y: p.from[1], ...a }, { x: p.to[0], y: p.to[1], ...b }]], w, h),
          points: [{ x: p.from[0], y: p.from[1], ...a }, { x: p.to[0], y: p.to[1], ...b }],
        };
        if (p.kind === "vector") out.fill = arrowHead(a.sx, a.sy, b.sx, b.sy);
        return out;
      }
      case "vline": {
        const s = scr(p.x, 0);
        return { ...base, paths: s.sx >= 0 && s.sx <= w ? [`M${r1(s.sx)} 0L${r1(s.sx)} ${h}`] : [] };
      }
    }
  });

  const xt = niceTicks(view.x[0], view.x[1], Math.max(2, Math.floor(w / 80)));
  const yt = niceTicks(view.y[0], view.y[1], Math.max(2, Math.floor(h / 50)));
  const xScreen = xt.values.map((v) => r1(scr(v, 0).sx));
  const yScreen = yt.values.map((v) => r1(scr(0, v).sy));
  let gridPath = "";
  for (const sx of xScreen) gridPath += `M${sx} 0L${sx} ${h}`;
  for (const sy of yScreen) gridPath += `M0 ${sy}L${w} ${sy}`;
  const o = scr(0, 0);
  return {
    width: w, height: h, view, ...(spec.title ? { title: spec.title } : {}),
    grid: spec.grid ?? true, axes: spec.axes ?? true,
    xTicks: { ...xt, screen: xScreen }, yTicks: { ...yt, screen: yScreen }, gridPath,
    axisX: r1(Math.min(h, Math.max(0, o.sy))), axisY: r1(Math.min(w, Math.max(0, o.sx))),
    axisXInView: o.sy >= 0 && o.sy <= h, axisYInView: o.sx >= 0 && o.sx <= w,
    items, sliders,
  };
}

function arrowHead(ax: number, ay: number, bx: number, by: number, size = 10): string {
  const len = Math.hypot(bx - ax, by - ay);
  if (!(len > 0)) return "";
  const ux = (bx - ax) / len, uy = (by - ay) / len;
  const s = Math.min(size, len);
  const lx = bx - ux * s - uy * s * 0.5, ly = by - uy * s + ux * s * 0.5;
  const rx = bx - ux * s + uy * s * 0.5, ry = by - uy * s - ux * s * 0.5;
  return `M${r1(bx)} ${r1(by)}L${r1(lx)} ${r1(ly)}L${r1(rx)} ${r1(ry)}Z`;
}

// ── hover ─────────────────────────────────────────────────────────────────────
export interface HoverHit { itemIndex: number; x: number; y: number; sx: number; sy: number; label: string }

/** The closest sampled curve point or point item within maxDistPx of (sx, sy). */
export function nearestPoint(model: GraphModel, sx: number, sy: number, maxDistPx = 24): HoverHit | null {
  let best: HoverHit | null = null;
  let bestD = maxDistPx * maxDistPx;
  model.items.forEach((it, i) => {
    for (const p of it.points ?? []) {
      const d = (p.sx - sx) ** 2 + (p.sy - sy) ** 2;
      if (d <= bestD) {
        bestD = d;
        const coords = `(${formatCoord(p.x, model.view.x[1] - model.view.x[0])}, ${formatCoord(p.y, model.view.y[1] - model.view.y[0])})`;
        best = { itemIndex: i, x: p.x, y: p.y, sx: p.sx, sy: p.sy, label: it.label ? `${it.label} ${coords}` : coords };
      }
    }
  });
  return best;
}
