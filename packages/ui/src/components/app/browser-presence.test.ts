import { describe, expect, it } from "vitest";
import { browserPresence } from "./browser-presence";

const chrome = (browsers?: Array<{ id: string; name: string; online: boolean; lastSeenAt: string | null }>) =>
  ({ kind: "extension" as const, state: "connected" as const, browsers });

describe("browserPresence (S9 stale pairing)", () => {
  it("a pairing whose browser is offline is stale, named by the one seen last", () => {
    const v = browserPresence(chrome([
      { id: "a", name: "Chrome on Mac", online: false, lastSeenAt: "2026-11-16T10:00:00Z" },
      { id: "b", name: "Edge on PC", online: false, lastSeenAt: null },
    ]), () => undefined);
    expect(v.stale).toBe(true);
    expect(v.latest?.name).toBe("Chrome on Mac");
  });
  it("one online browser is enough; a live presence event wins over the server snapshot", () => {
    const list = [{ id: "a", name: "Chrome on Mac", online: false, lastSeenAt: null }];
    expect(browserPresence(chrome(list), () => undefined).stale).toBe(true);
    expect(browserPresence(chrome(list), (id) => (id === "a" ? true : undefined)).stale).toBe(false);
    expect(browserPresence(chrome([{ ...list[0]!, online: true }]), () => false).stale).toBe(true);
  });
  it("never claims stale without a list (older control), for a card that is not connected, or another kind", () => {
    expect(browserPresence(chrome(undefined), () => undefined).stale).toBe(false);
    expect(browserPresence(chrome([]), () => undefined).stale).toBe(false);
    expect(browserPresence({ kind: "extension", state: "not_connected", browsers: [{ id: "a", name: "x", online: false, lastSeenAt: null }] }, () => undefined).stale).toBe(false);
    expect(browserPresence({ kind: "oauth", state: "connected", browsers: [{ id: "a", name: "x", online: false, lastSeenAt: null }] }, () => undefined).stale).toBe(false);
  });
});
