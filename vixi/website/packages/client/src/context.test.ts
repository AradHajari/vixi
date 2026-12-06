// The chat's context (docs/handoffs/context/DESIGN.md UX-1, UX-2): a full chat and its "Continue in a new chat".
import { describe, expect, it } from "vitest";
import { CONTEXT_FULL, CONTEXT_FULL_COPY, continueMessage, continuedFrom, injectedUserRows, isContextFull, isInternalPrompt } from "./activity";

describe("isContextFull", () => {
  it("is the code, the instance's words, or upstream's own copies", () => {
    expect(isContextFull(CONTEXT_FULL)).toBe(true);
    expect(isContextFull("agent_error", CONTEXT_FULL_COPY)).toBe(true);
    expect(isContextFull(null, `  ${CONTEXT_FULL_COPY}\n`)).toBe(true);
    expect(isContextFull(null, "This conversation has grown too long for gemini-3.8-flash to read, and Hermes couldn't shrink it enough automatically. Start a new session with /new (your history is kept), or try /compress once more.")).toBe(true);
    expect(isContextFull(null, "Context compression timed out without reducing this conversation. No messages were dropped.")).toBe(true);
    expect(isContextFull(null, "The request no longer fits the model's context window, so the partial response was not continued.")).toBe(true);
  });
  it("is not any other failure, nor an answer that talks about context", () => {
    expect(isContextFull("plan_limit", "You've used today's AI allowance")).toBe(false);
    expect(isContextFull(undefined, "The model server rejected this request as too large, but this conversation is only about 1,000 tokens")).toBe(false);
    expect(isContextFull(undefined, "A context window is how much text a model reads at once.")).toBe(false);
    expect(isContextFull(undefined, undefined)).toBe(false);
  });
});

describe("continue in a new chat", () => {
  it("carries the summary to the model and shows only the request", () => {
    const text = continueMessage({ title: "Trip to Lisbon", summary: "## Goal\nPlan a 3-day trip.", ask: "Now book the hotel" });
    expect(text.startsWith("[VIXI CONTINUE]")).toBe(true);
    expect(text).toContain("Earlier chat: Trip to Lisbon");
    expect(text).toContain("## Goal\nPlan a 3-day trip.");
    expect(text.endsWith("\n\nNow book the hotel")).toBe(true);
    expect(continuedFrom(text)).toEqual({ text: "Now book the hotel", summary: "## Goal\nPlan a 3-day trip." });
  });
  it("falls back to the last messages when the chat had no summary yet, and to the request alone", () => {
    const text = continueMessage({ recent: ["a", "  b\n c ", "", "d"], ask: "go on" });
    expect(continuedFrom(text)).toEqual({ text: "go on", summary: "Their last messages there:\n- a\n- b c\n- d" });
    expect(continueMessage({ ask: "go on" })).toBe("go on");
  });
  it("caps what it carries", () => {
    const text = continueMessage({ summary: "x".repeat(20_000), ask: "q" });
    expect(text.length).toBeLessThan(6_400);
    expect(continuedFrom(text)!.summary.endsWith("…")).toBe(true);
  });
  it("is the person's own message: never hidden as a platform injection", () => {
    const text = continueMessage({ summary: "s", ask: "q" });
    expect(isInternalPrompt(text)).toBe(false);
    expect(injectedUserRows([{ role: "user", content: text }]).size).toBe(0);
  });
  it("leaves other messages alone", () => {
    expect(continuedFrom("hello")).toBeNull();
    expect(continuedFrom("[VIXI CONTINUE] never closed")).toBeNull();
    expect(continuedFrom(null)).toBeNull();
  });
});

describe("a compaction's hidden summary row", () => {
  it("is never a bubble or a turn boundary (web and mobile read history through injectedUserRows)", () => {
    const rows = [
      { role: "user", content: "Day 1", vixi_compacted: true },
      { role: "user", content: "", display_kind: "hidden" },
      { role: "assistant", content: "Echo: Day 1" },
    ];
    expect(injectedUserRows(rows as never)).toEqual(new Map([[1, { show: "hidden" }]]));
  });
});
