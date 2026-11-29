import { describe, expect, it } from "vitest";
import { buildContentReport, reportText, toPayload, type ReportEnv } from "./trust/report";
import { CONSENT_TEXT, canSellPlansInApp, planRowSubtitle, sanitizeServerCopy, legalLinks, MIN_AGE, SHAKE_DEFAULT_ON } from "./policy";

describe("App Store policy", () => {
  it("sells plans in the app everywhere (iOS: In-App Purchase, Android: Play Billing, web: Stripe)", () => {
    expect(canSellPlansInApp("ios")).toBe(true);
    expect(canSellPlansInApp("android")).toBe(true);
    expect(canSellPlansInApp("web")).toBe(true);
  });
  it("shake to report is off until the user opts in", () => { expect(SHAKE_DEFAULT_ON).toBe(false); });
  it("consent line names age, third-party AI processing and both policies", () => {
    expect(MIN_AGE).toBe(16);
    expect(CONSENT_TEXT).toMatch(/16 or older/);
    expect(CONSENT_TEXT).toMatch(/AI providers/);
    expect(legalLinks.map((l) => l.url)).toEqual(["https://tavix.dev/terms", "https://tavix.dev/privacy"]);
  });
});

describe("plan copy", () => {
  it("plan row offers an upgrade on Free everywhere; iOS never shows the web next-charge price", () => {
    expect(planRowSubtitle("ios", { intelligence: "Standard", plan: "free" })).toBe("Standard intelligence · Upgrade");
    expect(planRowSubtitle("ios", { intelligence: "Standard", plan: "plus", nextChargeText: "$20.00" })).toBe("Standard intelligence");
    expect(planRowSubtitle("android", { intelligence: "Standard", plan: "free" })).toMatch(/Upgrade/);
    expect(planRowSubtitle("android", { intelligence: "Standard", plan: "plus", nextChargeText: "$20.00" })).toMatch(/next charge \$20/);
  });
});

describe("sanitizeServerCopy", () => {
  it("keeps plan and upgrade wording now that plans are sold in the app", () => {
    const up = "This needs Pro. Upgrade to Pro to turn it on.";
    expect(sanitizeServerCopy(up, "ios")).toBe(up);
    expect(sanitizeServerCopy("Daily limit reached. Upgrade to Pro for more.", "ios")).toBe("Daily limit reached. Upgrade to Pro for more.");
    expect(sanitizeServerCopy("Try Pro free", "ios")).toBe("Try Pro free");
    expect(sanitizeServerCopy("Anything", "ios", "upgrade_required")).toBe("Anything");
  });
  it("drops only buy-on-the-website or web-price sentences on iOS and keeps the rest", () => {
    expect(sanitizeServerCopy("You already have 1 computer connected. Manage your plan at tavix.dev.", "ios")).toBe("You already have 1 computer connected.");
    expect(sanitizeServerCopy("That code expired. Buy more seats on the website.", "ios")).toBe("That code expired.");
    expect(sanitizeServerCopy("Daily limit reached. Upgrade at tavix.dev for more.", "ios")).toBe("Daily limit reached.");
    expect(sanitizeServerCopy("Daily limit reached. Pro is $29.99 a month.", "ios")).toBe("Daily limit reached.");
    expect(sanitizeServerCopy("Manage your plan at tavix.dev.", "ios")).toBe("This isn't available on your plan.");
    expect(sanitizeServerCopy("Costs $20 per month at checkout", "ios")).toBe("This isn't available right now.");
    expect(sanitizeServerCopy("Visit tavix.dev to manage your account.", "ios")).toBe("This isn't available right now.");
  });
  it("passes everything through on Android and web", () => {
    const s = "Daily limit reached. Upgrade at tavix.dev for $20.";
    expect(sanitizeServerCopy(s, "android")).toBe(s);
    expect(sanitizeServerCopy(s, "web")).toBe(s);
  });
  it("does not treat words that only contain plan/price as steering", () => {
    expect(sanitizeServerCopy("The planner could not finish. Try again.", "ios")).toBe("The planner could not finish. Try again.");
    expect(sanitizeServerCopy("No explanation was given.", "ios")).toBe("No explanation was given.");
  });
  it("passes ordinary errors through on iOS", () => {
    expect(sanitizeServerCopy("Email or password is wrong.", "ios")).toBe("Email or password is wrong.");
    expect(sanitizeServerCopy("Can't reach Vixi AI.", "ios")).toBe("Can't reach Vixi AI.");
  });
});

describe("Report this answer", () => {
  const env: ReportEnv = { appVersion: "0.1.0", platform: "ios", osVersion: "26", device: "iPhone", online: true, screen: "/session/abc123def456", signedIn: true };
  it("sends the message id only, with no content, text or screenshot", () => {
    const r = buildContentReport({ id: "rep_1", messageId: "turn-42", env, now: 0 });
    const p = toPayload(r);
    expect(p).toMatchObject({ kind: "content", messageId: "turn-42", note: "" });
    expect(p).not.toHaveProperty("screenshot");
    expect(Object.keys(p).sort()).toEqual(["at", "env", "kind", "messageId", "note"]);
    expect(reportText(r)).toContain("Answer: turn-42");
  });
  it("keeps the user's own note when they add one", () => {
    expect(buildContentReport({ id: "rep_2", messageId: "m", note: "Wrong and rude", env }).note).toBe("Wrong and rude");
  });
});

describe("second-computer upgrade message", () => {
  it("survives iOS sanitizing unchanged", async () => {
    const { upgradeMessage } = await import("@hermes/protocol");
    const m = upgradeMessage("multipleComputers");
    expect(sanitizeServerCopy(m, "ios")).toBe(m);
  });
});
