// Edit / Branch from here on the phone: a bubble's stored message id comes from the history turns (same ids the instance
// rewinds by), and a message sent on this phone (local id) is matched to the stored history.
import { messagesBefore, storedUserId, type SessionMessage } from "@hermes/client";
import { describe, expect, it } from "vitest";
import { messagesToTurns, userTurn } from "./turns";

const view = (ts: ReturnType<typeof messagesToTurns>) => ts.map((t) => ({ id: t.id, role: t.role, content: t.text }));
const T = 1_793_287_308;
const stored = [
  { id: 11, role: "user", content: "plan paris", timestamp: T },
  { id: 12, role: "assistant", content: "Here is a plan", timestamp: T + 1 },
  { id: 13, role: "user", content: "and rome", timestamp: T + 2 },
  { id: 14, role: "assistant", content: "Added Rome", timestamp: T + 3 },
] as unknown as SessionMessage[];

describe("stored ids for Edit / Branch", () => {
  it("history turns carry the stored message id", () => {
    const turns = messagesToTurns(stored);
    expect(storedUserId(view(turns), [], turns[2]!.id)).toBe(13);
  });
  it("a message sent on this phone is found in the stored history, and the edit cuts the thread there", () => {
    const local = [...messagesToTurns(stored.slice(0, 2)), { ...userTurn("and rome") }, { id: "a_live", role: "assistant" as const, text: "Added Rome", steps: [], status: "done" as const }];
    const sentHere = local[2]!.id;
    expect(storedUserId(view(local), view(messagesToTurns(stored)), sentHere)).toBe(13);
    expect(messagesBefore(local, sentHere).map((t) => t.id)).toEqual(["11", "12"]);
  });
});
