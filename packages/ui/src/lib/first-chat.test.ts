import { beforeEach, describe, expect, it } from "vitest";
import { firstChatDone, isCompletedChat, markFirstChatDone } from "./first-chat";

describe("first chat flag (QA-147)", () => {
  beforeEach(() => {
    const m = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  });
  it("a finished run counts, a running or empty chat does not", () => {
    expect(isCompletedChat({ runState: "completed", lastSeq: 4 })).toBe(true);
    expect(isCompletedChat({ runState: "idle", lastSeq: 4 })).toBe(true);
    expect(isCompletedChat({ runState: "idle", lastSeq: 0 })).toBe(false);
    expect(isCompletedChat({ runState: "running", lastSeq: 4 })).toBe(false);
    expect(isCompletedChat({ runState: "waiting_for_approval", lastSeq: 4 })).toBe(false);
  });
  it("is remembered per account", () => {
    expect(firstChatDone("u1")).toBe(false);
    markFirstChatDone("u1");
    expect(firstChatDone("u1")).toBe(true);
    expect(firstChatDone("u2")).toBe(false);
  });
});
