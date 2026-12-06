import { describe, expect, it } from "vitest";
import { compile, evaluate, ExprError, latexToExpr, looksLikeLatex, parse, parseMath, tryCompile, variablesOf } from "./expr.ts";

const ev = (s: string, scope: Record<string, number> = {}) => evaluate(s, scope);

describe("expr: precedence and associativity", () => {
  it.each([
    ["1 + 2 * 3", 7], ["(1 + 2) * 3", 9], ["10 - 4 - 3", 3], ["24 / 4 / 2", 3], ["2^3^2", 512], ["-2^2", -4], ["(-2)^2", 4],
    ["2^-1", 0.5], ["--3", 3], ["+3", 3], ["-x^2", -9, { x: 3 }], ["2 ** 3", 8], ["1/2x", 2, { x: 4 }], ["2^+2", 4],
  ] as [string, number, Record<string, number>?][])("%s = %d", (s, want, scope) => {
    expect(ev(s, scope ?? {})).toBeCloseTo(want, 12);
  });
});

describe("expr: implicit multiplication", () => {
  it.each([
    ["2x", 6], ["3sin(x)", 3 * Math.sin(3)], ["(x+1)(x-1)", 8], ["2pi", 2 * Math.PI], ["x(x+1)", 12], ["2(3)", 6], ["2 x y", 30],
    ["xy", 15], ["pix", 3 * Math.PI], ["x2", 6], ["2|x-5|", 4], ["|x|y", 15], ["sin x cos x", Math.sin(3) * Math.cos(3)], ["2e", 2 * Math.E],
    ["sinx", Math.sin(3)], ["sin^2 x + cos^2(x)", 1], ["3 sqrt 4", 6],
  ] as [string, number][])("%s", (s, want) => {
    expect(ev(s, { x: 3, y: 5 })).toBeCloseTo(want, 10);
  });
  it("prefers declared multi-letter names", () => {
    expect(compile("amp sin(freq x)", ["x", "amp", "freq"])({ x: 1, amp: 2, freq: 3 })).toBeCloseTo(2 * Math.sin(3));
    expect(compile("ab", ["a", "b", "ab"])({ a: 2, b: 3, ab: 10 })).toBe(10);
    expect(compile("theta + t", ["theta", "t"])({ theta: 1, t: 2 })).toBe(3);
  });
  it("lets a declared variable shadow a constant", () => {
    expect(compile("e + 1", ["e"])({ e: 1 })).toBe(2);
    expect(ev("e")).toBeCloseTo(Math.E);
  });
});

describe("expr: numbers, constants, functions", () => {
  it.each([
    ["2e3", 2000], ["1.5e-2", 0.015], [".5", 0.5], ["3.", 3], ["pi", Math.PI], ["tau", 2 * Math.PI], ["π/2", Math.PI / 2], ["2·3", 6], ["6÷3", 2],
    ["5−2", 3], ["√4", 2], ["x²", 9], ["x³", 27], ["θ", 7],
    ["sin(0)", 0], ["cos(0)", 1], ["tan(0)", 0], ["asin(1)", Math.PI / 2], ["acos(1)", 0], ["atan(1)", Math.PI / 4], ["atan(1, 1)", Math.PI / 4],
    ["arcsin(1)", Math.PI / 2], ["sinh(0)", 0], ["cosh(0)", 1], ["tanh(0)", 0], ["exp(1)", Math.E], ["ln(e)", 1], ["log(1000)", 3],
    ["log(8, 2)", 3], ["log10(100)", 2], ["sqrt(16)", 4], ["abs(-3)", 3], ["floor(2.7)", 2], ["ceil(2.1)", 3], ["sign(-4)", -1], ["sign(0)", 0],
    ["sgn(5)", 1], ["min(3, 1, 2)", 1], ["max(3, 1, 2)", 3], ["sec(0)", 1], ["csc(pi/2)", 1], ["cot(pi/4)", 1], ["round(2.5)", 3], ["cbrt(27)", 3],
    ["(-8)^(1/3)", -2], ["(-8)^(2/3)", 4], ["[1+1]*{2}", 4],
  ] as [string, number][])("%s", (s, want) => {
    expect(ev(s, { x: 3, theta: 7 })).toBeCloseTo(want, 10);
  });
  it("gives NaN for undefined values instead of throwing", () => {
    expect(ev("sqrt(-1)")).toBeNaN();
    expect(ev("(-2)^0.5")).toBeNaN();
    expect(ev("sign(x)", { x: NaN })).toBeNaN();
    expect(ev("x + 1")).toBeNaN(); // missing variable
    expect(ev("1/0")).toBe(Infinity);
  });
});

