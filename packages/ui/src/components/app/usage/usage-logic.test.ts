import { describe, expect, it } from "vitest";
import type { UsageItem } from "@hermes/protocol";
import { changePct, formatCost, niceMax, usageCsv } from "./usage-logic";

const item = (o: Partial<UsageItem> = {}): UsageItem => ({
  date: "2026-11-08", category: "chat", tier: "smart", ref: { kind: "chat", id: "s1", title: "Trip, \"Lisbon\"" },
  requests: 3, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, units: 0, cost: 0.0123, ...o,
});
const labels = {
  headers: { date: "Date", member: "Member", type: "Type", item: "Item", tier: "Model", requests: "Requests", inputTokens: "In", outputTokens: "Out", cacheRead: "CR", cacheWrite: "CW", units: "Units", cost: "Cost" },
  category: (c: string) => c, tier: (t: string) => (t === "smart" ? "Best" : t), item: (i: UsageItem) => i.ref.title ?? "",
};

describe("usage logic", () => {
  it("formats small costs readably", () => {
    expect(formatCost(0.004, "CAD", "en")).toBe("CA$0.004");
    expect(formatCost(12.5, "USD", "en")).toBe("$12.50");
    expect(formatCost(0, "USD", "en")).toBe("$0.00");
  });
  it("change and axis", () => {
    expect(changePct(12, 10)).toBe(20);
    expect(changePct(5, 0)).toBeNull();
    expect(niceMax(0.37)).toBe(0.5);
    expect(niceMax(3.2)).toBe(5);
    expect(niceMax(0)).toBe(1);
  });
  it("CSV quotes, guards formulas, names tiers, adds a member column", () => {
    const csv = usageCsv([item(), item({ ref: { kind: "chat", id: "x", title: "=HYPERLINK(1)" }, userId: "u2" })], "CAD", { ...labels, member: (u) => (u === "u2" ? "Bea" : "Me") });
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe("Date,Member,Type,Item,Model,Requests,In,Out,CR,CW,Units,Cost (CAD)");
    expect(lines[1]).toBe('2026-11-08,Me,chat,"Trip, ""Lisbon""",Best,3,100,20,0,0,0,0.0123');
    expect(lines[2]).toContain(",'=HYPERLINK(1),");
    expect(csv).not.toMatch(/claude|sonnet|haiku/i);
  });
});
