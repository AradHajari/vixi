// FSRS-5 spaced-repetition scheduler (docs/education/CONTRACT.md §2.1 review). Same formulas and step semantics as
// py-fsrs 5.x / ts-fsrs (FSRS-5, 19 weights): learning steps 1m, 10m; relearning 10m; desired retention 0.9.
// Pure and deterministic: fuzz is seeded, so control (authoritative) and clients (preview) agree.
import type { CardState, Rating } from "@hermes/protocol";

export const FSRS_DEFAULT_WEIGHTS: readonly number[] = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192, 1.01925, 1.9395, 0.11, 0.29605,
  2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
];
export const FSRS_DECAY = -0.5;
/** 0.9^(1/DECAY) - 1 = 19/81, so that R(t = S) = 0.9. */
export const FSRS_FACTOR = 19 / 81;
const S_MIN = 0.01;
const MINUTE = 60_000;
const DAY = 86_400_000;
const RATINGS: readonly Rating[] = [1, 2, 3, 4];

export interface FsrsOptions {
  w?: readonly number[];
  /** Desired retention (default 0.9). */
  retention?: number;
  /** Days (default 36500). */
  maxInterval?: number;
  /** Minutes (default [1, 10]). Empty: new cards graduate on the first review. */
  learningSteps?: readonly number[];
  /** Minutes (default [10]). Empty: a lapse stays in review. */
  relearningSteps?: readonly number[];
  /** Spread review intervals ≥ 2.5 days a little (default true). */
  fuzz?: boolean;
  /** Fuzz seed (e.g. the card id); combined with `reps`. Default: the review time. */
  seed?: string;
}
export interface ReviewPreview { state: CardState; due: string; intervalMs: number; label: string }

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function newCardState(now: Date): CardState {
  return { due: now.toISOString(), stability: 0, difficulty: 0, elapsedDays: 0, scheduledDays: 0, reps: 0, lapses: 0, state: "new", lastReview: null, step: 0 };
}

/** A card state the server may omit (never reviewed). */
export type MaybeState = CardState | null | undefined;
/** The state, or a fresh new-card state when there is none. */
export function cardStateOr(state: MaybeState, now: Date): CardState {
  return state ?? newCardState(now);
}
/** A deck's state for one card; null when the deck has no `states` or no entry for it. */
export function stateFor(deck: { states?: Record<string, CardState> }, cardId: string): CardState | null {
  return deck.states?.[cardId] ?? null;
}

/** Whole days between two instants (floor), never negative. */
function daysBetween(from: string | null, now: Date): number {
  if (!from) return 0;
  return Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / DAY));
}

export function forgettingCurve(elapsedDays: number, stability: number): number {
  return (1 + FSRS_FACTOR * elapsedDays / stability) ** FSRS_DECAY;
}

/** Probability of recall now (0 for a card never reviewed). */
export function retrievability(state: MaybeState, now: Date): number {
  if (!state?.lastReview || state.stability <= 0) return 0;
  return forgettingCurve(daysBetween(state.lastReview, now), state.stability);
}

// ── Memory model ──────────────────────────────────────────────────────────────
function model(w: readonly number[]) {
  const initS = (g: Rating) => Math.max(w[g - 1]!, 0.1);
  const initD = (g: Rating) => clamp(w[4]! - Math.exp(w[5]! * (g - 1)) + 1, 1, 10);
  const nextD = (d: number, g: Rating) => {
    const delta = -w[6]! * (g - 3);
    const damped = d + (10 - d) * delta / 9;
    return clamp(w[7]! * initD(4) + (1 - w[7]!) * damped, 1, 10);
  };
  const recallS = (d: number, s: number, r: number, g: Rating) => {
    const hard = g === 2 ? w[15]! : 1;
    const easy = g === 4 ? w[16]! : 1;
    return s * (1 + Math.exp(w[8]!) * (11 - d) * s ** -w[9]! * (Math.exp((1 - r) * w[10]!) - 1) * hard * easy);
  };
  const forgetS = (d: number, s: number, r: number) => Math.min(
    w[11]! * d ** -w[12]! * ((s + 1) ** w[13]! - 1) * Math.exp((1 - r) * w[14]!),
    s / Math.exp(w[17]! * w[18]!),
  );
  const shortS = (s: number, g: Rating) => s * Math.exp(w[17]! * (g - 3 + w[18]!));
  return { initS, initD, nextD, recallS, forgetS, shortS };
}

