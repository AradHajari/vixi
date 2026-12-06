import { describe, expect, it } from "vitest";
import { glideLimit, MIN_GLIDE_MS, revealStep, snapToWord } from "./reveal";

/** Runs the pacing at `frame` ms steps; `ended` decides per time. Returns [t, shown] samples. */
function run(total: number, until: number, endedAt: number, frame = 16.7) {
  const out: Array<[number, number]> = [];
  let s = 0;
  for (let t = frame; t <= until; t += frame) {
    s = revealStep(s, total, frame, t >= endedAt);
    out.push([t, s]);
  }
  return out;
}

describe("shared reveal pacing", () => {
  it("never overshoots and stops at the target", () => {
    expect(revealStep(10, 10, 16, false)).toBe(10);
    expect(revealStep(12, 10, 16, false)).toBe(10);
    expect(revealStep(0, 3, 1000, false)).toBe(3);
  });
  it("advances at least one char per frame and not at all without time", () => {
    expect(revealStep(0, 100, 0, false)).toBe(0);
    expect(revealStep(0, 1, 1, false)).toBe(1);
  });
  it("clamps a long stall to one 100 ms step", () => {
    expect(revealStep(0, 10_000, 5000, false)).toBeLessThan(revealStep(0, 10_000, 101, false) + 1);
  });
  it("snaps to whole words", () => {
    const t = "Hello wonderful world";
    expect(snapToWord(t, 0)).toBe(0);
    expect(snapToWord(t, 2)).toBe(5);
    expect(snapToWord(t, 8)).toBe(15);
    expect(snapToWord(t, 99)).toBe(t.length);
  });
  it("glides a 440-char burst in over 0.6-1.5 s with progressive lengths", () => {
    const f = run(440, 3000, 200);
    expect(f[0]![1]).toBeGreaterThanOrEqual(1);
    expect(f[0]![1]).toBeLessThanOrEqual(440 * 0.12);
    const seen = new Set<number>();
    for (let t = 100; t <= 3000; t += 100) seen.add(Math.floor(f.filter(([ft]) => ft <= t).at(-1)![1]));
    expect(seen.size).toBeGreaterThanOrEqual(6);
    const full = f.find(([, s]) => s >= 440)![0];
    expect(full).toBeGreaterThan(600);
    expect(full).toBeLessThan(1500);
  });
  it("finishes a 6000-char burst fast enough", () => {
    expect(run(6000, 1600, 0).at(-1)![1]).toBe(6000);
    const f = run(6000, 2000, 1e9);
    expect(f.at(-1)![1]).toBeGreaterThanOrEqual(6000 * 0.98);
  });
  it("keeps lag small on a steady stream", () => {
    let shown = 0, target = 0, maxBacklog = 0;
    for (let t = 0; t < 5000; t += 16.7) {
      target += 230 * 0.0167;
      shown = revealStep(shown, Math.floor(target), 16.7, false);
      if (t > 1000) maxBacklog = Math.max(maxBacklog, Math.floor(target) - shown);
    }
    expect(maxBacklog).toBeLessThan(150);
  });

  describe("a short burst still glides (the model finishes in a third of a second)", () => {
    /** Frames of a fresh reply: chars arrive linearly over `arrive` ms, the run ends `endLag` ms later. */
    function burst(total: number, arrive: number, endLag: number, frame = 16.7) {
      const changes: Array<[number, number]> = [];
      let pos = 0, born: number | null = null, shown = 0;
      for (let t = 0; t < 6000 && shown < total; t += frame) {
        const target = Math.floor(total * Math.min(1, t / arrive));
        if (target === 0) continue;
        born ??= t;
        pos = revealStep(pos, target, frame, t >= arrive + endLag, t - born);
        const k = Math.floor(pos);
        if (k !== shown) { shown = k; changes.push([t, k]); }
      }
      return changes;
    }
    for (const [name, total] of [["30 numbers, one per line (80 chars)", 80], ["30 words, one per line (240 chars)", 240], ["a paragraph (440 chars)", 440]] as const) {
      it(`${name}: first char at once, full text 600-1800 ms later, many distinct lengths`, () => {
        const f = burst(total, 300, 200);
        expect(f[0]![1]).toBeLessThanOrEqual(2);
        const span = f.at(-1)![0] - f[0]![0];
        expect(span).toBeGreaterThanOrEqual(600);
        expect(span).toBeLessThanOrEqual(1800);
        expect(new Set(f.map(([, k]) => k)).size).toBeGreaterThanOrEqual(6);
      });
    }
    it("does not hold back a reply that was already there, a long one after the first 0.8 s, or a tiny one", () => {
      expect(glideLimit(500, Infinity)).toBe(500);
      expect(glideLimit(500, MIN_GLIDE_MS)).toBe(500);
      expect(glideLimit(6000, 100)).toBeGreaterThan(700);
      expect(glideLimit(5, 100)).toBe(5); // "OK." is not slowed to a crawl
      expect(glideLimit(80, 0)).toBe(1);
      expect(glideLimit(80, 400)).toBeCloseTo(41, 0);
    });
    it("never goes backwards when the target grows while the cap is active", () => {
      let shown = 0;
      for (let i = 0; i < 40; i++) {
        const next = revealStep(shown, 40 + i * 6, 16.7, false, i * 16.7);
        expect(next).toBeGreaterThanOrEqual(shown);
        shown = next;
      }
    });
    it("a 6000-char burst is still fully visible within 1.6 s once ended", () => {
      const f = burst(6000, 300, 100);
      expect(f.at(-1)![0] - f[0]![0]).toBeLessThan(1600);
    });
  });
});
