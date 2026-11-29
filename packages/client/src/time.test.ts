import { describe, expect, it } from "vitest";
import { defaultCatchUp, isLiveRun, TimeApi } from "./time";

function api() {
  const calls: Array<{ path: string; method?: string; json?: unknown }> = [];
  const req = async <T,>(path: string, init: RequestInit & { json?: unknown } = {}) => { calls.push({ path, method: init.method, json: init.json }); return {} as T; };
  return { t: new TimeApi(req), calls };
}

describe("automation runs", () => {
  it("cancels one run and every live run of an automation", async () => {
    const { t, calls } = api();
    await t.cancelAutomationRun("a/1", "r 2");
    await t.cancelAutomation("a1");
    expect(calls).toEqual([
      { path: "/v1/automations/a%2F1/runs/r%202/cancel", method: "POST", json: {} },
      { path: "/v1/automations/a1/cancel", method: "POST", json: {} },
    ]);
  });
  it("live runs can be stopped; finished ones cannot", () => {
    expect(["queued", "waking", "running", "needs_input"].every((s) => isLiveRun(s as never))).toBe(true);
    expect(["ok", "silent", "failed", "missed", "skipped", "cancelled"].some((s) => isLiveRun(s as never))).toBe(false);
    expect(isLiveRun(null)).toBe(false);
  });
  it("missed-run default: every automation catches up (TIME.md addendum F)", () => {
    for (const t of ["cron", "every", "rrule", "at", "calendar_relative"] as const) expect(defaultCatchUp(t)).toBe(true);
  });
});
