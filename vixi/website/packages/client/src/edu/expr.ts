// Safe math expressions for graphs and answer checking (contract §3). Recursive descent, never `eval`.
// Grammar: add := mul (± mul)* · mul := unary ((*|/) unary | implicit unary)* · unary := ±unary | pow
//          pow := primary (^ unary)?   (right-assoc: 2^3^2 = 2^9, -2^2 = -4, 2^-1 = 0.5)

export class ExprError extends Error {
  /** 0-based index into the source where the problem is. */
  pos: number;
  constructor(message: string, pos: number) {
    super(`${message} (at position ${pos + 1})`);
    this.name = "ExprError";
    this.pos = pos;
  }
}

export type ExprNode =
  | { t: "num"; v: number }
  | { t: "var"; name: string; pos: number }
  | { t: "neg"; a: ExprNode }
  | { t: "bin"; op: "+" | "-" | "*" | "/" | "^"; a: ExprNode; b: ExprNode }
  | { t: "call"; fn: string; args: ExprNode[]; pos: number };

type Fn = (...a: number[]) => number;
const sign = (x: number) => (Number.isNaN(x) ? NaN : x > 0 ? 1 : x < 0 ? -1 : 0);
/** name → [implementation, min args, max args]. The contract's list plus a few aliases. */
export const FUNCTIONS: Record<string, [Fn, number, number]> = {
  sin: [Math.sin, 1, 1], cos: [Math.cos, 1, 1], tan: [Math.tan, 1, 1],
  asin: [Math.asin, 1, 1], acos: [Math.acos, 1, 1], atan: [Math.atan, 1, 2],
  sinh: [Math.sinh, 1, 1], cosh: [Math.cosh, 1, 1], tanh: [Math.tanh, 1, 1],
  exp: [Math.exp, 1, 1], ln: [Math.log, 1, 1],
  log: [(x, b) => (b === undefined ? Math.log10(x) : Math.log(x) / Math.log(b)), 1, 2],
  sqrt: [Math.sqrt, 1, 1], abs: [Math.abs, 1, 1], floor: [Math.floor, 1, 1], ceil: [Math.ceil, 1, 1], sign: [sign, 1, 1],
  min: [Math.min, 1, 16], max: [Math.max, 1, 16],
  sec: [(x) => 1 / Math.cos(x), 1, 1], csc: [(x) => 1 / Math.sin(x), 1, 1], cot: [(x) => 1 / Math.tan(x), 1, 1],
  round: [Math.round, 1, 1], cbrt: [Math.cbrt, 1, 1],
};
const ALIASES: Record<string, string> = { arcsin: "asin", arccos: "acos", arctan: "atan", sgn: "sign", log10: "log" };
export const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };
/** Multi-letter names read as one variable even when not declared (so `theta` is not t·h·e·t·a). */
const GREEK = ["alpha", "beta", "gamma", "delta", "epsilon", "theta", "lambda", "mu", "phi", "rho", "sigma", "omega"];
const UNICODE: Record<string, string> = {
  "π": "pi", "θ": "theta", "α": "alpha", "β": "beta", "γ": "gamma", "δ": "delta", "λ": "lambda", "μ": "mu", "φ": "phi",
  "ρ": "rho", "σ": "sigma", "ω": "omega", "τ": "tau", "·": "*", "×": "*", "⋅": "*", "÷": "/", "−": "-", "–": "-", "√": "sqrt",
  "²": "^2", "³": "^3",
};

type Tok =
  | { k: "num"; v: number; pos: number }
  | { k: "id"; v: string; pos: number }
  | { k: "op"; v: string; pos: number }
  | { k: "end"; pos: number };

export interface ParseOptions {
  /** Declared variable names (x, t, theta, slider names). Unknown names are then errors at compile time. */
  vars?: readonly string[];
}

