// Data charts in chat (```chart fences, and ```graph fences / live-card graph nodes that hold chart data).
// 1. normalizeChart: the shapes models actually write → ChartSpec (the chart_create vocabulary in @hermes/protocol).
//    Mirrored in python/hermes_files/hermes_files/chartspec.py; packages/protocol/src/fixtures/chart-normalize.json
//    is the parity guard, so every rule change needs a fixture case.
// 2. buildChart: ChartSpec → a pure screen-space render model (like buildGraph), drawn by web ChartView and Expo Chart.
// No user-visible strings live here: the views pass "Other" / "Series {n}" in.
import { CHART_LIMITS, ChartSpec, chartRows as rowsOf, chartTypeOf, looksLikeChart, unwrapChart as unwrap, type ChartType } from "@hermes/protocol";
import { relaxedJson, where } from "./blocks.ts";
import { niceTicks } from "./graph.ts";

// ── normaliser ────────────────────────────────────────────────────────────────
export interface ChartOptions {
  /** Label of the merged pie slice past the 12-slice limit (default "Other"). */
  otherLabel?: string;
  /** Turns a warning into user text; the views pass their translations (default: the English below, which is also
   *  what the Python mirror and the shared fixture use). */
  say?: (w: ChartWarning) => string;
}

/** What the normaliser fixed, as a code plus values, so each app can show it in the user's language. */
export type ChartWarning =
  | { code: "unknownType"; type: string }
  | { code: "seriesCut" | "pointsCut" | "labelsCut" | "slicesMerged"; n: number }
  | { code: "pieOneSeries" | "valuesText" }
  | { code: "pointsDropped"; where: string; n: number }
  | { code: "gaps"; labels: string };

/** English warning text (the fixture's and the Python mirror's wording). */
export function chartWarningText(w: ChartWarning): string {
  switch (w.code) {
    case "unknownType": return `Unknown chart type "${w.type}", drawn as a bar chart.`;
    case "seriesCut": return `Only the first ${w.n} series are shown.`;
    case "pieOneSeries": return "A pie chart shows one series; the others were left out.";
    case "pointsDropped": return `${w.where}: ${w.n} point(s) without numbers were left out.`;
    case "pointsCut": return `Only the first ${w.n} points are shown.`;
    case "valuesText": return "Values were written as text.";
    case "gaps": return `Not a number, left as a gap: ${w.labels}.`;
    case "labelsCut": return `Only the first ${w.n} values are shown.`;
    case "slicesMerged": return `Slices past ${w.n} were merged into one.`;
  }
}
export type ChartNormalize = { ok: true; spec: ChartSpec; warnings: string[] } | { ok: false; error: string };

const LABEL_KEYS = ["label", "name", "category", "x"];
const VALUE_KEYS = ["value", "y", "count", "amount", "total"];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const NUM_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i;

/** "2,794,356", "2 794 356", "12.5%", "$1,200" → numbers. Returns undefined when it is not a number. */
function parseNumber(v: unknown, textSeen: { v: boolean }): number | null | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (v === null) return null;
  if (typeof v !== "string") return undefined;
  const s = v.trim().replace(/[\s  ,]/g, "").replace(/^([-+]?)[$€£¥₹]/, "$1").replace(/%$/, "");
  const n = NUM_RE.test(s) ? Number(s) : NaN;
  if (!Number.isFinite(n)) return undefined;
  textSeen.v = true;
  return n;
}

/**
 * Lenient model input → a valid ChartSpec plus warnings. Returns null when the data is not chart-shaped at all (so a
 * graph error stays a graph error), `{ok:false}` with a friendly "where: message" when it is a chart that can't be drawn.
 */
