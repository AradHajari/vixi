// A tiny, safe expression language for workflow `condition` and `transform` nodes and `{{…}}` templates (no eval,
// no function calls, no prototype access). Grammar:
//   expr    := or
//   or      := and (("||" | "or") and)*
//   and     := not (("&&" | "and") not)*
//   not     := ("!" | "not") not | cmp
//   cmp     := sum (("==" | "!=" | ">=" | "<=" | ">" | "<" | "contains" | "in" | "startsWith" | "endsWith") sum)?
//   sum     := unary (("+" | "-") unary)*
//   unary   := "-" unary | primary
//   primary := number | 'string' | "string" | true | false | null | path | "(" expr ")" | "[" (expr ("," expr)*)? "]"
//   path    := ident ("." ident | "[" (number | 'string') "]")*   with built-ins: path.length, len(x) is not supported
// Missing paths evaluate to undefined (comparisons with undefined are false; `!x` is true).

export class ExprError extends Error {}

type Tok = { t: "num"; v: number } | { t: "str"; v: string } | { t: "id"; v: string } | { t: "op"; v: string };
const MAX_LEN = 1000;
const FORBIDDEN = new Set(["__proto__", "prototype", "constructor"]);
const WORD_OPS = new Set(["and", "or", "not", "contains", "in", "startsWith", "endsWith"]);

function lex(src: string): Tok[] {
  if (src.length > MAX_LEN) throw new ExprError("expression too long");
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if (/\d/.test(c) || (c === "." && /\d/.test(src[i + 1] ?? ""))) {
      const m = /^\d*\.?\d+(?:[eE][+-]?\d+)?/.exec(src.slice(i))!;
      out.push({ t: "num", v: Number(m[0]) }); i += m[0].length; continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1, s = "";
      while (j < src.length && src[j] !== c) { if (src[j] === "\\" && j + 1 < src.length) { s += src[j + 1]; j += 2; } else s += src[j++]; }
      if (j >= src.length) throw new ExprError("unterminated string");
      out.push({ t: "str", v: s }); i = j + 1; continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i))!;
      out.push(WORD_OPS.has(m[0]) ? { t: "op", v: m[0] } : { t: "id", v: m[0] }); i += m[0].length; continue;
    }
    const two = src.slice(i, i + 2);
    if (["==", "!=", ">=", "<=", "&&", "||"].includes(two)) { out.push({ t: "op", v: two }); i += 2; continue; }
    if ("<>!+-()[].,".includes(c)) { out.push({ t: "op", v: c }); i++; continue; }
    throw new ExprError(`unexpected character ${JSON.stringify(c)}`);
  }
  return out;
}

type Node =
  | { k: "lit"; v: unknown } | { k: "path"; parts: Array<string | number> } | { k: "list"; items: Node[] }
  | { k: "not"; a: Node } | { k: "neg"; a: Node } | { k: "bin"; op: string; a: Node; b: Node };

