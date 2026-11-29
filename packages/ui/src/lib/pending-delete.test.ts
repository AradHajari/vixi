import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPendingDeletes } from "./pending-delete";

describe("createPendingDeletes", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const make = (commit = vi.fn(async () => undefined)) => {
    const onError = vi.fn();
    const changes: string[][] = [];
    const p = createPendingDeletes({ delayMs: 5000, commit, onError, onChange: (s) => changes.push([...s]) });
    return { p, commit, onError, changes };
  };

  it("commits once after the delay", async () => {
    const { p, commit, changes } = make();
    p.schedule("a");
    expect(p.has("a")).toBe(true);
    await vi.advanceTimersByTimeAsync(4999);
    expect(commit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith("a", false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(p.has("a")).toBe(false);
    expect(changes.at(-1)).toEqual([]);
  });

  it("cancel before the delay means no commit", async () => {
    const { p, commit } = make();
    p.schedule("a");
    expect(p.cancel("a")).toBe(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(commit).not.toHaveBeenCalled();
    expect(p.has("a")).toBe(false);
    expect(p.cancel("a")).toBe(false);
  });

  it("cancel after the commit is too late", async () => {
    const { p, commit } = make();
    p.schedule("a");
    await vi.advanceTimersByTimeAsync(5000);
    expect(p.cancel("a")).toBe(false);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("flush(true) commits everything with keepalive, once", async () => {
    const { p, commit } = make();
    p.schedule("a");
    p.schedule("b");
    p.flush(true);
    expect(commit).toHaveBeenCalledWith("a", true);
    expect(commit).toHaveBeenCalledWith("b", true);
    p.flush(true);
    await vi.advanceTimersByTimeAsync(6000);
    expect(commit).toHaveBeenCalledTimes(2);
  });

  it("an error calls onError and clears the id", async () => {
    const { p, onError } = make(vi.fn(async () => { throw new Error("nope"); }));
    p.schedule("a");
    await vi.advanceTimersByTimeAsync(5000);
    expect(onError).toHaveBeenCalledWith("a", expect.any(Error));
    expect(p.has("a")).toBe(false);
  });

  it("each id has its own timer", async () => {
    const { p, commit } = make();
    p.schedule("a");
    await vi.advanceTimersByTimeAsync(3000);
    p.schedule("b");
    await vi.advanceTimersByTimeAsync(2000);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(p.has("b")).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(commit).toHaveBeenCalledTimes(2);
  });
});
