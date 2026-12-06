import type { CardState, Rating } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import {
  FSRS_DEFAULT_WEIGHTS, cardStateOr, dueCounts, stateFor, formatInterval, fuzzRange, isDue, newCardState, next, preview, retrievability, seededRandom, type FsrsOptions,
} from "./fsrs.ts";

const DAY = 86_400_000;
const T0 = new Date("2022-11-29T12:30:00Z");
const w = FSRS_DEFAULT_WEIGHTS;
const days = (s: CardState) => Math.floor((Date.parse(s.due) - Date.parse(s.lastReview!)) / DAY);
const minutes = (s: CardState) => Math.round((Date.parse(s.due) - Date.parse(s.lastReview!)) / 60_000);

/** Reviews in sequence, each at the previous due time (the py-fsrs test pattern). */
function history(ratings: Rating[], opts: FsrsOptions = { fuzz: false }) {
  let s = newCardState(T0);
  let now = T0;
  const out: number[] = [];
  for (const r of ratings) {
    s = next(s, r, now, opts).state;
    out.push(days(s));
    now = new Date(s.due);
  }
  return { out, s };
}

describe("FSRS-5 published vectors (py-fsrs 5.1.3 tests/test_basic.py)", () => {
  it("test_review_card interval history", () => {
    expect(history([3, 3, 3, 3, 3, 3, 1, 1, 3, 3, 3, 3, 3]).out).toEqual([0, 4, 14, 44, 125, 328, 0, 0, 7, 16, 34, 71, 142]);
  });
  it("test_memo_state: stability 49, difficulty 7.0866", () => {
    let s = newCardState(T0);
    let now = T0;
    const ratings: Rating[] = [1, 3, 3, 3, 3, 3];
    const ivl = [0, 0, 1, 3, 8, 21];
    ratings.forEach((r, i) => {
      s = next(s, r, now).state;
      now = new Date(now.getTime() + ivl[i]! * DAY);
    });
    s = next(s, 3, now).state;
    expect(Math.round(s.stability)).toBe(49);
    expect(Number(s.difficulty.toFixed(4))).toBe(7.0866);
  });
  it("test_repeated_correct_reviews: Easy ×10 → difficulty 1", () => {
    let s = newCardState(T0);
    for (let i = 0; i < 10; i++) s = next(s, 4, new Date(T0.getTime() + i), { fuzz: false }).state;
    expect(s.difficulty).toBe(1);
  });
});

describe("initial memory state", () => {
  it("first rating sets w[g-1] and D0(g) = w4 - e^(w5(g-1)) + 1", () => {
    const p = preview(newCardState(T0), T0, { fuzz: false });
    for (const g of [1, 2, 3, 4] as Rating[]) {
      expect(p[g].state.stability).toBe(w[g - 1]);
      expect(p[g].state.difficulty).toBeCloseTo(w[4]! - Math.exp(w[5]! * (g - 1)) + 1, 10);
    }
    expect(p[3].state.difficulty).toBeCloseTo(5.282434, 5);
    expect(p[3].state.stability).toBe(3.173);
  });
  it("retrievability: 0 before a review, 0.9 after one stability's worth of days", () => {
    const s = newCardState(T0);
    expect(retrievability(s, T0)).toBe(0);
    const r = { ...s, state: "review" as const, stability: 10, lastReview: T0.toISOString() };
    expect(retrievability(r, new Date(T0.getTime() + 10 * DAY))).toBeCloseTo(0.9, 10);
    expect(retrievability(r, T0)).toBe(1);
  });
});

