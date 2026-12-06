// The chat's context (docs/handoffs/context/DESIGN.md UX-1..UX-3): earlier messages stay after a compaction behind one
// divider that opens to the summary, "Summarizing…" while it runs, and a full chat offers to continue in a new chat.
import { describe, expect, it } from "vitest";
import { CONTEXT_FULL_COPY, continueMessage, type ChatEvent, type RunOutcome, type SessionMessage } from "@hermes/client";
import { alignRunStart, applyChatEvent, compactionSlots, CONTEXT_FULL_CODE, fromHistory, keepLiveFailure, turnParts, type UiMessage } from "./chat";

const e = (type: string, raw: Record<string, unknown>) => ({ type, raw }) as unknown as ChatEvent;
const T = 1795089282;
const live = (): UiMessage => ({ id: "a1", role: "assistant", content: "", tools: [], status: "streaming", startedAt: 1 });
const SUMMARY = "## Goal\nMock summary of the earlier conversation.\n\n## Completed Actions\n- Answered Message 1.";

/** What the instance serves with include_compacted=true after one compaction (slot-6 e2e, api_1795089282_cc04b485). */
const compacted: SessionMessage[] = [
  { id: 41, role: "user", content: "Message 1", timestamp: T, vixi_compacted: true },
  { id: 42, role: "assistant", content: "Echo: Message 1", timestamp: T + 1, vixi_compacted: true },
  { id: 43, role: "session_meta", content: null, vixi_compacted: true },
  { id: 44, role: "user", content: "Message 2", timestamp: T + 2, vixi_compacted: true },
  { id: 50, role: "user", content: "", display_kind: "hidden", timestamp: T + 3, vixi_summary: { text: SUMMARY, fallback: false } },
  { id: 51, role: "assistant", content: "Echo: Message 2", timestamp: T + 4 },
  { id: 52, role: "user", content: "Message 3", timestamp: T + 5 },
  { id: 53, role: "assistant", content: "Echo: Message 3", timestamp: T + 6 },
];

describe("earlier messages after a compaction (UX-1)", () => {
  it("stay in the chat, marked, with one divider above the first message after the summary", () => {
    const ms = fromHistory(compacted);
    expect(ms.map((m) => [m.id, m.role, m.content])).toEqual([
      ["41", "user", "Message 1"], ["42", "assistant", "Echo: Message 1"], ["44", "user", "Message 2"],
      ["51", "assistant", "Echo: Message 2"], ["52", "user", "Message 3"], ["53", "assistant", "Echo: Message 3"],
    ]);
    expect(ms.filter((m) => m.compacted).map((m) => m.id)).toEqual(["41", "42", "44"]);
    // never between a message and its answer: the divider goes above the next message of yours
    expect(ms.filter((m) => m.contextBefore).map((m) => m.id)).toEqual(["52"]);
    expect(ms.find((m) => m.id === "52")!.contextBefore).toEqual({ summary: SUMMARY });
  });
  it("a summary merged into your message: the divider sits right above it", () => {
    const rows: SessionMessage[] = [
      { id: 19, role: "user", content: "Message 3", vixi_compacted: true },
      { id: 20, role: "assistant", content: "Echo: Message 3", vixi_compacted: true },
      { id: 25, role: "user", content: "Message 4", vixi_summary: { text: SUMMARY, fallback: true } },
      { id: 26, role: "assistant", content: "Echo: Message 4" },
    ];
    const ms = fromHistory(rows);
    expect(ms.map((m) => m.id)).toEqual(["19", "20", "25", "26"]);
    expect(ms[2]!.contextBefore).toEqual({ summary: SUMMARY, fallback: true });
    expect(ms[2]!.compacted).toBeUndefined();
  });
  it("the latest page alone (older rows not loaded yet) still shows the divider and its summary", () => {
    const ms = fromHistory(compacted.slice(4));
    expect(ms[0]!.id).toBe("51");
    expect(ms.find((m) => m.contextBefore)?.id).toBe("52");
  });
  it("archived rows with no live summary (an older instance's read): a divider without a summary after them", () => {
    const ms = fromHistory(compacted.filter((m) => !m.vixi_summary));
    expect(ms.find((m) => m.contextBefore)).toMatchObject({ id: "51", contextBefore: { summary: null } });
  });
  it("a chat never compacted renders exactly as before", () => {
    const plain = compacted.filter((m) => !m.vixi_summary && m.role !== "session_meta").map(({ vixi_compacted: _c, ...m }) => m);
    expect(fromHistory(plain).some((m) => m.compacted || m.contextBefore)).toBe(false);
  });
});

