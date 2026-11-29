import type { PickConnection } from "@hermes/protocol";
import { describe, expect, it } from "vitest";
import { cleanInterests, connectRowsFor, effectiveSeenAt, keepOnboardingSeen, markSeenSilently, needsOnboarding, onboardingUndecided, roleChange, type OnboardingGate } from "./onboarding-logic";

const gate = (over: Partial<OnboardingGate> = {}): OnboardingGate => ({ seenAt: null, sessions: [], active: null, deepLink: false, work: false, ...over });

describe("needsOnboarding", () => {
  it("shows only for an unseen account with no chats on a plain new chat", () => {
    expect(needsOnboarding(gate())).toBe(true);
    expect(needsOnboarding(gate({ seenAt: "2026-10-29T00:00:00.000Z" }))).toBe(false);
    expect(needsOnboarding(gate({ sessions: null }))).toBe(false);
    expect(needsOnboarding(gate({ sessions: [{}] }))).toBe(false);
    expect(needsOnboarding(gate({ active: "s1" }))).toBe(false);
    expect(needsOnboarding(gate({ deepLink: true }))).toBe(false);
    expect(needsOnboarding(gate({ work: true }))).toBe(false);
  });
  it("holds the empty state blank while an unseen account's chat list loads (no starters flash before the welcome)", () => {
    expect(onboardingUndecided(gate({ sessions: null }))).toBe(true);
    expect(onboardingUndecided(gate())).toBe(false);
    expect(onboardingUndecided(gate({ sessions: null, seenAt: "x" }))).toBe(false);
    expect(onboardingUndecided(gate({ sessions: null, active: "s1" }))).toBe(false);
    expect(onboardingUndecided(gate({ sessions: null, deepLink: true }))).toBe(false);
    expect(onboardingUndecided(gate({ sessions: null, work: true }))).toBe(false);
  });
  it("marks existing accounts seen silently", () => {
    expect(markSeenSilently({ seenAt: null, sessions: [{}] })).toBe(true);
    expect(markSeenSilently({ seenAt: null, sessions: [] })).toBe(false);
    expect(markSeenSilently({ seenAt: null, sessions: null })).toBe(false);
    expect(markSeenSilently({ seenAt: "x", sessions: [{}] })).toBe(false);
  });
  it("cleans interests to catalog order", () => {
    expect(cleanInterests(["travel", "email", "pets", "email"])).toEqual(["email", "travel"]);
  });
});

describe("keepOnboardingSeen", () => {
  type S = { tz: string; onboarding?: { seenAt: string | null; interests: string[] } };
  const seen: S = { tz: "A", onboarding: { seenAt: "2026-11-04T00:00:00.000Z", interests: ["travel"] } };
  const stale: S = { tz: "B", onboarding: { seenAt: null, interests: [] } };
  it("a stale reply cannot bring the welcome back, but its other fields still apply", () => {
    expect(keepOnboardingSeen(seen, stale)).toEqual({ tz: "B", onboarding: seen.onboarding });
  });
  it("lets everything else through", () => {
    expect(keepOnboardingSeen<S>(null, stale)).toBe(stale);
    expect(keepOnboardingSeen(stale, seen)).toBe(seen);
    expect(keepOnboardingSeen(stale, stale)).toBe(stale);
    const fresh: S = { tz: "C", onboarding: { seenAt: "2026-11-05T00:00:00.000Z", interests: ["email"] } };
    expect(keepOnboardingSeen(seen, fresh)).toBe(fresh); // a later edit from Settings wins
    const old: S = { tz: "D" }; // an older server without settings.onboarding
    expect(keepOnboardingSeen(seen, old)).toBe(old);
  });
});

describe("connectRowsFor", () => {
  const c = (id: string, over: Partial<PickConnection> = {}): PickConnection => ({ id, name: id, kind: "oauth", state: "not_connected", configured: true, ...over });
  const all = () => [c("google"), c("microsoft"), c("slack"), c("github"), c("duffel", { kind: "secret" })];
  const ids = (l: PickConnection[]) => l.map((x) => x.id);

  it("maps email → Google, work → Slack, coding → GitHub; nothing for travel or research", () => {
    expect(ids(connectRowsFor(["coding", "email", "work"], all()))).toEqual(["google", "slack", "github"]);
    expect(connectRowsFor(["travel", "research"], all())).toEqual([]);
  });
  it("Google before Microsoft; Microsoft only when Google is not configured", () => {
    expect(ids(connectRowsFor(["email"], all()))).toEqual(["google"]);
    expect(ids(connectRowsFor(["email"], all().map((x) => (x.id === "google" ? { ...x, configured: false } : x))))).toEqual(["microsoft"]);
  });
  it("skips unconfigured and already connected apps; reconnect-needed counts as not connected", () => {
    const l = all().map((x) => (x.id === "slack" ? { ...x, configured: false } : x.id === "google" ? { ...x, state: "connected" as const } : x));
    expect(connectRowsFor(["email", "work"], l)).toEqual([]);
    const r = all().map((x) => (x.id === "google" ? { ...x, state: "connected" as const, needsReconnect: true } : x));
    expect(ids(connectRowsFor(["email"], r))).toEqual(["google"]);
    expect(connectRowsFor(["email"], null)).toEqual([]);
  });
});

describe("roleChange (the welcome writes the learner role only when it finishes)", () => {
  const rc = (interests: string[], role: "student" | "teacher" | null, saved: "student" | "teacher" | null) => roleChange({ interests, role, saved });
  it("saves a chosen role while School is still picked", () => {
    expect(rc(["school"], "student", null)).toBe("student");
    expect(rc(["school", "email"], "teacher", "student")).toBe("teacher");
  });
  it("leaves the profile alone when nothing changed or nothing was chosen", () => {
    expect(rc(["school"], "student", "student")).toBeUndefined();
    expect(rc(["school"], null, null)).toBeUndefined();
    expect(rc(["email"], null, null)).toBeUndefined();
  });
  it("never saves a role for an unticked School, and clears a saved one", () => {
    expect(rc(["email"], "student", null)).toBeUndefined();
    expect(rc(["email"], "student", "student")).toBeNull();
    expect(rc([], null, "teacher")).toBeNull();
    expect(rc(["school"], null, "student")).toBeNull();
  });
});

describe("effectiveSeenAt (QA-171)", () => {
  it("a welcome finished on this device stays finished even when the server read still says unseen", () => {
    expect(effectiveSeenAt(null, true)).not.toBeNull();
    expect(needsOnboarding(gate({ seenAt: effectiveSeenAt(null, true) }))).toBe(false);
    expect(markSeenSilently({ seenAt: effectiveSeenAt(null, true), sessions: [{}] })).toBe(false);
  });
  it("the server's value wins, and a new device still shows the welcome", () => {
    expect(effectiveSeenAt("2026-11-10T00:00:00.000Z", false)).toBe("2026-11-10T00:00:00.000Z");
    expect(effectiveSeenAt(null, false)).toBeNull();
    expect(needsOnboarding(gate({ seenAt: effectiveSeenAt(null, false) }))).toBe(true);
  });
});
