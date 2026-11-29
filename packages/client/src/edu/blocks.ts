// Chat rendering helpers (contract §4): ```graph and ```chart fences (complete or still streaming) and tavix-* study
// links.
import { CHART_LANG, EDU_LINK_KINDS, GRAPH_LANG, GraphSpec, chartTypeOf, eduLink, looksLikeChart, parseEduLink, unwrapChart, type ChartSpec, type EduLinkKind } from "@hermes/protocol";
import { normalizeChart, parseChartSpec, type ChartOptions } from "./chart.ts";
import { tryCompile } from "./expr.ts";

export { EDU_LINK_KINDS, eduLink, parseEduLink };
export type { EduLinkKind };

export interface FenceBlock {
  lang: string;
  /** Source between the fences. */
  body: string;
  /** Offsets of the whole block (opening fence to the end of the closing fence) in the markdown. */
  start: number;
  end: number;
  /** False while the reply is still streaming and the closing fence has not arrived. */
  complete: boolean;
}

const OPEN = /^( {0,3})(`{3,}|~{3,})[ \t]*([^\s`]*)[^\n]*$/;

/** All fenced code blocks, in order. An unclosed last fence is returned with complete=false. */
export function findFences(markdown: string): FenceBlock[] {
  const out: FenceBlock[] = [];
  const lines = markdown.split("\n");
  let offset = 0;
  let open: { fence: string; lang: string; start: number; bodyStart: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lineEnd = offset + line.length + (i < lines.length - 1 ? 1 : 0);
    if (!open) {
      const m = OPEN.exec(line);
      if (m) open = { fence: m[2]!, lang: m[3]!.toLowerCase(), start: offset, bodyStart: lineEnd };
    } else {
      const t = line.trim();
      if (t.length >= open.fence.length && t[0] === open.fence[0] && new RegExp(`^\\${open.fence[0]}{${open.fence.length},}$`).test(t)) {
        out.push({ lang: open.lang, body: markdown.slice(open.bodyStart, offset).replace(/\n$/, ""), start: open.start, end: lineEnd, complete: true });
        open = null;
      }
    }
    offset = lineEnd;
  }
  if (open) out.push({ lang: open.lang, body: markdown.slice(open.bodyStart), start: open.start, end: markdown.length, complete: false });
  return out;
}

/** ```graph and ```chart blocks (the fences that draw a visual). */
export function findVisualBlocks(markdown: string): FenceBlock[] {
  return findFences(markdown).filter((b) => b.lang === GRAPH_LANG || b.lang === CHART_LANG);
}
/** @deprecated alias of findVisualBlocks (kept for older callers). */
export const findGraphBlocks = findVisualBlocks;

export type GraphParse = { ok: true; spec: GraphSpec; warnings: string[] } | { ok: false; error: string };
export type VisualParse =
  | { ok: true; kind: "graph"; spec: GraphSpec; warnings: string[] }
  | { ok: true; kind: "chart"; spec: ChartSpec; warnings: string[] }
  | { ok: false; error: string; /** Which renderer's error this is (the fence language is not the same thing). */ kind?: "graph" | "chart" };

/** "y = sin(x)" / "f(x) = …" → "sin(x)". */
export const stripFnLhs = (expr: string) => expr.replace(/^\s*(?:y|[a-z]\s*\(\s*x\s*\))\s*=\s*/i, "");
/** "r = 1 + cos(theta)" → "1 + cos(theta)". */
export const stripPolarLhs = (expr: string) => expr.replace(/^\s*r(?:\s*\(\s*(?:theta|t)\s*\))?\s*=\s*/i, "");

/** Friendly "not valid JSON (line L, column C)" message for a fence body. */
export function jsonError(raw: string, e: unknown, noun: "graph" | "chart" = "graph"): string {
  const msg = e instanceof Error ? e.message : String(e);
  const pos = /position (\d+)/.exec(msg);
  if (pos) {
    const at = Number(pos[1]);
    const before = raw.slice(0, at);
    const line = before.split("\n").length;
    const col = at - before.lastIndexOf("\n");
    return `The ${noun} data is not valid JSON (line ${line}, column ${col}).`;
  }
  return `The ${noun} data is not valid JSON.`;
}

/** zod issue path → "items[0].expr". */
export const where = (path: PropertyKey[], root = "graph") =>
  path.reduce<string>((s, p) => (typeof p === "number" ? `${s}[${p}]` : s ? `${s}.${String(p)}` : String(p)), "") || root;

/** Fence body → JSON, forgiving trailing commas (a common model slip). */
export function relaxedJson(body: string, noun: "graph" | "chart" = "graph"): { ok: true; data: unknown } | { ok: false; error: string } {
  const relaxed = body.trim().replace(/,\s*([}\]])/g, "$1");
  try {
    return { ok: true, data: JSON.parse(relaxed) };
  } catch (e) {
    return { ok: false, error: jsonError(relaxed, e, noun) };
  }
}

/**
 * Parses and validates a graph block body. Friendly errors (shown under the code block, never thrown):
 * bad JSON with line/column, schema problems with their path, and expressions that don't parse.
 */
export function parseGraphSpec(body: string): GraphParse {
  const j = relaxedJson(body);
  return j.ok ? graphFromData(j.data) : j;
}

