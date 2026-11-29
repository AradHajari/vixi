import { describe, expect, it } from "vitest";
import { activityToday, describeAudit, groupByArea } from "./activity-log";

const now = new Date(2026, 9, 19, 15, 0, 0).getTime();
const iso = (h: number, m = 0) => new Date(2026, 9, 19, h, m).toISOString();

describe("activity log", () => {
  it("keeps only today's entries, newest first, and drops junk", () => {
    const rows = [
      { at: iso(9), action: "connection.connect", target: "Gmail", actor: "user" },
      { at: new Date(2026, 9, 18, 23, 59).toISOString(), action: "auth.login" },
      { at: iso(14, 30), action: "credential_request.fulfil", target: "github" },
      { at: "not a date", action: "auth.login" }, { action: "x" }, null, 7,
      { at: new Date(now + 3 * 3600_000).toISOString(), action: "auth.login" },
    ];
    const out = activityToday(rows, now);
    expect(out.map((i) => i.text)).toEqual(["You gave a login or key for github", "Connected Gmail"]);
    expect(activityToday("nope", now)).toEqual([]);
  });
  it("describes known and unknown actions without inventing anything", () => {
    expect(describeAudit({ at: "", action: "connection.disconnect" })).toEqual({ area: "connections", text: "Disconnected an app" });
    expect(describeAudit({ at: "", action: "agent.mail.send" })).toEqual({ area: "other", text: "Agent mail send" });
    expect(describeAudit({ at: "", action: "device.revoke", target: "0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f" }).text).toBe("Signed out a device");
    expect(describeAudit({ at: "", action: "payment.approve" }).area).toBe("payments");
  });
  it("groups by area in a stable order", () => {
    const g = groupByArea(activityToday([{ at: iso(8), action: "auth.login" }, { at: iso(9), action: "payment.approve" }], now));
    expect(g.map((x) => x.area)).toEqual(["payments", "signins"]);
  });
  it("names the device on sign-ins and flags this device", () => {
    const d = describeAudit({ at: "", action: "auth.login", actor: "device:x", meta: { method: "google", platform: "web", newDevice: true }, device: { name: "Chrome on macOS", platform: "web", current: true, signedOut: false } });
    expect(d).toMatchObject({ area: "signins", text: "Signed in on Chrome on macOS", sub: ["with Google"], flag: "this" });
    expect(d.checkDevices).toBeUndefined();
  });
  it("flags a new device that is not this one and offers to check it", () => {
    const d = describeAudit({ at: "", action: "auth.login", meta: { method: "magic_link", newDevice: true }, device: { name: "Safari on iOS", platform: "web", current: false, signedOut: false } });
    expect(d).toMatchObject({ text: "Signed in on Safari on iOS", sub: ["with an emailed code"], flag: "new", checkDevices: true });
    const gone = describeAudit({ at: "", action: "auth.login", meta: { method: "password", newDevice: true }, device: { name: "Firefox on macOS", platform: "web", current: false, signedOut: true } });
    expect(gone).toMatchObject({ sub: ["with your password", "Signed out since"], flag: "new" });
    expect(gone.checkDevices).toBeUndefined();
    expect(describeAudit({ at: "", action: "auth.login", meta: { method: "sso_saml" } })).toMatchObject({ text: "Signed in", sub: ["with your work account"] });
    expect(describeAudit({ at: "", action: "auth.login", meta: { method: "carrier_pigeon" } }).sub).toEqual([]);
  });
  it("names revoked devices, the safety sign-out and who did it", () => {
    const device = { name: "Safari on iOS", platform: "web", current: false, signedOut: true };
    expect(describeAudit({ at: "", action: "device.revoke", device, by: { name: "Chrome on macOS", current: true } })).toMatchObject({ area: "devices", text: "Signed out Safari on iOS", sub: ["from this device"] });
    expect(describeAudit({ at: "", action: "device.revoke", device, by: { name: "Pixel 9", current: false } }).sub).toEqual(["from Pixel 9"]);
    expect(describeAudit({ at: "", action: "device.revoke", device, meta: { reason: "refresh_token_reuse" } }).text).toBe("Signed out Safari on iOS to keep your account safe");
    expect(describeAudit({ at: "", action: "device.revoke", target: "0f0f0f0f-0f0f-0f0f-0f0f-0f0f0f0f0f0f", meta: { reason: "refresh_token_reuse" } }).text).toBe("Signed out a device to keep your account safe");
    expect(describeAudit({ at: "", action: "device.revoke", device: null }).text).toBe("Signed out a device");
    expect(describeAudit({ at: "", action: "auth.logout", device }).text).toBe("Signed out on Safari on iOS");
    expect(describeAudit({ at: "", action: "device.rename", meta: { name: "Work laptop" } }).text).toBe("Renamed a device to Work laptop");
    expect(describeAudit({ at: "", action: "device.push_token", device: { ...device, signedOut: false } }).text).toBe("Safari on iOS can now get notifications");
  });
  it("strips bidi and control characters from device names", () => {
    const d = describeAudit({ at: "", action: "auth.login", device: { name: "Chrome\u202E on macOS\u0007", platform: "web", current: false, signedOut: false } });
    expect(d.text).toBe("Signed in on Chrome on macOS");
    expect(d.text).not.toMatch(/[\u202e\u0007]/);
  });
  it("reads sign-up as creating the account", () => {
    expect(describeAudit({ at: "", action: "user.signup", actor: "user" })).toMatchObject({ area: "signins", text: "Created your account" });
  });
  it("carries subtitles and flags into today's items", () => {
    const [i] = activityToday([{ id: 7, at: iso(10), action: "auth.login", meta: { method: "google", newDevice: true }, device: { name: "Edge on Windows", platform: "web", current: false, signedOut: false } }], now);
    expect(i).toMatchObject({ key: "7", text: "Signed in on Edge on Windows", sub: ["with Google"], flag: "new", checkDevices: true });
  });
});

