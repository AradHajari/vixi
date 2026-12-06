import { describe, expect, it, vi } from "vitest";
import type { SeqChatEvent } from "@hermes/client";
import type { UiMessage } from "../../../lib/chat";
import { applyMessageBatch, createStreamEventBatcher } from "./stream-batcher";

function makeMsg(id = "a1"): UiMessage {
  return {
    id,
    role: "assistant",
    content: "",
    status: "streaming",
    tools: [],
  };
}

describe("stream-batcher (FE-006)", () => {
  it("coalesces multiple assistant.delta tokens into a single commit per frame", () => {
    vi.useFakeTimers();
    try {
      const commits: Array<{ id: string; count: number; text: string }> = [];
      let messages: UiMessage[] = [makeMsg("u1"), makeMsg("a1")];
      const batcher = createStreamEventBatcher((id, events) => {
        messages = applyMessageBatch(messages, id, events);
        commits.push({ id, count: events.length, text: messages[1]!.content });
      });

      batcher.push("a1", { type: "assistant.delta", delta: "Hello" } as SeqChatEvent);
      batcher.push("a1", { type: "assistant.delta", delta: " " } as SeqChatEvent);
      batcher.push("a1", { type: "assistant.delta", delta: "world!" } as SeqChatEvent);

      // Not committed yet until next animation frame / tick
      expect(commits).toHaveLength(0);
      vi.advanceTimersByTime(20);

      expect(commits).toHaveLength(1);
      expect(commits[0]).toEqual({ id: "a1", count: 3, text: "Hello world!" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes buffered deltas synchronously in order before structural or terminal events", () => {
    let messages: UiMessage[] = [makeMsg("a1")];
    const commits: number[] = [];
    const batcher = createStreamEventBatcher((id, events) => {
      messages = applyMessageBatch(messages, id, events);
      commits.push(events.length);
    });

    batcher.push("a1", { type: "assistant.delta", delta: "Part 1 " } as SeqChatEvent);
    batcher.push("a1", { type: "assistant.delta", delta: "Part 2" } as SeqChatEvent);
    expect(commits).toHaveLength(0);

    batcher.push("a1", { type: "run.completed" } as SeqChatEvent);
    expect(commits).toEqual([3]);
    expect(messages[0]!.content).toBe("Part 1 Part 2");
    expect(messages[0]!.status).toBe("done");
  });

  it("returns the exact same array reference when target message is absent", () => {
    const messages = [makeMsg("a1")];
    const next = applyMessageBatch(messages, "missing", [{ type: "assistant.delta", delta: "x" } as SeqChatEvent]);
    expect(next).toBe(messages);
  });
});