describe("expr: errors with positions", () => {
  const err = (s: string, vars?: string[]) => {
    try { compile(s, vars); } catch (e) { expect(e).toBeInstanceOf(ExprError); return e as ExprError; }
    throw new Error(`no error for ${s}`);
  };
  it.each([
    ["", "Empty expression", 0], ["2+", "Expression ends too early", 2], ["(x", 'Missing closing ")"', 2], ["x)", 'Unmatched ")"', 1],
    ["sin()", "sin() needs an argument", 4], ["2 $ 3", 'Unexpected character "$"', 2], ["atan(1,2,3)", "atan takes 1 to 2 arguments, got 3", 0],
    ["sqrt(1,2)", "sqrt takes 1 argument, got 2", 0], ["()", "Empty parentheses", 1], ["2*)", 'Unmatched ")"', 2], ["sin", "sin needs an argument", 3],
    ["sin + 1", "sin needs an argument", 4], ["(1 2", 'Missing closing ")"', 4], ["(1,2)", 'Expected closing ")" but found ","', 2], ["2 , 3", 'Unexpected ","', 2],
    ["|x", 'Missing closing "|"', 2], ["*2", 'Expected a number, variable or "(" but found "*"', 0], ["min(1,2", 'Missing closing ")" for min(', 7],
  ] as [string, string, number][])("%j", (s, msg, pos) => {
    const e = err(s);
    expect(e.message).toContain(msg);
    expect(e.pos).toBe(pos);
    expect(e.message).toContain(`position ${pos + 1}`);
  });
  it("reports unknown variables when vars are declared", () => {
    const e = err("x + q", ["x"]);
    expect(e.message).toBe('Unknown variable "q" (use x) (at position 5)');
    expect(err("q", []).message).toBe('Unknown variable "q" (at position 1)');
    expect(err("-q", ["x"]).pos).toBe(1);
    expect(err("sin(q)", ["x"]).pos).toBe(4);
  });
  it("tryCompile returns errors instead of throwing", () => {
    const bad = tryCompile("2+", ["x"]);
    expect(bad.ok).toBe(false);
    if (!bad.ok) { expect(bad.error).toContain("ends too early"); expect(bad.pos).toBe(2); }
    const good = tryCompile("2x", ["x"]);
    expect(good.ok && good.fn({ x: 2 })).toBe(4);
    expect(() => tryCompile(null as unknown as string)).toThrow(TypeError);
  });
});

describe("expr: variables and compile", () => {
  it("lists variables", () => {
    expect(variablesOf("a x^2 + b x + c")).toEqual(["a", "b", "c", "x"]);
    expect(variablesOf("2 pi r + theta")).toEqual(["r", "theta"]);
    expect(variablesOf("-sin(x) + |y|")).toEqual(["x", "y"]);
    expect(variablesOf(parse("x_1 + x_2"))).toEqual(["x_1", "x_2"]);
    expect(variablesOf("3")).toEqual([]);
  });
  it("compiles once and evaluates fast at many points", () => {
    const f = compile("a sin(b x) + 2 pi", ["x", "a", "b"]);
    expect(f({ x: Math.PI / 2, a: 2, b: 1 })).toBeCloseTo(2 + 2 * Math.PI);
    const node = parse("x^2");
    expect(compile(node)({ x: 4 })).toBe(16);
    const t0 = performance.now();
    let s = 0;
    for (let i = 0; i < 100_000; i++) s += f({ x: i / 1000, a: 1, b: 2 });
    expect(Number.isFinite(s)).toBe(true);
    expect(performance.now() - t0).toBeLessThan(500);
  });
  it("folds constant sub-expressions", () => {
    expect(compile("2^10 + max(1, 2) - -1")()).toBe(1027);
  });
});

describe("latexToExpr", () => {
  it.each([
    ["\\frac{1}{2}x^{2}", 4.5],
    ["\\dfrac{x}{3}", 1],
    ["\\tfrac12", 0.5],
    ["\\sqrt{x+1}", 2],
    ["\\sqrt[3]{x^{3}}", 3],
    ["\\sin\\left(\\theta\\right)\\cdot 2", 2 * Math.sin(0.5)],
    ["2\\pi r", 4 * Math.PI],
    ["\\log_{2}(8)", 3],
    ["\\ln{e}", 1],
    ["e^{2x}", Math.exp(6)],
    ["x_{1} + x_1", 4],
    ["3 \\times 4 \\div 2", 6],
    ["\\left| -x \\right|", 3],
    ["\\operatorname{sin}(0)", 0],
    ["\\mathrm{cos}(0)", 1],
    ["5\\text{ m}", 5],
    ["\\{x\\}", 3],
    ["\\alpha + \\beta", 3],
    ["$x^2$", 9],
    ["\\sin^{2}x+\\cos^2x", 1],
    ["x\\,y", 6],
    ["\\frac{\\pi}{2}", Math.PI / 2],
  ] as [string, number][])("%s", (tex, want) => {
    const f = compile(latexToExpr(tex));
    expect(f({ x: 3, r: 2, theta: 0.5, x_1: 2, alpha: 1, beta: 2, y: 2 })).toBeCloseTo(want, 9);
  });
  it("passes unknown commands through so the parser reports them", () => {
    expect(latexToExpr("\\foo{x}")).toBe("\\foo(x)");
    expect(() => parse(latexToExpr("\\foo{x}"))).toThrow(ExprError);
    expect(latexToExpr("x_{a+b}")).toBe("x");
    expect(latexToExpr("\\sqrt")).toBe("sqrt()");
  });
  it("detects LaTeX and parses either form", () => {
    expect(looksLikeLatex("\\frac{1}{2}")).toBe(true);
    expect(looksLikeLatex("x^{2}")).toBe(true);
    expect(looksLikeLatex("x^2 + 1")).toBe(false);
    expect(compile(parseMath("\\frac{x}{2}"))({ x: 4 })).toBe(2);
    expect(compile(parseMath("x/2", { vars: ["x"] }))({ x: 4 })).toBe(2);
  });
});
