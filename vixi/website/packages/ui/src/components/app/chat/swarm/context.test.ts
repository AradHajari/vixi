import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The Run cards' computers must come from the per-account DeviceStore: a module-level cache once kept a failed fetch's
// [] for the whole session and showed the previous account's computers after a sign-out without a reload.
const src = readFileSync(new URL("./context.tsx", import.meta.url), "utf8");

describe("swarm context computers", () => {
  it("keeps no module-level computers cache", () => {
    expect(src).not.toMatch(/^let\s/m);
    expect(src).not.toMatch(/nodesCache|nodesInflight/);
  });
  it("reads computers from the account's DeviceStore and does not fetch its own list", () => {
    expect(src).toMatch(/useDevices\(\)/);
    expect(src).not.toMatch(/client\.computers\(\)/);
  });
});

describe("approvals the chat's bubble shows stay out of the run card (no duplicate after answering there)", () => {
  it("a helper's ask in the bubble counts in every state; a root ask only while it waits", async () => {
    const { inBubble } = await import("./context");
    const helper = { runId: "run_a", memberId: "m" };
    for (const state of ["pending", "sending", "approved", "always", "denied", "expired", "timer"]) expect(inBubble({ state, helper })).toBe(true);
    expect(inBubble({ state: "pending" })).toBe(true);
    expect(inBubble({ state: "sending" })).toBe(true);
    expect(inBubble({ state: "approved" })).toBe(false);
  });
});

describe("a steer's reply (§14.4)", () => {
  it("pending (taken, not confirmed) reads as not delivered yet; delivered as said; an older instance says nothing", async () => {
    const { steerDelivered } = await import("./context");
    expect(steerDelivered({ delivered: false, pending: true })).toBe(false);
    expect(steerDelivered({ delivered: true })).toBe(true);
    expect(steerDelivered({ delivered: false })).toBe(false);
    expect(steerDelivered({})).toBeNull();
    expect(steerDelivered(null)).toBeNull();
  });
});
