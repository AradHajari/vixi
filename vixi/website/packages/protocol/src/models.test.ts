import { describe, expect, it } from "vitest";
import { planDef } from "./billing";
import { orgPlanModels } from "./org";
import { MODEL_THINKING_LEVEL, MODEL_TIERS, TIER_THINKING, backgroundModel, isModelTier, modelTiersEnv, planModelTiers } from "./models";

describe("model tiers", () => {
  it("are gated by the plan's models, best first", () => {
    expect(planModelTiers(planDef("free").models)).toEqual({ fast: "gemini-3.8-flash" });
    expect(planModelTiers(planDef("plus").models)).toEqual({ fast: "gemini-3.8-flash" })   // Plus: Fast only (carbon retired);
    // Pro (top plan, owner 2026-11-27): neon everywhere; Best thinks high, Default (the plan default) medium, Fast low
    expect(planModelTiers(planDef("pro").models)).toEqual({ smart: "gemini-4-neon-high", fast: "gemini-4-neon-low" });
    expect(planDef("pro").models.default).toBe("gemini-4-neon-medium");
    expect(MODEL_THINKING_LEVEL[planModelTiers(planDef("pro").models).smart!]).toBe("high");
    expect(MODEL_THINKING_LEVEL[planModelTiers(planDef("pro").models).fast!]).toBe("low");
    expect(MODEL_THINKING_LEVEL[planDef("pro").models.default]).toBe("medium");
    expect(TIER_THINKING).toEqual({ smart: "high", fast: "low", default: "medium" });
    expect(backgroundModel("gemini-4-neon-low")).toBe("gemini-4-neon-low");
    expect(backgroundModel("gemini-4-neon-medium")).toBe("gemini-4-neon-low");
    expect(MODEL_THINKING_LEVEL["gemini-3.8-flash"]).toBeUndefined();
    expect(Object.keys(planModelTiers(planDef("pro").models))).toEqual(["smart", "fast"]);
    expect(Object.keys(planModelTiers(orgPlanModels("team")))).toEqual(["fast"]);
  });
  it("render the boot env and validate names", () => {
    expect(modelTiersEnv(planModelTiers(planDef("plus").models))).toBe("fast=gemini-3.8-flash");
    expect(modelTiersEnv({})).toBe("");
    expect(MODEL_TIERS.every(isModelTier)).toBe(true);
    expect(isModelTier("gemini-3.8-flash")).toBe(false);
  });
});
