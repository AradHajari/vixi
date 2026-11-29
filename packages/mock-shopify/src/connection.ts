// Relative connections (first/after/last/before/reverse) and Shopify's search-query syntax.
import { GraphQLError } from "graphql";
import { b64, unb64 } from "./util.js";

export interface PageArgs { first?: number | null; after?: string | null; last?: number | null; before?: string | null; reverse?: boolean | null }

export function toConnection(items: any[], args: PageArgs, opts: { field: string; bulk?: boolean }) {
  if (!opts.bulk) {
    if (args.first == null && args.last == null) {
      throw new GraphQLError("you must provide one of first or last", { extensions: { code: "BAD_REQUEST" } });
    }
    for (const n of [args.first, args.last]) {
      if (n != null && n > 250) {
        throw new GraphQLError(`Requesting ${n} records on the \`${opts.field}\` connection exceeds the \`first\` limit of 250 records.`, { extensions: { code: "MAX_INPUT_SIZE_EXCEEDED" } });
      }
      if (n != null && n < 0) throw new GraphQLError("first and last must be non-negative", { extensions: { code: "BAD_REQUEST" } });
    }
  }
  const all = args.reverse ? [...items].reverse() : items;
  const cursorOf = (item: any, i: number) => b64(typeof item?.id === "string" ? item.id : `#${i}`);
  const indexOfCursor = (c: string): number => {
    const raw = unb64(c);
    if (raw.startsWith("#")) return Number(raw.slice(1));
    return all.findIndex((x) => x?.id === raw);
  };
  let start = 0;
  let end = all.length;
  if (args.after) { const i = indexOfCursor(args.after); if (i >= 0) start = i + 1; }
  if (args.before) { const i = indexOfCursor(args.before); if (i >= 0) end = Math.min(end, i); }
  let hasNext = end < all.length;
  let hasPrev = start > 0;
  if (!opts.bulk && args.first != null) { if (end - start > args.first) { end = start + args.first; hasNext = true; } }
  if (!opts.bulk && args.last != null) { if (end - start > args.last) { start = end - args.last; hasPrev = true; } }
  const slice = all.slice(start, end);
  const edges = slice.map((node, k) => ({ cursor: cursorOf(node, start + k), node }));
  return {
    edges,
    nodes: slice,
    pageInfo: {
      hasNextPage: hasNext,
      hasPreviousPage: hasPrev,
      startCursor: edges[0]?.cursor ?? null,
      endCursor: edges.at(-1)?.cursor ?? null,
    },
  };
}

export function sortItems<T>(items: T[], sortKey: string | null | undefined, keys: Record<string, (r: T) => number | string>, fallback: string): T[] {
  const fn = keys[sortKey ?? fallback] ?? keys[fallback];
  if (!fn) return items;
  return [...items].sort((a, b) => {
    const x = fn(a), y = fn(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
}

/* ------------------------------ search query syntax ------------------------------ */

export type Accessors<T> = Record<string, (r: T) => unknown>;
export interface SearchWarning { field: string; message: string }

function tokenize(q: string): string[] {
  const out: string[] = [];
  let cur = "", depth = 0, quote = "";
  for (const ch of q) {
    if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === "(") { depth++; cur += ch; continue; }
    if (ch === ")") { depth--; cur += ch; continue; }
    if (/\s/.test(ch) && depth === 0) { if (cur) out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

const unq = (s: string) => s.replace(/^(["'])(.*)\1$/, "$2");

function isDateLike(s: string) { return /^\d{4}-\d{2}-\d{2}/.test(s) || /^-\d+[dwmh]$/.test(s); }
function toTime(s: string, now: number): number {
  const rel = /^-(\d+)([dwmh])$/.exec(s);
  if (rel) return now - Number(rel[1]) * ({ h: 3_600_000, d: 86_400_000, w: 604_800_000, m: 2_592_000_000 } as Record<string, number>)[rel[2]!]!;
  return Date.parse(s);
}

const TOKEN_FIELDS = new Set(["title", "name", "vendor", "product_type", "first_name", "last_name", "author", "product_title", "body"]);

function matchValue(actual: unknown, rawExpected: string, now: number, field = ""): boolean {
  if (Array.isArray(actual)) return actual.some((a) => matchValue(a, rawExpected, now, field));
  let op = "";
  let exp = unq(rawExpected);
  const m = /^(>=|<=|>|<|=)(.*)$/.exec(exp);
  if (m) { op = m[1]!; exp = unq(m[2]!); }
  if (actual == null) return exp === "*" ? false : (op === "" && exp === "");
  const a = String(actual);
  if (op && op !== "=") {
    let x: number, y: number;
    if (isDateLike(exp)) { x = Date.parse(a); y = toTime(exp, now); }
    else { x = Number(a); y = Number(exp); }
    if (Number.isNaN(x) || Number.isNaN(y)) return false;
    return op === ">" ? x > y : op === ">=" ? x >= y : op === "<" ? x < y : x <= y;
  }
  if (exp === "*") return a !== "";
  const al = a.toLowerCase(), el = exp.toLowerCase();
  if (el.includes("*")) {
    const re = new RegExp("^" + el.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$", "i");
    return re.test(a);
  }
  if (al === el) return true;
  return TOKEN_FIELDS.has(field) ? al.split(/[^a-z0-9]+/).includes(el) : false;
}

export function searchItems<T>(
  items: T[], query: string | null | undefined, acc: Accessors<T>, text: (r: T) => string[],
  ctx: { now: () => number; warn?: (w: SearchWarning) => void },
): T[] {
  if (!query || !query.trim()) return items;
  const now = ctx.now();
  const evalTerm = (r: T, term: string): boolean => {
    let neg = false;
    let t = term;
    if (t.startsWith("-")) { neg = true; t = t.slice(1); }
    let res: boolean;
    if (t.startsWith("(") && t.endsWith(")")) res = evalExpr(r, t.slice(1, -1));
    else {
      const idx = t.indexOf(":");
      if (idx > 0 && /^[a-z_]+$/i.test(t.slice(0, idx))) {
        const field = t.slice(0, idx).toLowerCase();
        const fn = acc[field];
        if (!fn) { ctx.warn?.({ field, message: "Invalid search field for this query." }); res = true; neg = false; }
        else res = matchValue(fn(r), t.slice(idx + 1), now, field);
      } else {
        const needle = unq(t).toLowerCase();
        res = text(r).some((s) => s.toLowerCase().includes(needle.replace(/\*/g, "")));
      }
    }
    return neg ? !res : res;
  };
  const evalExpr = (r: T, expr: string): boolean => {
    const toks = tokenize(expr);
    const groups: string[][] = [[]];
    for (const tk of toks) {
      if (tk === "OR") groups.push([]);
      else if (tk !== "AND") groups.at(-1)!.push(tk);
    }
    return groups.some((g) => g.every((t) => evalTerm(r, t)));
  };
  return items.filter((r) => evalExpr(r, query));
}
