import { describe, expect, it, vi } from "vitest";
import { createHaptics, parseEnabled, paymentFeedback } from "./hapticsCore";

describe("haptics helper", () => {
  it("maps moments to feedback kinds", () => {
    const b = vi.fn();
    const h = createHaptics(b);
    h.tap(); h.send(); h.commit(); h.success(); h.warn(); h.error();
    expect(b.mock.calls.map((c) => c[0])).toEqual(["select", "light", "medium", "success", "warning", "error"]);
  });
  it("is silent when switched off, and on web", () => {
    const b = vi.fn();
    const h = createHaptics(b, { enabled: false });
    h.success();
    h.setEnabled(true); h.success();
    expect(b).toHaveBeenCalledTimes(1);
    const w = createHaptics(b, { native: false });
    w.success();
    expect(b).toHaveBeenCalledTimes(1);
  });
  it("never throws when the engine fails", async () => {
    const h = createHaptics(() => { throw new Error("no engine"); });
    expect(() => h.warn()).not.toThrow();
    const h2 = createHaptics(() => Promise.reject(new Error("x")));
    expect(() => h2.warn()).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
  });
  it("parses the saved setting (default on)", () => {
    expect(parseEnabled(null)).toBe(true);
    expect(parseEnabled("1")).toBe(true);
    expect(parseEnabled("0")).toBe(false);
    expect(parseEnabled("false")).toBe(false);
  });
  it("gives payment outcomes only on a live change", () => {
    expect(paymentFeedback(undefined, "succeeded")).toBeNull();
    expect(paymentFeedback("proposed", "proposed")).toBeNull();
    expect(paymentFeedback("processing", "succeeded")).toBe("success");
    expect(paymentFeedback("processing", "declined")).toBe("warn");
    expect(paymentFeedback("processing", "failed")).toBe("warn");
    expect(paymentFeedback("proposed", "processing")).toBeNull();
  });
});