export function normalizeChart(data: unknown, opts: ChartOptions = {}): ChartNormalize | null {
  if (!looksLikeChart(data)) return null;
  const d = unwrap(data) as Obj;
  const warnings: string[] = [];
  const say = opts.say ?? chartWarningText;
  const warn = (w: ChartWarning) => warnings.push(say(w));
  const text = { v: false };
  const { raw: t0, type: known } = chartTypeOf(d);
  let type: ChartType = known ?? "bar";
  if (t0 != null && !known) warn({ code: "unknownType", type: t0 });

  let labels: string[] | null = Array.isArray(d.labels) ? (d.labels as unknown[]).map((l) => String(l ?? "")) : null;
  type RawSeries = { name?: unknown; values?: unknown[]; x?: unknown[]; y?: unknown[]; color?: unknown };
  let raw: RawSeries[] = [];

  const rows = rowsOf(d);
  if (Array.isArray(d.series)) {
    const arr = d.series as unknown[];
    if (arr.every((v) => !isObj(v))) raw = [{ name: d.name, values: arr }];
    else raw = arr.filter(isObj).map((s) => ({ name: s.name ?? s.label, values: (s.values ?? s.data) as unknown[] | undefined, x: s.x as unknown[] | undefined, y: s.y as unknown[] | undefined, color: s.color }));
  } else if (isObj(d.series)) {
    raw = Object.entries(d.series).map(([name, v]) => ({ name, values: Array.isArray(v) ? v : [] }));
  } else if (Array.isArray(d.datasets)) {
    raw = (d.datasets as unknown[]).filter(isObj).map((s) => ({ name: s.label ?? s.name, values: (s.data ?? s.values) as unknown[] | undefined, color: typeof s.borderColor === "string" ? s.borderColor : undefined }));
  } else if (Array.isArray(d.values)) {
    raw = [{ name: d.name, values: d.values as unknown[] }];
  } else if (!rows && Array.isArray(d.x) && Array.isArray(d.y) && t0 == null) {
    type = "scatter";
    raw = [{ name: d.name, x: d.x as unknown[], y: d.y as unknown[] }];
  } else if (rows) {
    // label|name|category|x, else the row's first text field that is not a number ({city:"Toronto", pop:"2,794,356"}).
    const labelKey = (r: Obj) => LABEL_KEYS.find((k) => k in r && (type !== "scatter" || k !== "x"))
      ?? Object.keys(r).find((k) => !VALUE_KEYS.includes(k) && typeof r[k] === "string" && (r[k] as string).trim() !== "" && parseNumber(r[k], { v: false }) === undefined);
    if (type === "scatter") {
      raw = [{ name: d.name, x: rows.map((r) => r.x), y: rows.map((r) => r.y) }];
    } else if (rows.some((r) => VALUE_KEYS.some((k) => k in r))) {
      labels = rows.map((r, i) => { const k = labelKey(r); return k ? String(r[k] ?? "") : String(i + 1); });
      raw = [{ name: d.name, values: rows.map((r) => { const k = VALUE_KEYS.find((vk) => vk in r); return k ? r[k] : null; }) }];
    } else {
      labels = rows.map((r, i) => { const k = labelKey(r); return k ? String(r[k] ?? "") : String(i + 1); });
      const keys: string[] = [];
      for (const r of rows) {
        const lk = labelKey(r);
        for (const [k, v] of Object.entries(r)) {
          if (k === lk || keys.includes(k)) continue;
          if (typeof v === "number" || (typeof v === "string" && parseNumber(v, { v: false }) != null)) keys.push(k);
        }
      }
      raw = keys.map((k) => ({ name: k, values: rows.map((r) => (k in r ? r[k] : null)) }));
    }
  }
  if (!raw.length) return { ok: false, error: "series: This chart needs labels and series (or rows of label and value)." };

  // Limits are cut, never failed.
  if (raw.length > CHART_LIMITS.series) {
    warn({ code: "seriesCut", n: CHART_LIMITS.series });
    raw = raw.slice(0, CHART_LIMITS.series);
  }
  if (type === "pie" && raw.length > 1) {
    warn({ code: "pieOneSeries" });
    raw = raw.slice(0, 1);
  }
  if (type === "histogram") raw = raw.slice(0, 1);

  const gaps: string[] = [];
  const series: ChartSpec["series"] = raw.map((s, i) => {
    const out: ChartSpec["series"][number] = {};
    if (s.name != null && s.name !== "") out.name = clip(String(s.name), 80);
    if (type === "scatter") {
      const xs: number[] = [], ys: number[] = [];
      const xr = Array.isArray(s.x) ? s.x : [], yr = Array.isArray(s.y) ? s.y : [];
      let dropped = 0;
      for (let j = 0; j < Math.min(xr.length, yr.length); j++) {
        const x = parseNumber(xr[j], text), y = parseNumber(yr[j], text);
        if (x == null || y == null) { dropped++; continue; }
        xs.push(x); ys.push(y);
      }
      if (dropped) warn({ code: "pointsDropped", where: where(["series", i], "chart"), n: dropped });
      if (xs.length > CHART_LIMITS.points) warn({ code: "pointsCut", n: CHART_LIMITS.points });
      out.x = xs.slice(0, CHART_LIMITS.points);
      out.y = ys.slice(0, CHART_LIMITS.points);
    } else {
      out.values = (Array.isArray(s.values) ? s.values : []).map((v, j) => {
        const n = parseNumber(v, text);
        if (n === undefined) { gaps.push(labels?.[j] ?? String(j + 1)); return null; }
        return n;
      });
    }
    if (typeof s.color === "string" && s.color.length <= 32) out.color = s.color;
    return out;
  });
  if (text.v) warn({ code: "valuesText" });
  if (gaps.length) warn({ code: "gaps", labels: `${gaps.slice(0, 5).join(", ")}${gaps.length > 5 ? "…" : ""}` });

  if (type === "histogram") {
    // Raw numbers of one series: no labels, gaps dropped.
    const vals = (series[0]?.values ?? []).filter((v): v is number => v != null);
    if (vals.length > CHART_LIMITS.values) warn({ code: "labelsCut", n: CHART_LIMITS.values });
    series.length = 1;
    series[0]!.values = vals.slice(0, CHART_LIMITS.values);
    labels = null;
  } else if (type !== "scatter") {
    // Length mismatch: number missing labels, pad short series.
    let n = Math.max(labels?.length ?? 0, ...series.map((s) => s.values!.length));
    const ls = (labels ?? []).slice();
    for (let i = ls.length; i < n; i++) ls.push(String(i + 1));
    if (n > CHART_LIMITS.labels) {
      warn({ code: "labelsCut", n: CHART_LIMITS.labels });
      n = CHART_LIMITS.labels;
    }
    labels = ls.slice(0, n).map((l) => clip(l, 60));
    for (const s of series) s.values = [...s.values!, ...Array<null>(Math.max(0, n - s.values!.length)).fill(null)].slice(0, n);
    if (type === "pie" && n > CHART_LIMITS.pieSlices) {
      const keep = CHART_LIMITS.pieSlices - 1;
      const vals = series[0]!.values!;
      const rest = vals.slice(keep).reduce<number>((a, v) => a + (v ?? 0), 0);
      series[0]!.values = [...vals.slice(0, keep), rest];
      labels = [...labels.slice(0, keep), clip(opts.otherLabel ?? "Other", 60)];
      warn({ code: "slicesMerged", n: keep });
    }
  }

  const spec: Obj = { version: 1, type };
  const str = (k: string, aliases: string[], max: number) => {
    for (const a of [k, ...aliases]) if (typeof d[a] === "string" && (d[a] as string).trim()) { spec[k] = clip((d[a] as string).trim(), max); return; }
  };
  str("title", [], 120);
  if (type !== "scatter" && type !== "histogram") spec.labels = labels;
  spec.series = series;
  str("x_label", ["xLabel", "x_axis", "xAxisLabel"], 80);
  str("y_label", ["yLabel", "y_axis", "yAxisLabel"], 80);
  if (typeof d.stacked === "boolean") spec.stacked = d.stacked;
  str("unit", ["units"], 16);
  str("caption", ["source", "note"], 200);
  if (type === "histogram") {
    const b = Number(d.bins ?? d.bin_count ?? d.binCount);
    if (Number.isFinite(b) && b >= 2) spec.bins = Math.min(CHART_LIMITS.bins, Math.round(b));
  }

  const r = ChartSpec.safeParse(spec);
  if (!r.success) {
    const issue = r.error.issues[0]!;
    return { ok: false, error: `${where(issue.path, "chart")}: ${issue.message}` };
  }
  return { ok: true, spec: r.data, warnings };
}

