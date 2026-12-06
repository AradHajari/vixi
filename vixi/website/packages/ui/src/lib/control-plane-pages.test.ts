import { describe, expect, it } from "vitest";
import { instanceGate, needsInstance } from "./control-plane-pages";

describe("needsInstance", () => {
  it("settings, devices and payments open without waiting for the instance (sign out / delete account stay reachable)", () => {
    for (const p of ["/app/settings", "/app/settings/school", "/app/devices", "/app/payments", "/app/billing", "/app/work/join", "/app/learn"]) expect(needsInstance(p), p).toBe(false);
  });
  it("chat and the other pages still wait", () => {
    for (const p of ["/app", "/app/connections", "/app/activity", "/app/files", "/app/memory", "/app/w/abc", "/app?s=1", null, undefined]) expect(needsInstance(p), String(p)).toBe(true);
  });
});

describe("QA-145 unknown routes", () => {
  it("an unknown /app URL never sits behind the instance gate (it shows the not-found page)", () => {
    for (const p of ["/app/does-not-exist", "/app/settingsx", "/app/connections/zzz/deeper"]) {
      expect(needsInstance(p), p).toBe(false);
      expect(instanceGate(p, "waking", false), p).toBe("none");
    }
  });
});

describe("instanceGate", () => {
  it("the chat stays usable while Vixi sleeps or wakes", () => {
    for (const s of ["asleep", "waking", "draining"]) {
      expect(instanceGate("/app", s, false), s).toBe("inline");
      expect(instanceGate("/app?s=abc", s, false), s).toBe("inline");
    }
  });
  it("first start, provisioning and errors keep the full gate", () => {
    expect(instanceGate("/app", "provisioning", false)).toBe("full");
    expect(instanceGate("/app", "error", false)).toBe("full");
    expect(instanceGate("/app", "waking", true)).toBe("full");
  });
  it("other instance pages keep the full gate; control-plane pages and running have none", () => {
    expect(instanceGate("/app/connections", "waking", false)).toBe("full");
    expect(instanceGate("/app/activity", "asleep", false)).toBe("full");
    expect(instanceGate("/app/settings", "waking", false)).toBe("none");
    for (const p of ["/app", "/app/connections", "/app/settings"]) expect(instanceGate(p, "running", false), p).toBe("none");
  });
});
