import { describe, expect, it } from "vitest";
import { withApprove } from "../src/lib/decision";

describe("withApprove", () => {
  it("maps a decision word to approve", () => {
    expect(withApprove({ decision: "approve" })).toMatchObject({ approve: true });
    expect(withApprove({ decision: "Denied" })).toMatchObject({ approve: false });
    expect(withApprove({ action: "reject" })).toMatchObject({ approve: false });
  });
  it("an explicit approve wins, and unknown words are left for the schema to reject", () => {
    expect(withApprove({ decision: "approve", approve: false })).toEqual({ decision: "approve", approve: false });
    expect(withApprove({ decision: "maybe" })).toEqual({ decision: "maybe" });
    expect(withApprove({})).toEqual({});
    expect(withApprove(null)).toBeNull();
    expect(withApprove("approve")).toBe("approve");
  });
});