describe("Summarizing… (UX-3)", () => {
  it("follows context.compacting on the live turn", () => {
    let m = applyChatEvent(live(), e("context.compacting", { phase: "start" }));
    expect(m.compacting).toBe(true);
    expect(applyChatEvent(m, e("context.compacting", { phase: "start" }))).toBe(m);   // repeated lines change nothing
    m = applyChatEvent(m, e("context.compacting", { phase: "done" }));
    expect(m.compacting).toBe(false);
    m = applyChatEvent({ ...m, compacting: true }, e("context.compacted", { kind: "summarize" }));
    expect(m.compacting).toBe(false);
  });
  it("ends with the model's next move when no done edge comes (a compaction upstream gave up)", () => {
    for (const next of ["assistant.delta", "tool.started", "reasoning.delta", "run.completed", "run.failed"]) {
      const m = applyChatEvent(applyChatEvent(live(), e("context.compacting", { phase: "start" })), ({ type: next, raw: { delta: "Hi" }, delta: "Hi", text: "Hi", name: "web_search", id: "t1", args: {} }) as unknown as ChatEvent);
      expect([next, m.compacting]).toEqual([next, false]);
    }
  });
});

describe("a full chat (UX-2)", () => {
  const failed = { code: "context_full", error: CONTEXT_FULL_COPY, completed: false, partial: true };
  it("live: the failure's words are never an answer, and the card gets the new-chat action", () => {
    let m = applyChatEvent(live(), e("assistant.completed", { content: CONTEXT_FULL_COPY, ...failed }));
    expect(m.content).toBe("");
    m = applyChatEvent(m, e("run.failed", failed));
    expect(m).toMatchObject({ status: "error", errorCode: CONTEXT_FULL_CODE });
  });
  it("an older instance's upstream copy reads the same", () => {
    const up = "This conversation has grown too long for gemini-3.8-flash to read, and Hermes couldn't shrink it enough automatically. Start a new session with /new (your history is kept), or try /compress once more.";
    let m = applyChatEvent(live(), e("assistant.completed", { content: up, completed: false }));
    expect(m.content).toBe("");
    m = applyChatEvent(m, e("run.failed", { completed: false, messages: [{ content: up }] }));
    expect(m.errorCode).toBe(CONTEXT_FULL_CODE);
  });
  it("a failure whose words were also streamed as the answer shows them once (the card)", () => {
    const said = "You've used today's AI allowance on your plan.";
    const m = applyChatEvent({ ...live(), content: said }, e("run.failed", { code: "plan_limit", error: said }));
    expect(m.content).toBe("");
    expect(m.error).toBe(said);
    expect(applyChatEvent({ ...live(), content: "Partial answer" }, e("run.failed", { code: "agent_error", error: "boom" })).content).toBe("Partial answer");
  });
  it("other failures keep their own handling", () => {
    expect(applyChatEvent(live(), e("run.failed", { code: "plan_limit", error: "used up" })).errorCode).toBe("plan_limit");
    expect(applyChatEvent(live(), e("run.failed", { code: "agent_error", error: "boom" })).errorCode).toBeUndefined();
  });
  it("a quiet read that comes before the failure was recorded keeps the live card", () => {
    const asked: UiMessage = { id: "u9", role: "user", content: "please answer", tools: [], status: "done" };
    const card: UiMessage = { id: "a9", role: "assistant", content: "", tools: [], status: "error", errorCode: CONTEXT_FULL_CODE, error: CONTEXT_FULL_COPY };
    const read = fromHistory([{ id: 30, role: "assistant", content: "Earlier." }, { id: 31, role: "user", content: "please answer", timestamp: T }]);
    expect(keepLiveFailure([asked, card], read).map((m) => m.id)).toEqual(["30", "31", "a9"]);
    // the read already has an answer or the failure: it wins
    const answered = fromHistory([{ id: 31, role: "user", content: "please answer" }, { id: 32, role: "assistant", content: "Done." }]);
    expect(keepLiveFailure([asked, card], answered)).toBe(answered);
    expect(keepLiveFailure([asked, { ...card, status: "done" }], read)).toBe(read);
  });
  it("after a reload: the recorded outcome says so (the instance stores only your message)", () => {
    const rows: SessionMessage[] = [{ id: 31, role: "user", content: "please answer", timestamp: T }];
    const out: RunOutcome = { runId: "run_a", state: "failed", userText: "please answer", startedAt: T * 1000, endedAt: T * 1000 + 300, stoppedCalls: [], error: CONTEXT_FULL_COPY };
    const ms = fromHistory(rows, [out]);
    expect(ms[1]).toMatchObject({ role: "assistant", status: "error", errorCode: CONTEXT_FULL_CODE });
  });
});