describe("learning steps (1m, 10m) and relearning (10m)", () => {
  it("new card: Again 1m, Hard 5.5m, Good 10m, Easy graduates", () => {
    const p = preview(newCardState(T0), T0, { fuzz: false });
    expect(p[1].intervalMs).toBe(60_000);
    expect(p[1].state).toMatchObject({ state: "learning", step: 0 });
    expect(p[2].intervalMs).toBe(330_000);
    expect(p[2].state.step).toBe(0);
    expect(p[3].intervalMs).toBe(600_000);
    expect(p[3].state).toMatchObject({ state: "learning", step: 1 });
    expect(p[4].state.state).toBe("review");
    expect(p[4].state.scheduledDays).toBe(16); // round(15.69105)
    expect([p[1].label, p[2].label, p[3].label, p[4].label]).toEqual(["1m", "6m", "10m", "16d"]);
  });
  it("Good on the last step graduates; Hard keeps the step", () => {
    const s1 = next(newCardState(T0), 3, T0, { fuzz: false }).state;
    const at = new Date(s1.due);
    const p = preview(s1, at, { fuzz: false });
    expect(p[2].state).toMatchObject({ state: "learning", step: 1 });
    expect(minutes(p[2].state)).toBe(10);
    expect(p[3].state.state).toBe("review");
    expect(p[3].state.step).toBeUndefined();
    expect(p[1].state).toMatchObject({ state: "learning", step: 0 });
  });
  it("single learning step: Hard = 1.5× the step", () => {
    const p = preview(newCardState(T0), T0, { fuzz: false, learningSteps: [4] });
    expect(p[2].intervalMs).toBe(6 * 60_000);
    expect(p[3].state.state).toBe("review");
  });
  it("lapse → relearning 10m (lapses+1), then Good returns to review", () => {
    const { s } = history([3, 3, 3]);
    const lapsed = next(s, 1, new Date(s.due), { fuzz: false }).state;
    expect(lapsed).toMatchObject({ state: "relearning", step: 0, lapses: 1, reps: 4 });
    expect(minutes(lapsed)).toBe(10);
    const p = preview(lapsed, new Date(lapsed.due), { fuzz: false });
    expect(p[1].state).toMatchObject({ state: "relearning", step: 0 });
    expect(minutes(p[2].state)).toBe(15);
    expect(p[3].state.state).toBe("review");
    expect(days(p[3].state)).toBeGreaterThanOrEqual(1);
    expect(p[4].state.state).toBe("review");
  });
  it("two relearning steps: Good advances, Hard on step 0 averages, Hard on step 1 repeats it", () => {
    const opts = { fuzz: false, relearningSteps: [1, 10] };
    const { s } = history([3, 3, 3]);
    const lapsed = next(s, 1, new Date(s.due), opts).state;
    const p = preview(lapsed, new Date(lapsed.due), opts);
    expect(p[2].intervalMs).toBe(330_000);
    expect(p[3].state).toMatchObject({ state: "relearning", step: 1 });
    expect(preview(p[3].state, new Date(p[3].due), opts)[2].intervalMs).toBe(600_000);
  });
  it("no learning / relearning steps: straight to review", () => {
    const opts = { fuzz: false, learningSteps: [], relearningSteps: [] };
    const s = next(newCardState(T0), 1, T0, opts).state;
    expect(s.state).toBe("review");
    expect(days(s)).toBeGreaterThanOrEqual(1);
    const again = next(s, 1, new Date(s.due), opts).state;
    expect(again.state).toBe("review");
    expect(again.lapses).toBe(1);
  });
  it("a card left past the last step (fewer steps now) graduates on Hard/Good/Easy", () => {
    const s: CardState = { ...newCardState(T0), state: "learning", step: 3, stability: 2, difficulty: 5, reps: 2, lastReview: T0.toISOString() };
    const p = preview(s, new Date(T0.getTime() + 600_000), { fuzz: false });
    expect(p[2].state.state).toBe("review");
    expect(p[1].state).toMatchObject({ state: "learning", step: 0 });
  });
  it("a learning card reviewed a day or more later uses the long-term formula", () => {
    const s: CardState = { ...newCardState(T0), state: "learning", step: 1, stability: 3, difficulty: 5, reps: 1, lastReview: T0.toISOString() };
    const p = preview(s, new Date(T0.getTime() + 3 * DAY), { fuzz: false });
    expect(p[3].state.stability).toBeGreaterThan(3);
    expect(p[3].state.elapsedDays).toBe(3);
  });
});

describe("review scheduling", () => {
  const { s } = history([3, 3, 3, 3]);
  const at = new Date(s.due);
  it("Again < Hard ≤ Good < Easy, and next() matches preview", () => {
    const r = next(s, 3, at, { fuzz: false });
    const p = r.preview;
    expect(r.state).toEqual(p[3].state);
    expect(p[1].intervalMs).toBeLessThan(p[2].intervalMs);
    expect(p[2].intervalMs).toBeLessThanOrEqual(p[3].intervalMs);
    expect(p[3].intervalMs).toBeLessThan(p[4].intervalMs);
    expect(p[3].state.reps).toBe(s.reps + 1);
    expect(p[3].state.elapsedDays).toBe(s.scheduledDays);
  });
  it("retention 0.9 → interval ≈ stability; higher retention → shorter", () => {
    const p = preview(s, at, { fuzz: false });
    expect(p[3].state.scheduledDays).toBe(Math.round(p[3].state.stability));
    expect(preview(s, at, { fuzz: false, retention: 0.97 })[3].state.scheduledDays).toBeLessThan(p[3].state.scheduledDays);
  });
  it("maximum interval clamps every rating", () => {
    const p = preview(s, at, { fuzz: false, maxInterval: 10 });
    expect(p[3].state.scheduledDays).toBe(10);
    expect(p[4].state.scheduledDays).toBe(10);
    const big = history([4, 4, 4, 4, 4], { maxInterval: 100, seed: "c1" }).out;
    expect(Math.max(...big)).toBeLessThanOrEqual(100);
  });
  it("Hard never exceeds Good after ordering (custom weights with no hard penalty)", () => {
    const ww = [...w];
    ww[15] = 1.5;
    const p = preview(s, at, { fuzz: false, w: ww });
    expect(p[2].intervalMs).toBe(p[3].intervalMs);
  });
});

