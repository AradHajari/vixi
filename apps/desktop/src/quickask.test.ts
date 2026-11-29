import { describe, expect, it } from "vitest";
import { normalizeQuickAsk, QUICK_ASK_MAX } from "./quickask";

describe("normalizeQuickAsk", () => {
  it("sends nothing for blank input and trims the rest", () => {
    expect(normalizeQuickAsk("   \n ")).toBeNull();
    expect(normalizeQuickAsk("  hi  ")).toBe("hi");
  });
  it("caps the length", () => { expect(normalizeQuickAsk("a".repeat(QUICK_ASK_MAX + 50))).toHaveLength(QUICK_ASK_MAX); });
});
