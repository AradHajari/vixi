import { describe, expect, it } from "vitest";
import { paymentAfterPart } from "./payments";

describe("paymentAfterPart", () => {
  const parts = [{ kind: "text" }, { kind: "tools", calls: [{ name: "request_payment" }] }, { kind: "text" }];
  it("places the card after its step, not after the final text", () => {
    const r = paymentAfterPart(parts, ["a"]);
    expect([...r.after.keys()]).toEqual([1]);
    expect(r.trailing).toEqual([]);
  });
  it("leaves payments with no step trailing", () => {
    expect(paymentAfterPart([{ kind: "text" }], ["a"]).trailing).toEqual(["a"]);
  });
});
