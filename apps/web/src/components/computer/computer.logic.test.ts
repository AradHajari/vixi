import type { ComputerConsentRequest, ComputerHost, ComputerStatus } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  computerSetupNeed,
  consentScopesForReason,
  cursorPlacement,
  formatComputerAppName,
  shouldStream,
} from "./computer.logic";

const host = (computerId: string, ready: boolean): ComputerHost => ({
  computerId,
  label: computerId,
  platform: "darwin",
  local: computerId === "local",
  reachable: true,
  ready,
  missing: ready ? [] : ["accessibility"],
  actions: [],
});

const request = (computerId: string): ComputerConsentRequest => ({
  requestId: "r1",
  computerId,
  threadId: "t1",
  appId: "com.apple.mail",
  reason: "control_app",
  createdAt: 1,
});

describe("computerSetupNeed", () => {
  const status: ComputerStatus = {
    enabled: true,
    computers: [host("local", false), host("peer", true)],
  };

  it("offers ready computers when the requested one still needs setup", () => {
    const need = computerSetupNeed(status, [request("local")], false);
    expect(need?.computer.computerId).toBe("local");
    expect(need?.alternatives.map((c) => c.computerId)).toEqual(["peer"]);
  });

  it("stays out of threads that are not using a computer, and when computer use is off", () => {
    expect(computerSetupNeed(status, [], false)).toBeNull();
    expect(computerSetupNeed({ ...status, enabled: false }, [request("local")], true)).toBeNull();
    expect(computerSetupNeed(status, [request("peer")], true)).toBeNull();
  });
});

describe("shouldStream", () => {
  it("streams only while visible on screen, in a visible tab, and not paused", () => {
    expect(shouldStream({ intersecting: true, documentVisible: true, paused: false })).toBe(true);
    expect(shouldStream({ intersecting: false, documentVisible: true, paused: false })).toBe(false);
    expect(shouldStream({ intersecting: true, documentVisible: false, paused: false })).toBe(false);
    expect(shouldStream({ intersecting: true, documentVisible: true, paused: true })).toBe(false);
  });
});

describe("cursorPlacement", () => {
  it("scales the cursor to the frame and hides it outside", () => {
    expect(
      cursorPlacement({ width: 200, height: 100, cursor: { x: 150, y: 25, label: "Vixi" } }),
    ).toEqual({ left: "75%", top: "25%", labelSide: "left" });
    expect(
      cursorPlacement({ width: 200, height: 100, cursor: { x: 250, y: 25, label: "Vixi" } }),
    ).toBeNull();
  });
});

describe("consentScopesForReason", () => {
  it("restricts sensitive reasons to once or deny", () => {
    expect(consentScopesForReason("control_app")).toEqual(["deny", "always", "session", "once"]);
    expect(consentScopesForReason("clipboard")).toEqual(["deny", "once"]);
    expect(consentScopesForReason("kill_app")).toEqual(["deny", "once"]);
    expect(consentScopesForReason("protected_app")).toEqual(["deny", "once"]);
    expect(consentScopesForReason("full_screen")).toEqual(["deny", "once"]);
  });
});

describe("formatComputerAppName", () => {
  it("turns bundle ids and exe names into readable app names", () => {
    expect(formatComputerAppName("com.apple.mail")).toBe("Mail");
    expect(formatComputerAppName("com.apple.TextEdit")).toBe("Text Edit");
    expect(formatComputerAppName("Code.exe")).toBe("Code");
    expect(formatComputerAppName("Safari")).toBe("Safari");
  });
});
