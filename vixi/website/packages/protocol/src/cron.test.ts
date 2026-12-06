import { describe, expect, it } from "vitest";
import { partialPatch } from "./partial.ts";
import { isValidCron, isValidTimezone } from "./cron";
import { AgentSchedule } from "./work";

describe("isValidCron (TST-WORK-010)", () => {
  it("accepts ordinary 5-field expressions", () => {
    for (const c of ["* * * * *", "0 9 * * 1-5", "*/15 0-6 1,15 * *", "30 8 * jan-mar mon", "0 0 1 */2 *", "5 4 * * 7", "0 12 * * SUN"]) expect(isValidCron(c), c).toBe(true);
  });
  it("rejects nonsense", () => {
    for (const c of ["nope", "", "* * * *", "* * * * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "* * * * 8", "*/0 * * * *", "5-1 * * * *", "a b c d e", "1,,2 * * * *"]) expect(isValidCron(c), c).toBe(false);
  });
});

describe("isValidTimezone / AgentSchedule", () => {
  it("knows IANA names", () => {
    expect(isValidTimezone("America/Toronto")).toBe(true);
    expect(isValidTimezone("UTC")).toBe(true);
    expect(isValidTimezone("Mars/Olympus")).toBe(false);
  });
  it("a teammate schedule must have a real cron and zone", () => {
    expect(AgentSchedule.safeParse({ cron: "0 9 * * 1-5", timezone: "America/Toronto", prompt: "Weekly update" }).success).toBe(true);
    expect(AgentSchedule.safeParse({ cron: "nope" }).success).toBe(false);
    expect(AgentSchedule.safeParse({ cron: "0 9 * * *", timezone: "Mars/Olympus" }).success).toBe(false);
  });
});

describe("Settings.timeZone (UX-CONN-13)", () => {
  it("accepts an IANA zone or null and rejects an unknown one", async () => {
    const { Settings, DEFAULT_SETTINGS } = await import("./index");
    expect(Settings.safeParse({ ...DEFAULT_SETTINGS, timeZone: "America/Toronto" }).success).toBe(true);
    expect(Settings.safeParse({ ...DEFAULT_SETTINGS, timeZone: null }).success).toBe(true);
    expect(Settings.safeParse({ ...DEFAULT_SETTINGS, timeZone: "Mars/Base" }).success).toBe(false);
    expect(partialPatch(Settings).strict().safeParse({ timeZone: "Europe/Paris" }).success).toBe(true);
  });
});