describe("pairing and billing audit rows (QA round 2)", () => {
  const row = (action: string, meta?: Record<string, unknown>) => ({ at: "2026-11-18T10:00:00Z", action, meta: meta ?? null });
  it("names the paired computer or browser and where the code was requested from", () => {
    expect(describeAudit(row("node.pair", { name: "Alex's Mac", os: "macos", requesterIp: "203.0.113.9" }))).toEqual({ area: "devices", text: "Connected the computer Alex's Mac", sub: ["requested from 203.0.113.9"] });
    expect(describeAudit(row("node.pair"))).toEqual({ area: "devices", text: "Connected a computer", sub: [] });
    expect(describeAudit(row("browser.pair", { name: "Work Chrome" })).text).toBe("Connected the browser Work Chrome");
  });
  it("words the billing actions instead of the generic line", () => {
    expect(describeAudit(row("billing.lapsed")).text).toMatch(/plan ended/);
    expect(describeAudit(row("billing.retry")).text).toMatch(/payment again/);
    expect(describeAudit(row("billing.trial_will_end")).text).toMatch(/trial ends soon/);
    expect(describeAudit(row("billing.store_subscription")).text).toMatch(/App Store or Google Play/);
    expect(describeAudit(row("billing.plan_applied")).text).toBe("Your plan was updated");
    expect(describeAudit(row("billing.subscription")).area).toBe("plan");
  });
});

describe("runner, settings and wake/sleep floods (QA #34)", async () => {
  const { activityTrail, describeAudit } = await import("./activity-log");
  it("labels runner moves and settings changes", () => {
    expect(describeAudit({ at: "", action: "runner.device", by: { name: "Studio Mac", current: false } }).text).toBe("Vixi moved to Studio Mac");
    expect(describeAudit({ at: "", action: "runner.device" }).text).toBe("Vixi moved to your computer");
    expect(describeAudit({ at: "", action: "runner.cloud" }).text).toBe("Vixi moved back to the cloud");
    expect(describeAudit({ at: "", action: "settings.update" }).text).toBe("Changed settings");
  });
  it("collapses consecutive wake/sleep/runner rows into one", () => {
    const now = Date.parse("2026-11-18T12:00:00Z");
    const at = (m: number) => new Date(now - m * 60_000).toISOString();
    const rows = [
      { id: 1, at: at(1), action: "connection.connect", target: "Gmail" },
      { id: 2, at: at(2), action: "instance.wake" }, { id: 3, at: at(3), action: "instance.sleep" },
      { id: 4, at: at(4), action: "instance.wake" }, { id: 5, at: at(5), action: "runner.cloud" },
      { id: 6, at: at(6), action: "instance.sleep" }, { id: 7, at: at(7), action: "instance.wake" },
      { id: 8, at: at(8), action: "settings.update" },
      { id: 9, at: at(9), action: "instance.wake" },
    ];
    const l = activityTrail(rows, now);
    expect(l.map((x) => x.text)).toEqual(["Connected Gmail", "Woke and slept 3 times", "Changed settings", "Your Vixi woke up"]);
    expect(l[1]).toMatchObject({ area: "vixi", collapsed: 6 });
  });
  it("runner moves alone are not collapsed into woke and slept", () => {
    const now = Date.parse("2026-11-18T12:00:00Z");
    const at = (m: number) => new Date(now - m * 60_000).toISOString();
    const l = activityTrail([{ id: 1, at: at(1), action: "runner.cloud" }, { id: 2, at: at(2), action: "runner.device" }], now);
    expect(l.map((x) => x.text)).toEqual(["Vixi moved back to the cloud", "Vixi moved to your computer"]);
  });
});

