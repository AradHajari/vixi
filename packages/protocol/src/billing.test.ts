import { describe, expect, it } from "vitest";
import {
  billingSummary, classifyChange, freeBilling, hasFeature, lookupKeyFor, planDef, planFromLookupKey, PLANS, PUBLIC_PLANS,
  calendarDaysUntil, paymentsTestMode, trialDaysLeft, trialEndingSoon, trialFor, upgradeMessage, yearlySavingMinor, effectivePlanOf as eff, sourceEntitles as entitles,
  type PlanSource as S,
} from "./billing";

describe("plans", () => {
  it("has Alex's prices in CAD cents and a 30-day trial on paid plans", () => {
    expect(PLANS.map((p) => [p.id, p.prices.month, p.prices.year, p.trialDays])).toEqual([
      ["free", 0, 0, 0], ["plus", 1499, 14990, 30], ["pro", 2999, 29990, 30],
    ]);
    expect(yearlySavingMinor("plus")).toBe(1499 * 12 - 14990);
  });
  it("maps plans to models internally, never in client-facing data or copy", () => {
    expect(planDef("free").models).toEqual({ default: "gemini-3.8-flash", allowed: ["gemini-3.8-flash"] });
    expect(planDef("plus").models.default).toBe("gemini-3.8-flash");
    expect(planDef("pro").models.allowed).toEqual(["gemini-4-neon-high", "gemini-4-neon-medium", "gemini-4-neon-low", "gemini-4-neon", "gemini-3.8-flash"]);
    const pub = JSON.stringify(PUBLIC_PLANS);
    expect(pub).not.toMatch(/claude|haiku|sonnet|opus|token|limit|budget/i);
    expect(PUBLIC_PLANS.map((p) => p.intelligence)).toEqual(["Everyday", "Smarter", "Most capable"]);
    for (const p of PLANS) expect(JSON.stringify(p.features) + p.tagline).not.toMatch(/claude|haiku|sonnet|opus|beta|demo/i);
  });
  it("round-trips Stripe lookup keys", () => {
    expect(lookupKeyFor("plus", "month")).toBe("plus_monthly");
    expect(lookupKeyFor("pro", "year")).toBe("pro_yearly");
    expect(planFromLookupKey("pro_monthly")).toEqual({ plan: "pro", interval: "month" });
    expect(planFromLookupKey("nope")).toBeNull();
    expect(planFromLookupKey(null)).toBeNull();
  });
  it("classifies changes: upgrade immediate, downgrade/interval at period end, free = cancel", () => {
    expect(classifyChange({ plan: "plus", interval: "month" }, { plan: "pro", interval: "month" })).toBe("upgrade");
    expect(classifyChange({ plan: "plus", interval: "month" }, { plan: "pro", interval: "year" })).toBe("upgrade");
    expect(classifyChange({ plan: "pro", interval: "year" }, { plan: "plus", interval: "year" })).toBe("downgrade");
    expect(classifyChange({ plan: "plus", interval: "month" }, { plan: "plus", interval: "year" })).toBe("interval");
    expect(classifyChange({ plan: "plus", interval: "month" }, { plan: "plus", interval: "month" })).toBe("none");
    expect(classifyChange({ plan: "pro", interval: "month" }, { plan: "free", interval: "month" })).toBe("cancel");
    expect(classifyChange({ plan: "free", interval: null }, { plan: "free", interval: "month" })).toBe("none");
  });
  it("gates Pro features with a friendly upgrade message", () => {
    expect(hasFeature("free", "keepAwake")).toBe(false);
    expect(hasFeature("plus", "bestOfTwo")).toBe(false);
    expect(hasFeature("pro", "multipleComputers")).toBe(true);
    expect(upgradeMessage("keepAwake")).toMatch(/Upgrade to Pro/);
  });
  it("trial helpers", () => {
    const now = Date.parse("2026-10-16T12:00:00Z");
    const b = { ...freeBilling(), plan: "plus" as const, status: "trialing" as const, interval: "month" as const, trialEndsAt: "2026-10-18T12:00:00Z" };
    expect(trialDaysLeft(b, now)).toBe(2);
    expect(trialEndingSoon(b, now)).toBe(true);
    expect(trialEndingSoon({ ...b, cancelAtPeriodEnd: true }, now)).toBe(false);
    expect(trialEndingSoon({ ...b, trialEndsAt: "2026-10-30T12:00:00Z" }, now)).toBe(false);
    expect(billingSummary(b)).toBe("Plus · Free trial");
    expect(billingSummary({ plan: "pro", status: "active", interval: "year" })).toBe("Pro · Yearly");
    expect(billingSummary(freeBilling())).toBe("Free");
  });
});