/** A ```chart fence body → a chart, or a friendly error (never throws). */
export function parseChartSpec(body: string, opts: ChartOptions = {}):
  { ok: true; kind: "chart"; spec: ChartSpec; warnings: string[] } | { ok: false; error: string } {
  const j = relaxedJson(body, "chart");
  if (!j.ok) return j;
  const r = normalizeChart(j.data, opts);
  if (!r) return { ok: false, error: "This chart needs labels and series (or rows of label and value)." };
  return r.ok ? { ...r, kind: "chart" } : r;
}

// ── series colours ────────────────────────────────────────────────────────────
const CSS_COLOR_NAMES = new Set("aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(" "));
const COLOR_FN = /^(?:rgb|hsl)a?\([-+0-9.%\s,/deg]+\)$/i;
const COLOR_HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** A series colour a renderer without CSS (react-native-svg) can paint: hex, rgb()/hsl() or a CSS colour name.
 *  Anything else ("accent", "primary") is null and the palette is used. */
export function chartColor(c: string | undefined | null): string | null {
  if (!c) return null;
  const v = c.trim();
  return COLOR_HEX.test(v) || COLOR_FN.test(v) || CSS_COLOR_NAMES.has(v.toLowerCase()) ? v : null;
}

// ── number format ─────────────────────────────────────────────────────────────
export interface ChartNumberFormat { full: (v: number) => string; compact: (v: number) => string }

/** Locale number formats for ticks (compact: 2.8M) and tooltips (full: 2,794,356). Falls back to k/M/B when the
 *  engine lacks compact notation (Hermes on older Android). */
export function chartNumberFormat(locale?: string): ChartNumberFormat {
  let fullNf: Intl.NumberFormat | null = null;
  try { fullNf = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }); } catch { /* bad locale */ }
  const full = (v: number) => (fullNf ? fullNf.format(v) : String(Number(v.toFixed(2))));
  let compactNf: Intl.NumberFormat | null = null;
  try {
    const nf = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
    if (nf.format(1234567).length < full(1234567).length) compactNf = nf;
  } catch { /* unsupported */ }
  const compact = (v: number) => {
    if (compactNf) return compactNf.format(v);
    const a = Math.abs(v);
    const [d, suffix] = a >= 1e12 ? [1e12, "T"] : a >= 1e9 ? [1e9, "B"] : a >= 1e6 ? [1e6, "M"] : a >= 1e3 ? [1e3, "k"] : [1, ""];
    if (d === 1) return full(v);
    const n = v / d;
    let s: string;
    try { s = n.toLocaleString(locale, { maximumFractionDigits: 1 }); } catch { s = String(Number(n.toFixed(1))); }
    return s + suffix;
  };
  return { full, compact };
}

// ── unit ──────────────────────────────────────────────────────────────────────
const PREFIX_UNITS = new Set(["$", "€", "£", "¥", "₹"]);

/** Puts the spec's unit on a formatted number: "$", "€", "£", "¥" in front ("$1,200", "-$5"), anything else after
 *  ("12%", "35 ms", "5 kg"; "$M" is a currency symbol plus a suffix: "$12M"). */
export function chartUnitFormat(unit: string | undefined, fmt: (v: number) => string): (v: number) => string {
  const u = unit?.trim();
  if (!u) return fmt;
  const lead = [...u][0]!;
  if (PREFIX_UNITS.has(lead)) {
    const rest = u.slice(lead.length);
    return (v) => `${v < 0 ? "-" : ""}${lead}${fmt(Math.abs(v))}${rest}`;
  }
  const sep = /^[\p{L}]/u.test(u) ? " " : "";
  return (v) => `${fmt(v)}${sep}${u}`;
}

// ── histogram ─────────────────────────────────────────────────────────────────
export interface HistogramBins { edges: number[]; counts: number[]; total: number }

/** Buckets raw numbers: `bins` equal-width bins when given (2 to 30), else a "nice" width from Sturges' rule (3 to 30
 *  bins). The last bin includes its upper edge. */
export function histogramBins(values: readonly (number | null | undefined)[], bins?: number): HistogramBins {
  const vals = finite(values as (number | null | undefined)[]);
  if (!vals.length) return { edges: [0, 1], counts: [0], total: 0 };
  let mn = Math.min(...vals), mx = Math.max(...vals);
  if (mn === mx) { mn -= 0.5; mx += 0.5; }
  let edges: number[] = [];
  const equal = (k: number) => Array.from({ length: k + 1 }, (_, i) => (i === k ? mx : mn + ((mx - mn) * i) / k));
  if (bins && bins >= 1) edges = equal(Math.min(CHART_LIMITS.bins, Math.max(1, Math.round(bins))));
  else {
    const k = Math.min(CHART_LIMITS.bins, Math.max(3, Math.ceil(Math.log2(vals.length) + 1)));
    const t = niceTicks(mn, mx, k + 1);
    if (t.step > 0) {
      const lo = Math.floor(mn / t.step + 1e-9), hi = Math.ceil(mx / t.step - 1e-9);
      const count = hi - lo;
      if (count >= 3 && count <= CHART_LIMITS.bins) edges = Array.from({ length: count + 1 }, (_, i) => Number(((lo + i) * t.step).toPrecision(12)));
    }
    if (!edges.length) edges = equal(k);
  }
  const nb = edges.length - 1;
  const counts = new Array<number>(nb).fill(0);
  const lo = edges[0]!, hi = edges[nb]!;
  for (const v of vals) {
    if (v < lo || v > hi) continue;
    let i = Math.min(nb - 1, Math.floor(((v - lo) / (hi - lo)) * nb));
    // Guard float drift at the edges.
    while (i > 0 && v < edges[i]!) i--;
    while (i < nb - 1 && v >= edges[i + 1]!) i++;
    counts[i]!++;
  }
  return { edges, counts, total: vals.length };
}

