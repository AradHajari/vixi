import { describe, expect, it, vi } from "vitest";
import { freeBilling, type Billing } from "@hermes/protocol";
import { HermesApiError } from "./index";
import { startPlan, switchPlan, type PlanCheckoutDeps } from "./billing";

const trialing: Billing = { ...freeBilling(false), plan: "plus", status: "trialing", interval: "month" };
const deps = (o: Partial<PlanCheckoutDeps> = {}): PlanCheckoutDeps => ({
  subscribe: vi.fn(async () => ({ billing: trialing })),
  changePlan: vi.fn(async () => ({ billing: trialing })),
  syncBilling: vi.fn(async () => ({ ...trialing, status: "active" as const })),
  confirmNoTrial: vi.fn(async () => true),
  confirmIntent: vi.fn(async () => undefined),
  ...o,
});

describe("startPlan", () => {
  it("trial without anything to confirm", async () => {
    const d = deps();
    expect(await startPlan(d, "plus", "month", "pm1")).toEqual({ status: "done", billing: trialing });
    expect(d.subscribe).toHaveBeenCalledWith({ plan: "plus", interval: "month", paymentMethodId: "pm1" });
    expect(d.confirmIntent).not.toHaveBeenCalled();
  });
  it("asks before charging today when no trial is available; cancel stops", async () => {
    const err = new HermesApiError(409, "trial_unavailable", "This card was already used for a Vixi AI free trial…");
    const sub = vi.fn().mockRejectedValueOnce(err).mockResolvedValueOnce({ billing: { ...trialing, status: "active" } });
    const d = deps({ subscribe: sub });
    expect((await startPlan(d, "pro", "year")).status).toBe("done");
    expect(d.confirmNoTrial).toHaveBeenCalledWith(err.message);
    expect(sub).toHaveBeenLastCalledWith({ plan: "pro", interval: "year", paymentMethodId: undefined, acceptNoTrial: true });
    const no = deps({ subscribe: vi.fn().mockRejectedValue(err), confirmNoTrial: vi.fn(async () => false) });
    expect(await startPlan(no, "pro", "year")).toEqual({ status: "cancelled" });
  });
  it("charges today without a second dialog when the checkout already said so (acceptNoTrial)", async () => {
    const d = deps({ subscribe: vi.fn(async () => ({ billing: { ...trialing, status: "active" as const } })) });
    expect((await startPlan(d, "plus", "month", "pm1", true)).status).toBe("done");
    expect(d.subscribe).toHaveBeenCalledTimes(1);
    expect(d.subscribe).toHaveBeenCalledWith({ plan: "plus", interval: "month", paymentMethodId: "pm1", acceptNoTrial: true });
    expect(d.confirmNoTrial).not.toHaveBeenCalled();
  });
  it("confirms 3-D Secure then re-syncs (fake mode passes the simulated choice)", async () => {
    const d = deps({ subscribe: vi.fn(async () => ({ billing: trialing, clientSecret: "fake_seti_x", intentType: "setup" as const })), confirmIntent: vi.fn(async () => "complete" as const) });
    const r = await startPlan(d, "plus", "month");
    expect(d.confirmIntent).toHaveBeenCalledWith("fake_seti_x", "setup");
    expect(d.syncBilling).toHaveBeenCalledWith({ fake3ds: "complete" });
    expect(r).toMatchObject({ status: "done", billing: { status: "active" } });
  });
  it("other errors propagate", async () => {
    await expect(startPlan(deps({ subscribe: vi.fn().mockRejectedValue(new HermesApiError(402, "payment_failed", "declined")) }), "plus", "month")).rejects.toThrow("declined");
  });
});

describe("switchPlan", () => {
  it("returns the new billing, confirming a prorated upgrade payment when asked", async () => {
    const d = deps({ changePlan: vi.fn(async () => ({ billing: trialing, clientSecret: "pi_x_secret", intentType: "payment" as const })) });
    await switchPlan(d, "pro", "month");
    expect(d.confirmIntent).toHaveBeenCalledWith("pi_x_secret", "payment");
    expect(d.syncBilling).toHaveBeenCalledWith({});
  });
});
