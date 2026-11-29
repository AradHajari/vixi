import { describe, expect, it, vi } from "vitest";

vi.mock("./hermes", () => ({ hermes: {} }));
vi.mock("react-native", () => ({ AppState: { currentState: "active" } }));

import { cardTimerView, timerLabel } from "./answerTimer";

const state = (over: Record<string, unknown> = {}) => ({
  enabled: true, seconds: 20, defaultEnabled: true, defaultSeconds: 20, sessionEnabled: null, sessionSeconds: null, holdMs: 5000,
  cards: [{ id: "q1", kind: "approval" as const, remainingMs: 14_000, seconds: 20, paused: false, floor: null }], ...over,
});

describe("iOS QA r2: the approval card always shows the answer timer", () => {
  it("counts down and says it allows once, or that it is held while you are here", () => {
    const v = cardTimerView(state(), 1000, "q1", 3000, 0)!;
    expect(v).toMatchObject({ seconds: 12, total: 20, paused: false });
    expect(timerLabel(v)).toBe("Allows once in 12 s");
    const held = cardTimerView(state(), 1000, "q1", 3000, 6000)!;
    expect(held.paused).toBe(true);
    expect(timerLabel(held)).toBe("Paused while you're here · allows once in 14 s if you leave");
  });
  it("floors wait; a switched-off timer or an unknown card shows nothing", () => {
    const floor = state({ cards: [{ id: "q1", kind: "approval", remainingMs: 0, seconds: 20, paused: false, floor: "delete" }] });
    expect(timerLabel(cardTimerView(floor, 0, "q1", 0, 0)!)).toBe("Waits for you");
    expect(cardTimerView(state({ enabled: false }), 0, "q1", 0, 0)).toBeNull();
    expect(cardTimerView(state(), 0, "nope", 0, 0)).toBeNull();
  });
});
