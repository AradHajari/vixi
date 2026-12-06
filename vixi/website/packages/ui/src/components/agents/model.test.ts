import { describe, expect, it } from "vitest";
import type { UserAgentDto } from "@hermes/client";
import { AGENT_LIMITS } from "@hermes/client";
import { blankDraft, cardLine, checkinChoices, checkinKey, draftOf, draftProblem, inputOf, limitsFor, nextWake, patchOf, runsShare } from "./model";

const NOW = Date.parse("2026-12-02T15:00:00Z");
const agent = (over: Partial<UserAgentDto> = {}): UserAgentDto => ({
  id: "agent_scout", name: "Scout", emoji: "🔭", color: null, role: "Watches my inbox", instructions: "Watch it.", state: "active", mode: "smart", checkinMin: 60, dailyRuns: 24,
  dailyBudgetCents: null, node: null, deliver: "app", memory: "", memoryUpdatedAt: null, memoryBy: null, status: "idle", liveRun: null, needsYou: null,
  nextWakeAt: new Date(NOW + 47 * 60_000).toISOString(), lastActiveAt: null, lastSummary: null, openTasks: 0, routines: 0, runsToday: 7, costTodayCents: 0, capReached: false,
  createdBy: "user", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", ...over,
});

describe("nextWake", () => {
  it("is the next wake-up time while the agent is on", () => {
    expect(nextWake(agent(), NOW)).toEqual({ k: "at", at: NOW + 47 * 60_000 });
  });
  it("says so when nothing can start: paused wins, then a used-up limit", () => {
    expect(nextWake(agent({ state: "paused", status: "paused", capReached: true }), NOW)).toEqual({ k: "paused" });
    expect(nextWake(agent({ capReached: true }), NOW)).toEqual({ k: "capped" });
  });
  it("is now while it works or when the wake-up is due", () => {
    expect(nextWake(agent({ status: "working" }), NOW)).toEqual({ k: "now" });
    expect(nextWake(agent({ nextWakeAt: new Date(NOW + 20_000).toISOString() }), NOW)).toEqual({ k: "now" });
    expect(nextWake(agent({ nextWakeAt: new Date(NOW - 5 * 60_000).toISOString() }), NOW)).toEqual({ k: "now" });
  });
  it("is off without check-ins or a planned routine", () => {
    expect(nextWake(agent({ checkinMin: null, nextWakeAt: null }), NOW)).toEqual({ k: "off" });
    expect(nextWake(agent({ nextWakeAt: "not a date" }), NOW)).toEqual({ k: "off" });
  });
});

describe("cardLine", () => {
  it("shows the live run, then the question, then the last result", () => {
    const liveRun = { runId: "r", automationId: "c", sessionId: null, kind: "checkin" as const, title: "Check-in", startedAt: "" };
    const needsYou = { runId: "r", automationId: "c", sessionId: "s", question: "Cancel now?", at: "" };
    expect(cardLine(agent({ status: "working", liveRun, lastSummary: "Old" }))).toEqual({ k: "working", text: "Check-in" });
    expect(cardLine(agent({ status: "needs_you", needsYou, lastSummary: "Old" }))).toEqual({ k: "asks", text: "Cancel now?" });
    expect(cardLine(agent({ lastSummary: "2 emails need replies." }))).toEqual({ k: "last", text: "2 emails need replies." });
    expect(cardLine(agent()).k).toBe("none");
  });
});

describe("the form", () => {
  it("keeps a free plan inside its limits", () => {
    const free = limitsFor("free");
    expect(free).toBe(AGENT_LIMITS.free);
    expect(limitsFor(undefined)).toBe(AGENT_LIMITS.paid);
    expect(blankDraft(free)).toMatchObject({ checkinMin: 240, dailyRuns: 12, mode: "smart" });
    expect(blankDraft()).toMatchObject({ checkinMin: 240, dailyRuns: 24 });
    expect(checkinChoices(free).filter((c) => c.locked).map((c) => c.value)).toEqual([30, 60]);
    expect(checkinChoices(AGENT_LIMITS.paid).some((c) => c.locked)).toBe(false);
    expect(draftProblem({ ...blankDraft(free), name: "A", dailyRuns: 24 }, free)).toBe("dailyRunsPlan");
  });
  it("names the check-in choices", () => {
    expect([null, 30, 60, 240, 1440].map(checkinKey)).toEqual(["off", "m30", "h1", "h4", "d1"]);
  });
  it("finds what is wrong with a draft", () => {
    const d = blankDraft();
    expect(draftProblem(d, AGENT_LIMITS.paid)).toBe("name");
    expect(draftProblem({ ...d, name: " Scout " }, AGENT_LIMITS.paid)).toBeNull();
    expect(draftProblem({ ...d, name: "Scout", dailyRuns: 0 }, AGENT_LIMITS.paid)).toBe("dailyRuns");
    expect(draftProblem({ ...d, name: "Scout", dailyRuns: NaN }, AGENT_LIMITS.paid)).toBe("dailyRuns");
    expect(draftProblem({ ...d, name: "Scout", dailyBudgetCents: 5 }, AGENT_LIMITS.paid)).toBe("budget");
  });
  it("sends tidy input and only what changed", () => {
    expect(inputOf({ ...blankDraft(), name: "  Scout ", emoji: " ", role: " Watches " })).toMatchObject({ name: "Scout", emoji: "🤖", role: "Watches", checkinMin: 240, dailyRuns: 24, deliver: "app" });
    expect(inputOf({ ...blankDraft(), name: "Scout" })).not.toHaveProperty("dailyBudgetCents");
    const a = agent();
    expect(patchOf(a, draftOf(a))).toEqual({});
    expect(patchOf(a, { ...draftOf(a), name: "Scout ", checkinMin: null, dailyBudgetCents: 500 })).toEqual({ checkinMin: null, dailyBudgetCents: 500 });
  });
  it("measures today's runs against the limit", () => {
    expect(runsShare(agent({ runsToday: 6, dailyRuns: 24 }))).toBe(0.25);
    expect(runsShare(agent({ runsToday: 40, dailyRuns: 24 }))).toBe(1);
  });
});
