import { describe, expect, it } from "vitest";
import { AttentionTracker, attentionTitle, notificationPath } from "./attention";

const act = (sessionId: string, runState: string) => ({ sessionId, runId: "r", runState, lastSeq: 0, title: "Trip" });
const text = (k: "input" | "done") => (k === "input" ? "Vixi needs you" : "Vixi is done");

describe("tab attention", () => {
  it("marks a chat that needs input or finished while the tab is away, and clears on return", () => {
    const tr = new AttentionTracker();
    expect(tr.note(act("a", "running"), true)).toBe(false);
    expect(tr.note(act("a", "waiting_for_approval"), true)).toBe(true);
    expect(tr.state).toEqual({ kind: "input", count: 1 });
    tr.note(act("b", "running"), true);
    tr.note(act("b", "completed"), true);
    expect(tr.state).toEqual({ kind: "input", count: 2 });   // an approval beats a finished chat
    expect(tr.clear()).toBe(true);
    expect(tr.state).toBeNull();
  });
  it("ignores transitions while the user is looking, and an approval answered elsewhere", () => {
    const tr = new AttentionTracker();
    tr.note(act("a", "running"), false);
    expect(tr.note(act("a", "completed"), false)).toBe(false);
    tr.note(act("c", "running"), true);
    tr.note(act("c", "waiting_for_approval"), true);
    expect(tr.note(act("c", "running"), true)).toBe(true);   // answered on the phone
    expect(tr.state).toBeNull();
  });
  it("flashes between the attention text and the page title", () => {
    expect(attentionTitle("Chat · Vixi AI", { kind: "input", count: 1 }, 0, text)).toBe("Vixi needs you");
    expect(attentionTitle("Chat · Vixi AI", { kind: "done", count: 3 }, 2, text)).toBe("(3) Vixi is done");
    expect(attentionTitle("Chat · Vixi AI", { kind: "done", count: 3 }, 1, text)).toBe("Chat · Vixi AI");
    expect(attentionTitle("Chat · Vixi AI", null, 0, text)).toBe("Chat · Vixi AI");
  });
  it("routes only this app's own paths from a notification click", () => {
    expect(notificationPath({ type: "vixi:open", url: "/app?s=abc" })).toBe("/app?s=abc");
    expect(notificationPath({ type: "vixi:open", url: "/app/calendar?event=1" })).toBe("/app/calendar?event=1");
    expect(notificationPath({ type: "vixi:open", url: "https://evil.example/app" })).toBeNull();
    expect(notificationPath({ type: "vixi:open", url: "//evil.example/app" })).toBeNull();
    expect(notificationPath({ type: "vixi:open", url: "/apple" })).toBeNull();
    expect(notificationPath({ type: "other", url: "/app" })).toBeNull();
  });
});

describe("background run chats (docs/AGENTS.md)", () => {
  it("an agent's / task's run chat never asks for the tab", () => {
    const tr = new AttentionTracker();
    const bg = (runState: string) => ({ ...act("bg", runState), background: true });
    tr.note(bg("running"), true);
    expect(tr.note(bg("waiting_for_approval"), true)).toBe(false);
    expect(tr.note(bg("completed"), true)).toBe(false);
    expect(tr.state).toBeNull();
  });
});