function normalize(src: string): string {
  let out = "";
  for (const ch of src) out += UNICODE[ch] ?? ch;
  return out.replace(/\*\*/g, "^");
}

/** Splits an identifier run into known names: "2pix" → pi, x; "sinx" → sin, x; "x2" → x, 2. */
function splitIdent(word: string, pos: number, known: Set<string>, out: Tok[]) {
  let i = 0;
  while (i < word.length) {
    const rest = word.slice(i);
    const digits = /^\d+/.exec(rest);
    if (digits) { out.push({ k: "num", v: Number(digits[0]), pos: pos + i }); i += digits[0].length; continue; }
    let best = "";
    for (const name of known) if (name.length > best.length && rest.startsWith(name)) best = name;
    const take = best || rest[0]!;
    out.push({ k: "id", v: take, pos: pos + i });
    i += take.length;
  }
}

function tokenize(src: string, vars: readonly string[] | undefined): Tok[] {
  const known = new Set<string>([...Object.keys(FUNCTIONS), ...Object.keys(ALIASES), ...Object.keys(CONSTANTS), ...GREEK, ...(vars ?? [])]);
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) { i++; continue; }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+(?![\d.]))?/.exec(src.slice(i));
    if (num) {
      // "2e" alone is 2·e (handled by the optional exponent group requiring digits).
      out.push({ k: "num", v: Number(num[0]), pos: i });
      i += num[0].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z_0-9]*/.exec(src.slice(i));
    if (id) {
      const w = id[0];
      if (known.has(w) || /^[A-Za-z]+_[A-Za-z0-9]+$/.test(w)) out.push({ k: "id", v: w, pos: i });
      else splitIdent(w, i, known, out);
      i += w.length;
      continue;
    }
    if ("+-*/^(),|[]{}".includes(ch)) { out.push({ k: "op", v: ch === "[" || ch === "{" ? "(" : ch === "]" || ch === "}" ? ")" : ch, pos: i }); i++; continue; }
    throw new ExprError(`Unexpected character "${ch}"`, i);
  }
  out.push({ k: "end", pos: src.length });
  return out;
}

class Parser {
  i = 0;
  abs = 0;
  toks: Tok[];
  constructor(toks: Tok[]) { this.toks = toks; }
  peek(): Tok { return this.toks[this.i]!; }
  next(): Tok { return this.toks[this.i++]!; }
  isOp(v: string, t: Tok = this.peek()) { return t.k === "op" && t.v === v; }
  expect(v: string, what: string) {
    const t = this.peek();
    if (!this.isOp(v)) throw new ExprError(t.k === "end" ? `Missing ${what}` : `Expected ${what} but found "${tokText(t)}"`, t.pos);
    this.i++;
  }

