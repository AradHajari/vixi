import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { heldGate } from "./held";

describe("heldGate (Summarizing… never flashes)", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("a compaction that ends within 400 ms is never shown", () => {
    const seen: boolean[] = [];
    const g = heldGate(400, (h) => seen.push(h));
    g.set(true);
    vi.advanceTimersByTime(399);
    g.set(false);
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual([]);
  });

  it("one that lasts shows after 400 ms and hides the moment it ends", () => {
    const seen: boolean[] = [];
    const g = heldGate(400, (h) => seen.push(h));
    g.set(true);
    vi.advanceTimersByTime(400);
    expect(seen).toEqual([true]);
    g.set(true); // re-renders while it lasts change nothing
    vi.advanceTimersByTime(5000);
    expect(seen).toEqual([true]);
    g.set(false);
    expect(seen).toEqual([true, false]);
  });

  it("dispose cancels a pending show", () => {
    const seen: boolean[] = [];
    const g = heldGate(400, (h) => seen.push(h));
    g.set(true);
    g.dispose();
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual([]);
  });
});
