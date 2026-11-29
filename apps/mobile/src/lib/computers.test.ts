import { describe, expect, it } from "vitest";
import { HermesApiError, mergePairedComputers } from "@hermes/client";
import { upgradeMessage, type ComputerNode } from "@hermes/protocol";
import { ownComputers, pairConfirmPrompt, pairFailure, pairLimitMessage, pairPathFor } from "./computers";

describe("pairPathFor", () => {
  it("routes a scanned pairing link to the confirm screen", () => {
    expect(pairPathFor("hermes://pair?code=abcd2345")).toBe("/computers/pair?code=ABCD-2345");
    expect(pairPathFor("tavix://pair?code=ABCD-2345")).toBe("/computers/pair?code=ABCD-2345");
    expect(pairPathFor("https://tavix.dev/pair?code=ABCD-2345")).toBe("/computers/pair?code=ABCD-2345");
  });
  it("ignores everything else", () => {
    expect(pairPathFor("hermes://pair")).toBeNull();
    expect(pairPathFor("hermes://work/ask")).toBeNull();
    expect(pairPathFor("https://evil.example/pair?code=ABCD-2345")).toBeNull();
    expect(pairPathFor("/inbox")).toBeNull();
  });
});

describe("pairConfirmPrompt", () => {
  it("is plain text even for a hostile computer name", () => {
    expect(pairConfirmPrompt("Alex's MacBook")).toBe("Connect Alex's MacBook to your Vixi AI");
    expect(pairConfirmPrompt("Evil\u202e\nName\u0000")).toBe("Connect EvilName to your Vixi AI");
    expect(pairConfirmPrompt("x".repeat(200)).length).toBeLessThan(70);
    expect(pairConfirmPrompt("  ")).toBe("Connect this computer to your Vixi AI");
  });
});

describe("pairFailure", () => {
  it("flags the plan limit so the phone shows the Upgrade note", () => {
    const f = pairFailure(new HermesApiError(403, "upgrade_required", upgradeMessage("multipleComputers")), "ios");
    expect(f.upgrade).toBe(true);
    expect(f.text).toBe(upgradeMessage("multipleComputers"));
  });
  it("is a plain error for everything else", () => {
    expect(pairFailure(new HermesApiError(404, "not_found", "No such code"), "ios")).toEqual({ text: "No such code", upgrade: false });
    expect(pairFailure(new Error("boom"), "android")).toEqual({ text: "boom", upgrade: false });
    expect(pairFailure("weird", "ios")).toEqual({ text: "Couldn't connect that computer.", upgrade: false });
  });
  it("still drops a sentence that sends iOS users to the website", () => {
    const f = pairFailure(new HermesApiError(403, "upgrade_required", "More computers need Pro. Upgrade on the website to continue."), "ios");
    expect(f).toEqual({ text: "More computers need Pro.", upgrade: true });
  });
});

describe("pairLimitMessage", () => {
  const mac = { id: "n1", name: "Mac", caps: ["terminal"], computer: true } as unknown as ComputerNode;
  const browser = { id: "b1", name: "Chrome", caps: ["browser"] } as unknown as ComputerNode;
  it("asks to upgrade on Free with a computer already paired", () => {
    expect(pairLimitMessage("free", [mac])).toBe(upgradeMessage("multipleComputers"));
    expect(pairLimitMessage("plus", [mac])).toBe(upgradeMessage("multipleComputers"));
  });
  it("lets the first computer, Pro, browsers and unknown state through (the server decides)", () => {
    expect(pairLimitMessage("free", [])).toBeNull();
    expect(pairLimitMessage("free", null)).toBeNull();
    expect(pairLimitMessage("free", [browser])).toBeNull();
    expect(pairLimitMessage("pro", [mac])).toBeNull();
    expect(pairLimitMessage(undefined, [mac])).toBeNull();
    expect(ownComputers([mac, browser])).toEqual([mac]);
  });
  it("sees a Mac that is paired but offline (merged from the account's devices)", () => {
    const offline = mergePairedComputers([], [{ id: "d9", name: "Studio Mac", platform: "node", createdAt: "x", lastSeenAt: null, revokedAt: null, os: "macos" }]);
    expect(pairLimitMessage("free", offline)).toBe(upgradeMessage("multipleComputers"));
  });
  it("never blocks a browser pairing, even on Free with a computer", () => {
    expect(pairLimitMessage("free", [mac], { platform: "browser", os: "chrome" })).toBeNull();
    expect(pairLimitMessage("free", [mac], { os: "Safari" })).toBeNull();
    expect(pairLimitMessage("free", [mac], { platform: "node", os: "macos" })).toBe(upgradeMessage("multipleComputers"));
  });
});
