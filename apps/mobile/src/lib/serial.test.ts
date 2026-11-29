import { describe, expect, it } from "vitest";
import { coalesce } from "./serial";

describe("coalesce", () => {
  it("never overlaps runs and folds a burst into one follow-up", async () => {
    let active = 0, maxActive = 0, runs = 0;
    const f = coalesce(async () => { active++; maxActive = Math.max(maxActive, active); runs++; await new Promise((r) => setTimeout(r, 10)); active--; });
    await Promise.all([f(), f(), f(), f()]);
    expect(maxActive).toBe(1);
    expect(runs).toBe(2);
    await f();
    expect(runs).toBe(3);
  });
  it("keeps going after a failing run", async () => {
    let n = 0;
    const f = coalesce(async () => { n++; if (n === 1) throw new Error("x"); });
    await expect(f()).rejects.toThrow();
    await f();
    expect(n).toBe(2);
  });
});
