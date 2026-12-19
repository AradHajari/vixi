import { describe, expect, it } from "vitest";
import { keySignature } from "@/lib/model-keys";
import { describeModel, effectivePlan, formatCad, parsePlanMap, PLANS, priceLookupKey } from "@/lib/plans";
import { checkPrice, planFromPrice, PriceDriftError } from "@/lib/stripe/catalog";
import type { Stripe } from "stripe";

describe("plans", () => {
  it("has the catalogue in CAD", () => {
    expect(PLANS.free.priceCents).toEqual({ month: 0, year: 0 });
    expect(PLANS.plus.priceCents).toEqual({ month: 1499, year: 14990 });
    expect(PLANS.pro.priceCents).toEqual({ month: 2999, year: 29990 });
    expect(PLANS.free.models).toEqual(["claude-haiku-5-5"]);
    expect(PLANS.plus.defaultModel).toBe("claude-sonnet-5-5");
    expect(PLANS.pro.keepAwake).toBe(true);
    expect(formatCad(1499)).toContain("14.99");
  });

  it("applies operator overrides for allowance and models", () => {
    const p = effectivePlan("plus", { dailyUsd: "free=1,plus=7.5", models: "plus=gemini-pro" });
    expect(p.dailyUsd).toBe(7.5);
    // A default-model override is added to the plan's allowed models.
    expect(p.defaultModel).toBe("gemini-pro");
    expect(p.models).toEqual(["gemini-pro", "claude-sonnet-5-5", "claude-haiku-5-5"]);
    expect(effectivePlan("free", {}).dailyUsd).toBe(0.5);
    expect(parsePlanMap("pro=3")).toEqual({ pro: "3" });
    expect(() => parsePlanMap("bogus=1")).toThrow(/Unknown plan/);
    expect(() => effectivePlan("pro", { dailyUsd: "pro=-1" })).toThrow("Bad daily allowance");
  });

  it("changes the key signature when the allowance or models change", () => {
    const a = keySignature(effectivePlan("plus", {}));
    expect(keySignature(effectivePlan("plus", {}))).toBe(a);
    expect(keySignature(effectivePlan("plus", { dailyUsd: "plus=6" }))).not.toBe(a);
    expect(keySignature(effectivePlan("pro", {}))).not.toBe(a);
  });

  it("names models for people, not by id", () => {
    expect(describeModel("claude-sonnet-5-5")).toEqual({ id: "claude-sonnet-5-5", label: "Best", tier: "best" });
    expect(describeModel("claude-haiku-5-5")).toEqual({ id: "claude-haiku-5-5", label: "Fast", tier: "fast" });
  });
});

function price(over: Partial<Stripe.Price>): Stripe.Price {
  return {
    id: "price_1",
    active: true,
    currency: "cad",
    unit_amount: 1499,
    type: "recurring",
    recurring: { interval: "month", interval_count: 1 },
    lookup_key: priceLookupKey("plus", "month"),
    ...over,
  } as Stripe.Price;
}

describe("stripe catalogue", () => {
  it("accepts the exact price and refuses drift", () => {
    expect(() => checkPrice(price({}), "plus", "month")).not.toThrow();
    expect(() => checkPrice(price({ unit_amount: 999 }), "plus", "month")).toThrow(PriceDriftError);
    expect(() => checkPrice(price({ currency: "usd" }), "plus", "month")).toThrow(PriceDriftError);
    expect(() => checkPrice(price({}), "plus", "year")).toThrow(PriceDriftError);
  });

  it("maps lookup keys back to plans", () => {
    expect(planFromPrice({ lookup_key: "vixi_pro_yearly" })).toEqual({ plan: "pro", interval: "year" });
    expect(planFromPrice({ lookup_key: "someone_else" })).toBeNull();
  });
});
