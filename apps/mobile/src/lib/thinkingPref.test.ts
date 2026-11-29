import { describe, expect, it, vi } from "vitest";

let release: () => void = () => {};
const ready = new Promise<void>((r) => { release = r; });
let on = false;
vi.mock("./devicePrefs", () => ({ devicePref: (_k: string, parse: (r: unknown) => unknown) => ({ get: () => (on ? true : parse(null)), ready: () => ready }) }));
import { thinkingLevel, thinkingOnce, withThinking } from "./thinkingPref";

describe("thinking toggle wire field", () => {
  it("off = low, on = medium", () => { expect(thinkingLevel(false)).toBe("low"); expect(thinkingLevel(true)).toBe("medium"); });
  it("keeps the study metadata and adds thinking", () => {
    expect(withThinking({ edu: { mode: "socratic" } })).toEqual({ edu: { mode: "socratic" }, thinking: "low" });
    expect(withThinking()).toEqual({ thinking: "low" });
    expect(withThinking({ a: 1 }, "medium")).toEqual({ a: 1, thinking: "medium" });
  });
  it("thinkingOnce waits for the stored choice", async () => {
    let got: string | null = null;
    const p = thinkingOnce().then((l) => { got = l; });
    await Promise.resolve();
    expect(got).toBeNull();
    on = true; release();
    await p;
    expect(got).toBe("medium");
  });
});