class Parser {
  i = 0;
  depth = 0;
  constructor(private toks: Tok[]) {}
  peek() { return this.toks[this.i]; }
  isOp(v: string) { const t = this.peek(); return !!t && t.t === "op" && t.v === v; }
  eat(v: string) { if (!this.isOp(v)) throw new ExprError(`expected ${v}`); this.i++; }
  parse(): Node { const n = this.or(); if (this.i < this.toks.length) throw new ExprError("unexpected trailing input"); return n; }
  guard<T>(f: () => T): T { if (++this.depth > 40) throw new ExprError("expression too deep"); try { return f(); } finally { this.depth--; } }
  or(): Node { let a = this.and(); while (this.isOp("||") || this.isOp("or")) { this.i++; a = { k: "bin", op: "||", a, b: this.and() }; } return a; }
  and(): Node { let a = this.not(); while (this.isOp("&&") || this.isOp("and")) { this.i++; a = { k: "bin", op: "&&", a, b: this.not() }; } return a; }
  not(): Node { return this.guard(() => { if (this.isOp("!") || this.isOp("not")) { this.i++; return { k: "not", a: this.not() } as Node; } return this.cmp(); }); }
  cmp(): Node {
    const a = this.sum();
    for (const op of ["==", "!=", ">=", "<=", ">", "<", "contains", "in", "startsWith", "endsWith"]) {
      if (this.isOp(op)) { this.i++; return { k: "bin", op, a, b: this.sum() }; }
    }
    return a;
  }
  sum(): Node { let a = this.unary(); while (this.isOp("+") || this.isOp("-")) { const op = (this.toks[this.i++] as { v: string }).v; a = { k: "bin", op, a, b: this.unary() }; } return a; }
  unary(): Node { return this.guard(() => { if (this.isOp("-")) { this.i++; return { k: "neg", a: this.unary() } as Node; } return this.primary(); }); }
  primary(): Node {
    const t = this.peek();
    if (!t) throw new ExprError("unexpected end");
    if (t.t === "num" || t.t === "str") { this.i++; return { k: "lit", v: t.v }; }
    if (t.t === "op" && t.v === "(") { this.i++; const n = this.guard(() => this.or()); this.eat(")"); return n; }
    if (t.t === "op" && t.v === "[") {
      this.i++;
      const items: Node[] = [];
      if (!this.isOp("]")) { items.push(this.or()); while (this.isOp(",")) { this.i++; items.push(this.or()); } }
      this.eat("]");
      return { k: "list", items };
    }
    if (t.t === "id") {
      this.i++;
      if (t.v === "true") return { k: "lit", v: true };
      if (t.v === "false") return { k: "lit", v: false };
      if (t.v === "null") return { k: "lit", v: null };
      const parts: Array<string | number> = [t.v];
      for (;;) {
        if (this.isOp(".")) { this.i++; const n = this.peek(); if (!n || (n.t !== "id" && !(n.t === "op" && WORD_OPS.has(n.v)))) throw new ExprError("expected a name after ."); this.i++; parts.push(n.v as string); continue; }
        if (this.isOp("[")) {
          this.i++;
          const n = this.peek();
          if (!n || (n.t !== "num" && n.t !== "str")) throw new ExprError("index must be a number or string");
          this.i++; parts.push(n.v); this.eat("]"); continue;
        }
        break;
      }
      for (const p of parts) if (typeof p === "string" && FORBIDDEN.has(p)) throw new ExprError(`forbidden name ${p}`);
      return { k: "path", parts };
    }
    throw new ExprError(`unexpected ${t.v}`);
  }
}

const cache = new Map<string, Node>();
export function compileExpr(src: string): Node {
  let n = cache.get(src);
  if (!n) {
    n = new Parser(lex(src)).parse();
    if (cache.size > 2000) cache.clear();
    cache.set(src, n);
  }
  return n;
}

/** Reads `a.b[0].c` from plain data only (own properties; `length` of arrays/strings). */
export function getPath(scope: unknown, parts: Array<string | number>): unknown {
  let cur: unknown = scope;
  for (const p of parts) {
    if (cur == null) return undefined;
    if (typeof p === "string" && FORBIDDEN.has(p)) return undefined;
    if (p === "length" && (Array.isArray(cur) || typeof cur === "string")) { cur = (cur as unknown[] | string).length; continue; }
    if (typeof cur !== "object") return undefined;
    if (!Object.prototype.hasOwnProperty.call(cur, p)) return undefined;
    cur = (cur as Record<string | number, unknown>)[p];
  }
  return cur;
}

const eq = (a: unknown, b: unknown) => (a === b) || (typeof a === "number" && typeof b === "string" && String(a) === b) || (typeof b === "number" && typeof a === "string" && String(b) === a);
const cmpable = (a: unknown, b: unknown) => (typeof a === "number" && typeof b === "number") || (typeof a === "string" && typeof b === "string");

function ev(n: Node, scope: unknown): unknown {
  switch (n.k) {
    case "lit": return n.v;
    case "path": return getPath(scope, n.parts);
    case "list": return n.items.map((x) => ev(x, scope));
    case "not": return !ev(n.a, scope);
    case "neg": { const v = ev(n.a, scope); return typeof v === "number" ? -v : undefined; }
    case "bin": {
      if (n.op === "&&") return !!ev(n.a, scope) && !!ev(n.b, scope);
      if (n.op === "||") return !!ev(n.a, scope) || !!ev(n.b, scope);
      const a = ev(n.a, scope), b = ev(n.b, scope);
      switch (n.op) {
        case "==": return eq(a, b);
        case "!=": return !eq(a, b);
        case ">": return cmpable(a, b) ? (a as number) > (b as number) : false;
        case "<": return cmpable(a, b) ? (a as number) < (b as number) : false;
        case ">=": return cmpable(a, b) ? (a as number) >= (b as number) : false;
        case "<=": return cmpable(a, b) ? (a as number) <= (b as number) : false;
        case "contains":
          if (typeof a === "string") return typeof b === "string" && a.toLowerCase().includes(b.toLowerCase());
          return Array.isArray(a) && a.some((x) => eq(x, b) || (typeof x === "string" && typeof b === "string" && x.toLowerCase() === b.toLowerCase()));
        case "in": return Array.isArray(b) ? b.some((x) => eq(x, a)) : typeof b === "string" && typeof a === "string" && b.includes(a);
        case "startsWith": return typeof a === "string" && typeof b === "string" && a.startsWith(b);
        case "endsWith": return typeof a === "string" && typeof b === "string" && a.endsWith(b);
        case "+": return typeof a === "number" && typeof b === "number" ? a + b : typeof a === "string" || typeof b === "string" ? `${a ?? ""}${b ?? ""}` : undefined;
        case "-": return typeof a === "number" && typeof b === "number" ? a - b : undefined;
      }
    }
  }
  throw new ExprError("bad expression");
}