  parseAll(): ExprNode {
    if (this.peek().k === "end") throw new ExprError("Empty expression", 0);
    const n = this.add();
    const t = this.peek();
    if (t.k !== "end") throw new ExprError(this.isOp(")") ? `Unmatched ")"` : `Unexpected "${tokText(t)}"`, t.pos);
    return n;
  }
  add(): ExprNode {
    let a = this.mul();
    for (;;) {
      const t = this.peek();
      if (this.isOp("+") || this.isOp("-")) { this.i++; a = { t: "bin", op: (t as { v: string }).v as "+" | "-", a, b: this.mul() }; }
      else return a;
    }
  }
  /** True when the next token can start an implicitly multiplied factor: 2x, 3sin(x), (x+1)(x-1), x|y|. */
  startsFactor(): boolean {
    const t = this.peek();
    return t.k === "num" || t.k === "id" || this.isOp("(") || (this.isOp("|") && this.abs === 0);
  }
  mul(): ExprNode {
    let a = this.unary();
    for (;;) {
      if (this.isOp("*") || this.isOp("/")) {
        const op = (this.next() as { v: string }).v as "*" | "/";
        a = { t: "bin", op, a, b: this.unary() };
      } else if (this.startsFactor()) {
        a = { t: "bin", op: "*", a, b: this.unary() };
      } else return a;
    }
  }
  unary(): ExprNode {
    if (this.isOp("-")) { this.i++; return { t: "neg", a: this.unary() }; }
    if (this.isOp("+")) { this.i++; return this.unary(); }
    return this.pow();
  }
  pow(): ExprNode {
    const base = this.primary();
    if (this.isOp("^")) { this.i++; return { t: "bin", op: "^", a: base, b: this.unary() }; }
    return base;
  }
  primary(): ExprNode {
    const t = this.next();
    if (t.k === "num") return { t: "num", v: t.v };
    if (t.k === "op" && t.v === "(") {
      if (this.isOp(")")) throw new ExprError("Empty parentheses", this.peek().pos);
      const n = this.add();
      this.expect(")", 'closing ")"');
      return n;
    }
    if (t.k === "op" && t.v === "|") {
      this.abs++;
      const n = this.add();
      this.abs--;
      this.expect("|", 'closing "|"');
      return { t: "call", fn: "abs", args: [n], pos: t.pos };
    }
    if (t.k === "id") {
      const name = ALIASES[t.v] ?? t.v;
      if (FUNCTIONS[name]) return this.call(name, t.pos);
      if (name in CONSTANTS && !this.declared(name)) return { t: "num", v: CONSTANTS[name]! };
      return { t: "var", name, pos: t.pos };
    }
    if (t.k === "end") throw new ExprError("Expression ends too early", t.pos);
    throw new ExprError(t.v === ")" ? `Unmatched ")"` : `Expected a number, variable or "(" but found "${t.v}"`, t.pos);
  }
  vars: readonly string[] | undefined;
  declared(name: string) { return !!this.vars?.includes(name); }
  /** f(a, b) · f x (binds tighter than * so `sin x cos x` = sin(x)·cos(x)) · f^2(x) = f(x)^2. */
  call(fn: string, pos: number): ExprNode {
    const [, min, max] = FUNCTIONS[fn]!;
    let power: ExprNode | null = null;
    if (this.isOp("^")) { this.i++; power = this.unary(); }
    let args: ExprNode[];
    if (this.isOp("(")) {
      this.i++;
      if (this.isOp(")")) throw new ExprError(`${fn}() needs an argument`, this.peek().pos);
      args = [this.add()];
      while (this.isOp(",")) { this.i++; args.push(this.add()); }
      this.expect(")", `closing ")" for ${fn}(`);
    } else {
      if (this.peek().k === "end" || !this.startsFactor()) throw new ExprError(`${fn} needs an argument`, this.peek().pos);
      args = [this.pow()];
    }
    if (args.length < min || args.length > max) {
      throw new ExprError(`${fn} takes ${min === max ? min : `${min} to ${max}`} argument${max === 1 ? "" : "s"}, got ${args.length}`, pos);
    }
    const node: ExprNode = { t: "call", fn, args, pos };
    return power ? { t: "bin", op: "^", a: node, b: power } : node;
  }
}

function tokText(t: Tok): string {
  return t.k === "end" ? "end" : String(t.v);
}

/** Parses an ascii-math expression. Throws ExprError with a position. */
export function parse(src: string, opts: ParseOptions = {}): ExprNode {
  const p = new Parser(tokenize(normalize(src), opts.vars));
  p.vars = opts.vars;
  return p.parseAll();
}

/** Variable names used by an expression (sorted, constants and functions excluded). */
export function variablesOf(src: string | ExprNode, opts: ParseOptions = {}): string[] {
  const n = typeof src === "string" ? parse(src, opts) : src;
  const out = new Set<string>();
  const walk = (x: ExprNode) => {
    if (x.t === "var") out.add(x.name);
    else if (x.t === "neg") walk(x.a);
    else if (x.t === "bin") { walk(x.a); walk(x.b); }
    else if (x.t === "call") x.args.forEach(walk);
  };
  walk(n);
  return [...out].sort();
}

