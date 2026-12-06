import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { askConfirm, splitQuestion } from "./confirm";
import { confirmPairing, pairQuestion } from "./pair-confirm";

const info = { name: "Arad's MacBook", os: "macos", expiresIn: 500, platform: "node" as const };

describe("confirmPairing (TST-extension-p2r-008)", () => {
  it("looks the code up and asks about the named device before anything is approved", async () => {
    const asked: string[] = [];
    const ok = await confirmPairing({ pairInfo: async (c) => { expect(c).toBe("ABCD-2345"); return info; } }, "ABCD-2345", (m) => { asked.push(m); return true; });
    expect(ok).toBe(true);
    expect(asked[0]).toContain("Arad's MacBook");
    expect(asked[0]).toContain("computer");
  });
  it("says no when the person does, and lets an unknown/expired code error through", async () => {
    expect(await confirmPairing({ pairInfo: async () => info }, "X", () => false)).toBe(false);
    await expect(confirmPairing({ pairInfo: async () => { throw new Error("Code not found or expired"); } }, "X", () => true)).rejects.toThrow(/expired/);
  });
  it("does not ask Allow when the plan blocks the computer: it throws the server's upgrade_required", async () => {
    let asked = false;
    const limit = { feature: "multipleComputers" as const, message: "More computers need Pro." };
    await expect(confirmPairing({ pairInfo: async () => ({ ...info, limit }) }, "X", () => { asked = true; return true; })).rejects.toMatchObject({ status: 403, code: "upgrade_required", message: limit.message });
    expect(asked).toBe(false);
    expect(await confirmPairing({ pairInfo: async () => ({ ...info, limit: null }) }, "X", () => true)).toBe(true);
  });
  it("names a browser as a browser", () => {
    expect(pairQuestion({ ...info, platform: "browser", os: "chrome", name: "Work Chrome" })).toContain("browser “Work Chrome”");
  });
});

describe("styled confirmations (no window.confirm)", () => {
  it("never approves without a host, and splits title from body", async () => {
    expect(await askConfirm({ title: "x" })).toBe(false);
    expect(splitQuestion("Allow it?\n\nOnly if you started this.")).toMatchObject({ title: "Allow it?", body: "Only if you started this." });
  });
  it("no source file in packages/ui calls window.confirm", () => {
    const hits: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f) && !f.endsWith(".test.ts") && /window\.confirm\(/.test(readFileSync(p, "utf8"))) hits.push(p); } };
    walk(join(__dirname, ".."));
    expect(hits).toEqual([]);
  });
});

describe("pairQuestion names where the code came from", async () => {
  const { requesterText } = await import("./pair-confirm");
  it("adds the requester line when the server sends it, and nothing otherwise", () => {
    const q = pairQuestion({ ...info, requester: { ip: "203.0.113.9", agent: "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36" } });
    expect(q).toMatch(/Requested from 203\.0\.113\.9 · Chrome 141\.$/);
    expect(pairQuestion(info)).not.toContain("Requested from");
    expect(pairQuestion({ ...info, requester: { ip: null, agent: null } })).not.toContain("Requested from");
    expect(requesterText({ agent: "vixi-node/0.9.2 (darwin)" })).toBe("Vixi AI app");
    expect(requesterText({ ip: "192.168.155.1", agent: "hermes-node" })).toBe("192.168.155.1 · Vixi AI app");
    expect(requesterText({ agent: "vixi-cli" })).toBe("Vixi command line");
    // what control actually sends (coarseAgent): kept whole, not cut to its first word
    expect(requesterText({ ip: "203.0.113.9", agent: "Chrome on macOS" })).toBe("203.0.113.9 · Chrome on macOS");
    expect(requesterText({ ip: "10.0.0.1", agent: "Mozilla/5.0 (X11) Gecko/20100101 Firefox/133.0" })).toBe("10.0.0.1 · Firefox 133");
  });
});

describe("pair deep link while Vixi is queued (QA #48)", async () => {
  const { approvePairCode, takePairCode } = await import("./pair-confirm");
  const { instanceGate } = await import("./control-plane-pages");
  it("takes ?pair= once on /app/connections, then asks and approves through control only", async () => {
    expect(instanceGate("/app/connections", "asleep", false)).toBe("full");   // the page itself is gated
    expect(takePairCode("/app/files", "?pair=ABCD-1234")).toBeNull();
    expect(takePairCode("/app/connections", "?pair=bad code!")).toBeNull();
    expect(takePairCode("/app/connections", "?pair=ABCD-1234")).toBe("ABCD-1234");
    expect(takePairCode("/app/connections", "?pair=ABCD-1234")).toBeNull();   // the page and AppRoot never both ask
    const calls: string[] = [];
    const client = {
      pairInfo: async (c: string) => { calls.push(`info ${c}`); return { name: "Studio Mac", os: "macOS", platform: "node" } as never; },
      approveNode: async (c: string) => { calls.push(`approve ${c}`); return { name: "Studio Mac" }; },
    };
    expect(await approvePairCode(client, "ABCD-1234", () => true)).toBe("Studio Mac");
    expect(await approvePairCode(client, "ABCD-1234", () => false)).toBeNull();
    expect(calls).toEqual(["info ABCD-1234", "approve ABCD-1234", "info ABCD-1234"]);
  });
});

describe("pairing links and Not now (md-pair)", async () => {
  const { approveWithConfirm, confirmPairing: confirm, takePairCode } = await import("./pair-confirm");
  it("takes ?pair= on /app/devices (the desktop QR's page) too", () => {
    expect(takePairCode("/app/devices", "?pair=WXYZ-2345")).toBe("WXYZ-2345");
    expect(takePairCode("/app/devices/", "?pair=WXYZ-2346")).toBe("WXYZ-2346");
    expect(takePairCode("/app/devices", "?pair=WXYZ-2345")).toBeNull();
  });
  it("Not now tells the requesting device (deny), Allow does not", async () => {
    const denied: string[] = [];
    const client = { pairInfo: async () => info, denyPairing: async (c: string) => { denied.push(c); } };
    expect(await confirm(client, "ABCD-2345", () => false)).toBe(false);
    expect(await confirm(client, "ABCD-2346", () => true)).toBe(true);
    expect(denied).toEqual(["ABCD-2345"]);
  });
  it("approveWithConfirm: limit comes back as an outcome (for Upgrade / Replace), replace revokes first", async () => {
    const calls: string[] = [];
    const client = {
      pairInfo: async () => ({ ...info, limit: { feature: "multipleComputers" as const, message: "full" } }),
      approveNode: async (c: string) => { calls.push(`approve ${c}`); return { deviceId: "d2", name: "New" }; },
      revokeDevice: async (id: string) => { calls.push(`revoke ${id}`); },
      denyPairing: async () => undefined,
    };
    expect(await approveWithConfirm(client, "ABCD-2345", { ask: () => true })).toMatchObject({ status: "limit", message: "full" });
    expect(calls).toEqual([]);
    expect(await approveWithConfirm(client, "ABCD-2345", { replace: "d1", confirmed: true })).toEqual({ status: "approved", name: "New", deviceId: "d2" });
    expect(calls).toEqual(["revoke d1", "approve ABCD-2345"]);
  });
});
