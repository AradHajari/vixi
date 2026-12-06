import { describe, expect, it } from "vitest";
import type { Status } from "../src/shared/types";
import { HOLD_MS, withHeldActivity } from "../src/shared/ui";
import { connectionView } from "../src/shared/view";

const base: Status = {
  phase: "online", paused: false, deviceId: "d", deviceName: "Chrome on Mac", server: "https://tavix.dev", appUrl: null, pairing: null,
  instance: "running", registered: true, activity: null, error: null, connectedSince: 1, reason: null, lastTest: null,
};

describe("connectionView: always one state with one next step, never a raw error", () => {
  const cases: Array<[string, Partial<Status>, boolean, string]> = [
    ["connected", {}, true, "connected"],
    ["a tool call is running", { activity: { tool: "browser.click", tabTitle: "Flights" } }, true, "working"],
    ["working but paused", { activity: { tool: "browser.click", tabTitle: "Flights" }, paused: true }, true, "paused"],
    ["running but not registered yet", { registered: false }, true, "connecting"],
    ["no presence yet", { instance: null, registered: false }, true, "connecting"],
    ["instance asleep", { instance: "sleeping", registered: false }, true, "waiting"],
    ["instance waking", { instance: "waking", registered: false }, true, "waiting"],
    ["connecting", { phase: "connecting" }, true, "connecting"],
    ["just dropped (no reason yet)", { phase: "offline", reason: null }, true, "connecting"],
    ["network down", { phase: "offline", reason: "network" }, true, "offline"],
    ["browser reports offline", { phase: "offline", reason: null }, false, "offline"],
    ["server down", { phase: "offline", reason: "server", error: "Cannot reach Vixi AI (503: boom)" }, true, "offline"],
    ["clock wrong", { phase: "offline", reason: "clock" }, true, "offline"],
    ["signed out", { phase: "unpaired" }, true, "signedout"],
    ["revoked", { phase: "revoked", error: "Disconnected: raw" }, true, "signedout"],
    ["paused", { paused: true }, true, "paused"],
    ["pairing", { phase: "pairing" }, true, "pairing"],
  ];
  for (const [name, patch, onLine, state] of cases) {
    it(name, () => {
      const v = connectionView({ ...base, ...patch }, onLine);
      expect(v.state).toBe(state);
      if (state !== "pairing") expect(v.next.length).toBeGreaterThan(10);
      expect(v.next + v.title + v.line).not.toMatch(/503|boom|raw|Error|undefined/);
    });
  }
  it("names the browser when connected", () => {
    expect(connectionView(base).title).toBe("Connected as Chrome on Mac");
    expect(connectionView({ ...base, account: "a•••@d.com" }).title).toBe("Connected as Chrome on Mac to a•••@d.com. Not you? Disconnect.");
    expect(connectionView(base).line).toBe("Vixi is ready");
  });
  it("never says ready while Vixi is acting in a tab", () => {
    const v = connectionView({ ...base, activity: { tool: "browser.click", tabTitle: "Flights" } });
    expect(v.line).toBe("Vixi is working");
    expect(v.tone).toBe("success");
  });
  it("every next step is one short line", () => {
    for (const patch of [{}, { paused: true }, { phase: "offline", reason: "network" }, { phase: "offline", reason: "server" }, { phase: "offline", reason: "clock" }, { phase: "unpaired" }, { instance: "sleeping", registered: false }] as Partial<Status>[]) {
      expect(connectionView({ ...base, ...patch }).next.split(/\s+/).length).toBeLessThanOrEqual(13);
    }
  });
});

describe("withHeldActivity: Stop does not blink away between two steps", () => {
  const act = { tool: "browser.click", tabTitle: "Flights" };
  it("keeps the last activity for HOLD_MS after the call ends, then lets go", () => {
    expect(withHeldActivity({ ...base, activity: act }, 1000).activity).toEqual(act);
    expect(withHeldActivity(base, 1500).activity).toEqual(act);
    expect(withHeldActivity(base, 1000 + HOLD_MS - 1).activity).toEqual(act);
    expect(withHeldActivity(base, 1000 + HOLD_MS).activity).toBeNull();
    expect(withHeldActivity(base, 1000 + HOLD_MS + 1).activity).toBeNull();
  });
  it("lets go at once when Vixi is paused or the line drops", () => {
    withHeldActivity({ ...base, activity: act }, 1000);
    expect(withHeldActivity({ ...base, paused: true }, 1100).activity).toBeNull();
    expect(withHeldActivity(base, 1200).activity).toBeNull();
    withHeldActivity({ ...base, activity: act }, 2000);
    expect(withHeldActivity({ ...base, phase: "offline" }, 2100).activity).toBeNull();
  });
});
