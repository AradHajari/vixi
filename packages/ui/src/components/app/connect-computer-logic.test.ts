import { describe, expect, it } from "vitest";
import { connectCheck, maybeAlreadyConnected, newlyOnline, onlineIds, pairCardView, upgradeNeeded } from "./connect-computer-logic";

describe("Add a computer", () => {
  it("offers Connect this computer in a computer's browser, only the code on a phone or in the desktop shell", () => {
    expect(pairCardView({ kind: "web" })).toEqual({ connect: true, codeOpen: false });
    expect(pairCardView({ kind: "mobile" })).toEqual({ connect: false, codeOpen: true });
    expect(pairCardView({ kind: "desktop", connectThisComputer: () => undefined })).toEqual({ connect: false, codeOpen: true });
  });

  it("finishes only when a computer that was not online at the click comes online, even with another already online", () => {
    const before = onlineIds([{ id: "mac", online: true }, { id: "pc", online: false }]);
    expect([...before]).toEqual(["mac"]);
    expect(newlyOnline(before, [{ id: "mac", online: true }, { id: "pc", online: false }])).toBeUndefined();
    expect(newlyOnline(before, [{ id: "mac", online: true }, { id: "new", online: false }])).toBeUndefined();
    expect(newlyOnline(before, [{ id: "mac", online: true }, { id: "new", online: true, name: "Studio" } as never])).toMatchObject({ id: "new" });
    expect(newlyOnline(before, [{ id: "mac", online: true }, { id: "pc", online: true }])?.id).toBe("pc");
  });

  const mac = { id: "mac", name: "Studio", os: "macos", online: true, node_id: "n1" };
  it("this computer is already connected: says so instead of waiting two minutes for it to come online", () => {
    expect(connectCheck({ computers: [mac], paired: 1, canAddAnother: false, localNodeId: "n1", os: "mac" })).toEqual({ kind: "already", name: "Studio" });
    // Paired but offline (the helper is not running): connecting is exactly what brings it back.
    expect(connectCheck({ computers: [{ ...mac, online: false }], paired: 1, canAddAnother: false, localNodeId: "n1", os: "mac" })).toEqual({ kind: "go" });
  });

  it("a second computer on a one-computer plan: the upgrade is shown up front, with the computer that may be this one", () => {
    expect(connectCheck({ computers: [mac], paired: 1, canAddAnother: false, os: "mac" })).toEqual({ kind: "upgrade", maybeThis: "Studio" });
    expect(connectCheck({ computers: [mac], paired: 1, canAddAnother: false, os: "windows" })).toEqual({ kind: "upgrade", maybeThis: null });
    expect(connectCheck({ computers: [mac], paired: 1, canAddAnother: true, os: "mac" })).toEqual({ kind: "go" });
    expect(connectCheck({ computers: [], paired: 0, canAddAnother: false, os: "mac" })).toEqual({ kind: "go" });   // the first computer is always allowed
    expect(connectCheck({ computers: null, paired: 0, canAddAnother: true, os: "other" })).toEqual({ kind: "go" });
  });

  it("from a browser: the one computer of this OS that was already online at the click may be this one", () => {
    const before = onlineIds([mac]);
    expect(maybeAlreadyConnected(before, [mac], "mac")).toBe("Studio");
    expect(maybeAlreadyConnected(before, [mac], "windows")).toBeNull();
    expect(maybeAlreadyConnected(new Set(), [mac], "mac")).toBeNull();                                            // it came online after the click: that is the new one
    expect(maybeAlreadyConnected(onlineIds([mac, { ...mac, id: "m2" }]), [mac, { ...mac, id: "m2", name: "Air" }], "mac")).toBeNull(); // two candidates: no guess
  });

  it("recognises the plan refusal from the API and from a desktop shell's error text", () => {
    expect(upgradeNeeded(Object.assign(new Error("Connecting more than one computer is part of Vixi AI Pro."), { code: "upgrade_required" }))).toBe("Connecting more than one computer is part of Vixi AI Pro.");
    expect(upgradeNeeded(new Error("upgrade_required: Connecting more than one computer is part of Vixi AI Pro."))).toBe("Connecting more than one computer is part of Vixi AI Pro.");
    expect(upgradeNeeded(new Error("upgrade_required"))).toBe("");
    expect(upgradeNeeded(new Error("The Vixi app didn't answer."))).toBeNull();
    expect(upgradeNeeded(null)).toBeNull();
  });
});

describe("showPhoneQr", async () => {
  const { showPhoneQr } = await import("./connect-computer-logic");
  it("hides the phone QR inside the phone app, keeps it on web and desktop", () => {
    expect(showPhoneQr({ kind: "mobile", platform: "ios" })).toBe(false);
    expect(showPhoneQr({ kind: "mobile", platform: "android" })).toBe(false);
    expect(showPhoneQr({ kind: "web", platform: "web" })).toBe(true);
    expect(showPhoneQr({ kind: "desktop", platform: "macos" })).toBe(true);
  });
});
