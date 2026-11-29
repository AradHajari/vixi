// Answer checking for quiz questions (contract §2.1, §3). Shared by control (authoritative) and clients (instant check).
// `short` answers need the model judge unless they match the key exactly.
import type { QuizAnswerResult, AttemptAnswer, QuizQuestion, QuizResponse } from "@hermes/protocol";
import { compile, ExprError, latexToExpr, looksLikeLatex, parse, variablesOf, type ExprNode } from "./expr.ts";

export type CheckResult = QuizAnswerResult & { needsJudge?: true };

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Lowercase, trim, collapse spaces, drop punctuation (keeps decimal points and minus signs inside numbers). */
export function normalizeText(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’“”"'`]/g, "")
    .replace(/(\d)[.,](\d)/g, "$1\u0001$2")
    .replace(/(^|\s)-(\d)/g, "$1\u0002$2")
    .replace(/[^\p{L}\p{N}\s\u0001\u0002/]/gu, " ")
    .replace(/\u0001/g, ".")
    .replace(/\u0002/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export interface ParsedNumber { value: number; unit: string }

/** "m/s^2" = "m/s²" = "m / s**2" (input is NFKC-normalized, so ² is already 2). */
const normUnit = (u: string) => u.normalize("NFKC").replace(/\s+|\^|\*\*/g, "").replace(/·/g, "*").replace(/µ/g, "μ").toLowerCase();

/**
 * Reads a number a student typed: "1,234.5", "3,5", "-2.5e-3", "1.2 × 10^3", "1/2", "50 %", "9.8 m/s^2", "sqrt(2)", "pi/2".
 * Returns null when there is no number.
 */
export function parseNumber(input: string): ParsedNumber | null {
  let s = input.normalize("NFKC").trim().replace(/[−–]/g, "-").replace(/\s*[×x*·]\s*10\s*\^\s*\(?\s*([+-]?\d+)\s*\)?/i, "e$1");
  if (!s) return null;
  // thousands separators (1,234,567) vs decimal comma (3,5)
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?/.test(s)) s = s.replace(/,(?=\d{3}(\D|$))/g, "");
  else s = s.replace(/^([+-]?\d+),(\d+)/, "$1.$2");
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(?:\s*\/\s*([+-]?(?:\d+\.?\d*|\.\d+)))?\s*(.*)$/i.exec(s);
  if (m) {
    const value = m[2] !== undefined ? Number(m[1]) / Number(m[2]) : Number(m[1]);
    const unit = m[3]!.trim();
    // "2pi", "3sqrt(2)" are expressions, not a number with a unit.
    if (!unit || !/^(pi|e\b|sqrt|\(|\^|\*)/i.test(unit)) return Number.isFinite(value) ? { value, unit } : null;
  }
  // Constant expressions: sqrt(2), pi/2, 2^10, \frac{1}{2}.
  try {
    const src = looksLikeLatex(s) ? latexToExpr(s) : s;
    const node = parse(src);
    if (variablesOf(node).length) return null;
    const value = compile(node)();
    return Number.isFinite(value) ? { value, unit: "" } : null;
  } catch {
    return null;
  }
}

const closeEnough = (a: number, b: number, tol?: number) =>
  tol !== undefined ? Math.abs(a - b) <= tol + 1e-12 : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** Text equality for fill-in answers: normalized text, or the same number ("0.5" = "1/2" = ".50"). */
export function sameText(a: string, b: string): boolean {
  const na = normalizeText(a), nb = normalizeText(b);
  if (na === nb && na !== "") return true;
  const x = parseNumber(a), y = parseNumber(b);
  return !!x && !!y && x.unit === "" && y.unit === "" && closeEnough(x.value, y.value);
}

// ── math equivalence ──────────────────────────────────────────────────────────
/** Deterministic PRNG so the server and the client agree on the same points. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toAscii(src: string): string {
  return (looksLikeLatex(src) ? latexToExpr(src) : src).trim();
}

/** Splits at top-level commas / semicolons / " or " (answers like "x = 2, x = -2"). */
function splitList(src: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") depth--;
    if (depth === 0 && (ch === "," || ch === ";")) { out.push(cur); cur = ""; continue; }
    if (depth === 0 && /^\s+or\s+/i.test(src.slice(i))) { out.push(cur); cur = ""; i += /^\s+or\s+/i.exec(src.slice(i))![0].length - 1; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** "y = 2x+1" → {lhs:"y", rhs:"2x+1"}; no "=" → {rhs}. */
function sides(src: string): { lhs: string | null; rhs: string } {
  const parts = src.split("=");
  if (parts.length === 2) return { lhs: parts[0]!.trim(), rhs: parts[1]!.trim() };
  if (parts.length > 2) throw new ExprError("Too many \"=\" signs", src.indexOf("=", src.indexOf("=") + 1));
  return { lhs: null, rhs: src };
}
const isSingleVar = (s: string | null) => !!s && /^[A-Za-z]\w*$/.test(s) && !/^(pi|e)$/.test(s);

interface Prepared { node: ExprNode; mode: "expr" | "equation" }
function prepare(src: string): Prepared {
  const { lhs, rhs } = sides(src);
  if (lhs === null) return { node: parse(rhs), mode: "expr" };
  if (lhs === "") throw new ExprError("Missing left side of \"=\"", 0);
  if (rhs === "") throw new ExprError("Missing right side of \"=\"", src.length);
  return { node: parse(`(${lhs})-(${rhs})`), mode: "equation" };
}

export interface MathCheckOptions { points?: number; seed?: number; tolerance?: number }
export type MathCheck = { equivalent: boolean; error?: string };

/**
 * Expression equivalence by evaluation at random points (both sides' variables). Equations compare as
 * (lhs − rhs) up to a non-zero constant factor, so "2y = 4x+2" ≡ "y = 2x+1". "x = 3" ≡ "3" when the key is "x = 3".
 */
export function mathEquivalent(expected: string, given: string, opts: MathCheckOptions = {}): MathCheck {
  let a = toAscii(expected), b = toAscii(given);
  // "y = 2x+1" vs "2x+1" (or the reverse): compare the right-hand sides.
  const keyError = (e: unknown): MathCheck => ({ equivalent: false, error: `The answer key is not a valid expression: ${(e as Error).message}` });
  const readError = (e: unknown): MathCheck => ({ equivalent: false, error: `Couldn't read your answer: ${(e as Error).message}` });
  let sa: ReturnType<typeof sides>, sb: ReturnType<typeof sides>;
  try { sa = sides(a); } catch (e) { return keyError(e); }
  try { sb = sides(b); } catch (e) { return readError(e); }
  if (sa.lhs !== null && sb.lhs === null && isSingleVar(sa.lhs)) a = sa.rhs;
  else if (sb.lhs !== null && sa.lhs === null && isSingleVar(sb.lhs)) b = sb.rhs;
  let pa: Prepared, pb: Prepared;
  try { pa = prepare(a); } catch (e) { return keyError(e); }
  try { pb = prepare(b); } catch (e) { return readError(e); }
  if (pa.mode !== pb.mode) return { equivalent: false };
  const vars = [...new Set([...variablesOf(pa.node), ...variablesOf(pb.node)])];
  const fa = compile(pa.node), fb = compile(pb.node);
  const want = opts.points ?? 12;
  const rand = mulberry32(opts.seed ?? 0x5eed);
  const tol = opts.tolerance ?? 1e-6;
  let ratio: number | null = null;
  let good = 0;
  for (let attempt = 0; attempt < want * 8 && good < want; attempt++) {
    const scope: Record<string, number> = {};
    // Alternate between a symmetric range and a positive one (for sqrt, ln, …).
    for (const v of vars) scope[v] = attempt % 2 === 0 ? -3 + 6 * rand() : 0.1 + 2.9 * rand();
    const x = fa(scope), y = fb(scope);
    if (!Number.isFinite(x)) { if (Number.isFinite(y) && attempt % 2 === 1 && vars.length === 0) return { equivalent: false }; continue; }
    if (!Number.isFinite(y)) return { equivalent: false };
    if (pa.mode === "equation") {
      if (Math.abs(x) < 1e-9 || Math.abs(y) < 1e-9) {
        if (Math.abs(x) < 1e-9 && Math.abs(y) < 1e-9) { good++; continue; }
        return { equivalent: false };
      }
      const r = y / x;
      if (ratio === null) ratio = r;
      else if (Math.abs(r - ratio) > tol * Math.max(1, Math.abs(ratio))) return { equivalent: false };
    } else if (Math.abs(x - y) > tol * Math.max(1, Math.abs(x), Math.abs(y))) return { equivalent: false };
    good++;
  }
  return good >= Math.min(want, 4) ? { equivalent: true } : { equivalent: false, error: "Couldn't find points where both expressions are defined." };
}

/** Lists ("2, -2", "x = 2 or x = -2") compare as multisets; single answers compare directly. */
export function mathListEquivalent(expected: string, given: string, opts: MathCheckOptions = {}): MathCheck {
  const ea = splitList(toAscii(expected)), gb = splitList(toAscii(given));
  if (ea.length <= 1 && gb.length <= 1) return mathEquivalent(expected, given, opts);
  if (ea.length !== gb.length) return { equivalent: false };
  const used = new Set<number>();
  for (const e of ea) {
    const k = gb.findIndex((g, i) => !used.has(i) && mathEquivalent(e, g, opts).equivalent);
    if (k < 0) return { equivalent: false };
    used.add(k);
  }
  return { equivalent: true };
}

// ── per-kind checking ─────────────────────────────────────────────────────────
const asArray = (r: QuizResponse): string[] => (Array.isArray(r) ? r.map(String) : typeof r === "string" ? r.split(/\s*,\s*/).filter(Boolean) : [String(r)]);
const lc = (s: string) => s.trim().toLowerCase();

function toBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  const s = lc(String(v ?? ""));
  if (["true", "t", "yes", "y", "1", "correct", "vrai", "verdadero", "wahr"].includes(s)) return true;
  if (["false", "f", "no", "n", "0", "incorrect", "faux", "falso", "falsch"].includes(s)) return false;
  return null;
}

function choiceText(q: QuizQuestion, id: string): string {
  return q.choices?.find((c) => c.id === id)?.md ?? id;
}
/** A response may be a choice id or the choice text. */
function choiceId(q: QuizQuestion, r: string): string {
  const exact = q.choices?.find((c) => c.id === r);
  if (exact) return exact.id;
  const byId = q.choices?.find((c) => lc(c.id) === lc(r));
  if (byId) return byId.id;
  const byText = q.choices?.find((c) => normalizeText(c.md) === normalizeText(r));
  return byText ? byText.id : r;
}

/** The answer in readable form ("B: Chlorophyll", "3.2 m/s"). */
export function expectedText(q: QuizQuestion): string | undefined {
  const a = q.answer;
  if (a === undefined) return q.expected_md;
  switch (q.kind) {
    case "mcq": return choiceText(q, String(a));
    case "multi": case "order": return asArray(a).map((id) => choiceText(q, id)).join(q.kind === "order" ? " → " : ", ");
    case "truefalse": return toBool(a) ? "True" : "False";
    case "numeric": return `${a}${q.unit ? ` ${q.unit}` : ""}`;
    default: return Array.isArray(a) ? a.join(", ") : String(a);
  }
}

function result(q: QuizQuestion, fraction: number, feedback?: string): CheckResult {
  const max = q.points ?? 1;
  const score = round2(Math.max(0, Math.min(1, fraction)) * max);
  const out: CheckResult = { correct: fraction >= 1, score, max };
  if (q.explanation_md) out.explanation_md = q.explanation_md;
  const exp = expectedText(q);
  if (exp !== undefined) out.expected = exp;
  if (feedback) out.feedback_md = feedback;
  return out;
}

function checkNumeric(q: QuizQuestion, response: QuizResponse): CheckResult {
  const key = typeof q.answer === "number" ? q.answer : parseNumber(String(q.answer ?? ""))?.value;
  if (key === undefined || !Number.isFinite(key)) return result(q, 0, "This question has no numeric answer key.");
  const got = typeof response === "number" ? { value: response, unit: "" } : parseNumber(String(response));
  if (!got) return result(q, 0, "Enter a number, like 3.5, 1/2 or 2.1e-3.");
  if (got.unit && q.unit && normUnit(got.unit) !== normUnit(q.unit)) {
    return result(q, 0, `Check your units: the answer is in ${q.unit}.`);
  }
  if (got.unit && !q.unit && got.unit !== "%") return result(q, 0, "This answer doesn't take a unit.");
  return result(q, closeEnough(got.value, key, q.tolerance) ? 1 : 0);
}

function checkFill(q: QuizQuestion, response: QuizResponse): CheckResult {
  const keys = Array.isArray(q.answer) ? q.answer.map(String) : [String(q.answer ?? "")];
  if (keys.length > 1) {
    // Several blanks: one response per blank, partial credit. `accept` applies to every blank.
    const got = Array.isArray(response) ? response.map(String) : String(response).split(/\s*[;|]\s*/);
    const ok = keys.filter((k, i) => got[i] !== undefined && [k, ...(q.accept ?? [])].some((v) => sameText(v, got[i]!))).length;
    return result(q, ok / keys.length);
  }
  const r = Array.isArray(response) ? response.join(" ") : String(response);
  return result(q, [keys[0]!, ...(q.accept ?? [])].some((v) => sameText(v, r)) ? 1 : 0);
}

function checkMath(q: QuizQuestion, response: QuizResponse): CheckResult {
  const key = Array.isArray(q.answer) ? q.answer.map(String).join(", ") : String(q.answer ?? "");
  const r = Array.isArray(response) ? response.join(", ") : String(response);
  if (!r.trim()) return result(q, 0, "Enter an answer.");
  for (const k of [key, ...(q.accept ?? [])]) {
    const c = mathListEquivalent(k, r);
    if (c.equivalent) return result(q, 1);
    if (c.error && c.error.startsWith("Couldn't read")) return result(q, 0, c.error);
  }
  return result(q, 0);
}

/** Checks one response. `short` returns `needsJudge` unless it matches the key. */
export function checkAnswer(q: QuizQuestion, response: QuizResponse): CheckResult {
  switch (q.kind) {
    case "mcq":
      return result(q, choiceId(q, String(Array.isArray(response) ? response[0] ?? "" : response)) === String(q.answer) ? 1 : 0);
    case "multi": {
      const key = new Set(asArray(q.answer ?? []));
      const got = new Set(asArray(response).map((r) => choiceId(q, r)));
      const hits = [...got].filter((g) => key.has(g)).length;
      const wrong = got.size - hits;
      if (hits === key.size && wrong === 0) return result(q, 1);
      // Partial credit: right picks minus wrong picks, never below zero.
      return result(q, key.size ? (hits - wrong) / key.size : 0, wrong ? "Some of your choices are not correct." : "You missed at least one correct choice.");
    }
    case "truefalse": {
      const want = toBool(q.answer), got = toBool(Array.isArray(response) ? response[0] : response);
      if (got === null) return result(q, 0, "Answer True or False.");
      return result(q, got === want ? 1 : 0);
    }
    case "fill": return checkFill(q, response);
    case "numeric": return checkNumeric(q, response);
    case "math": return checkMath(q, response);
    case "order": {
      const key = asArray(q.answer ?? []);
      const got = asArray(response).map((r) => choiceId(q, r));
      const inPlace = key.filter((k, i) => got[i] === k).length;
      if (inPlace === key.length && got.length === key.length) return result(q, 1);
      return result(q, key.length ? inPlace / key.length : 0, `${inPlace} of ${key.length} in the right place.`);
    }
    case "short": {
      const r = Array.isArray(response) ? response.join(" ") : String(response);
      const keys = [...(typeof q.answer === "string" ? [q.answer] : []), ...(q.accept ?? [])];
      if (keys.some((k) => sameText(k, r))) return result(q, 1);
      return { ...result(q, 0), needsJudge: true };
    }
  }
}

// ── attempts ──────────────────────────────────────────────────────────────────
export interface AttemptSummary {
  score: number; max: number;
  byTopic: Record<string, { score: number; max: number }>;
  /** Question ids answered wrong or not at all. */
  missed: string[];
}

/** Totals for POST /edu/attempts/:id/finish. Unanswered questions count as missed with 0 points. */
export function summarizeAttempt(questions: QuizQuestion[], answers: Pick<AttemptAnswer, "questionId" | "correct" | "score">[]): AttemptSummary {
  const latest = new Map(answers.map((a) => [a.questionId, a]));
  const out: AttemptSummary = { score: 0, max: 0, byTopic: {}, missed: [] };
  for (const q of questions) {
    const a = latest.get(q.id);
    const max = q.points ?? 1;
    const score = a?.score ?? 0;
    out.score += score;
    out.max += max;
    const t = (out.byTopic[q.topic ?? "General"] ??= { score: 0, max: 0 });
    t.score = round2(t.score + score);
    t.max = round2(t.max + max);
    if (!a?.correct) out.missed.push(q.id);
  }
  out.score = round2(out.score);
  out.max = round2(out.max);
  return out;
}
