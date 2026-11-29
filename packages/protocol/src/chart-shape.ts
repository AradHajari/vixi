// Chart shape detection, with no dependencies, so the live-card validator (genui.ts, a pure layer) can share it with
// the chat normaliser (normalizeChart in @hermes/client/edu). A card graph node then accepts exactly the chart shapes a
// ```chart fence draws. Python mirrors: hermes_files/chartspec.py looks_like_chart and hermes_plugin/ui.py
// _looks_like_chart.

export const CHART_TYPES = ["bar", "barh", "line", "area", "pie", "scatter", "histogram"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isRows = (v: unknown): v is Obj[] => Array.isArray(v) && v.length > 0 && v.every(isObj);
const WRAPPER_KEYS = ["graph", "chart", "spec", "data"];
const ROW_KEYS = ["items", "data", "rows", "bars", "points"];
const TYPE_KEYS = ["type", "kind", "chart", "chartType"];
export const CHART_TYPE_ALIASES: Record<string, ChartType> = {
  column: "bar", vertical_bar: "bar", horizontal_bar: "barh", hbar: "barh", horizontalbar: "barh",
  doughnut: "pie", donut: "pie", points: "scatter", lines: "line", spline: "line",
  hist: "histogram", distribution: "histogram",
};

const CHART_INNER_KEYS = ["labels", "datasets", "series", "values", "x", "y", ...ROW_KEYS.filter((k) => k !== "data")];

/**
 * Removes the wrapper models add around a chart:
 * - one level of `{graph|chart|spec|data: {...}}`;
 * - the Chart.js config `{type, data: {labels, datasets}}` (the inner object is merged into the outer one, so `type`
 *   and `title` stay), and `{type, labels, data: [1, 2]}` (a bare number list under `data` is the values).
 * Anything else is returned as is.
 */
export function unwrapChart(data: unknown): unknown {
  if (!isObj(data)) return data;
  const keys = Object.keys(data);
  if (keys.length === 1 && WRAPPER_KEYS.includes(keys[0]!) && isObj(data[keys[0]!])) return data[keys[0]!];
  const inner = data.data;
  if (isObj(inner) && CHART_INNER_KEYS.some((k) => k in inner)) {
    const { data: _drop, ...outer } = data;
    return { ...outer, ...inner };
  }
  if (Array.isArray(inner) && inner.length > 0 && inner.every((v) => !isObj(v) && !Array.isArray(v))
      && !("values" in data) && !("series" in data) && !("datasets" in data) && (chartTypeOf(data).type != null || "labels" in data)) {
    const { data: _drop, ...outer } = data;
    return { ...outer, values: inner };
  }
  return data;
}

/** The chart type as written (lower-cased, `type|kind|chart|chartType`) and what it maps to (null when unknown). */
export function chartTypeOf(d: Obj): { raw: string | null; type: ChartType | null } {
  let raw: string | null = null;
  for (const k of TYPE_KEYS) if (typeof d[k] === "string" && d[k]) { raw = (d[k] as string).trim().toLowerCase().replace(/[\s-]+/g, "_"); break; }
  const type = raw == null ? null : (CHART_TYPES as readonly string[]).includes(raw) ? (raw as ChartType) : CHART_TYPE_ALIASES[raw] ?? null;
  return { raw, type };
}

/** The first `items|data|rows|bars|points` list of objects, if any. */
export function chartRows(d: Obj): Obj[] | null {
  for (const k of ROW_KEYS) if (isRows(d[k])) return d[k] as Obj[];
  return null;
}

/** True when the data is chart-shaped (and not a math graph): series/datasets/values arrays, a series map, a chart
 *  type, top-level x/y lists, or rows of label and value without any graph `kind`. */
export function looksLikeChart(data: unknown): boolean {
  const d = unwrapChart(data);
  if (!isObj(d)) return false;
  const rows = chartRows(d);
  if (rows && rows.some((r) => "kind" in r)) return false;
  if (Array.isArray(d.items) && (d.items as unknown[]).some((it) => isObj(it) && "kind" in it)) return false;
  if (rows) return true;
  if (Array.isArray(d.series) || isObj(d.series) || Array.isArray(d.datasets) || Array.isArray(d.values)) return true;
  // Bare {x:[…], y:[…]} is a scatter (a graph spec's x/y ranges always come with items).
  if (!("items" in d) && Array.isArray(d.x) && Array.isArray(d.y) && (d.x as unknown[]).length > 0) return true;
  return chartTypeOf(d).type != null;
}