describe("fuzz", () => {
  const { s } = history([3, 3, 3]);
  const at = new Date(s.due);
  const plain = preview(s, at, { fuzz: false })[3].state.scheduledDays;
  it("is deterministic by seed and stays in the FSRS range", () => {
    const a = preview(s, at, { seed: "card-1" });
    expect(preview(s, at, { seed: "card-1" })).toEqual(a);
    const [lo, hi] = fuzzRange(plain);
    const seen = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const d = preview(s, at, { seed: `c${i}` })[3].state.scheduledDays;
      expect(d).toBeGreaterThanOrEqual(lo);
      expect(d).toBeLessThanOrEqual(hi);
      seen.add(d);
    }
    expect(seen.size).toBeGreaterThan(1);
  });
  it("leaves short intervals and learning steps alone", () => {
    const p = preview(newCardState(T0), T0, { seed: "x" });
    expect(p[3].intervalMs).toBe(600_000);
    const noSteps = { learningSteps: [], seed: "x" };
    expect(preview(newCardState(T0), T0, noSteps)[1].state.scheduledDays).toBe(1);
    expect(preview(newCardState(T0), T0, noSteps)[2].state.scheduledDays).toBe(1);
  });
  it("ranges match py-fsrs (_get_fuzz_range)", () => {
    expect(fuzzRange(3)).toEqual([2, 4]);
    expect(fuzzRange(14)).toEqual([12, 16]);
    expect(fuzzRange(100)).toEqual([93, 107]);
    expect(fuzzRange(100, 95)).toEqual([93, 95]);
  });
  it("seededRandom is uniform-ish in [0, 1)", () => {
    const xs = Array.from({ length: 1000 }, (_, i) => seededRandom(`s${i}`));
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThan(1);
    expect(xs.reduce((a, b) => a + b, 0) / xs.length).toBeGreaterThan(0.4);
    expect(xs.reduce((a, b) => a + b, 0) / xs.length).toBeLessThan(0.6);
  });
});

describe("helpers", () => {
  it("formatInterval", () => {
    expect(formatInterval(30_000)).toBe("<1m");
    expect(formatInterval(60_000)).toBe("1m");
    expect(formatInterval(600_000)).toBe("10m");
    expect(formatInterval(3_600_000)).toBe("1h");
    expect(formatInterval(5 * 3_600_000)).toBe("5h");
    expect(formatInterval(3 * DAY)).toBe("3d");
    expect(formatInterval(60 * DAY)).toBe("2mo");
    expect(formatInterval(438 * DAY)).toBe("1.2y");
    expect(formatInterval(730 * DAY)).toBe("2y");
  });
  it("isDue and dueCounts", () => {
    const n = newCardState(T0);
    const later = new Date(T0.getTime() + DAY);
    const learning: CardState = { ...n, state: "learning", due: T0.toISOString() };
    const relearning: CardState = { ...n, state: "relearning", due: T0.toISOString() };
    const review: CardState = { ...n, state: "review", due: T0.toISOString() };
    const future: CardState = { ...n, state: "review", due: new Date(T0.getTime() + 2 * DAY).toISOString() };
    expect(isDue(n, T0)).toBe(true);
    expect(isDue(future, later)).toBe(false);
    expect(dueCounts([n, learning, relearning, review, future], later)).toEqual({ new: 1, learning: 2, review: 1 });
  });
});

describe("cards without a state (never reviewed: the server sends null / omits it)", () => {
  it("preview and next treat null / undefined as a new card", () => {
    expect(preview(null, T0)).toEqual(preview(newCardState(T0), T0));
    expect(next(undefined, 1, T0).state).toEqual(next(newCardState(T0), 1, T0).state);
    expect(preview(null, T0)[1].label).toBe("1m");
  });
  it("retrievability, isDue and dueCounts accept null", () => {
    expect(retrievability(null, T0)).toBe(0);
    expect(retrievability(undefined, T0)).toBe(0);
    expect(isDue(null, T0)).toBe(true);
    expect(isDue({ ...newCardState(T0), due: "garbage" }, T0)).toBe(true);
    expect(dueCounts([null, newCardState(T0), undefined], T0).new).toBe(3);
  });
  it("cardStateOr and stateFor", () => {
    const s = { ...newCardState(T0), reps: 2 };
    expect(cardStateOr(null, T0)).toEqual(newCardState(T0));
    expect(cardStateOr(s, T0)).toBe(s);
    expect(stateFor({}, "a")).toBeNull();
    expect(stateFor({ states: {} }, "a")).toBeNull();
    expect(stateFor({ states: { a: s } }, "a")).toBe(s);
  });
});
