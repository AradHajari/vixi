// QA-035: a turn's "Worked for" counts from when you sent the message, live and after a reload.
import { describe, expect, it } from "vitest";
import { fromHistory } from "./chat";
import { workedFor } from "./chat-ui";
import type { SessionMessage } from "@hermes/client";

describe("history turn timing", () => {
  it("starts the turn at the user message, not at the first stored reply", () => {
    const T = 1794220000;
    const rows: SessionMessage[] = [
      { id: 1, role: "user", content: "build it", timestamp: T },
      { id: 2, role: "assistant", content: "Done.", timestamp: T + 60 },
    ];
    const turn = fromHistory(rows, []).find((m) => m.role === "assistant")!;
    expect(turn.startedAt).toBe(T * 1000);
    expect(workedFor(turn)).toBe("Worked for 1m 00s");
  });
});
