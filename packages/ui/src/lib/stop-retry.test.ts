import { describe, expect, it } from "vitest";
import { stopWithRetry, waitRunsEnded } from "./chat-core";

const noWait = () => Promise.resolve();
describe("stopWithRetry", () => {
  it("retries only the run id it was issued for", async () => {
    const seen: string[] = [];
    await stopWithRetry(async (id) => { seen.push(id); return false; }, "run_old", () => false, 4, 0, noWait);
    expect(seen).toEqual(["run_old", "run_old", "run_old", "run_old"]);
  });
  it("stops retrying once a follow-up turn has started", async () => {
    let other = false, calls = 0;
    const n = await stopWithRetry(async () => { calls++; if (calls === 2) other = true; return false; }, "run_old", () => other, 6, 0, noWait);
    expect(n).toBe(2);
  });
  it("ends on success or error", async () => {
    expect(await stopWithRetry(async () => true, "r", () => false, 6, 0, noWait)).toBe(1);
    expect(await stopWithRetry(async () => { throw new Error("x"); }, "r", () => false, 6, 0, noWait)).toBe(1);
  });
});

describe("waitRunsEnded (a message right after Stop / Send now waits for the old run)", () => {
  const nowait = async () => undefined;
  it("polls until the ending run is no longer the active one", async () => {
    const seq = ["run_a", "run_a", null];
    const n = await waitRunsEnded(async () => seq.shift() ?? null, new Set(["run_a"]), 10_000, 250, nowait);
    expect(n).toBe(3);
  });
  it("another run active or a failing read never blocks the send", async () => {
    expect(await waitRunsEnded(async () => "run_b", new Set(["run_a"]), 10_000, 250, nowait)).toBe(1);
    expect(await waitRunsEnded(async () => { throw new Error("x"); }, new Set(["run_a"]), 10_000, 250, nowait)).toBe(1);
  });
  it("gives up after maxMs", async () => {
    expect(await waitRunsEnded(async () => "run_a", new Set(["run_a"]), 1000, 250, nowait)).toBe(5);
  });
});