/** "10–20" per bin (en dash; unit applied to both ends). */
export function histogramLabels(h: HistogramBins, fmt: (v: number) => string): string[] {
  return h.counts.map((_, i) => `${fmt(h.edges[i]!)}–${fmt(h.edges[i + 1]!)}`);
}

const histogramOf = (spec: ChartSpec) => histogramBins(spec.series[0]?.values ?? [], spec.bins);

// ── render model ──────────────────────────────────────────────────────────────
export interface ChartRect { x: number; y: number; w: number; h: number }
export interface ChartTick { value: number; label: string; /** Screen position along the value (or numeric x) axis. */ pos: number }
export interface CategoryLabel { index: number; text: string; x: number; y: number; anchor: "start" | "middle" | "end"; rotate: number }
export interface ChartBar { series: number; index: number; d: string; x: number; y: number; w: number; h: number }
export interface ChartBand { index: number; /** Start/end along the category axis (x for vertical charts, y for barh). */ x0: number; x1: number; center: number }
export interface ChartSlice { index: number; a0: number; a1: number; d: string; share: number }
export interface ChartDot { series: number; index: number; cx: number; cy: number }
export interface ChartModel {
  type: ChartType; width: number; height: number; plot: ChartRect;
  horizontal: boolean;
  valueTicks: ChartTick[];
  /** Numeric x ticks (scatter only). */
  xTicks: ChartTick[];
  /** Screen position of value 0 on the value axis, or null when 0 is outside the range. */
  zero: number | null;
  categoryLabels: CategoryLabel[];
  bars: ChartBar[];
  lines: { series: number; d: string }[];
  areas: { series: number; d: string }[];
  dots: ChartDot[];
  /** Every data point (line, area, scatter), for hover markers. */
  points: ChartDot[];
  bands: ChartBand[];
  slices: ChartSlice[];
  pie: { cx: number; cy: number; r0: number; r1: number; total: number } | null;
  /** Gutters left of and under the plot (x_label sits under the chart, y_label rotated on the left, as in
   *  chart_create files). */
  labelGutter: { left: number; bottom: number };
}
export interface ChartBuildOptions {
  width: number; height: number;
  format?: (v: number) => string;
  compact?: (v: number) => string;
}

const CHAR_W = 6.6;
const r2 = (v: number) => Math.round(v * 100) / 100;
const finite = (vs: (number | null | undefined)[]) => vs.filter((v): v is number => typeof v === "number" && Number.isFinite(v));

/** A bar with its value end rounded (r px) and a square base. dir = the direction the bar grows. */
export function roundedBar(x: number, y: number, w: number, h: number, r: number, dir: "up" | "down" | "right" | "left"): string {
  if (!(w > 0) || !(h > 0)) return "";
  const rr = Math.max(0, Math.min(r, dir === "up" || dir === "down" ? Math.min(w / 2, h) : Math.min(h / 2, w)));
  const R = r2(rr);
  const X = r2(x), Y = r2(y), X1 = r2(x + w), Y1 = r2(y + h);
  if (!R) return `M${X} ${Y}H${X1}V${Y1}H${X}Z`;
  switch (dir) {
    case "up": return `M${X} ${Y1}V${r2(y + rr)}A${R} ${R} 0 0 1 ${r2(x + rr)} ${Y}H${r2(x + w - rr)}A${R} ${R} 0 0 1 ${X1} ${r2(y + rr)}V${Y1}Z`;
    case "down": return `M${X} ${Y}V${r2(y + h - rr)}A${R} ${R} 0 0 0 ${r2(x + rr)} ${Y1}H${r2(x + w - rr)}A${R} ${R} 0 0 0 ${X1} ${r2(y + h - rr)}V${Y}Z`;
    case "right": return `M${X} ${Y}H${r2(x + w - rr)}A${R} ${R} 0 0 1 ${X1} ${r2(y + rr)}V${r2(y + h - rr)}A${R} ${R} 0 0 1 ${r2(x + w - rr)} ${Y1}H${X}Z`;
    case "left": return `M${X1} ${Y}H${r2(x + rr)}A${R} ${R} 0 0 0 ${X} ${r2(y + rr)}V${r2(y + h - rr)}A${R} ${R} 0 0 0 ${r2(x + rr)} ${Y1}H${X1}Z`;
  }
}

/** A ring segment (donut slice): angles in radians clockwise from 12 o'clock. */
export function arcPath(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number): string {
  if (a1 - a0 >= Math.PI * 2 - 1e-6) {
    // A full ring: two halves (one SVG arc can't close on itself).
    const mid = a0 + Math.PI;
    return `${arcPath(cx, cy, r0, r1, a0, mid)}${arcPath(cx, cy, r0, r1, mid, a1)}`;
  }
  const pt = (r: number, a: number) => `${r2(cx + r * Math.sin(a))} ${r2(cy - r * Math.cos(a))}`;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const outer = `M${pt(r1, a0)}A${r2(r1)} ${r2(r1)} 0 ${large} 1 ${pt(r1, a1)}`;
  if (r0 <= 0) return `${outer}L${r2(cx)} ${r2(cy)}Z`;
  return `${outer}L${pt(r0, a1)}A${r2(r0)} ${r2(r0)} 0 ${large} 0 ${pt(r0, a0)}Z`;
}

