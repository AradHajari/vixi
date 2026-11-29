import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStopHold, showStopButton, STOP_HOLD_MS } from "./stop-hold";

// S6 (owner PDF p7): after any send the button must not read Stop for a moment, so a double click cannot stop a long command.
describe("stop hold", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("holds at the first send and lets go STOP_HOLD_MS after the last one", () => {
    const seen: boolean[] = [];
    const g = createStopHold(STOP_HOLD_MS, (h) => seen.push(h));
    g.hold();
    vi.advanceTimersByTime(STOP_HOLD_MS - 100);
    g.hold(); // a second send (the double click) extends the hold, and does not re-announce it
    vi.advanceTimersByTime(STOP_HOLD_MS - 100);
    expect(seen).toEqual([true]);
    vi.advanceTimersByTime(101);
    expect(seen).toEqual([true, false]);
  });

  it("dispose cancels a pending release (unmount)", () => {
    const seen: boolean[] = [];
    const g = createStopHold(STOP_HOLD_MS, (h) => seen.push(h));
    g.hold();
    g.dispose();
    vi.advanceTimersByTime(STOP_HOLD_MS * 2);
    expect(seen).toEqual([true]);
  });

  const base = { held: false, helper: false, helperActive: false, streaming: false, steering: false, typed: false };
  it("Stop only while the run is active and nothing is typed to steer it", () => {
    expect(showStopButton({ ...base, streaming: true })).toBe(true);
    expect(showStopButton({ ...base, streaming: true, steering: true, typed: true })).toBe(false); // a steer reads Send
    expect(showStopButton({ ...base })).toBe(false);
  });
  it("never Stop right after a send, even though the turn now streams", () => {
    expect(showStopButton({ ...base, streaming: true, held: true })).toBe(false);
    expect(showStopButton({ ...base, helper: true, helperActive: true, held: true })).toBe(false);
  });
  it("a helper's button: Stop while it is active and the box is empty", () => {
    expect(showStopButton({ ...base, helper: true, helperActive: true })).toBe(true);
    expect(showStopButton({ ...base, helper: true, helperActive: true, typed: true })).toBe(false);
    expect(showStopButton({ ...base, helper: true, helperActive: false })).toBe(false);
    expect(showStopButton({ ...base, helper: true, streaming: true })).toBe(false); // the root's run does not make a helper stoppable
  });
});
