// Service removals reach the swarm manager one at a time (a concurrent burst crashed dockerd: drivers/docker.ts).
import { describe, expect, it } from "vitest";
import { removals } from "../src/drivers/docker";

describe("removals", () => {
  it("never overlaps, keeps order, and a failure does not block the queue", async () => {
    let live = 0, peak = 0;
    const order: number[] = [];
    const job = (i: number, fail = false) => () => new Promise<number>((res, rej) => {
      live++; peak = Math.max(peak, live);
      setTimeout(() => { live--; order.push(i); fail ? rej(new Error("x")) : res(i); }, 5);
    });
    const out = await Promise.allSettled([removals(job(1), 1), removals(job(2, true), 1), removals(job(3), 1), removals(job(4), 1)]);
    expect(peak).toBe(1);
    expect(order).toEqual([1, 2, 3, 4]);
    expect(out.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled", "fulfilled"]);
  });
});