describe("a chat continued from a full one", () => {
  const first = continueMessage({ title: "Trip", summary: SUMMARY, ask: "Now book the hotel" });
  it("history: your words in the bubble, the carried summary behind a 'continued' divider", () => {
    const ms = fromHistory([{ id: 1, role: "user", content: first, timestamp: T }, { id: 2, role: "assistant", content: "Booking it." }]);
    expect(ms[0]).toMatchObject({ role: "user", content: "Now book the hotel", contextBefore: { summary: SUMMARY, continued: true } });
    expect(ms[1]!.content).toBe("Booking it.");
  });
  it("another device following the first turn shows it the same way", () => {
    const ms = alignRunStart([live()], "a1", { user_message: { role: "user", content: first }, ts: T });
    expect(ms[0]).toMatchObject({ role: "user", content: "Now book the hotel", contextBefore: { continued: true } });
  });
});

describe("live compaction stays in chronological place (not pinned below later output)", () => {
  it("anchors compaction at the text/tool offset where it happened and keeps later text & steps below it", () => {
    let m = live();
    m = applyChatEvent(m, { type: "assistant.delta", delta: "First paragraph before compaction." } as unknown as ChatEvent);
    m = applyChatEvent(m, e("context.compacting", { phase: "start" }));
    m = applyChatEvent(m, e("context.compacted", { kind: "summarize" }));
    m = applyChatEvent(m, { type: "tool.started", name: "web_search", raw: { tool_call_id: "c1", args: { query: "after" } } } as unknown as ChatEvent);
    m = applyChatEvent(m, { type: "assistant.delta", delta: "\n\nSecond paragraph after compaction." } as unknown as ChatEvent);

    expect(m.compactions).toHaveLength(1);
    expect(m.compactions![0]!.running).toBe(false);
    expect(m.compactions![0]!.after).toEqual({ text: "First paragraph before compaction.".length, tools: 0 });

    const parts = turnParts(m);
    // [0] text before compaction, [1] tool started after compaction, [2] text after compaction
    expect(parts.map((pt) => pt.kind)).toEqual(["text", "tools", "text"]);
    const shapes = parts.map((pt) => (pt.kind === "text" ? pt : { kind: pt.kind, ids: pt.calls.map((c) => c.id) }));
    // Compaction stays right after part 0 (before the tool and second paragraph!)
    expect(compactionSlots(m.compactions!, shapes, m.tools)).toEqual([0]);
  });

  it("splits consecutive text around a compaction even when no tool runs in between", () => {
    let m = live();
    m = applyChatEvent(m, { type: "assistant.delta", delta: "Before compact." } as unknown as ChatEvent);
    m = applyChatEvent(m, e("context.compacted", { kind: "summarize" }));
    m = applyChatEvent(m, { type: "assistant.delta", delta: " After compact." } as unknown as ChatEvent);

    const parts = turnParts(m);
    expect(parts.map((pt) => (pt.kind === "text" ? pt.text : ""))).toEqual(["Before compact.", " After compact."]);
    expect(compactionSlots(m.compactions!, parts.map((pt) => (pt.kind === "text" ? pt : { kind: pt.kind, ids: [] })), m.tools)).toEqual([0]);
  });
});
