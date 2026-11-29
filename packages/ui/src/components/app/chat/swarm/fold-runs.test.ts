// Regression (owner, 2026-11-25): reopening a chat showed no helpers under the input. The tray lists the newest runs in full and folds only older ones.
import { describe, expect, it } from "vitest";
import { foldRunsBefore } from "./context";

const runs = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`r${i}`, { createdAt: 1000 + i }]));

describe("foldRunsBefore", () => {
  it("folds nothing while the chat has few helper runs", () => {
    expect(foldRunsBefore({ runs: runs(1) })).toBeNull();
    expect(foldRunsBefore({ runs: runs(4) })).toBeNull();
  });
  it("keeps the newest four runs and folds older finished ones", () => {
    expect(foldRunsBefore({ runs: runs(7) })).toBe(1003);   // runs started before the 4th newest fold
  });
  it("ignores runs without a start time", () => {
    expect(foldRunsBefore({ runs: { a: { createdAt: null }, b: {} } })).toBeNull();
  });
});
