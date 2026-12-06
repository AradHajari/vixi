import { describe, expect, it, vi } from "vitest";
import type { PairInfo } from "@hermes/protocol";
import { approvePairing, maskEmail, normalizePairCode, pairCodeFrom, pairFacts, pairWebLink, requesterText } from "./pairing";
import { HermesApiError } from "./types";

const info = (over: Partial<PairInfo> = {}): PairInfo => ({ name: "Studio Mac", os: "macOS", expiresIn: 500, platform: "node", limit: null, requester: { ip: "203.0.113.9", agent: "Vixi AI on macOS" }, ...over });
const client = (over: Partial<PairInfo> = {}) => ({
  pairInfo: vi.fn(async () => info(over)),
  approveNode: vi.fn(async () => ({ deviceId: "d2", name: "Studio Mac" })),
  denyPairing: vi.fn(async () => ({ ok: true })),
  revokeDevice: vi.fn(async () => undefined),
});

describe("codes and links", () => {
  it("accepts the server alphabet, spaces and dashes", () => {
    expect(normalizePairCode(" abcd 2345 ")).toBe("ABCD-2345");
    expect(normalizePairCode("abcd–2345")).toBe("ABCD-2345"); // en dash from a paste
    expect(normalizePairCode("ABIO-2345")).toBe("ABIO-2345"); // the server says "not found", the field does not refuse
    expect(normalizePairCode("ABC0-2345")).toBeNull();
    expect(normalizePairCode("ABCD-234")).toBeNull();
  });
  it("reads every link a desktop or extension may show, and nothing else", () => {
    expect(pairCodeFrom("https://tavix.dev/app/devices?pair=abcd2345")).toBe("ABCD-2345");
    expect(pairCodeFrom("https://tavix.dev/app/connections?pair=ABCD-2345")).toBe("ABCD-2345");
    expect(pairCodeFrom("hermes://pair?code=ABCD-2345")).toBe("ABCD-2345");
    expect(pairCodeFrom("tavix://pair?code=ABCD-2345")).toBe("ABCD-2345");
    expect(pairCodeFrom("https://evil.example/app/devices?pair=ABCD-2345")).toBeNull();
    expect(pairCodeFrom("https://tavix.dev/app/devices?code=ABCD-2345")).toBeNull();
    expect(pairCodeFrom(pairWebLink("https://tavix.dev/", "abcd2345"))).toBe("ABCD-2345");
    expect(pairWebLink("https://tavix.dev", "abcd2345")).toBe("https://tavix.dev/app/devices?pair=ABCD-2345");
  });
  it("masks the account email", () => {
    expect(maskEmail("arad@example.com")).toBe("a•••@example.com");
    expect(maskEmail("nope")).toBe("•••");
  });
  it("names the device and where it asked from", () => {
    expect(pairFacts(info())).toEqual({ name: "Studio Mac", os: "macOS", kind: "computer", from: "203.0.113.9 · Vixi AI on macOS" });
    expect(pairFacts(info({ platform: "browser", requester: null })).kind).toBe("browser");
    expect(requesterText({ agent: "Mozilla/5.0 (Macintosh) Chrome/131.0 Safari/537" })).toBe("Chrome 131");
  });
});

describe("approvePairing", () => {
  it("asks with the facts, then approves", async () => {
    const c = client();
    const ask = vi.fn(async (_facts: unknown) => true);
    expect(await approvePairing(c, "ABCD-2345", { ask })).toEqual({ status: "approved", name: "Studio Mac", deviceId: "d2" });
    expect(ask.mock.calls[0]![0]).toMatchObject({ name: "Studio Mac", kind: "computer" });
    expect(c.denyPairing).not.toHaveBeenCalled();
  });
  it("Not now tells the requester (deny) and approves nothing", async () => {
    const c = client();
    expect(await approvePairing(c, "ABCD-2345", { ask: () => false })).toEqual({ status: "declined" });
    expect(c.denyPairing).toHaveBeenCalledWith("ABCD-2345");
    expect(c.approveNode).not.toHaveBeenCalled();
  });
  it("a full plan answers limit before asking; replace removes the chosen computer first", async () => {
    const c = client({ limit: { feature: "multipleComputers", message: "Upgrade to Pro" } });
    const ask = vi.fn(() => true);
    expect(await approvePairing(c, "ABCD-2345", { ask })).toMatchObject({ status: "limit", message: "Upgrade to Pro" });
    expect(ask).not.toHaveBeenCalled();
    const order: string[] = [];
    c.revokeDevice.mockImplementation(async () => { order.push("revoke"); });
    c.approveNode.mockImplementation(async () => { order.push("approve"); return { deviceId: "d2", name: "Studio Mac" }; });
    expect(await approvePairing(c, "ABCD-2345", { replace: "d1", confirmed: true })).toMatchObject({ status: "approved" });
    expect(c.revokeDevice).toHaveBeenCalledWith("d1");
    expect(order).toEqual(["revoke", "approve"]);
  });
  it("a plan error at approve time becomes limit too", async () => {
    const c = client();
    c.approveNode.mockRejectedValue(new HermesApiError(403, "upgrade_required", "Upgrade to Pro"));
    expect(await approvePairing(c, "ABCD-2345", { ask: () => true })).toMatchObject({ status: "limit", message: "Upgrade to Pro" });
  });
});

describe("md-uifix: friendly pair facts and wrong codes", () => {
  it("friendlyOs", async () => {
    const { friendlyOs } = await import("./pairing");
    expect(friendlyOs("macos 27.2.1 arm64")).toBe("macOS 27.2");
    expect(friendlyOs("macos")).toBe("macOS");
    expect(friendlyOs("darwin 25.0.0")).toBe("macOS");
    expect(friendlyOs("windows 10.0.22631 AMD64")).toBe("Windows 11");
    expect(friendlyOs("windows 10.0.19045 AMD64")).toBe("Windows 10");
    expect(friendlyOs("windows 11 AMD64")).toBe("Windows 11");
    expect(friendlyOs("linux 6.8.0-45-generic x86_64")).toBe("Linux");
    expect(friendlyOs("chrome")).toBe("chrome");
  });
  it("pairFacts names the Vixi helper, never hermes-node, and keeps the address", () => {
    const f = pairFacts({ name: "Studio Mac", os: "macos 27.2.1 arm64", platform: "node", requester: { ip: "192.168.155.1", agent: "hermes-node" } });
    expect(f).toMatchObject({ os: "macOS 27.2", from: "192.168.155.1 · Vixi AI app" });
    expect(requesterText({ agent: "vixi-cli" })).toBe("Vixi command line");
    expect(requesterText({ agent: "vixi-app" }, { app: "App Vixi AI", cli: "CLI" })).toBe("App Vixi AI");
    expect(pairFacts({ name: "Chrome", os: "chrome", platform: "browser" }).os).toBe("chrome");
  });
  it("isPairCodeRejected: 404 and a malformed code, not other errors", async () => {
    const { isPairCodeRejected } = await import("./pairing");
    const { HermesApiError } = await import("./types");
    expect(isPairCodeRejected(new HermesApiError(404, "not_found", "Code not found or expired"))).toBe(true);
    expect(isPairCodeRejected(new HermesApiError(400, "invalid", "code: Invalid"))).toBe(true);
    expect(isPairCodeRejected(new HermesApiError(429, "rate_limited", "Slow down"))).toBe(false);
    expect(isPairCodeRejected(new HermesApiError(503, "unavailable", "x"))).toBe(false);
    expect(isPairCodeRejected(new Error("x"))).toBe(false);
  });
});