/** Value range per chart type (bars always start at 0, lines pad 6 %), widened to whole tick steps. */
function valueScale(spec: ChartSpec, maxTicks: number): { lo: number; hi: number; ticks: number[] } {
  const stacked = !!spec.stacked && spec.series.length > 1 && (spec.type === "bar" || spec.type === "barh" || spec.type === "area");
  let vals: number[];
  if (spec.type === "scatter") vals = spec.series.flatMap((s) => s.y ?? []);
  else if (stacked) {
    const n = spec.labels?.length ?? 0;
    vals = [];
    for (let i = 0; i < n; i++) {
      let pos = 0, neg = 0;
      for (const s of spec.series) { const v = s.values?.[i]; if (v != null) { if (v >= 0) pos += v; else neg += v; } }
      vals.push(pos, neg);
    }
  } else vals = finite(spec.series.flatMap((s) => s.values ?? []));
  let lo: number, hi: number;
  if (!vals.length) { lo = 0; hi = 1; } else {
    const mn = Math.min(...vals), mx = Math.max(...vals);
    if (spec.type === "line" || spec.type === "scatter") {
      const pad = (mx - mn) * 0.06;
      lo = mn - pad; hi = mx + pad;
      if (mn >= 0 && mn <= 0.25 * mx) lo = 0;
    } else { lo = Math.min(0, mn); hi = Math.max(0, mx); }
    if (!(hi > lo)) { const span = Math.max(1, Math.abs(mn) * 0.1); lo = mn === 0 ? 0 : mn - span; hi = mn === 0 ? 1 : mn + span; }
  }
  const t = niceTicks(lo, hi, maxTicks);
  if (!t.step) return { lo, hi, ticks: [lo, hi] };
  const nlo = Math.floor(lo / t.step + 1e-9) * t.step, nhi = Math.ceil(hi / t.step - 1e-9) * t.step;
  const ticks = niceTicks(nlo, nhi, maxTicks).values;
  return { lo: Math.min(nlo, ticks[0] ?? nlo), hi: Math.max(nhi, ticks[ticks.length - 1] ?? nhi), ticks };
}

/** ChartSpec → pure screen-space geometry (no React): marks, ticks, labels and hit bands. */
export function buildChart(spec: ChartSpec, opts: ChartBuildOptions): ChartModel {
  const nf0 = (opts.format && opts.compact) ? null : chartNumberFormat("en");
  const fmt0 = opts.format ?? nf0!.full;
  const compact0 = opts.compact ?? nf0!.compact;
  if (spec.type === "histogram") {
    // Counts per bin drawn as adjacent bars; the unit belongs to the bin ranges, not to the counts.
    const h = histogramOf(spec);
    const edge = chartUnitFormat(spec.unit, (v) => (Math.abs(v) >= 1000 ? compact0(v) : fmt0(v)));
    const bar: ChartSpec = { version: 1, type: "bar", labels: histogramLabels(h, edge), series: [{ values: h.counts }] };
    if (spec.x_label) bar.x_label = spec.x_label;
    if (spec.y_label) bar.y_label = spec.y_label;
    return { ...buildChartInner(bar, opts, fmt0, compact0, true), type: "histogram" };
  }
  const u = (f: (v: number) => string) => chartUnitFormat(spec.unit, f);
  return buildChartInner(spec, opts, fmt0, compact0, false, u);
}

