import { describe, expect, it } from "vitest";
import { workSignupHref, WORK_PILOT_HREF } from "./work";
import { authNext, isInviteNext, onboardingPlan, switchQuery, workIntent } from "@vixi/ui/lib/work-intent";

const q = (s: string) => new URLSearchParams(s);

describe("Vixi AI for Work sign-up intent", () => {
  it("site links carry the work intent and the plan", () => {
    expect(WORK_PILOT_HREF).toBe("/signup?plan=work");
    expect(workSignupHref("business", "year")).toBe("/signup?plan=work&tier=business&interval=year");
    expect(workIntent(q("plan=work"))).toEqual({ tier: "team", interval: "month" });
    expect(workIntent(q("plan=work&tier=business&interval=year"))).toEqual({ tier: "business", interval: "year" });
    expect(workIntent(q("plan=business"))).toEqual({ tier: "business", interval: "month" });
    expect(workIntent(q("plan=plus"))).toBeNull();
    expect(workIntent(q(""))).toBeNull();
  });

  it("after sign-up or sign-in, a work intent opens the onboarding wizard with the plan", () => {
    expect(authNext("signup", q("plan=work&tier=business"), "free")).toBe("/app/work/onboarding?plan=business&interval=month");
    expect(authNext("signin", q("plan=work&interval=year"), "free")).toBe("/app/work/onboarding?plan=team&interval=year");
    // An explicit next (an invite link) wins.
    expect(authNext("signup", q("plan=work&next=%2Fapp%2Fwork%2Fjoin%3Ftoken%3Dabc"), "free")).toBe("/app/work/join?token=abc");
    // Personal plans keep their v0.5 behaviour.
    expect(authNext("signup", q("plan=plus&interval=year"), "plus")).toBe("/app/billing?start=plus&interval=year");
    expect(authNext("signup", q(""), "free")).toBe("/app");
    expect(authNext("signin", q("next=%2F%2Fevil.com"), "free")).toBe("/app");
  });

  it("the wizard reads the plan; switching sign-in ↔ sign-up keeps the intent", () => {
    expect(onboardingPlan(q("plan=business&interval=year"))).toEqual({ tier: "business", interval: "year", fromSite: true });
    expect(onboardingPlan(q(""))).toEqual({ tier: "team", interval: "month", fromSite: false });
    expect(switchQuery(q("plan=work&tier=team&utm=x"))).toBe("?plan=work&tier=team");
    expect(switchQuery(q("next=/app/work/join?token=t"))).toBe("?next=%2Fapp%2Fwork%2Fjoin%3Ftoken%3Dt");
    expect(switchQuery(q(""))).toBe("");
    expect(isInviteNext("/app/work/join?token=t")).toBe(true);
  });
});
