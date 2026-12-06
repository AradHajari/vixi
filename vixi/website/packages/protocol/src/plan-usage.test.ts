// QA-014: one daily allowance per plan for the whole chat (teams included), stop + clear words at the limit.
import { describe, expect, it } from "vitest";
import { PLAN_DAILY_LIMIT_USD, nextPlan, parsePlanLimits, planLimitMessage, planUsage, planUsagePolicy, resetsInText } from "./plan-usage.ts";

const NOW = Date.parse("2026-11-09T12:00:00Z");

describe("plan usage limits", () => {
  it("Free and Plus have a daily allowance, bigger with each plan; Pro has none (owner 2026-11-25)", () => {
    expect(PLAN_DAILY_LIMIT_USD.free).toBeGreaterThan(0);
    expect(PLAN_DAILY_LIMIT_USD.plus!).toBeGreaterThan(PLAN_DAILY_LIMIT_USD.free!);
    expect(PLAN_DAILY_LIMIT_USD.pro).toBeNull();
    const u = planUsage({ plan: "pro", scope: "plan", limitUsd: null, usedUsd: 500, resetsAt: null, now: NOW });
    expect(u.reached).toBe(false);
    expect(u.fraction).toBeNull();
    expect(u.policy).toMatch(/no daily AI allowance/);
  });
  it("PLAN_DAILY_LIMITS_USD can set a cap on Pro again or remove one with unlimited", () => {
    expect(parsePlanLimits("pro=40").pro).toBe(40);
    expect(parsePlanLimits("plus=unlimited").plus).toBeNull();
  });

  it("env overrides parse per plan and ignore junk", () => {
    expect(parsePlanLimits("free=1, pro=40")).toEqual({ free: 1, plus: PLAN_DAILY_LIMIT_USD.plus, pro: 40 });
    expect(parsePlanLimits("free=-1,gold=9,plus=abc")).toEqual({ ...PLAN_DAILY_LIMIT_USD });
    expect(parsePlanLimits(undefined)).toEqual({ ...PLAN_DAILY_LIMIT_USD });
  });

  it("the policy says teams share the plan allowance, the whole chat stops, and Vixi cannot raise it", () => {
    const p = planUsagePolicy("free", 0.5);
    expect(p).toContain("Vixi AI Free");
    expect(p).toContain("US$0.50 of AI use per day");
    expect(p).toMatch(/research teams .* no separate budget/i);
    expect(p).toMatch(/whole chat stops/);
    expect(p).toMatch(/cannot raise it/);
    expect(p).toContain("Upgrading to Plus");
    expect(planUsagePolicy("pro", 15)).toContain("largest plan");
    expect(planUsagePolicy("pro", null, "organization")).toMatch(/organization's monthly AI credits/);
  });

  it("reached: the message says why it stopped, when it resets and how to get more", () => {
    const u = planUsage({ plan: "free", scope: "plan", limitUsd: 0.5, usedUsd: 0.5012, resetsAt: "2026-11-09T15:20:00Z", now: NOW });
    expect(u).toMatchObject({ reached: true, fraction: 1, upgradeTo: "plus", planName: "Free", window: "day" });
    expect(u.message).toBe(planLimitMessage("free", "2026-11-09T15:20:00Z", NOW));
    expect(u.message).toContain("stopped this chat and its helpers");
    expect(u.message).toContain("resets in about 3 h 20 min");
    expect(u.message).toContain("Upgrade to Plus");
  });

  it("below the limit there is no message; an organization has no personal limit", () => {
    expect(planUsage({ plan: "plus", scope: "plan", limitUsd: 5, usedUsd: 1, resetsAt: null })).toMatchObject({ reached: false, fraction: 0.2, message: null });
    expect(planUsage({ plan: "pro", scope: "organization", limitUsd: 15, usedUsd: 99, resetsAt: null })).toMatchObject({ reached: false, limitUsd: null, fraction: null, upgradeTo: null });
  });

  it("small helpers", () => {
    expect(nextPlan("free")).toBe("plus");
    expect(nextPlan("pro")).toBeNull();
    expect(resetsInText("2026-11-09T12:12:00Z", NOW)).toBe("about 12 min");
    expect(resetsInText("2026-11-09T14:00:00Z", NOW)).toBe("about 2 h");
    expect(resetsInText(null, NOW)).toBeNull();
  });
});