function buildChartInner(spec: ChartSpec, opts: ChartBuildOptions, full: (v: number) => string, compact: (v: number) => string, adjacent: boolean, unitOf: (f: (v: number) => string) => (v: number) => string = (f) => f): ChartModel {
  const { width, height } = opts;
  const tickLabel = (v: number) => (Math.abs(v) >= 1000 ? compact(v) : full(v));
  const valueTickLabel = unitOf(tickLabel);
  const type = spec.type;
  const horizontal = type === "barh";
  const labels = spec.labels ?? [];
  const n = labels.length;
  const base: ChartModel = {
    type, width, height, plot: { x: 0, y: 0, w: width, h: height }, horizontal, valueTicks: [], xTicks: [], zero: null,
    categoryLabels: [], bars: [], lines: [], areas: [], dots: [], points: [], bands: [], slices: [], pie: null,
    labelGutter: { left: 0, bottom: 0 },
  };

  if (type === "pie") {
    const vals = (spec.series[0]?.values ?? []).map((v) => Math.max(0, v ?? 0));
    const total = vals.reduce((a, v) => a + v, 0);
    const r1 = Math.max(10, Math.min(width, height) / 2 - 6);
    const r0 = r1 * 0.62;
    const cx = width / 2, cy = height / 2;
    let a = 0;
    const slices: ChartSlice[] = [];
    vals.forEach((v, index) => {
      if (!(v > 0) || !(total > 0)) return;
      const span = (v / total) * Math.PI * 2;
      const a0 = a, a1 = a + span;
      a = a1;
      const gap = vals.filter((x) => x > 0).length > 1 ? Math.min(span / 4, 0.75 / ((r0 + r1) / 2)) : 0; // 1.5 px gap in total
      slices.push({ index, a0, a1, d: arcPath(cx, cy, r0, r1, a0 + gap, a1 - gap), share: v / total });
    });
    return { ...base, slices, pie: { cx, cy, r0, r1, total } };
  }

  const fontH = 11;
  // Value ticks from a provisional plot size; gutters from their labels.
  const provisionalLen = horizontal ? width - 80 : height - 38;
  const sc = valueScale(spec, Math.max(2, Math.floor(provisionalLen / (horizontal ? 90 : 64))));
  const valueLabels = sc.ticks.map(valueTickLabel);
  const top = 12, right = 8 + (horizontal ? Math.max(0, ((valueLabels[valueLabels.length - 1] ?? "").length * CHAR_W) / 2 - 8) : 0);
  const yTitle = spec.y_label ? 16 : 0, xTitle = spec.x_label ? 16 : 0;

  let left: number, bottom: number;
  let catRot = 0, catEvery = 1, catMaxChars = 60;
  let xTickVals: number[] = [], xlo = 0, xhi = 1;
  if (horizontal) {
    const widest = Math.max(0, ...labels.map((l) => l.length)) * CHAR_W;
    const cap = width * 0.4;
    catMaxChars = widest > cap ? Math.max(3, Math.floor((cap - 10) / CHAR_W)) : 60;
    left = Math.max(28, Math.min(cap, widest + 10)) + yTitle;
    bottom = 22 + xTitle;
  } else {
    left = Math.max(28, Math.max(...valueLabels.map((l) => l.length)) * CHAR_W + 10) + yTitle;
    if (type === "scatter") {
      const xs = spec.series.flatMap((s) => s.x ?? []);
      const mn = xs.length ? Math.min(...xs) : 0, mx = xs.length ? Math.max(...xs) : 1;
      const pad = (mx - mn) * 0.06 || 1;
      const t = niceTicks(mn - pad, mx + pad, Math.max(2, Math.floor((width - left) / 80)));
      xTickVals = t.values; xlo = mn - pad; xhi = mx + pad;
      bottom = 22 + xTitle;
    } else {
      const plotW = width - left - 8;
      const bandW = plotW / Math.max(1, n);
      const sum = labels.reduce((a, l) => a + l.length * CHAR_W + 8, 0);
      if (sum <= plotW) bottom = 22;
      else {
        catRot = -35;
        catMaxChars = 16;
        const longest = Math.min(catMaxChars, Math.max(...labels.map((l) => l.length))) * CHAR_W;
        bottom = Math.min(90, longest * Math.sin((35 * Math.PI) / 180) + 22);
        catEvery = Math.max(1, Math.ceil(18 / bandW));
      }
      bottom += xTitle;
    }
  }
  const plot: ChartRect = { x: left, y: top, w: Math.max(10, width - left - right), h: Math.max(10, height - top - bottom) };
  const span = sc.hi - sc.lo || 1;
  const vpos = (v: number) => (horizontal ? plot.x + ((v - sc.lo) / span) * plot.w : plot.y + plot.h - ((v - sc.lo) / span) * plot.h);
  const valueTicks = sc.ticks.map((v, i) => ({ value: v, label: valueLabels[i]!, pos: r2(vpos(v)) }));
  const zero = sc.lo <= 0 && sc.hi >= 0 ? r2(vpos(0)) : null;
  const baseline = zero ?? (horizontal ? plot.x : plot.y + plot.h);

  if (type === "scatter") {
    const xspan = xhi - xlo || 1;
    const xpos = (x: number) => plot.x + ((x - xlo) / xspan) * plot.w;
    const xTicks = xTickVals.map((v) => ({ value: v, label: tickLabel(v), pos: r2(xpos(v)) }));
    const dots: ChartDot[] = [];
    spec.series.forEach((s, si) => (s.x ?? []).forEach((x, i) => dots.push({ series: si, index: i, cx: r2(xpos(x)), cy: r2(vpos(s.y![i]!)) })));
    return { ...base, plot, valueTicks, xTicks, zero, dots, points: dots, labelGutter: { left, bottom } };
  }

  // Category bands.
  const catLen = horizontal ? plot.h : plot.w;
  const catStart = horizontal ? plot.y : plot.x;
  const bandW = catLen / Math.max(1, n);
  const bands: ChartBand[] = labels.map((_, index) => ({ index, x0: r2(catStart + index * bandW), x1: r2(catStart + (index + 1) * bandW), center: r2(catStart + (index + 0.5) * bandW) }));
  const categoryLabels: CategoryLabel[] = [];
  labels.forEach((l, index) => {
    if (index % catEvery) return;
    const text = clip(l, catMaxChars);
    const c = bands[index]!.center;
    if (horizontal) categoryLabels.push({ index, text, x: r2(plot.x - 8), y: r2(c + 4), anchor: "end", rotate: 0 });
    else if (catRot) categoryLabels.push({ index, text, x: r2(c + 3), y: r2(plot.y + plot.h + 12), anchor: "end", rotate: catRot });
    else categoryLabels.push({ index, text, x: c, y: r2(plot.y + plot.h + 16), anchor: "middle", rotate: 0 });
  });

  const model: ChartModel = { ...base, plot, valueTicks, zero, categoryLabels, bands, labelGutter: { left, bottom } };
  const stacked = !!spec.stacked && spec.series.length > 1;

  if (type === "bar" || type === "barh") {
    const k = stacked ? 1 : spec.series.length;
    const group = adjacent ? Math.max(1, bandW - 1.5) : Math.min(bandW * 0.78, 64 * k + 2 * (k - 1));
    const barW = Math.max(1, (group - 2 * (k - 1)) / k);
    const posBase = new Array<number>(n).fill(0), negBase = new Array<number>(n).fill(0);
    // Outermost stacked segment per side (only that one is rounded).
    const lastPos = new Array<number>(n).fill(-1), lastNeg = new Array<number>(n).fill(-1);
    if (stacked) spec.series.forEach((s, si) => s.values?.forEach((v, i) => { if (v != null && v > 0) lastPos[i] = si; else if (v != null && v < 0) lastNeg[i] = si; }));
    spec.series.forEach((s, si) => {
      (s.values ?? []).forEach((v, i) => {
        if (v == null || i >= n) return;
        const from = stacked ? (v >= 0 ? posBase[i]! : negBase[i]!) : 0;
        const to = from + v;
        if (stacked) { if (v >= 0) posBase[i] = to; else negBase[i] = to; }
        const a = vpos(from), b = vpos(to);
        const lo = Math.min(a, b), len = Math.abs(b - a);
        const off = bands[i]!.center - group / 2 + (stacked ? 0 : si * (barW + 2));
        const round = stacked ? (v >= 0 ? lastPos[i] === si : lastNeg[i] === si) : true;
        const r = round ? 4 : 0;
        const dir = horizontal ? (v >= 0 ? "right" : "left") : (v >= 0 ? "up" : "down");
        const bar = horizontal ? { x: lo, y: off, w: len, h: barW } : { x: off, y: lo, w: barW, h: len };
        model.bars.push({ series: si, index: i, ...mapR(bar), d: roundedBar(bar.x, bar.y, bar.w, bar.h, r, dir) });
      });
    });
    return model;
  }

  // line / area
  const stack = new Array<number>(n).fill(0);
  spec.series.forEach((s, si) => {
    const vals = (s.values ?? []).slice(0, n);
    const lower = stack.slice();
    const top = vals.map((v, i) => (v == null ? null : stacked && type === "area" ? lower[i]! + v : v));
    if (stacked && type === "area") vals.forEach((v, i) => { stack[i] = lower[i]! + (v ?? 0); });
    let d = "", fill = "";
    let seg: { x: number; y: number; i: number }[] = [];
    const flush = () => {
      if (!seg.length) return;
      d += seg.map((p, j) => `${j ? "L" : "M"}${r2(p.x)} ${r2(p.y)}`).join("");
      if (type === "area") {
        const back = seg.slice().reverse().map((p) => `L${r2(p.x)} ${r2(stacked ? vpos(lower[p.i]!) : baseline)}`).join("");
        fill += `${seg.map((p, j) => `${j ? "L" : "M"}${r2(p.x)} ${r2(p.y)}`).join("")}${back}Z`;
      }
      seg = [];
    };
    top.forEach((v, i) => {
      if (v == null) { flush(); return; }
      const p = { x: bands[i]!.center, y: vpos(v), i };
      seg.push(p);
      model.points.push({ series: si, index: i, cx: r2(p.x), cy: r2(p.y) });
    });
    flush();
    model.lines.push({ series: si, d });
    if (type === "area") model.areas.push({ series: si, d: fill });
  });
  if (n <= 24) model.dots = model.points.slice();
  return model;
}
const mapR = (b: { x: number; y: number; w: number; h: number }) => ({ x: r2(b.x), y: r2(b.y), w: r2(b.w), h: r2(b.h) });

