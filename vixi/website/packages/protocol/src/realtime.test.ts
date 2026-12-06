import { describe, expect, it } from "vitest";
import { ACCOUNT_EVENT_KINDS, ClientFrame, EDGE_CLOSE, HANDS_ERROR, parseAccountEvent, presenceOnlineKey, SessionActivityEvent, TIME_EVENT_KINDS } from "./index.ts";

describe("realtime wire", () => {
  it("accepts the auth channel on client frames", () => {
    expect(ClientFrame.safeParse({ ch: "auth", kind: "token", body: { token: "x".repeat(20) } }).success).toBe(true);
    expect(ClientFrame.safeParse({ ch: "auth", kind: "ok", body: { exp: 1 } }).success).toBe(true);
    expect(ClientFrame.safeParse({ ch: "nope", kind: "x" }).success).toBe(false);
  });
  it("lists every account event kind once, including the time kinds and device.presence", () => {
    expect(new Set(ACCOUNT_EVENT_KINDS).size).toBe(ACCOUNT_EVENT_KINDS.length);
    for (const k of [...TIME_EVENT_KINDS, "device.presence", "session.activity", "node_approval"] as const) expect(ACCOUNT_EVENT_KINDS).toContain(k);
  });
  it("parses typed bodies and refuses malformed ones", () => {
    expect(parseAccountEvent("device.presence", { deviceId: "d", online: true, at: "2026-11-11T00:00:00.000Z" })).toEqual({ deviceId: "d", online: true, at: "2026-11-11T00:00:00.000Z" });
    expect(parseAccountEvent("device.presence", { deviceId: "d" })).toBeNull();
    expect(parseAccountEvent("node_approval", { pending: 2 })).toEqual({ pending: 2 });
    const activity = { sessionId: "s", runId: null, runState: "idle", lastSeq: 1, title: null, origin: { kind: "cloud", deviceId: null, name: "Vixi cloud", os: "web" }, lastActive: 1, devices: [{ id: "d", name: "Mac", os: "macos", online: true, state: "connected", isDefault: true, lastUsedAt: null }], workspace: null };
    expect(SessionActivityEvent.safeParse(activity).success).toBe(true);
    expect(SessionActivityEvent.safeParse({ ...activity, runState: "sleeping" }).success).toBe(false);
  });
  it("pins the codes other code bases hard-code", () => {
    expect(EDGE_CLOSE).toMatchObject({ replaced: 4001, sleeping: 4002, revoked: 4003, tokenExpired: 4004 });
    expect(HANDS_ERROR).toEqual({ instanceUnavailable: -32003, deviceOffline: -32004 });
    expect(presenceOnlineKey("hermes", "abc")).toBe("hermes:online:abc");
  });
});
