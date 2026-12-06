import { describe, expect, it } from "vitest";
import { durationLabel, meterUsd, meterView, nextUtcMidnight } from "@/lib/usage-meter";

const NOW = new Date("2026-12-06T18:48:00Z");

describe("allowance meter", () => {
  it("shows nothing used before the key exists, resetting at the next UTC midnight", () => {
    const v = meterView({ dailyAllowanceUsd: 0.5, spentTodayUsd: 0, resetsAt: null }, NOW);
    expect(v).toMatchObject({ percent: 0, state: "ok", usedLabel: "$0.00", allowanceLabel: "$0.50", resetsIn: "in 5 h 12 min" });
    expect(v.resetsAt.toISOString()).toBe("2026-12-07T00:00:00.000Z");
  });

  it("uses LiteLLM's reset time and flags high and exhausted use", () => {
    const resetsAt = "2026-12-07T00:00:00+00:00";
    expect(meterView({ dailyAllowanceUsd: 5, spentTodayUsd: 1.25, resetsAt }, NOW)).toMatchObject({ percent: 25, state: "ok", usedLabel: "$1.25" });
    expect(meterView({ dailyAllowanceUsd: 5, spentTodayUsd: 4.2, resetsAt }, NOW)).toMatchObject({ percent: 84, state: "high" });
    expect(meterView({ dailyAllowanceUsd: 5, spentTodayUsd: 5.4, resetsAt }, NOW)).toMatchObject({ percent: 100, state: "out" });
  });

  it("ignores a stale reset time (LiteLLM rolls budgets lazily)", () => {
    const v = meterView({ dailyAllowanceUsd: 1, spentTodayUsd: 0.2, resetsAt: "2026-12-06T00:00:00Z" }, NOW);
    expect(v.resetsAt.toISOString()).toBe("2026-12-07T00:00:00.000Z");
  });

  it("says when less than a cent is used, and a zero allowance is out once anything is spent", () => {
    expect(meterUsd(0.000011)).toBe("under $0.01");
    expect(meterView({ dailyAllowanceUsd: 0, spentTodayUsd: 0.01, resetsAt: null }, NOW).state).toBe("out");
    expect(meterView({ dailyAllowanceUsd: 0, spentTodayUsd: 0, resetsAt: null }, NOW).state).toBe("ok");
  });

  it("words the time to the reset", () => {
    expect(durationLabel(30_000)).toBe("in under a minute");
    expect(durationLabel(40 * 60_000)).toBe("in 40 min");
    expect(durationLabel(3 * 3_600_000)).toBe("in 3 h");
    expect(nextUtcMidnight(new Date("2026-12-31T23:59:00Z")).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});