// ── interaction ───────────────────────────────────────────────────────────────
export interface ChartHit { index: number; series?: number }

/** What is under the pointer: the category band (x for vertical, y for barh), a pie slice, or the nearest scatter
 *  point within 18 px. */
export function chartHit(model: ChartModel, sx: number, sy: number): ChartHit | null {
  if (model.type === "pie") {
    const p = model.pie;
    if (!p) return null;
    const dx = sx - p.cx, dy = sy - p.cy;
    const r = Math.hypot(dx, dy);
    if (r < p.r0 * 0.8 || r > p.r1 + 6) return null;
    let a = Math.atan2(dx, -dy);
    if (a < 0) a += Math.PI * 2;
    const s = model.slices.find((x) => a >= x.a0 && a < x.a1);
    return s ? { index: s.index } : null;
  }
  if (model.type === "scatter") {
    let best: ChartDot | null = null, bd = 18;
    for (const d of model.dots) { const dist = Math.hypot(d.cx - sx, d.cy - sy); if (dist <= bd) { bd = dist; best = d; } }
    return best ? { index: best.index, series: best.series } : null;
  }
  if (sx < 0 || sy < 0 || sx > model.width || sy > model.height) return null;
  const c = model.horizontal ? sy : sx;
  const b = model.bands.find((x) => c >= x.x0 && c < x.x1);
  return b ? { index: b.index } : null;
}

export interface TooltipRow { series: number; /** Palette index for the dot (the slice for pies). */ color: number; name: string; value: number; text: string }
export interface ChartTooltip { title: string; rows: TooltipRow[]; total?: string }
export interface ChartTextOptions { seriesName?: (n: number) => string; /** Name of the count column / tooltip row of a histogram (default "Count"). */ countName?: string; /** Number format without the unit, for scatter x values (the unit belongs to y). */ plain?: (v: number) => string }

const seriesLabel = (spec: ChartSpec, i: number, o: ChartTextOptions) => spec.series[i]?.name ?? (o.seriesName ? o.seriesName(i + 1) : `${i + 1}`);

