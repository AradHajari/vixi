import { describe, expect, it } from "vitest";
import { beginBusy, isBusy } from "./busy";

describe("busy", () => {
  it("is busy until every begin has ended, and ending twice is harmless", () => {
    expect(isBusy()).toBe(false);
    const a = beginBusy(); const b = beginBusy();
    expect(isBusy()).toBe(true);
    a(); a();
    expect(isBusy()).toBe(true);
    b();
    expect(isBusy()).toBe(false);
  });
});