export type Scope = Record<string, number>;
export type Compiled = (scope?: Scope) => number;

/** Real cube-ish roots: (-8)^(1/3) = -2 like a calculator, instead of NaN. */
function power(a: number, b: number): number {
  const r = Math.pow(a, b);
  if (Number.isNaN(r) && a < 0 && Number.isFinite(b)) {
    // b ≈ p/q with q odd → real root.
    for (let q = 3; q <= 15; q += 2) {
      const p = Math.round(b * q);
      if (Math.abs(p / q - b) < 1e-9) return (p % 2 === 0 ? 1 : -1) * Math.pow(-a, b);
    }
  }
  return r;
}

function build(n: ExprNode): Compiled {
  switch (n.t) {
    case "num": { const v = n.v; return () => v; }
    case "var": { const k = n.name; return (s) => { const v = s?.[k]; return typeof v === "number" ? v : NaN; }; }
    case "neg": { const a = build(n.a); return (s) => -a(s); }
    case "call": {
      const f = FUNCTIONS[n.fn]![0];
      const args = n.args.map(build);
      if (args.length === 1) { const a = args[0]!; return (s) => f(a(s)); }
      return (s) => f(...args.map((a) => a(s)));
    }
    case "bin": {
      const a = build(n.a), b = build(n.b);
      switch (n.op) {
        case "+": return (s) => a(s) + b(s);
        case "-": return (s) => a(s) - b(s);
        case "*": return (s) => a(s) * b(s);
        case "/": return (s) => a(s) / b(s);
        default: return (s) => power(a(s), b(s));
      }
    }
  }
}

/** Folds constant subtrees (2*pi → 6.283…) so sampling thousands of points stays cheap. */
function fold(n: ExprNode): ExprNode {
  if (n.t === "num" || n.t === "var") return n;
  const m: ExprNode = n.t === "neg" ? { t: "neg", a: fold(n.a) }
    : n.t === "bin" ? { ...n, a: fold(n.a), b: fold(n.b) }
    : { ...n, args: n.args.map(fold) };
  const kids = m.t === "neg" ? [m.a] : m.t === "bin" ? [m.a, m.b] : m.t === "call" ? m.args : [];
  return kids.every((k) => k.t === "num") ? { t: "num", v: build(m)() } : m;
}

/**
 * Compiles an expression to a function of a scope. With `vars`, any other variable is an ExprError
 * ("Unknown variable q"); without, missing variables evaluate to NaN.
 */
export function compile(src: string | ExprNode, vars?: readonly string[]): Compiled {
  const n = typeof src === "string" ? parse(src, { vars }) : src;
  if (vars) {
    const allowed = new Set(vars);
    const walk = (x: ExprNode): void => {
      if (x.t === "var" && !allowed.has(x.name)) {
        throw new ExprError(`Unknown variable "${x.name}"${vars.length ? ` (use ${vars.join(", ")})` : ""}`, x.pos);
      }
      if (x.t === "neg") walk(x.a);
      else if (x.t === "bin") { walk(x.a); walk(x.b); }
      else if (x.t === "call") x.args.forEach(walk);
    };
    walk(n);
  }
  return build(fold(n));
}

/** compile() without throwing. */
export function tryCompile(src: string, vars?: readonly string[]): { ok: true; fn: Compiled } | { ok: false; error: string; pos: number } {
  try {
    return { ok: true, fn: compile(src, vars) };
  } catch (e) {
    if (e instanceof ExprError) return { ok: false, error: e.message, pos: e.pos };
    throw e;
  }
}

/** Evaluates once: evaluate("2x+1", {x: 3}) → 7. */
export function evaluate(src: string, scope: Scope = {}): number {
  return compile(src)(scope);
}

