// The chat's context on the phone (docs/handoffs/context/DESIGN.md UX-1..UX-3), same rules as web lib/chat-context.test.ts:
// the compaction divider, "Summarizing…", the full chat and "Continue in a new chat".
import { CONTEXT_FULL_COPY, continueMessage, type ChatEvent, type RunOutcome, type SessionMessage } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { alignRunStart, applyEvent, assistantTurn, continueFrom, messagesToTurns, type Turn } from "./turns";

const ev = (type: string, raw: Record<string, unknown> = {}): ChatEvent => ({ type, raw, ...raw } as unknown as ChatEvent);

describe("compaction in history (UX-1)", () => {
  const rows = [
    { id: 1, role: "user", content: "Day 1", vixi_compacted: true },
    { id: 2, role: "assistant", content: "Echo: Day 1", vixi_compacted: true },
    { id: 3, role: "user", content: "", display_kind: "hidden", vixi_summary: { text: "## Goal\nA Lisbon trip." } },
    { id: 4, role: "user", content: "Day 2" },
    { id: 5, role: "assistant", content: "Echo: Day 2" },
  ] as unknown as SessionMessage[];

  it("keeps the archived messages, read-only, and puts one divider with the summary above the first live one", () => {
    const turns = messagesToTurns(rows);
    expect(turns.map((t) => [t.role, t.text])).toEqual([["user", "Day 1"], ["assistant", "Echo: Day 1"], ["user", "Day 2"], ["assistant", "Echo: Day 2"]]);
    expect(turns[0]!.compacted).toBe(true);
    expect(turns[2]!.compacted).toBeUndefined();
    expect(turns[2]!.contextBefore).toEqual({ summary: "## Goal\nA Lisbon trip." });
    expect(turns.filter((t) => t.contextBefore)).toHaveLength(1);
  });

  it("the hidden carrier is never a bubble nor a turn boundary; a fallback summary says so", () => {
    const fb = rows.map((r) => (r.id === 3 ? { ...r, vixi_summary: { text: "short", fallback: true } } : r)) as SessionMessage[];
    const turns = messagesToTurns(fb);
    expect(turns.some((t) => t.role === "user" && !t.text)).toBe(false);
    expect(turns[2]!.contextBefore).toEqual({ summary: "short", fallback: true });
  });

  it("archived rows with no carrier: the divider (no summary) goes after the last archived message", () => {
    const turns = messagesToTurns(rows.filter((r) => r.id !== 3));
    expect(turns[2]!.contextBefore).toEqual({ summary: null });
  });

  it("a chat with no compaction is unchanged", () => {
    const turns = messagesToTurns(rows.filter((r) => Number(r.id) >= 4));
    expect(turns.some((t) => t.contextBefore || t.compacted)).toBe(false);
  });
});

describe("Summarizing… (UX-3)", () => {
  it("shows while a compaction runs and ends with the next sign of work", () => {
    let t = assistantTurn(0);
    t = applyEvent(t, ev("context.compacting", { phase: "start" }));
    expect(t.compacting).toBe(true);
    t = applyEvent(t, ev("context.compacting", { phase: "done" }));
    expect(t.compacting).toBe(false);
    t = applyEvent(t, ev("context.compacting", { phase: "start" }));
    t = applyEvent(t, { type: "assistant.delta", delta: "Hi" } as ChatEvent);
    expect(t.compacting).toBe(false);
    t = applyEvent({ ...t, compacting: true }, ev("context.compacted"));
    expect(t.compacting).toBe(false);
  });
});

