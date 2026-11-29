import { describe, expect, it } from "vitest";
import { HELPER_REREADS_MS, staleRowDelay, staleRowVerdict } from "./stale-row";

describe("S11 stale running row", () => {
  it("checks soon, then a few slower times, then stops (no endless polling against an inconsistent server)", () => {
    expect([0, 1, 2, 3, 4, 5].map(staleRowDelay)).toEqual([3000, 15_000, 15_000, 15_000, null, null]);
  });
  it("only an answer with no active run sets the row idle", () => {
    expect(staleRowVerdict({ activeRunId: null })).toBe("idle");
  });
  it("a run still going (another device, or a stop still cancelling) is never followed or changed: wait", () => {
    expect(staleRowVerdict({ activeRunId: "run_1" })).toBe("wait");
  });
  it("no answer (offline, error) waits", () => {
    expect(staleRowVerdict(null)).toBe("wait");
    expect(staleRowVerdict(undefined)).toBe("wait");
  });
  it("helpers are read at the turn's end and again after it (a helper finishing during the follow-up)", () => {
    expect(HELPER_REREADS_MS[0]).toBe(0);
    expect(HELPER_REREADS_MS.length).toBeGreaterThanOrEqual(2);
  });
});
