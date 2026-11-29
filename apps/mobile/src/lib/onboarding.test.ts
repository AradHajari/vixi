import { describe, expect, it } from "vitest";
import { parseOnboarding, tipsFor } from "./onboarding";

describe("first-run tips", () => {
  it("shows Siri and Spotlight only on iOS, and Spotlight only when supported", () => {
    const ids = (e: Parameters<typeof tipsFor>[0]) => tipsFor(e).map((t) => t.id);
    expect(ids({ platform: "ios", spotlight: true })).toEqual(["ask", "siri", "scan", "computer", "spotlight"]);
    expect(ids({ platform: "ios", spotlight: false })).not.toContain("spotlight");
    expect(ids({ platform: "android", spotlight: true })).toEqual(["ask", "scan", "computer"]);
    expect(ids({ platform: "web", spotlight: false })).toEqual(["ask", "computer"]);
  });
  it("does not claim every action needs approval (Auto mode never asks for allowed actions)", () => {
    const body = tipsFor({ platform: "ios", spotlight: true }).find((t) => t.id === "computer")!.body;
    expect(body).not.toMatch(/every action is approved/i);
    expect(body).toMatch(/Auto mode/);
  });
  it("reads the seen flag defensively", () => {
    expect(parseOnboarding(null)).toEqual({ seen: false });
    expect(parseOnboarding({ seen: true })).toEqual({ seen: true });
    expect(parseOnboarding("x")).toEqual({ seen: false });
  });
});