// ── LaTeX → ascii math ────────────────────────────────────────────────────────
const LATEX_WORDS: Record<string, string> = {
  cdot: "*", times: "*", div: "/", pi: "pi", theta: "theta", alpha: "alpha", beta: "beta", gamma: "gamma", delta: "delta",
  epsilon: "epsilon", varepsilon: "epsilon", lambda: "lambda", mu: "mu", phi: "phi", varphi: "phi", rho: "rho", sigma: "sigma",
  omega: "omega", tau: "tau", vartheta: "theta",
};
const LATEX_FUNCS = new Set([...Object.keys(FUNCTIONS), ...Object.keys(ALIASES)]);
const LATEX_SPACES = new Set([",", ";", ":", "!", " ", "quad", "qquad", "displaystyle", "textstyle", "left", "right", "big", "Big", "bigl", "bigr", "Bigl", "Bigr"]);

/**
 * Converts common LaTeX to ascii math: \frac{a}{b}, \sqrt{x}, \sqrt[n]{x}, x^{2}, \sin, \cdot, \left( \right), \pi, \theta.
 * Anything it does not know is passed through, so parse() reports a positioned error.
 */
export function latexToExpr(latex: string): string {
  const s = latex.replace(/\$+/g, "").trim();
  let i = 0;
  const readCommand = (): string => {
    // at "\"
    i++;
    const m = /^(?:[A-Za-z]+|.)/.exec(s.slice(i));
    const name = m ? m[0] : "";
    i += name.length;
    return name;
  };
  /** One argument: {group}, a command, or a single character. */
  const readArg = (): string => {
    while (s[i] === " ") i++;
    if (s[i] === "{") { i++; return seq("}"); }
    if (s[i] === "\\") return command(readCommand());
    return s[i++] ?? "";
  };
  const command = (name: string): string => {
    if (name === "frac" || name === "dfrac" || name === "tfrac") { const a = readArg(); const b = readArg(); return `((${a})/(${b}))`; }
    if (name === "sqrt") {
      if (s[i] === "[") { i++; const n = seq("]"); const a = readArg(); return `((${a})^(1/(${n})))`; }
      return `sqrt(${readArg()})`;
    }
    if (name === "operatorname" || name === "mathrm" || name === "mathit" || name === "text" || name === "textrm") {
      const a = readArg();
      return name.startsWith("text") ? "" : ` ${a} `;
    }
    if (name === "{" || name === "}") return name === "{" ? "(" : ")";
    if (name === "|") return "|";
    if (LATEX_SPACES.has(name)) return " ";
    if (name === "log" && s[i] === "_") { i++; return ` (1/ln(${readArg()})) ln `; }
    if (LATEX_FUNCS.has(name)) return ` ${name} `;
    if (name in LATEX_WORDS) return ` ${LATEX_WORDS[name]} `;
    return `\\${name}`;
  };
  const seq = (close: string): string => {
    let out = "";
    while (i < s.length) {
      const ch = s[i]!;
      if (ch === close) { i++; return out; }
      if (ch === "\\") { out += command(readCommand()); continue; }
      if (ch === "{") { i++; out += `(${seq("}")})`; continue; }
      if (ch === "^") { i++; const a = readArg(); out += `^(${a})`; continue; }
      if (ch === "_") { i++; const a = readArg(); out += /^\w+$/.test(a) ? `_${a}` : ""; continue; }
      out += ch;
      i++;
    }
    return out;
  };
  return seq("\u0000").replace(/\s+/g, " ").trim();
}

/** True when a string looks like LaTeX rather than ascii math. */
export const looksLikeLatex = (s: string) => /\\[A-Za-z]|\^\{|_\{|\$/.test(s);

/** Parses ascii math or LaTeX. */
export function parseMath(src: string, opts: ParseOptions = {}): ExprNode {
  return parse(looksLikeLatex(src) ? latexToExpr(src) : src, opts);
}
