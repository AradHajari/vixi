import { describe, expect, it } from "vitest";
import { rowsThatFit } from "./fit-rows";

describe("rowsThatFit", () => {
  it("shows every row when there is room", () => expect(rowsThatFit(400, 94, 10, 28, 2)).toBe(2));
  it("drops a row the composer would slice", () => expect(rowsThatFit(180, 94, 10, 28, 2)).toBe(1));
  it("hides the grid when not even one row fits", () => expect(rowsThatFit(100, 94, 10, 28, 2)).toBe(0));
  it("counts single-column rows at 320", () => expect(rowsThatFit(28 + 60 * 3 + 20, 60, 10, 28, 4)).toBe(3));
});
