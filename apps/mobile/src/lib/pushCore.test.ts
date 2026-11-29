import { describe, expect, it } from "vitest";
import { channelFor, pushPossible, routeForNotice, sessionIdFromUrl, sessionNotice, shouldShowForeground } from "./pushCore";

describe("sessionIdFromUrl", () => {
  it("reads ?s= from the app url", () => {
    expect(sessionIdFromUrl("/app?s=ses_123")).toBe("ses_123");
    expect(sessionIdFromUrl("https://app.tavix.dev/app?s=abc-DEF_9&x=1")).toBe("abc-DEF_9");
  });
  it("reads /session/<id> paths", () => {
    expect(sessionIdFromUrl("/session/ses_9")).toBe("ses_9");
    expect(sessionIdFromUrl("/app/session/ses_9?x=1")).toBe("ses_9");
  });
  it("rejects missing or odd ids", () => {
    expect(sessionIdFromUrl("/app")).toBeNull();
    expect(sessionIdFromUrl("/app?s=")).toBeNull();
    expect(sessionIdFromUrl("/app?s=a/b")).toBeNull();
    expect(sessionIdFromUrl(undefined)).toBeNull();
    expect(sessionIdFromUrl(42)).toBeNull();
  });
});

describe("sessionNotice", () => {
  it("parses both kinds, url first, sessionId as fallback", () => {
    expect(sessionNotice({ kind: "session_done", url: "/app?s=s1", sessionId: "other", runId: "r" })).toEqual({ kind: "session_done", sessionId: "s1" });
    expect(sessionNotice({ kind: "session_input", sessionId: "s2" })).toEqual({ kind: "session_input", sessionId: "s2" });
  });
  it("ignores other kinds and payloads without a session", () => {
    expect(sessionNotice({ kind: "approval", url: "/app?s=s1" })).toBeNull();
    expect(sessionNotice({ kind: "session_done" })).toBeNull();
    expect(sessionNotice(null)).toBeNull();
  });
  it("routes to the session screen", () => {
    expect(routeForNotice({ kind: "session_done", sessionId: "s1" })).toBe("/session/s1");
  });
  it("opens the reminder's chat when its push is tapped (BUG-CONN-5)", () => {
    const n = sessionNotice({ kind: "reminder_done", url: "/app?s=cron_ab_20261029" });
    expect(n).toEqual({ kind: "reminder_done", sessionId: "cron_ab_20261029" });
    expect(routeForNotice(n!)).toBe("/session/cron_ab_20261029");
  });
});

describe("shouldShowForeground", () => {
  const done = { kind: "session_done", url: "/app?s=s1" };
  it("hides only when that same chat is open in front", () => {
    expect(shouldShowForeground(done, { active: true, openSessionId: "s1" })).toBe(false);
    expect(shouldShowForeground(done, { active: true, openSessionId: "s2" })).toBe(true);
    expect(shouldShowForeground(done, { active: true, openSessionId: null })).toBe(true);
    expect(shouldShowForeground(done, { active: false, openSessionId: "s1" })).toBe(true);
  });
  it("always shows other notifications (local leave alerts, approvals)", () => {
    expect(shouldShowForeground({ kind: "leave_nudge" }, { active: true, openSessionId: "s1" })).toBe(true);
    expect(shouldShowForeground(undefined, { active: true, openSessionId: "s1" })).toBe(true);
  });
});

describe("channelFor", () => {
  it("puts chats that need you on the high channel", () => {
    expect(channelFor("session_input")).toBe("approvals");
    expect(channelFor("approval")).toBe("approvals");
    expect(channelFor("session_done")).toBe("default");
  });
});

describe("pushPossible (iOS QA r2)", () => {
  it("an iOS build without the aps entitlement never offers push; Android and paid iOS builds do", () => {
    expect(pushPossible("ios", false)).toBe(false);
    expect(pushPossible("ios", true)).toBe(true);
    expect(pushPossible("android", false)).toBe(true);
    expect(pushPossible("web", true)).toBe(false);
  });
});