export function evaluate(src: string, scope: unknown): unknown { return ev(compileExpr(src), scope); }
export function truthy(src: string, scope: unknown): boolean { return !!evaluate(src, scope); }
/** Throws ExprError when the expression doesn't parse (compile-time check). */
export function checkExpr(src: string): void { compileExpr(src); }

const TEMPLATE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const WHOLE = /^\{\{\s*([^{}]+?)\s*\}\}$/;

/** `"{{a.b}}"` alone returns the raw value; otherwise each `{{expr}}` is interpolated as text. */
export function render(v: unknown, scope: unknown, depth = 0): unknown {
  if (depth > 10) return v;
  if (typeof v === "string") {
    const whole = WHOLE.exec(v);
    if (whole) return evaluate(whole[1]!, scope);
    if (!v.includes("{{")) return v;
    return v.replace(TEMPLATE, (_m, e: string) => {
      const x = evaluate(e, scope);
      return x == null ? "" : typeof x === "object" ? JSON.stringify(x) : String(x);
    });
  }
  if (Array.isArray(v)) return v.map((x) => render(x, scope, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, render(x, scope, depth + 1)]));
  return v;
}

/** Every `{{expr}}` / bare expression in a config parses (compile-time check). Returns the error messages. */
export function checkTemplates(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 10) return out;
  if (typeof v === "string") for (const m of v.matchAll(TEMPLATE)) { try { checkExpr(m[1]!); } catch (e) { out.push(`${m[1]}: ${(e as Error).message}`); } }
  else if (Array.isArray(v)) v.forEach((x) => checkTemplates(x, out, depth + 1));
  else if (v && typeof v === "object") Object.values(v as Record<string, unknown>).forEach((x) => checkTemplates(x, out, depth + 1));
  return out;
}

/** Every path in an expression, as its parts. */
export function exprPaths(src: string): Array<Array<string | number>> {
  const out: Array<Array<string | number>> = [];
  const walk = (n: Node) => {
    switch (n.k) {
      case "path": out.push(n.parts); break;
      case "list": n.items.forEach(walk); break;
      case "not": case "neg": walk(n.a); break;
      case "bin": walk(n.a); walk(n.b); break;
    }
  };
  walk(compileExpr(src));
  return out;
}
/** The first segment of every path (`a.b && c[0] contains 'x'` → ["a", "c"]), deduped in order. */
export function exprRoots(src: string): string[] {
  return [...new Set(exprPaths(src).map((p) => String(p[0])))];
}

/** `v` with the `{{…}}` templates whose inner expression is in `drop` removed (same walk as templateExprs). */
export function stripTemplates(v: unknown, drop: ReadonlySet<string>, depth = 0): unknown {
  if (!drop.size || depth > 10) return v;
  if (typeof v === "string") return v.replace(TEMPLATE, (m, e: string) => (drop.has(e) ? "" : m));
  if (Array.isArray(v)) return v.map((x) => stripTemplates(x, drop, depth + 1));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, stripTemplates(x, drop, depth + 1)]));
  return v;
}

/** The inner expression of every `{{…}}` in a config (same walk as checkTemplates). */
export function templateExprs(v: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 10) return out;
  if (typeof v === "string") for (const m of v.matchAll(TEMPLATE)) out.push(m[1]!);
  else if (Array.isArray(v)) v.forEach((x) => templateExprs(x, out, depth + 1));
  else if (v && typeof v === "object") Object.values(v as Record<string, unknown>).forEach((x) => templateExprs(x, out, depth + 1));
  return out;
}
