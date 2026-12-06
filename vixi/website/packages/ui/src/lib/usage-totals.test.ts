import { describe, expect, it } from "vitest";
import { allInputTokens, allTokens } from "./usage-totals";

describe("token totals (QA #21)", () => {
  it("Billing input + output equals the Usage total for the same period", () => {
    const t = { inputTokens: 16_000, outputTokens: 5_600, cacheReadTokens: 700_000, cacheWriteTokens: 35_400 };
    expect(allInputTokens(t) + t.outputTokens).toBe(allTokens(t));
    expect(allTokens(t)).toBe(757_000);
  });
});
