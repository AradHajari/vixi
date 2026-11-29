import { afterEach, describe, expect, it } from "vitest";
import { planUsage, type PlanUsage } from "@hermes/protocol";
import { setLocale } from "@/i18n";
import { allowanceMoney, allowanceView, relative, resetText } from "./allowance";

const NOW = Date.parse("2026-11-19T21:03:00Z");
const RESET = "2026-11-20T00:00:00Z";
const plan = (usedUsd: number, extra: Partial<PlanUsage> = {}): PlanUsage => ({
  ...planUsage({ plan: "free", scope: "plan", limitUsd: 0.5, usedUsd, resetsAt: RESET, now: NOW }),
  display: { currency: "CAD", limit: 0.7, used: Math.min(0.7, usedUsd * 1.4), left: Math.max(0, 0.7 - usedUsd * 1.4) },
  ...extra,
});

afterEach(() => setLocale("en"));

describe("allowanceView (S7, same copy as the web card)", () => {
  it("shows the money left of the limit, the percent and money used, and an iris meter", () => {
    const v = allowanceView(plan(0.02), NOW, "en-CA")!;
    expect(v.headline).toBe("$0.67 of $0.70 left");
    expect(v.used).toBe("96% left · $0.03 used today");
    expect(v.tone).toBe("accent");
    expect(v.leftPct).toBe(96);
    expect(v.canUpgrade).toBe(true);
  });

  it("turns amber from 85% used and red when used up, with no 'used' line once reached", () => {
    expect(allowanceView(plan(0.45), NOW, "en-CA")!.tone).toBe("warn");
    const r = allowanceView(plan(0.5004), NOW, "en-CA")!;
    expect(r.reached).toBe(true);
    expect(r.tone).toBe("danger");
    expect(r.headline).toBe("All $0.70 used for today");
    expect(r.used).toBeNull();
    expect(r.fraction).toBe(1);
  });

  it("falls back to the percent on servers without display money", () => {
    expect(allowanceView(plan(0.1, { display: undefined }), NOW, "en-US")!.headline).toBe("80% left");
    expect(allowanceView(plan(0.6, { display: undefined }), NOW, "en-US")!.headline).toBe("Used up for today");
  });

  it("is null for an organization's credits (no daily allowance) and for nothing loaded", () => {
    expect(allowanceView(planUsage({ plan: "pro", scope: "organization", limitUsd: null, usedUsd: 3, resetsAt: null }), NOW)).toBeNull();
    expect(allowanceView(null)).toBeNull();
  });

  it("the top plan has no upgrade", () => {
    const pro = { ...planUsage({ plan: "pro", scope: "plan", limitUsd: 15, usedUsd: 1, resetsAt: RESET }), display: undefined };
    expect(allowanceView(pro, NOW, "en-US")!.canUpgrade).toBe(false);
  });
});

describe("resetText", () => {
  it("says the local reset time and how long until then", () => {
    // The expected clock time comes from the same Intl call, so this holds in any time zone (Asia/Kolkata is +5:30).
    const time = new Date(RESET).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    expect(resetText(RESET, NOW, "en-US")).toBe(`Resets at ${time} (in 3 hours)`);
    expect(resetText(RESET, Date.parse("2026-11-19T23:03:00Z"), "en-US")).toMatch(/\(in 57 minutes\)$/);
  });
  it("says 'now' once the reset has passed, and rounds like the web card", () => {
    expect(relative(0, "en-US")).toBe("now");
    expect(resetText(RESET, Date.parse("2026-11-20T00:05:00Z"), "en-US")).toMatch(/\(now\)$/);
    expect(relative(30_000, "en-US")).toBe("in 1 minute");
    expect(relative(22.6 * 3_600_000, "en-US")).toBe("in 23 hours"); // nearest hour, as usage-section.tsx resetLabel
    expect(relative(59 * 60_000 + 1, "en-US")).toBe("in 60 minutes");
  });
  it("falls back to the app's strings without Intl.RelativeTimeFormat (older Hermes)", () => {
    const real = Intl.RelativeTimeFormat;
    (Intl as { RelativeTimeFormat?: unknown }).RelativeTimeFormat = undefined;
    try {
      expect(relative(0, "en-US")).toBe("now");
      expect(relative(3 * 3_600_000, "en-US")).toBe("in 3 hours");
      expect(relative(60_000, "en-US")).toBe("in 1 minute");
    } finally { (Intl as { RelativeTimeFormat?: unknown }).RelativeTimeFormat = real; }
  });
  it("states the rule when the server sent no time", () => {
    expect(resetText(null, NOW)).toBe("Resets every day at 00:00 UTC");
  });
  it("is translated", () => {
    setLocale("fr");
    expect(resetText(null, NOW, "fr")).not.toBe("Resets every day at 00:00 UTC");
    expect(resetText(RESET, NOW, "fr")).toMatch(/3 heures/);
    expect(allowanceView(plan(0.02), NOW, "fr")!.headline).not.toMatch(/ left$/);
  });
});

describe("allowanceMoney", () => {
  it("keeps the amount one left-to-right unit in RTL languages", () => {
    expect(allowanceMoney(0.68, "CAD", "ar")).toMatch(/^⁦.*⁩$/);
    expect(allowanceMoney(0.68, "CAD", "en-US")).toBe("CA$0.68");
  });
});
