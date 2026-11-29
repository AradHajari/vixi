import { describe, expect, it } from "vitest";
import type { BillingSource } from "@hermes/protocol";
import { storeManagedSource, storeManagedText } from "./billing-source";

const src = (o: Partial<BillingSource>): BillingSource => ({
  provider: "apple", plan: "plus", interval: "month", status: "active", renewsAt: null, expiresAt: null, cancelAtPeriodEnd: false, sandbox: false, manage: { kind: "apple_settings", url: "https://apps.apple.com/account/subscriptions" }, ...o,
});

describe("storeManagedSource", () => {
  it("is the store subscription that sets the plan", () => {
    expect(storeManagedSource({ plan: "plus", sources: [src({})] })?.provider).toBe("apple");
    expect(storeManagedSource({ plan: "pro", sources: [src({}), src({ provider: "google", plan: "pro" })] })?.provider).toBe("google");
  });
  it("is null for a Stripe plan, no sources, or an expired store plan", () => {
    expect(storeManagedSource({ plan: "plus", sources: [src({ provider: "stripe", manage: { kind: "stripe_portal" } })] })).toBeNull();
    expect(storeManagedSource({ plan: "free", sources: [] })).toBeNull();
    expect(storeManagedSource({ plan: "free", sources: [src({ status: "expired" })] })).toBeNull();
  });
  it("says where to manage it", () => {
    expect(storeManagedText(src({}))).toMatch(/App Store/);
  });
});