// ── Fuzz ──────────────────────────────────────────────────────────────────────
const FUZZ_RANGES = [{ start: 2.5, end: 7, factor: 0.15 }, { start: 7, end: 20, factor: 0.1 }, { start: 20, end: Infinity, factor: 0.05 }];
/** Seeded uniform [0, 1): FNV-1a of the seed → mulberry32. */
export function seededRandom(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193);
  let t = (h + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
/** [min, max] days a fuzzed interval may land in. */
export function fuzzRange(days: number, maxInterval = 36500): [number, number] {
  let delta = 1;
  for (const f of FUZZ_RANGES) delta += f.factor * Math.max(Math.min(days, f.end) - f.start, 0);
  const hi = Math.min(Math.round(days + delta), maxInterval);
  const lo = Math.min(Math.max(2, Math.round(days - delta)), hi);
  return [lo, hi];
}
function fuzzDays(days: number, rand: number, maxInterval: number): number {
  if (days < 2.5) return days;
  const [lo, hi] = fuzzRange(days, maxInterval);
  return Math.min(Math.floor(rand * (hi - lo + 1) + lo), maxInterval);
}

// ── Scheduler ─────────────────────────────────────────────────────────────────
interface Outcome { state: CardState; minutes: number | null; days: number | null }

function outcome(prev: CardState, g: Rating, now: Date, o: Required<Omit<FsrsOptions, "seed">>, m: ReturnType<typeof model>): Outcome {
  const elapsed = daysBetween(prev.lastReview, now);
  const fresh = prev.state === "new" || prev.stability <= 0;
  let s: number;
  let d: number;
  if (fresh) {
    s = m.initS(g);
    d = m.initD(g);
  } else if (prev.lastReview && elapsed < 1) {
    s = m.shortS(prev.stability, g);
    d = m.nextD(prev.difficulty, g);
  } else {
    const r = retrievability(prev, now);
    s = g === 1 ? m.forgetS(prev.difficulty, prev.stability, r) : m.recallS(prev.difficulty, prev.stability, r, g);
    d = m.nextD(prev.difficulty, g);
  }
  s = Math.max(S_MIN, s);
  const ivl = (stab: number) => clamp(Math.round(stab / FSRS_FACTOR * (o.retention ** (1 / FSRS_DECAY) - 1)), 1, o.maxInterval);
  const base: CardState = {
    ...prev, stability: s, difficulty: d, elapsedDays: elapsed, reps: prev.reps + 1, lastReview: now.toISOString(),
    lapses: prev.lapses + (prev.state === "review" && g === 1 ? 1 : 0),
  };
  const review = (): Outcome => ({ state: { ...base, state: "review", step: undefined }, minutes: null, days: ivl(s) });
  const stepped = (kind: "learning" | "relearning", steps: readonly number[], step: number): Outcome => {
    const at = (i: number, minutes: number): Outcome => ({ state: { ...base, state: kind, step: i }, minutes, days: null });
    if (!steps.length || (step >= steps.length && g !== 1)) return review();
    if (g === 1) return at(0, steps[0]!);
    if (g === 2) {
      if (step === 0) return at(0, steps.length === 1 ? steps[0]! * 1.5 : (steps[0]! + steps[1]!) / 2);
      return at(step, steps[step]!);
    }
    if (g === 3) return step + 1 >= steps.length ? review() : at(step + 1, steps[step + 1]!);
    return review();
  };
  if (prev.state === "review") {
    if (g === 1 && o.relearningSteps.length) return { state: { ...base, state: "relearning", step: 0 }, minutes: o.relearningSteps[0]!, days: null };
    return review();
  }
  if (prev.state === "relearning") return stepped("relearning", o.relearningSteps, prev.step ?? 0);
  return stepped("learning", o.learningSteps, fresh ? 0 : prev.step ?? 0);
}

/** What each rating would do to this card now (Again/Hard/Good/Easy buttons show `label`). */
export function preview(input: MaybeState, now: Date, opts: FsrsOptions = {}): Record<Rating, ReviewPreview> {
  const state = cardStateOr(input, now);
  const o = {
    w: opts.w ?? FSRS_DEFAULT_WEIGHTS, retention: opts.retention ?? 0.9, maxInterval: opts.maxInterval ?? 36500,
    learningSteps: opts.learningSteps ?? [1, 10], relearningSteps: opts.relearningSteps ?? [10], fuzz: opts.fuzz ?? true,
  };
  const m = model(o.w);
  const outs = RATINGS.map((g) => outcome(state, g, now, o, m));
  if (o.fuzz) {
    const rand = seededRandom(`${opts.seed ?? now.toISOString()}:${state.reps}`);
    for (const x of outs) if (x.days !== null) x.days = fuzzDays(x.days, rand, o.maxInterval);
  }
  // Review buttons stay ordered: Hard ≤ Good < Easy (as ts-fsrs). Good itself is never moved.
  const [, hard, good, easy] = outs as [Outcome, Outcome, Outcome, Outcome];
  if (good.days !== null) {
    if (hard.days !== null) hard.days = Math.min(hard.days, good.days);
    if (easy.days !== null) easy.days = Math.min(Math.max(easy.days, good.days + 1), Math.max(o.maxInterval, good.days));
  }
  const out = {} as Record<Rating, ReviewPreview>;
  outs.forEach((x, i) => {
    const intervalMs = x.days !== null ? x.days * DAY : Math.round(x.minutes! * MINUTE);
    const due = new Date(now.getTime() + intervalMs).toISOString();
    out[RATINGS[i]!] = { state: { ...x.state, due, scheduledDays: x.days ?? 0 }, due, intervalMs, label: formatInterval(intervalMs) };
  });
  return out;
}

/** Applies a rating. `preview` describes all four choices from the input state (`preview[rating].state === state`). */
export function next(state: MaybeState, rating: Rating, now: Date, opts: FsrsOptions = {}): { state: CardState; preview: Record<Rating, ReviewPreview> } {
  const p = preview(state, now, opts);
  return { state: p[rating].state, preview: p };
}

/** Short interval label: "<1m", "10m", "3h", "4d", "2mo", "1.2y". */
export function formatInterval(ms: number): string {
  const min = ms / MINUTE;
  if (min < 1) return "<1m";
  if (min < 59.5) return `${Math.round(min)}m`;
  const h = min / 60;
  if (h < 23.5) return `${Math.round(h)}h`;
  const d = ms / DAY;
  if (d < 29.5) return `${Math.round(d)}d`;
  if (d < 365) return `${Math.max(1, Math.round(d / 30))}mo`;
  return `${Number((d / 365).toFixed(1))}y`;
}

/** No state = a new card = due. A malformed due date counts as due. */
export function isDue(state: MaybeState, now: Date): boolean {
  if (!state) return true;
  return !(Date.parse(state.due) > now.getTime());
}

/** Due cards by queue: new, learning (+ relearning), review. */
export function dueCounts(states: readonly MaybeState[], now: Date): { new: number; learning: number; review: number } {
  const c = { new: 0, learning: 0, review: 0 };
  for (const s of states) {
    if (!isDue(s, now)) continue;
    if (!s || s.state === "new") c.new++;
    else if (s.state === "review") c.review++;
    else c.learning++;
  }
  return c;
}
export { next as fsrsNext, preview as fsrsPreview };