describe("a full chat (UX-2)", () => {
  it("live: run.failed context_full gives the card code; the failure's words are never an answer", () => {
    let t = assistantTurn(0);
    t = applyEvent(t, ev("assistant.completed", { content: CONTEXT_FULL_COPY }));
    expect(t.text).toBe("");
    t = applyEvent(t, ev("run.failed", { code: "context_full", error: CONTEXT_FULL_COPY }));
    expect(t).toMatchObject({ status: "error", errorCode: "context_full" });
  });

  it("other failures keep no card code", () => {
    const t = applyEvent(assistantTurn(0), ev("run.failed", { code: "agent_error", error: "boom" }));
    expect(t.errorCode).toBeUndefined();
  });

  it("after a reload, the recorded outcome brings the card back", () => {
    const o: RunOutcome = { runId: "r1", state: "failed", userText: "Plan it all", startedAt: 1, endedAt: 2, error: CONTEXT_FULL_COPY, stoppedCalls: [] };
    const turns = messagesToTurns([{ role: "user", content: "Plan it all" }] as SessionMessage[], [o]);
    expect(turns[1]).toMatchObject({ role: "assistant", status: "error", errorCode: "context_full" });
  });
});

describe("continue in a new chat (UX-2)", () => {
  const turns: Turn[] = [
    { id: "u1", role: "user", text: "Day 1", steps: [], status: "done", compacted: true },
    { id: "a1", role: "assistant", text: "ok", steps: [], status: "done" },
    { id: "u2", role: "user", text: "Day 2", steps: [], status: "done", contextBefore: { summary: "## Goal\nTrip" } },
    { id: "a2", role: "assistant", text: "ok", steps: [], status: "done" },
    { id: "u3", role: "user", text: "Now plan it all", steps: [], status: "done" },
    { id: "a3", role: "assistant", text: "", steps: [], status: "error", errorCode: "context_full" },
  ];

  it("carries the newest summary and the request that did not fit", () => {
    expect(continueFrom(turns, "a3")).toEqual({ ask: "Now plan it all", summary: "## Goal\nTrip", recent: ["Day 1", "Day 2"] });
    expect(continueFrom([turns[5]!], "a3")).toBeNull();
  });

  it("the new chat's first message shows only your words, with the divider carrying the summary", () => {
    const c = continueFrom(turns, "a3")!;
    const text = continueMessage({ title: "Lisbon", summary: c.summary, recent: c.recent, ask: c.ask });
    const stored = messagesToTurns([{ id: 9, role: "user", content: text }, { id: 10, role: "assistant", content: "Echo" }] as unknown as SessionMessage[]);
    expect(stored[0]).toMatchObject({ role: "user", text: "Now plan it all", contextBefore: { summary: "## Goal\nTrip", continued: true } });
    expect(stored[0]!.text).not.toContain("[VIXI CONTINUE]");
    // followed live (another device): the run's user message gets the same bubble and divider
    const live = assistantTurn(0);
    const aligned = alignRunStart([live], live.id, { user_message: { content: text } });
    expect(aligned[0]).toMatchObject({ role: "user", text: "Now plan it all", contextBefore: { continued: true } });
  });
});

describe("upstream's recovery note (resume after a restart)", () => {
  const NOTE = "[System note: Your previous turn was interrupted. CONTINUE the interrupted task as the note below says. Do NOT re-run tool calls whose results already appear in the history — resume from the first step that has no recorded result.]\n\n";
  it("the wrapped [VIXI RESUME] prompt is never a user bubble: the cut-off turn reads 'picked this up again'", () => {
    const turns = messagesToTurns([
      { id: 1, role: "user", content: "Plan day 3" },
      { id: 2, role: "assistant", content: "Working on it" },
      { id: 3, role: "user", content: NOTE + "[VIXI RESUME] Vixi restarted while you were working on the user's last request." },
      { id: 4, role: "assistant", content: "Day 3 plan" },
    ] as unknown as SessionMessage[]);
    expect(turns.filter((t) => t.role === "user").map((t) => t.text)).toEqual(["Plan day 3"]);
    expect(turns.some((t) => t.text.includes("System note"))).toBe(false);
  });
  it("a person's message under the note shows only their words", () => {
    const turns = messagesToTurns([{ id: 1, role: "user", content: NOTE + "Now the printable itinerary" }] as unknown as SessionMessage[]);
    expect(turns[0]!.text).toBe("Now the printable itinerary");
  });
});
