import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendMode, STOP_HOLD_MS, stopHold } from "./stopHold";

describe("composer stop hold (S6)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a steer sent while Vixi works keeps the send face, so a second tap never stops the turn", () => {
    const seen: boolean[] = [];
    let held = false;
    const g = stopHold(STOP_HOLD_MS, (h) => { held = h; seen.push(h); });
    // Streaming, text typed: Send. Tap: the text clears (steering false) and the hold starts.
    expect(sendMode(true, true, held)).toBe("send");
    g.hold();
    expect(sendMode(true, false, held)).toBe("send"); // the second tap of a double tap lands here: still Send (inert)
    vi.advanceTimersByTime(STOP_HOLD_MS - 1);
    expect(sendMode(true, false, held)).toBe("send");
    vi.advanceTimersByTime(1);
    expect(sendMode(true, false, held)).toBe("stop"); // then Stop again, as before
    expect(seen).toEqual([true, false]);
  });

  it("a new turn (not streaming yet, then streaming) is held the same way; each send restarts the hold", () => {
    let held = false;
    const g = stopHold(1000, (h) => { held = h; });
    g.hold();
    vi.advanceTimersByTime(800);
    g.hold(); // another send: the hold runs from here
    vi.advanceTimersByTime(800);
    expect(sendMode(true, false, held)).toBe("send");
    vi.advanceTimersByTime(200);
    expect(sendMode(true, false, held)).toBe("stop");
    g.dispose();
  });

  it("idle: always Send", () => {
    expect(sendMode(false, false, false)).toBe("send");
    expect(sendMode(false, false, true)).toBe("send");
  });
});
