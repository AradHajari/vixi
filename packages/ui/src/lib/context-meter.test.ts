import { describe, expect, it } from "vitest";
import { usedKnown, asMeter, cachedShare, costLabel, hitPercent, usageRows, compactionFreed, contextLevel, currentUsed, emptyMeter, mergeMeter, percentLabel, shortTokens, untilCompaction, totalChatSpendUsd } from "./context-meter";
import type { ContextMeter } from "@hermes/protocol";

const exact = (over: Partial<ContextMeter> = {}): ContextMeter => ({
  ...emptyMeter("s1"), source: "exact", used_tokens: 84_200, updated_at: 10, image_tokens_each: 1000,
  model: "gemini-4-neon-high",
  last_call: { input_tokens: 84_200, fresh_tokens: 4_200, cache_read_tokens: 80_000, cache_write_tokens: 0, output_tokens: 500, total_tokens: 84_700, cost_usd: 0.0211 },
  totals: { input: 100_000, fresh: 20_000, output: 1_500, total: 101_500, cache_read: 80_000, cache_write: 0, reasoning: 0, calls: 2, cost_usd: 0.0421, cost_approx: false }, ...over,
});

describe("context ring logic", () => {
  it("levels follow the compaction trigger, full follows the window or the flag", () => {
    expect(contextLevel(100_000, 200_000, 1_048_576)).toBe("ok");
    expect(contextLevel(150_000, 200_000, 1_048_576)).toBe("warn");
    expect(contextLevel(179_999, 200_000, 1_048_576)).toBe("warn");
    expect(contextLevel(180_000, 200_000, 1_048_576)).toBe("high");
    expect(contextLevel(1_000_000, 200_000, 1_048_576)).toBe("full");
    expect(contextLevel(10, 200_000, 1_048_576, true)).toBe("full");
  });
  it("tokens until the summary, never negative", () => {
    expect(untilCompaction(150_000, 200_000)).toEqual({ tokens: 50_000, pct: 25 });
    expect(untilCompaction(250_000, 200_000)).toEqual({ tokens: 0, pct: 0 });
  });
  it("an exact figure stays exact; a draft makes it an estimate (images by the learned price, text by length)", () => {
    expect(currentUsed(exact())).toEqual({ tokens: 84_200, estimate: false });
    expect(currentUsed(exact(), { images: 2, chars: 360 })).toEqual({ tokens: 84_200 + 2000 + 100, estimate: true });
    expect(currentUsed(exact({ source: "estimate" }))).toEqual({ tokens: 84_200, estimate: true });
  });
  it("an empty chat is 0 and estimated only by its draft", () => {
    expect(currentUsed(null)).toEqual({ tokens: 0, estimate: true });
    expect(currentUsed(emptyMeter("s"), { images: 1, chars: 0 })).toEqual({ tokens: 1500, estimate: true });
  });
  it("labels", () => {
    expect(shortTokens(84_200)).toBe("84k");
    expect(shortTokens(1_048_576)).toBe("1.0M");
    expect(shortTokens(640)).toBe("640");
    expect(percentLabel(0.04)).toBe("<0.1%");
    expect(percentLabel(8.04)).toBe("8%");
    expect(percentLabel(42.4)).toBe("42%");
  });
  it("cache share is the provider's cache read over the whole prompt", () => {
    expect(cachedShare(exact())).toBe(95);
    expect(cachedShare(emptyMeter("s"))).toBeNull();
  });
  it("what a compaction freed needs both figures", () => {
    const c = exact({ compactions: { count: 2, last: { at: 1, kind: "summarize", reason: "threshold", before: 200_043, after: 69_652 } } });
    expect(compactionFreed(c)).toEqual({ before: 200_043, after: 69_652, freed: 130_391 });
    expect(compactionFreed(exact({ compactions: { count: 1, last: { at: 1, kind: "summarize", reason: "", before: null, after: 5 } } }))).toBeNull();
  });
  it("only a v2 meter is taken from the stream", () => {
    expect(asMeter(exact())).not.toBeNull();
    expect(asMeter({ v: 1 })).toBeNull();
    expect(asMeter(null)).toBeNull();
    expect(asMeter({ ...exact(), used_tokens: "9" })).toBeNull();
  });
  it("an older push never replaces a newer meter, another chat's never replaces this one", () => {
    const a = exact({ updated_at: 20 }), b = exact({ updated_at: 10, used_tokens: 1 });
    expect(mergeMeter(a, b, "s1")).toBe(a);
    expect(mergeMeter(b, a, "s1")).toBe(a);
    expect(mergeMeter(a, exact({ session_id: "other", updated_at: 99 }), "s1")).toBe(a);
    expect(mergeMeter(a, exact({ session_id: "s2" }), null)?.session_id).toBe("s2");
    expect(mergeMeter(null, null, "s1")).toBeNull();
  });
  it("cost labels never invent a number", () => {
    expect(costLabel(null)).toBeNull();
    expect(costLabel(0.0421)).toBe("$0.042");
    expect(costLabel(0.0004)).toBe("<$0.001");
    expect(costLabel(12.345)).toBe("$12.35");
    expect(costLabel(0.5, true)).toBe("~$0.500");
  });
  it("cache hit share and the two tables", () => {
    expect(hitPercent(80_000, 84_200)).toBe(95);
    expect(hitPercent(0, 10)).toBeNull();
    const r = usageRows(exact());
    expect(r.last).toEqual({ fresh: 4_200, cached: 80_000, output: 500, total: 84_700, hit: 95, cost: "$0.021" });
    expect(r.chat).toMatchObject({ fresh: 20_000, cached: 80_000, hit: 80, cost: "$0.042" });
    expect(usageRows(emptyMeter("s"))).toEqual({ last: null, chat: null, helpers: null, withHelpers: null });
    const withKids = { ...emptyMeter("s"), totals: { input: 1000, fresh: 200, output: 50, total: 1050, cache_read: 800, cache_write: 0, reasoning: 0, calls: 2, cost_usd: 1.28, cost_approx: false },
      helpers: { sessions: 4, input: 1_165_645, fresh: 445_036, output: 23_781, total: 1_189_426, cache_read: 720_609, cache_write: 0, cost_usd: 1.8, cost_approx: true } };
    const rk = usageRows(withKids);
    expect(rk.helpers).toMatchObject({ sessions: 4, fresh: 445_036, cached: 720_609, hit: 62, cost: "~$1.80" });
    expect(rk.withHelpers).toBe("~$3.08");                    // the chat plus its helpers; approximate when either is
  });
  it("a chat with history but no figure is unknown, never 0%", () => {
    expect(usedKnown(null, true)).toBe(false);                                   // unread / failed read
    expect(usedKnown({ ...emptyMeter("s1"), totals: exact().totals }, true)).toBe(false);   // source none, totals only
    expect(usedKnown(exact(), true)).toBe(true);
    expect(usedKnown(null, false)).toBe(true);                                   // a new chat: a true empty ring
  });

  it("totalChatSpendUsd sums main chat + helpers (never freezing at helper-only spend)", () => {
    const withKids = {
      ...emptyMeter("s"),
      totals: { input: 1000, fresh: 200, output: 50, total: 1050, cache_read: 800, cache_write: 0, reasoning: 0, calls: 2, cost_usd: 29.4, cost_approx: false },
      helpers: { sessions: 20, input: 1000, fresh: 200, output: 50, total: 1050, cache_read: 800, cache_write: 0, cost_usd: 66.7, cost_approx: true },
    };
    expect(totalChatSpendUsd(withKids, 66.07)).toEqual({ usd: 29.4 + 66.7, approx: true });
    expect(totalChatSpendUsd(null, 66.07)).toEqual({ usd: 66.07, approx: false });
    expect(totalChatSpendUsd(null, 0)).toBeNull();
  });
});
