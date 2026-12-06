import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Clock, PACE } from "./timeline";

describe("Clock", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.stubGlobal("window", globalThis);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("wakes once per publish step, not every frame, and still advances at 1/PACE", () => {
    const ticks: number[] = [];
    const c = new Clock({ duration: 100_000, loop: false, onTick: (t) => ticks.push(t) });
    c.play();
    vi.advanceTimersByTime(1000);
    // 40 ms of script time = 56 ms of wall time per tick: ~18 wake-ups a second instead of 60.
    expect(ticks.length).toBeGreaterThanOrEqual(16);
    expect(ticks.length).toBeLessThanOrEqual(18);
    expect(c.t).toBeGreaterThan(1000 / PACE - 60);
    expect(c.t).toBeLessThanOrEqual(1000 / PACE + 1);
    c.pause();
    const n = ticks.length;
    vi.advanceTimersByTime(1000);
    expect(ticks.length).toBe(n);
    expect(c.running).toBe(false);
  });

  it("crosses exactly one 40 ms step per wake-up, so step-bucketed renders never skip a tick", () => {
    const ticks: number[] = [];
    const c = new Clock({ duration: 100_000, loop: false, onTick: (t) => ticks.push(t) });
    c.seek(13);
    ticks.length = 0;
    c.play();
    vi.advanceTimersByTime(3000);
    c.pause();
    const buckets = [13, ...ticks].map((t) => Math.floor(t / 40));
    for (let i = 1; i < buckets.length; i++) expect(buckets[i]! - buckets[i - 1]!).toBe(1);
  });

  it("stops at the end when not looping and calls onEnd", () => {
    const onEnd = vi.fn();
    const c = new Clock({ duration: 200, loop: false, onTick: () => {}, onEnd });
    c.play();
    vi.advanceTimersByTime(1000);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(c.t).toBe(200);
    expect(c.running).toBe(false);
  });
});
