import { describe, expect, it } from "vitest";
import { needsHeavy } from "./heavy";

describe("needsHeavy", () => {
  it("is true for math and code", () => {
    expect(needsHeavy("so $x^2$ here")).toBe(true);
    expect(needsHeavy("let $n$ be")).toBe(true);
    expect(needsHeavy("$$\nx\n$$")).toBe(true);
    expect(needsHeavy("```py\nx\n```")).toBe(true);
  });
  it("is false for prices in prose", () => {
    expect(needsHeavy("It costs $5 or $10 a month")).toBe(false);
    expect(needsHeavy("Pay $20 now and $30 later.")).toBe(false);
    expect(needsHeavy("plain text")).toBe(false);
  });
});
