import { describe, expect, it } from "vitest";
import { CONNECT_AUTO_MS, connectAskOf, connectIsLive, connectLineText, connectRenewed, isControlLine, parseConnectLine, shouldContinue } from "./connect.ts";
import { uiActionText } from "./genui.ts";

describe("connect line", () => {
  it("round-trips with and without an account", () => {
    expect(connectLineText({ id: "google", name: "Google", account: "a@b.com" })).toBe("[connection google] connected Google as a@b.com");
    expect(parseConnectLine("[connection google] connected Google as a@b.com")).toEqual({ id: "google", name: "Google", account: "a@b.com" });
    expect(connectLineText({ id: "duffel", name: "Duffel" })).toBe("[connection duffel] connected Duffel");
    expect(parseConnectLine(connectLineText({ id: "duffel", name: "Duffel", account: null }))).toEqual({ id: "duffel", name: "Duffel", account: null });
  });
  it("sanitises quotes, brackets and newlines so the line still parses", () => {
    const line = connectLineText({ id: "slack", name: 'Sl"ack\n[x]', account: 'Team "A"\r\nB' });
    expect(line).not.toMatch(/[\n\r"]/);
    const p = parseConnectLine(line)!;
    expect(p.id).toBe("slack");
    expect(p.name).toBe("Sl ack x");
    expect(p.account).toBe("Team A B");
  });
  it("rejects other text and counts as a control line", () => {
    expect(parseConnectLine("connected Google")).toBeNull();
    expect(parseConnectLine("[connection Google] connected Google")).toBeNull();
    expect(isControlLine("[connection google] connected Google")).toBe(true);
    expect(isControlLine(uiActionText({ card_id: "c1", version: 1, action_id: "ok", label: "OK", values: {} }))).toBe(true);
    expect(isControlLine("hello")).toBe(false);
  });
});

describe("connectAskOf", () => {
  it("keeps a known capability on a permission ask and drops anything else", () => {
    expect(connectAskOf({ connect: { id: "google", name: "Google", need: "permission", access: "gmail_send" } }))
      .toEqual({ id: "google", name: "Google", need: "permission", access: "gmail_send" });
    expect(connectAskOf({ connect: { id: "google", name: "Google", need: "permission", access: "slack_send" } })).not.toHaveProperty("access");
    expect(connectAskOf({ connect: { id: "google", name: "Google", need: "connect", access: "gmail_send" } })).not.toHaveProperty("access");
  });
  it("accepts a known id and fills the name", () => {
    expect(connectAskOf({ ok: false, connect: { id: "google", need: "permission", reason: "To read your calendar" } }))
      .toEqual({ id: "google", name: "Google", need: "permission", reason: "To read your calendar" });
    expect(connectAskOf({ connect: { id: "duffel", name: "Duffel", need: "weird" } })).toEqual({ id: "duffel", name: "Duffel", need: "connect" });
  });
  it("cuts a long reason by code points (as the plugin does) instead of dropping the card", () => {
    expect(connectAskOf({ connect: { id: "google", reason: "x".repeat(141) } })?.reason).toBe("x".repeat(140));
    // 139 letters + an emoji: 140 code points (141 UTF-16 units) passes the plugin, so it must render here, whole.
    const r = "y".repeat(139) + "📅";
    expect(connectAskOf({ connect: { id: "google", reason: r } })?.reason).toBe(r);
    const cut = connectAskOf({ connect: { id: "google", reason: "z".repeat(139) + "📅📅" } })?.reason ?? "";
    expect(Array.from(cut)).toHaveLength(140);
    expect(cut.endsWith("📅")).toBe(true); // never half a surrogate pair
    expect(connectAskOf({ connect: { id: "google", reason: 5 } })).toBeNull();
  });
  it("rejects unknown ids and non-objects", () => {
    expect(connectAskOf({ connect: { id: "bear", name: "Bear" } })).toBeNull();
    expect(connectAskOf({ connect: "google" })).toBeNull();
    expect(connectAskOf(null)).toBeNull();
    expect(connectAskOf([1])).toBeNull();
  });
});

describe("shouldContinue", () => {
  const now = 1_000_000_000;
  const base = { connected: true, missingScopes: 0, latest: true, turnIsLast: true, laterUserTurn: false, busy: false, calledAt: now - 60_000, now, alreadySent: false };
  it("sends when every gate holds", () => expect(shouldContinue(base)).toBe("send"));
  it("offers after the 30-minute window or without a call time", () => {
    expect(shouldContinue({ ...base, calledAt: now - CONNECT_AUTO_MS })).toBe("offer");
    expect(shouldContinue({ ...base, calledAt: null })).toBe("offer");
  });
  it("offers when the card never saw the connection off (no retry loop on a list that already said connected)", () => {
    expect(shouldContinue({ ...base, sawOff: false })).toBe("offer");
    expect(shouldContinue({ ...base, sawOff: true })).toBe("send");
  });
  it.each([
    ["not connected", { connected: false }],
    ["missing scopes", { missingScopes: 1 }],
    ["not latest", { latest: false }],
    ["not the last turn", { turnIsLast: false }],
    ["a later user turn", { laterUserTurn: true }],
    ["busy", { busy: true }],
    ["already sent", { alreadySent: true }],
  ])("does nothing when %s", (_n, patch) => expect(shouldContinue({ ...base, ...patch })).toBe("none"));
});

describe("connectIsLive", () => {
  const calledAt = 1_000_000_000;
  const base = { need: "connect" as const, connected: true, missingScopes: 0, sawOff: false, changedAt: null, calledAt };
  it("a connect ask follows the list", () => {
    expect(connectIsLive(base)).toBe(true);
    expect(connectIsLive({ ...base, connected: false })).toBe(false);
    expect(connectIsLive({ ...base, missingScopes: 2 })).toBe(false);
  });
  it.each(["permission", "reconnect"] as const)("a %s ask needs the connection to change first", (need) => {
    // control's list says connected (a Microsoft 403 it never saw): keep the Allow more access / Reconnect button
    expect(connectIsLive({ ...base, need })).toBe(false);
    expect(connectIsLive({ ...base, need, changedAt: calledAt - 60_000 })).toBe(false); // a change before the call
    expect(connectIsLive({ ...base, need, changedAt: calledAt + 30_000 })).toBe(true); // the re-consent landed
    expect(connectIsLive({ ...base, need, sawOff: true })).toBe(true); // it went connecting / expired, then back
    expect(connectIsLive({ ...base, need, sawOff: true, connected: false })).toBe(false);
  });
  it("connectRenewed allows a little clock skew but needs a call time", () => {
    expect(connectRenewed({ sawOff: false, changedAt: calledAt - 1000, calledAt })).toBe(true);
    expect(connectRenewed({ sawOff: false, changedAt: calledAt, calledAt: null })).toBe(false);
  });
});
