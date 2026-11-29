import { describe, expect, it } from "vitest";
import en from "../../app-assets/messages/app/en.json";
import { NODE_COPY, NODE_NEED_ACTION, linkErrorKey, linkNeed, needKeys, nextNodeNeed, proCheckoutUrl, showUpgradeButton, thisComputerLinked } from "./node-banner";
import type { ComputerState } from "./computer-state";

const base: ComputerState = {
  reachable: true, paired: true, nodeId: "n", name: "Mac", accessibility: true, screenRecording: true, installed: true, approval: true, stopped: false,
  allowed: [], apps: [], folders: [], accessedToday: [], approver: "ready",
};
const mac = { nodeBundled: true, os: "macos" as const };

describe("nextNodeNeed", () => {
  it("asks for nothing without a bundled node or before the first status", () => {
    expect(nextNodeNeed({ nodeBundled: false, os: "macos" }, base)).toBeNull();
    expect(nextNodeNeed(mac, null)).toBeNull();
  });
  it("walks connect, enrol, access in order", () => {
    expect(nextNodeNeed(mac, { ...base, paired: false })).toEqual({ kind: "connect" });
    expect(nextNodeNeed(mac, { ...base, approver: "needs_enrolment" })).toEqual({ kind: "enroll" });
    expect(nextNodeNeed(mac, { ...base, accessibility: false })).toEqual({ kind: "access", pane: "accessibility" });
    expect(nextNodeNeed(mac, { ...base, screenRecording: false })).toEqual({ kind: "access", pane: "screen" });
    expect(nextNodeNeed(mac, base)).toBeNull();
  });
  it("needs no macOS access prompts on Windows or Linux", () => {
    expect(nextNodeNeed({ nodeBundled: true, os: "windows" }, { ...base, accessibility: false, screenRecording: false })).toBeNull();
  });
  it("stays quiet while the helper is starting (or an older shell does not say)", () => {
    expect(nextNodeNeed(mac, { ...base, reachable: false, accessibility: false })).toBeNull();
    expect(nextNodeNeed(mac, { ...base, reachable: false, helper: "starting" })).toBeNull();
  });
  it("offers to restart a helper that is down", () => {
    for (const helper of ["backoff", "missing", "paused"] as const) {
      expect(nextNodeNeed(mac, { ...base, reachable: false, helper })).toEqual({ kind: "offline", why: "helper" });
    }
  });
  it("says this computer was signed out when the account removed it, before anything else", () => {
    expect(nextNodeNeed(mac, { ...base, paired: false, revoked: true, autoConnect: false })).toEqual({ kind: "revoked" });
    expect(nextNodeNeed(mac, { ...base, link: { state: "revoked" } })).toEqual({ kind: "revoked" });
  });
  it("reports the node's link state in plain steps", () => {
    const now = 1000;
    expect(linkNeed({ state: "connected" }, now)).toBeNull();
    expect(linkNeed(null, now)).toBeNull();
    expect(linkNeed({ state: "backoff", next_retry_s: 7.2 }, now)).toEqual({ kind: "offline", why: "retrying", retryS: 8 });
    expect(linkNeed({ state: "backoff", next_retry_s: null }, now)).toEqual({ kind: "offline", why: "unreachable" });
    expect(linkNeed({ state: "connecting", since: now - 5 }, now)).toBeNull();
    expect(linkNeed({ state: "connecting", since: now - 60 }, now)).toEqual({ kind: "offline", why: "unreachable" });
    expect(linkNeed({ state: "stopped" }, now)).toEqual({ kind: "offline", why: "stopped" });
    expect(linkNeed({ state: "something-new" }, now)).toBeNull();
    // a link problem comes before the account's "not connected" (the account may only be saying the same thing)
    expect(nextNodeNeed(mac, { ...base, link: { state: "backoff", next_retry_s: 3 } }, false, now)).toEqual({ kind: "offline", why: "retrying", retryS: 3 });
    expect(nextNodeNeed(mac, base, false, now)).toEqual({ kind: "connect" });
  });
  it("puts the last connection error in plain words, or says nothing", () => {
    expect(linkErrorKey({ state: "backoff", last_error: "TimeoutError: timed out" })).toBe("errTimeout");
    expect(linkErrorKey({ state: "backoff", last_error: "[Errno 8] nodename nor servname provided" })).toBe("errNetwork");
    expect(linkErrorKey({ state: "backoff", last_error: "weird internal thing" })).toBeNull();
    expect(linkErrorKey({ state: "connected" })).toBeNull();
  });
});

describe("upgrade path", () => {
  it("builds the Pro checkout URL without a double slash", () => {
    expect(proCheckoutUrl("https://vixi.example/")).toBe("https://vixi.example/app/billing?start=pro&interval=month");
    expect(proCheckoutUrl("https://vixi.example")).toBe("https://vixi.example/app/billing?start=pro&interval=month");
  });
  it("offers Upgrade only for the plan limit with a message", () => {
    expect(showUpgradeButton(true, "Free allows one computer.")).toBe(true);
    expect(showUpgradeButton(false, "Pairing did not finish.")).toBe(false);
    expect(showUpgradeButton(true, null)).toBe(false);
  });
});

describe("banner copy", () => {
  it("has an app.desktop line (and button where there is one) for every need, so the pill follows the app language", () => {
    // The dictionary wins; NODE_COPY is this file's English for lines the message files do not carry yet.
    const node = { ...NODE_COPY, ...(en.app.desktop.node as Record<string, string>) };
    for (const [kind, hasAction] of Object.entries(NODE_NEED_ACTION)) {
      expect(node[kind]).toBeTruthy();
      expect(Boolean(node[`${kind}Action`])).toBe(hasAction);
    }
    const needs = [{ kind: "revoked" }, { kind: "offline", why: "helper" }, { kind: "offline", why: "retrying", retryS: 3 }, { kind: "offline", why: "unreachable" }, { kind: "offline", why: "stopped" }] as const;
    for (const n of needs) {
      const k = needKeys(n);
      expect(node[k.line]).toBeTruthy();
      expect(node[k.action]).toBeTruthy();
    }
    for (const v of Object.values(NODE_COPY)) expect(v).not.toMatch(/\u2014/); // no em dashes in UI copy
    expect(node.upgrade).toBeTruthy();
  });
});

describe("thisComputerLinked (items 29/77)", () => {
  it("is this device's own row, present and not revoked", () => {
    const rows = [{ id: "a", revokedAt: null }, { id: "b", revokedAt: "2026-11-18T00:00:00Z" }];
    expect(thisComputerLinked(rows, "a")).toBe(true);
    expect(thisComputerLinked(rows, "b")).toBe(false);
    expect(thisComputerLinked(rows, "c")).toBe(false);
  });
});
