import { afterEach, describe, expect, it, vi } from "vitest";
import { pollChain } from "./poll-chain";

afterEach(() => { vi.useRealTimers(); });

describe("pollChain (connect-this-computer wait)", () => {
  it("never overlaps slow checks, so a success fires once", async () => {
    vi.useFakeTimers();
    let calls = 0, done = 0;
    // Each check takes 4 s (slower than the 1.5 s period) and reports connected.
    const check = () => new Promise<boolean>((res) => { calls++; setTimeout(() => res(true), 4000); });
    pollChain(async (stopped) => { if (await check()) { if (!stopped()) done++; return true; } }, 1500);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toBe(1);
    expect(done).toBe(1);
  });

  it("a check that resolves after stop does nothing, and no tick runs after it", async () => {
    vi.useFakeTimers();
    let calls = 0, done = 0;
    const stop = pollChain(async (stopped) => {
      calls++;
      await new Promise((r) => setTimeout(r, 4000));
      if (stopped()) return true;
      done++;
      return true;
    }, 1500);
    await vi.advanceTimersByTimeAsync(2000); // the first check is in flight
    stop(); // the dialog closed
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toBe(1);
    expect(done).toBe(0);
  });

  it("keeps polling after a throwing tick", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const stop = pollChain(async () => { calls++; throw new Error("asleep"); }, 1500);
    await vi.advanceTimersByTimeAsync(4600);
    expect(calls).toBe(3);
    stop();
  });
});
