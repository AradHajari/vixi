import { describe, expect, it } from "vitest";
import { attachDevices, auditDeviceIds } from "../src/services/audit";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // this browser
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // a phone, signed out since
const X = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"; // unknown (deleted, or another account's)
const at = new Date("2026-10-29T10:00:00Z");
const devs = [
  { id: A, name: "Chrome on macOS", platform: "web", os: null, revokedAt: null },
  { id: B, name: "Safari on iOS", platform: "web", os: null, revokedAt: new Date("2026-10-29T11:00:00Z") },
];
const row = (action: string, actor: string, target: string | null = null, meta: unknown = null) => ({ id: action + actor, action, actor, target, meta, at });

describe("attachDevices", () => {
  it("resolves the signing-in device from the actor", () => {
    const [r] = attachDevices([row("auth.login", `device:${A}`, null, { method: "google", newDevice: true })], devs, A);
    expect(r!.device).toEqual({ name: "Chrome on macOS", platform: "web", os: null, current: true, signedOut: false });
    expect(r!.by).toBeNull();
    expect(r!.meta).toEqual({ method: "google", newDevice: true });
    expect(r!.at).toBe(at.toISOString());
  });
  it("resolves a revoke target and names the acting device only when it differs", () => {
    const [other, self, system] = attachDevices([
      row("device.revoke", `device:${A}`, B),
      row("auth.logout", `device:${B}`, B),
      row("device.revoke", "system", B, { reason: "refresh_token_reuse" }),
    ], devs, A);
    expect(other!.device).toMatchObject({ name: "Safari on iOS", current: false, signedOut: true });
    expect(other!.by).toEqual({ name: "Chrome on macOS", current: true });
    expect(self!.by).toBeNull();
    expect(system!.by).toBeNull();
    expect(system!.device!.name).toBe("Safari on iOS");
  });
  it("leaves unknown devices unresolved and never leaks ids", () => {
    const out = attachDevices([row("auth.login", `device:${X}`), row("device.revoke", `device:${X}`, X), row("connection.connect", "user", "gmail")], devs, A);
    expect(out.map((r) => r.device)).toEqual([null, null, null]);
    expect(out.map((r) => r.by)).toEqual([null, null, null]);
    const shown = JSON.stringify(out.map(({ device, by }) => ({ device, by })));
    for (const id of [A, B, X]) expect(shown).not.toContain(id);
  });
  it("collects only device uuids to look up", () => {
    expect(auditDeviceIds([row("auth.login", `device:${A}`), row("device.revoke", "system", B), row("connection.connect", "user", "gmail"), row("device.revoke", "user", "not-a-uuid")]).sort()).toEqual([A, B]);
  });
});