/** Tooltip content for a hit: the label, one row per series (name and full value) and the total when stacked. */
export function tooltipRows(spec: ChartSpec, hit: ChartHit, format: (v: number) => string, o: ChartTextOptions = {}): ChartTooltip {
  const labels = spec.labels ?? [];
  if (spec.type === "scatter") {
    const si = hit.series ?? 0, s = spec.series[si];
    const x = s?.x?.[hit.index] ?? 0, y = s?.y?.[hit.index] ?? 0;
    return {
      title: spec.series.length > 1 ? seriesLabel(spec, si, o) : (spec.title ?? seriesLabel(spec, si, o)),
      rows: [
        { series: si, color: si, name: spec.x_label ?? "x", value: x, text: (o.plain ?? format)(x) },
        { series: si, color: si, name: spec.y_label ?? "y", value: y, text: format(y) },
      ],
    };
  }
  if (spec.type === "histogram") {
    const h = histogramOf(spec);
    const c = h.counts[hit.index] ?? 0;
    return { title: histogramLabels(h, format)[hit.index] ?? "", rows: [{ series: 0, color: 0, name: o.countName ?? "Count", value: c, text: String(c) }] };
  }
  const title = labels[hit.index] ?? String(hit.index + 1);
  if (spec.type === "pie") {
    const v = spec.series[0]?.values?.[hit.index] ?? 0;
    return { title, rows: [{ series: 0, color: hit.index, name: spec.series[0]?.name ?? spec.y_label ?? "", value: v, text: format(v) }] };
  }
  const multi = spec.series.length > 1;
  const rows: TooltipRow[] = [];
  spec.series.forEach((s, i) => {
    const v = s.values?.[hit.index];
    if (v == null) return;
    rows.push({ series: i, color: i, name: multi ? seriesLabel(spec, i, o) : (s.name ?? spec.y_label ?? ""), value: v, text: format(v) });
  });
  const total = spec.stacked && multi && rows.length ? format(rows.reduce((a, r) => a + r.value, 0)) : undefined;
  return total === undefined ? { title, rows } : { title, rows, total };
}

/** Plain text of a tooltip (for aria-live). */
export const tooltipText = (t: ChartTooltip, totalLabel = "Total") =>
  [t.title, ...t.rows.map((r) => (r.name ? `${r.name}: ${r.text}` : r.text)), ...(t.total ? [`${totalLabel}: ${t.total}`] : [])].join(", ");

export interface ChartLegendItem { index: number; label: string; /** Palette index. */ color: number; /** Pie only: 0..1. */ share?: number }

/** Legend rows: one per series (none for a single-series bar/line/area chart), or one per slice for a pie. */
export function chartLegend(spec: ChartSpec, o: ChartTextOptions = {}): ChartLegendItem[] {
  if (spec.type === "pie") {
    const vals = (spec.series[0]?.values ?? []).map((v) => Math.max(0, v ?? 0));
    const total = vals.reduce((a, v) => a + v, 0) || 1;
    return (spec.labels ?? []).map((label, index) => ({ index, label, color: index, share: (vals[index] ?? 0) / total }));
  }
  if (spec.series.length < 2) return [];
  return spec.series.map((_, index) => ({ index, label: seriesLabel(spec, index, o), color: index }));
}

/** Rows for the "Show data" table: label + one value per series (scatter: x and y per point). */
export function chartTable(spec: ChartSpec, format: (v: number) => string, o: ChartTextOptions = {}): { columns: string[]; rows: string[][] } {
  if (spec.type === "scatter") {
    const multi = spec.series.length > 1;
    const columns = [...(multi ? [""] : []), spec.x_label ?? "x", spec.y_label ?? "y"];
    const rows = spec.series.flatMap((s, si) => (s.x ?? []).map((x, i) => [...(multi ? [seriesLabel(spec, si, o)] : []), (o.plain ?? format)(x), format(s.y?.[i] ?? 0)]));
    return { columns, rows };
  }
  if (spec.type === "histogram") {
    const h = histogramOf(spec);
    return { columns: [spec.x_label ?? "", o.countName ?? "Count"], rows: histogramLabels(h, format).map((l, i) => [l, String(h.counts[i])]) };
  }
  const series = spec.type === "pie" ? spec.series.slice(0, 1) : spec.series;
  const columns = ["", ...series.map((s, i) => (series.length > 1 ? seriesLabel(spec, i, o) : s.name ?? spec.y_label ?? ""))];
  const rows = (spec.labels ?? []).map((l, i) => [l, ...series.map((s) => { const v = s.values?.[i]; return v == null ? "–" : format(v); })]);
  return { columns, rows };
}

/** Number of plotted values (for the accessible label). */
export const chartValueCount = (spec: ChartSpec) =>
  spec.series.reduce((a, s) => a + (spec.type === "scatter" ? (s.x?.length ?? 0) : finite(s.values ?? []).length), 0);

const csvCell = (v: string) => {
  const t = /^[=+@]|^-(?!\d|\.\d)/.test(v) ? `'${v}` : v; // a spreadsheet must not run a label as a formula
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

/** The chart's numbers as CSV text (raw numbers, the unit in the value column headers; a histogram lists its bins and
 *  counts). `format` formats histogram bin edges (pass the plain number format; the unit is added here). */
export function chartCsv(spec: ChartSpec, format: (v: number) => string, o: ChartTextOptions = {}): string {
  const unit = spec.unit?.trim();
  const withUnit = (name: string) => (unit && name ? `${name} (${unit})` : unit ? `(${unit})` : name);
  let rows: string[][];
  if (spec.type === "histogram") {
    const t = chartTable(spec, chartUnitFormat(spec.unit, format), o);
    rows = [t.columns, ...t.rows];
  } else if (spec.type === "scatter") {
    const multi = spec.series.length > 1;
    rows = [[...(multi ? [""] : []), spec.x_label ?? "x", withUnit(spec.y_label ?? "y")],
      ...spec.series.flatMap((s, si) => (s.x ?? []).map((x, i) => [...(multi ? [seriesLabel(spec, si, o)] : []), String(x), String(s.y?.[i] ?? "")]))];
  } else {
    const series = spec.type === "pie" ? spec.series.slice(0, 1) : spec.series;
    rows = [["", ...series.map((s, i) => withUnit(series.length > 1 ? seriesLabel(spec, i, o) : s.name ?? spec.y_label ?? ""))],
      ...(spec.labels ?? []).map((l, i) => [l, ...series.map((s) => { const v = s.values?.[i]; return v == null ? "" : String(v); })])];
    if (spec.x_label) rows[0]![0] = spec.x_label;
  }
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
}