describe("effectivePlanOf (one plan across web, App Store and Google Play)", () => {
  const now = Date.parse("2026-10-19T12:00:00Z");
  const H = 3600_000;
  const src = (o: Partial<S>): S => ({ provider: "apple", plan: "plus", status: "active", expiresAt: now + 10 * 24 * H, ...o });

  it("is Free with no sources", () => {
    expect(eff([], now)).toEqual({ plan: "free", source: null });
  });
  it("takes the highest active plan across providers", () => {
    const a = src({ provider: "apple", plan: "plus" });
    const g = src({ provider: "google", plan: "pro" });
    const s = src({ provider: "stripe", plan: "plus", expiresAt: null });
    expect(eff([a, g, s], now)).toEqual({ plan: "pro", source: g });
  });
  it("ties: longest-lasting wins, then stripe > apple > google", () => {
    const a = src({ provider: "apple", expiresAt: now + 5 * H });
    const g = src({ provider: "google", expiresAt: now + 9 * H });
    expect(eff([a, g], now).source).toBe(g);
    const s = src({ provider: "stripe", expiresAt: now + 9 * H });
    expect(eff([g, s], now).source).toBe(s);
    const open = src({ provider: "google", expiresAt: null });
    expect(eff([s, open], now).source).toBe(open);
  });
  it("expired, refunded and past-expiry sources grant nothing (renewals get a short leeway)", () => {
    expect(eff([src({ status: "expired" })], now).plan).toBe("free");
    expect(eff([src({ status: "refunded", plan: "pro" }), src({ provider: "stripe", plan: "plus" })], now).plan).toBe("plus");
    expect(entitles(src({ expiresAt: now - H }), now)).toBe(true); // renewal notification late
    expect(entitles(src({ expiresAt: now - 3 * H }), now)).toBe(false);
  });
  it("grace keeps the plan until the grace period ends; open-ended grace keeps it", () => {
    expect(eff([src({ status: "grace", expiresAt: now + H, plan: "pro" })], now).plan).toBe("pro");
    expect(eff([src({ status: "grace", expiresAt: now - 1 })], now).plan).toBe("free");
    expect(eff([src({ status: "grace", expiresAt: null })], now).plan).toBe("plus");
  });
  it("canceled keeps the plan until the period ends, then Free", () => {
    const c = src({ status: "canceled", expiresAt: now + H });
    expect(eff([c], now).plan).toBe("plus");
    expect(eff([c], now + H).plan).toBe("free");
    expect(eff([src({ status: "canceled", expiresAt: null })], now).plan).toBe("free");
  });
  it("applies a downgrade at the end of the period", () => {
    const d = src({ plan: "pro", scheduledPlan: "plus", scheduledAt: now + H, expiresAt: now + 30 * 24 * H });
    expect(eff([d], now).plan).toBe("pro");
    expect(eff([d], now + H).plan).toBe("plus");
  });
});

describe("calendar-day trial countdown (BUG-MONEY-5)", () => {
  const at = (y: number, m: number, d: number, h: number, min = 0) => new Date(y, m, d, h, min).getTime();
  const trial = (end: number) => ({ status: "trialing" as const, trialEndsAt: new Date(end).toISOString() });
  it("counts calendar days in the viewer's zone, not ceil(24 h blocks)", () => {
    const now = at(2026, 9, 20, 15);
    expect(trialDaysLeft(trial(now + 2 * 86_400_000 + 3600_000), now)).toBe(2);
    expect(trialDaysLeft(trial(at(2026, 9, 21, 0, 30)), at(2026, 9, 20, 23, 50))).toBe(1);
    expect(trialDaysLeft(trial(at(2026, 9, 20, 23, 0)), at(2026, 9, 20, 9))).toBe(0);
    expect(trialDaysLeft(trial(at(2026, 9, 19, 23, 0)), at(2026, 9, 20, 9))).toBe(0);
    expect(trialDaysLeft({ status: "active", trialEndsAt: null }, now)).toBeNull();
  });
  it("is DST-safe", () => {
    expect(calendarDaysUntil(new Date(at(2026, 2, 9, 12)).toISOString(), at(2026, 2, 7, 12))).toBe(2);
    expect(calendarDaysUntil(new Date(at(2026, 10, 2, 0, 30)).toISOString(), at(2026, 9, 31, 23))).toBe(2);
  });
});

describe("trial per card + test mode", () => {
  it("trialFor needs the account AND the card", () => {
    expect(trialFor({ trialEligible: true }, null)).toBe(true);
    expect(trialFor({ trialEligible: true }, {})).toBe(true);
    expect(trialFor({ trialEligible: true }, { trialAvailable: true })).toBe(true);
    expect(trialFor({ trialEligible: true }, { trialAvailable: false })).toBe(false);
    expect(trialFor({ trialEligible: false }, { trialAvailable: true })).toBe(false);
    expect(trialFor({ trialEligible: false }, null)).toBe(false);
  });
  it("paymentsTestMode prefers the server flag, then falls back to fake / pk_test_", () => {
    expect(paymentsTestMode({ processor: "stripe", publishableKey: "pk_live_x", testMode: true })).toBe(true);
    expect(paymentsTestMode({ processor: "stripe", publishableKey: "pk_test_x", testMode: false })).toBe(false);
    expect(paymentsTestMode({ processor: "fake", publishableKey: null })).toBe(true);
    expect(paymentsTestMode({ processor: "stripe", publishableKey: "pk_test_abc" })).toBe(true);
    expect(paymentsTestMode({ processor: "stripe", publishableKey: "pk_live_abc" })).toBe(false);
    expect(paymentsTestMode(null)).toBe(false);
  });
});