function graphFromData(data: unknown): GraphParse {
  const r = GraphSpec.safeParse(data);
  if (!r.success) {
    const issue = r.error.issues[0]!;
    if (issue.code === "invalid_union" && issue.discriminator !== undefined) {
      return { ok: false, error: `${where(issue.path.slice(0, -1))}: unknown kind (use fn, param, polar, point, segment, vector, ineq or vline).` };
    }
    return { ok: false, error: `${where(issue.path)}: ${issue.message}` };
  }
  const spec = r.data;
  const sliders = (spec.sliders ?? []).map((s) => s.name);
  const warnings: string[] = [];
  for (const s of spec.sliders ?? []) {
    if (s.min >= s.max) return { ok: false, error: `slider ${s.name}: min must be less than max.` };
    if (s.value < s.min || s.value > s.max) warnings.push(`slider ${s.name}: value is outside min..max.`);
  }
  for (const [name, range] of [["x", spec.x], ["y", spec.y]] as const) {
    if (range && !(range[0] < range[1])) return { ok: false, error: `${name}: the range must go from low to high.` };
  }
  const check = (i: number, field: string, expr: string, vars: string[]): string | null => {
    const c = tryCompile(expr, vars);
    return c.ok ? null : `items[${i}].${field}: ${c.error}`;
  };
  for (let i = 0; i < spec.items.length; i++) {
    const it = spec.items[i]!;
    let e: string | null = null;
    switch (it.kind) {
      case "fn": e = check(i, "expr", stripFnLhs(it.expr), ["x", ...sliders]); break;
      case "ineq": e = check(i, "expr", stripFnLhs(it.expr), ["x", ...sliders]); break;
      case "param": e = check(i, "x", it.x, ["t", ...sliders]) ?? check(i, "y", it.y, ["t", ...sliders]); break;
      case "polar": e = check(i, "r", stripPolarLhs(it.r), ["theta", "t", ...sliders]); break;
      case "point":
        if (typeof it.x === "string") e = check(i, "x", it.x, sliders);
        if (!e && typeof it.y === "string") e = check(i, "y", it.y, sliders);
        break;
      default: break;
    }
    if (e) return { ok: false, error: e };
  }
  return { ok: true, spec, warnings };
}

/**
 * A ```graph or ```chart fence body → a math graph or a data chart. A ```graph fence that holds chart data (rows of
 * label and value, series, datasets…) draws as a chart, so an honest "bar chart in a graph block" never shows an error;
 * a body with any graph `kind` item stays a graph (and keeps the graph errors).
 */
export function parseVisual(lang: string, body: string, opts: ChartOptions = {}): VisualParse {
  if (lang === CHART_LANG) {
    const r = parseChartSpec(body, opts);
    return r.ok ? r : { ...r, kind: "chart" };
  }
  const j = relaxedJson(body);
  if (!j.ok) return j;
  const c = looksLikeChart(j.data) ? normalizeChart(j.data, opts) : null;
  if (c?.ok) return { ok: true, kind: "chart", spec: c.spec, warnings: c.warnings };
  const g = graphFromData(j.data);
  if (g.ok) return { ...g, kind: "graph" };
  // Neither drew. Explain the one the author meant: the chart error when the body says "chart" (a chart type, series,
  // datasets, labels or values), else the graph error (`{"items":[{"expr":"sin(x)"}]}` → "items[0]: unknown kind …").
  return c && saysChart(j.data) ? { ...c, kind: "chart" } : { ...g, kind: "graph" };
}

function saysChart(data: unknown): boolean {
  const d = unwrapChart(data);
  if (typeof d !== "object" || d === null || Array.isArray(d)) return false;
  const o = d as Record<string, unknown>;
  return chartTypeOf(o).type != null || ["series", "datasets", "labels", "values"].some((k) => k in o);
}

export type MarkdownPart =
  | { type: "text"; text: string }
  | { type: "graph"; lang: "graph" | "chart"; body: string; complete: boolean; parsed: VisualParse | null };

/**
 * Splits a (possibly still streaming) reply into text and visual parts (```graph and ```chart). An unfinished fence
 * gets `parsed: null` so the UI shows a skeleton until the fence closes.
 */
export function splitGraphBlocks(markdown: string): MarkdownPart[] {
  const parts: MarkdownPart[] = [];
  let at = 0;
  for (const b of findVisualBlocks(markdown)) {
    if (b.start > at) parts.push({ type: "text", text: markdown.slice(at, b.start) });
    const lang = b.lang === CHART_LANG ? "chart" : "graph";
    parts.push({ type: "graph", lang, body: b.body, complete: b.complete, parsed: b.complete ? parseVisual(lang, b.body) : null });
    at = b.end;
  }
  if (at < markdown.length) parts.push({ type: "text", text: markdown.slice(at) });
  return parts;
}

export interface EduLinkRef { label: string; href: string; kind: EduLinkKind; id: string; index: number }

/** Every `[label](tavix-kind:<id>)` link in a message, in order (unknown tavix-* hrefs are skipped). */
export function findEduLinks(markdown: string): EduLinkRef[] {
  const out: EduLinkRef[] = [];
  const re = /\[([^\]\n]*)\]\((tavix-[a-z]+:[^)\s]+)\)/g;
  for (let m = re.exec(markdown); m; m = re.exec(markdown)) {
    const p = parseEduLink(m[2]!);
    if (p) out.push({ label: m[1]!, href: m[2]!, kind: p.kind, id: p.id, index: m.index });
  }
  return out;
}

/** True for any tavix-* href, known or not (renderers show unknown ones as plain text). */
export const isTavixHref = (href: string) => /^tavix-[a-z]+:/.test(href.trim());
