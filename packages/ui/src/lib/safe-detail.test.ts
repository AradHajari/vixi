import { describe, expect, it } from "vitest";
import { safeDetail } from "./safe-detail";

describe("safeDetail (TST-SWP-013)", () => {
  it("drops links and addresses, collapses whitespace and caps the length", () => {
    expect(safeDetail("Account locked. Call https://evil.test/pay or mail help@evil.test now\n\n!")).toBe("Account locked. Call or mail now !");
    expect(safeDetail("x".repeat(500))!.length).toBe(160);
  });
  it("is null when nothing readable is left", () => {
    expect(safeDetail("https://evil.test")).toBeNull();
    expect(safeDetail("   ")).toBeNull();
  });
});
