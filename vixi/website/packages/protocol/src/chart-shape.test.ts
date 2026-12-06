import { describe, expect, it } from "vitest";
import { looksLikeChart, unwrapChart } from "./chart-shape.ts";

describe("unwrapChart", () => {
  it("merges a Chart.js config's data object into the outer chart", () => {
    const cj = { type: "bar", data: { labels: ["a"], datasets: [{ data: [1] }] } };
    expect(unwrapChart(cj)).toEqual({ type: "bar", labels: ["a"], datasets: [{ data: [1] }] });
    expect(looksLikeChart(cj)).toBe(true);
  });
  it("reads a bare number list under data as the values", () => {
    expect(unwrapChart({ type: "bar", labels: ["a", "b"], data: [1, 2] })).toEqual({ type: "bar", labels: ["a", "b"], values: [1, 2] });
    expect(looksLikeChart({ data: [1, 2] })).toBe(false);
  });
});
