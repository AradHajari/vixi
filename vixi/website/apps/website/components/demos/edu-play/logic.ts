/**
 * Pure logic behind the playable education demos (components/demos/edu-play/*). No React, no DOM, so vitest covers it
 * (logic.test.ts) and the server and client render the same numbers.
 *
 * - plot(): a tiny function plotter for the graph-in-chat demo. It only knows the two families the demo offers
 *   (a·sin(b·x) and a cubic with a slider), which is all a landing page needs; the real app parses any expression.
 * - nextIntervals(): the four answer buttons of a flashcard and the gap each one schedules, on an FSRS-like curve.
 * - matchTiles(): the tiles of the match game, shuffled the same way on every render.
 */

export type GraphFn = "sin" | "poly";
export type GraphView = { xMin: number; xMax: number; yMin: number; yMax: number; width: number; height: number };

/** The function the demo draws, with slider a (and b for the sine). */
export function evalFn(fn: GraphFn, x: number, a: number, b: number): number {
  if (fn === "sin") return a * Math.sin(b * x);
  // a cubic with three real roots when a > 0: f(x) = 0.25·x³ − a·x
  return 0.25 * x * x * x - a * x;
}

/** Maps a point to SVG coordinates in `v`. */
export function toPx(v: GraphView, x: number, y: number): [number, number] {
  const px = ((x - v.xMin) / (v.xMax - v.xMin)) * v.width;
  const py = v.height - ((y - v.yMin) / (v.yMax - v.yMin)) * v.height;
  return [px, py];
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * An SVG path for `fn` over the view, sampled at `samples` points. Points outside the y range are clipped: the line
 * breaks (a new "M") instead of shooting off the canvas, so steep cubics stay tidy.
 */
export function plot(fn: GraphFn, a: number, b: number, v: GraphView, samples = 160): string {
  const parts: string[] = [];
  let pen = false;
  const pad = (v.yMax - v.yMin) * 0.08;
  for (let i = 0; i <= samples; i++) {
    const x = v.xMin + ((v.xMax - v.xMin) * i) / samples;
    const y = evalFn(fn, x, a, b);
    if (!Number.isFinite(y) || y > v.yMax + pad || y < v.yMin - pad) { pen = false; continue; }
    const [px, py] = toPx(v, x, y);
    parts.push(`${pen ? "L" : "M"}${r1(px)} ${r1(py)}`);
    pen = true;
  }
  return parts.join("");
}

/** Points worth marking: the sine's first peak, or the cubic's real roots (x where f(x) = 0). */
export function keyPoints(fn: GraphFn, a: number, b: number): Array<{ x: number; y: number }> {
  if (fn === "sin") return b === 0 ? [] : [{ x: Math.PI / (2 * b), y: a }];
  if (a <= 0) return [{ x: 0, y: 0 }];
  const r = Math.sqrt(4 * a);
  return [{ x: -r, y: 0 }, { x: 0, y: 0 }, { x: r, y: 0 }];
}

/* ---------- flashcards ---------- */

export type Rating = "again" | "hard" | "good" | "easy";
export const RATINGS: readonly Rating[] = ["again", "hard", "good", "easy"];

/** A card's memory state: stability in days (0 = a new card). */
export type CardState = { stability: number };

/**
 * What each button would schedule, in minutes. New cards use short learning steps (1 min, 6 min, 10 min, 4 days, as
 * FSRS's defaults do); review cards grow from their stability (Hard ≈ 1.2×, Good ≈ 2.5×, Easy ≈ 4×; Again goes back to
 * a 10-minute relearning step).
 */
export function nextIntervals(c: CardState): Record<Rating, number> {
  if (c.stability <= 0) return { again: 1, hard: 6, good: 10, easy: 4 * 1440 };
  const d = c.stability;
  return { again: 10, hard: Math.round(d * 1.2 * 1440), good: Math.round(d * 2.5 * 1440), easy: Math.round(d * 4 * 1440) };
}

/** The card after a rating (the demo shows the next card, so this only feeds the summary). */
export function rate(c: CardState, r: Rating): CardState {
  const mins = nextIntervals(c)[r];
  return { stability: r === "again" ? Math.max(0, c.stability * 0.4) : mins / 1440 };
}

/** An interval as the numbers + unit a button shows: [value, "min" | "h" | "d" | "mo"]. */
export function splitInterval(mins: number): [number, "min" | "h" | "d" | "mo"] {
  if (mins < 60) return [Math.max(1, Math.round(mins)), "min"];
  if (mins < 1440) return [Math.round(mins / 60), "h"];
  const days = Math.round(mins / 1440);
  if (days < 45) return [days, "d"];
  return [Math.round(days / 30), "mo"];
}

/* ---------- match game ---------- */

export type MatchTile = { id: string; pair: number; side: "term" | "def" };

/** 2 × n tiles in a fixed, mixed order (a term never sits right next to its own definition in reading order). */
export function matchTiles(pairs: number): MatchTile[] {
  const tiles: MatchTile[] = [];
  for (let i = 0; i < pairs; i++) tiles.push({ id: `t${i}`, pair: i, side: "term" }, { id: `d${i}`, pair: i, side: "def" });
  // a fixed permutation: terms in order, definitions rotated by one, interleaved
  const terms = tiles.filter((t) => t.side === "term");
  const defs = tiles.filter((t) => t.side === "def");
  const rotated = [...defs.slice(1), defs[0]];
  const out: MatchTile[] = [];
  for (let i = 0; i < pairs; i++) out.push(terms[i], rotated[i]);
  return out;
}

/* ---------- the handwritten answer used by the grading demos ---------- */

/** A student's worked answer (maths reads the same in every language, so it is not in the messages). */
export const HAND_LINES = ["x² − 5x + 6 = 0", "(x − 2)(x − 3) = 0", "x = 2,  x = −3"] as const;
export const MARGIN_CHECK = "2² − 5·2 + 6 = 0 ✓";
