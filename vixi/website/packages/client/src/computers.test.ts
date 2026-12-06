import { describe, expect, it } from "vitest";
import { nodeApprovalProofString, type ComputerNode, type ComputerStatus, type Device } from "@hermes/protocol";
import { deviceKeyFromSeed, verify } from "./keys";
import { canAllowOnPhone, signNodeApproval, canEmergencyStop, canRunTask, controlState, desktopAppOutdated, FIRST_SELF_UPDATING_NODE, versionBefore, mergePairedComputers, filesOnlySentence, livePending, platformOf, supportsScreenControl, macTaskPrompt, normalizePairCode, pairCodeFrom } from "./computers";

const ok: ComputerStatus = { installed: true, permissions: { accessibility: true, screen_recording: true }, apps: 2, approval: true, stopped: false, ready: true };
const node = (over: Partial<ComputerNode> = {}, st: Partial<ComputerStatus> | null = {}): ComputerNode => ({
  id: "d1", name: "Arad's MacBook", os: "macos", online: true, last_seen: null, caps: [], computer_status: st === null ? null : { ...ok, ...st }, ...over,
});

describe("pairing codes", () => {
  it("normalises typed codes", () => {
    expect(normalizePairCode(" abcd2345 ")).toBe("ABCD-2345");
    expect(normalizePairCode("ABCD-2345")).toBe("ABCD-2345");
    expect(normalizePairCode("ABCD-234")).toBeNull();
    expect(normalizePairCode("ABC0-2345")).toBeNull(); // 0 is never accepted (server alphabet A-Z, 2-9)
  });
  it("reads the Mac's QR in every supported shape", () => {
    expect(pairCodeFrom("hermes://pair?code=ABCD-2345")).toBe("ABCD-2345");
    expect(pairCodeFrom("tavix://pair?code=abcd2345")).toBe("ABCD-2345");
    expect(pairCodeFrom("https://tavix.dev/pair?code=ABCD-2345")).toBe("ABCD-2345");
    expect(pairCodeFrom("https://tavix.dev/app/pair?code=ABCD-2345")).toBe("ABCD-2345");
    expect(pairCodeFrom("ABCD-2345")).toBe("ABCD-2345");
    expect(pairCodeFrom("https://tavix.dev/app/devices?pair=abcd2345")).toBe("ABCD-2345");
  });
  it("reads the Windows/Linux desktop app's QR (the website's connections link)", () => {
    expect(pairCodeFrom("https://tavix.dev/app/connections?pair=abcd2345")).toBe("ABCD-2345");
    expect(pairCodeFrom("https://tavix.dev/app/connections/?pair=ABCD-2345")).toBe("ABCD-2345");
    expect(pairCodeFrom("https://evil.example/app/connections?pair=ABCD-2345")).toBeNull();
    expect(pairCodeFrom("https://tavix.dev/app/connections?code=ABCD-2345")).toBeNull();
    expect(pairCodeFrom("https://tavix.dev/pair?pair=ABCD-2345")).toBeNull();
    expect(pairCodeFrom("https://staging.example.dev/app/connections?pair=ABCD-2345")).toBeNull();
    expect(pairCodeFrom("https://staging.example.dev/app/connections?pair=ABCD-2345", ["staging.example.dev"])).toBe("ABCD-2345");
  });
  it("rejects look-alikes, other QR codes and malformed links", () => {
    expect(pairCodeFrom("https://evil.example/pair?code=ABCD-2345")).toBeNull();
    expect(pairCodeFrom("https://tavix.dev.evil.example/pair?code=ABCD-2345")).toBeNull();
    expect(pairCodeFrom("https://tavix.dev/c/sometoken")).toBeNull();
    expect(pairCodeFrom("hermes://other?code=ABCD-2345")).toBeNull();
    expect(pairCodeFrom("hermes://pair")).toBeNull();
    expect(pairCodeFrom("hermes://pair?code=nope")).toBeNull();
    expect(pairCodeFrom("WIFI:S:home;T:WPA;P:secret;;")).toBeNull();
    expect(pairCodeFrom("")).toBeNull();
  });
});

describe("control state", () => {
  it("ready, with and without approvals", () => {
    expect(controlState(node())).toMatchObject({ tone: "ok", label: "Ready", code: "ready", detailCode: "ready_asks" });
    expect(controlState(node({ name: "Studio", online: false }))).toMatchObject({ detailCode: "offline", vars: { name: "Studio" } });
    expect(controlState(node({}, { approval: false })).detail).toMatch(/without asking/);
  });
  it("offline wins over everything; unknown status means old app", () => {
    expect(controlState(node({ online: false }))).toMatchObject({ tone: "idle", label: "Offline" });
    expect(controlState(node({}, null))).toMatchObject({ label: "Online" });
  });
  it("stopped is shown as off on purpose and cannot be resumed from the phone", () => {
    const s = controlState(node({}, { stopped: true, ready: false }));
    expect(s).toMatchObject({ tone: "bad", label: "Stopped" });
    expect(s.detail).toMatch(/on the Mac/);
    expect(canRunTask(node({}, { stopped: true, ready: false }))).toBe(false);
    expect(canEmergencyStop(node({}, { stopped: true, ready: false }))).toBe(false);
  });
  it("a CLI node (no Vixi AI app) is files and commands, not 'Not set up' with missing permissions (#19, #37)", () => {
    const cli = node({ version: "0.4.0" }, { installed: false, ready: false, permissions: { accessibility: false, screen_recording: false } });
    expect(controlState(cli)).toMatchObject({ code: "files_only", missing: [] });
    expect(controlState({ ...cli, app_version: "26.1109.1430" }).code).toBe("not_set_up");
    expect(controlState({ ...cli, version: "0.2.2" }).code).toBe("not_set_up");   // an old app (QA-006) still has an app to open
  });
  it("names missing permissions", () => {
    const s = controlState(node({}, { permissions: { accessibility: false, screen_recording: false }, ready: false }));
    expect(s.missing).toEqual(["Accessibility", "Screen Recording"]);
    expect(s.detail).toMatch(/Accessibility and Screen Recording/);
    expect(controlState(node({}, { apps: 0, ready: false })).label).toBe("No apps allowed");
    expect(controlState(node({ app_version: "26.1109.1430" }, { installed: false, ready: false })).label).toBe("Not set up");
  });
  it("gates task and stop", () => {
    expect(canRunTask(node())).toBe(true);
    expect(canRunTask(node({ online: false }))).toBe(false);
    expect(canEmergencyStop(node())).toBe(true);
    expect(canEmergencyStop(node({}, null))).toBe(false);
  });
  it("names the Mac in a task prompt", () => {
    expect(macTaskPrompt({ name: "Arad's MacBook" }, "  open Notes ")).toBe('On my Mac "Arad\'s MacBook" (use its computer tools): open Notes');
  });
});

describe("pending approvals", () => {
  it("drops expired and orders soonest first", () => {
    const mk = (id: string, expiresAt: number) => ({ id, nodeId: "d", nodeName: "M", kind: "computer", summary: "click", expiresAt });
    expect(livePending([mk("b", 3000), mk("old", 500), mk("a", 2000)], 1000).map((x) => x.id)).toEqual(["a", "b"]);
  });
});

describe("phone-signed approvals", () => {
  const key = deviceKeyFromSeed(new Uint8Array(32).fill(3));
  const a = { id: "r".repeat(32), nodeId: "11111111-2222-4333-8444-555555555555", nonce: "n".repeat(22) };
  it("signs (request id, node id, decision, ts, nonce) with the payment key, and only an Allow", async () => {
    const p = await signNodeApproval(a, "phone-1", async (m) => key.sign(m), 1_760_000_000_500);
    expect(p).toMatchObject({ ts: 1_760_000_000, nonce: a.nonce, signer: "phone-1" });
    const msg = nodeApprovalProofString(a.id, a.nodeId, true, 1_760_000_000, a.nonce);
    expect(msg).toBe(`node-approval:v1:${a.id}:${a.nodeId}:allow:1760000000:${a.nonce}`);   // python/hermes_node phone_keys.phone_message is pinned to the same string
    expect(verify(key.publicKey, msg, p.sig)).toBe(true);
    expect(verify(key.publicKey, nodeApprovalProofString(a.id, a.nodeId, false, 1_760_000_000, a.nonce), p.sig)).toBe(false);
    expect(verify(key.publicKey, nodeApprovalProofString(a.id, "other-node", true, 1_760_000_000, a.nonce), p.sig)).toBe(false);
  });
  it("cannot sign a request that carries no nonce (older instance or computer)", async () => {
    expect(canAllowOnPhone({})).toBe(false);
    expect(canAllowOnPhone({ nonce: "short" })).toBe(false);
    expect(canAllowOnPhone(a)).toBe(true);
    await expect(signNodeApproval({ ...a, nonce: undefined }, "p", async () => "x")).rejects.toThrow(/update/i);
  });
});

describe("computers without screen control", () => {
  const linux = (over: Partial<ComputerNode> = {}) => node({ name: "QA Linux Xvfb", os: "linux", ...over }, null);
  it("reads the platform from the server, else from the os string", () => {
    expect(platformOf({ os: "linux" })).toBe("linux");
    expect(platformOf({ os: "windows" })).toBe("windows");
    expect(platformOf({ os: "darwin" })).toBe("mac");
    expect(platformOf({ os: "x", platform: "macos" })).toBe("mac");
    expect(platformOf({ os: "plan9" })).toBe("other");
  });
  it("the node flag beats the os, older nodes fall back to it", () => {
    expect(supportsScreenControl(node())).toBe(true);
    expect(supportsScreenControl(linux())).toBe(false);
    expect(supportsScreenControl(linux({ computer_control_supported: true }))).toBe(true);
    expect(supportsScreenControl(node({ computer_control_supported: false }))).toBe(false);
  });
  it("says files and commands, with one honest sentence, for Linux and Windows", () => {
    expect(controlState(linux())).toMatchObject({ code: "files_only", tone: "idle", label: "Files and commands", missing: [],
      detail: "This Linux computer can run files and commands; screen control is not available on Linux yet." });
    expect(controlState(node({ os: "windows" }, null)).detail).toBe("This Windows PC can run files and commands; screen control is not available on Windows yet.");
    expect(controlState(linux()).detail).toBe(filesOnlySentence({ os: "linux" }));
    expect(controlState(linux()).detail).not.toMatch(/Update the Vixi AI app|Set up this Mac/);
  });
  it("offline wins, a Mac keeps its wording, and Linux has no stop or task box", () => {
    expect(controlState(linux({ online: false })).code).toBe("offline");
    expect(controlState(node({}, null))).toMatchObject({ code: "online", label: "Online", detail: expect.stringMatching(/Update the Vixi AI app/) });
    expect(controlState(node()).code).toBe("ready");
    expect(canEmergencyStop(linux({ computer_status: ok }))).toBe(false);
    expect(canRunTask(linux())).toBe(false);
  });
});

describe("mergePairedComputers", () => {
  const dev = (over: Partial<Device> = {}): Device => ({ id: "d9", name: "Studio Mac", platform: "node", createdAt: "2026-10-01", lastSeenAt: null, revokedAt: null, os: "macos", ...over });
  it("adds a paired Mac that never connected, Offline", () => {
    const r = mergePairedComputers([], [dev()]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ id: "d9", name: "Studio Mac", os: "macos", online: false, computer: true });
  });
  it("does not duplicate a connected node (by id or node_id), and ignores revoked, browser and app devices", () => {
    const live = [node({ id: "d9" }), node({ id: "x", node_id: "d8" })];
    expect(mergePairedComputers(live, [dev(), dev({ id: "d8" })])).toBe(live);
    expect(mergePairedComputers([], [dev({ revokedAt: "2026-10-02" }), dev({ platform: "browser" }), dev({ platform: "ios" as never })])).toEqual([]);
  });
  it("never lists control's own runtime device (the workflow runtime) as a computer, so it can't use up the Free computer", () => {
    expect(mergePairedComputers([], [dev({ id: "wf", name: "Vixi AI workflow runtime", os: null, platformHeld: true })])).toEqual([]);
    expect(mergePairedComputers([], [dev({ id: "wf", platformHeld: true }), dev()])).toMatchObject([{ id: "d9" }]);
  });
  it("leaves the list alone when the devices call failed", () => {
    const live = [node()];
    expect(mergePairedComputers(live, null)).toBe(live);
  });
});

describe("desktop app out of date (QA-006)", () => {
  it("flags computers whose app predates in-app updates", () => {
    expect(desktopAppOutdated(node({ version: "0.2.2" }))).toBe(true);
    expect(desktopAppOutdated(node({ version: "0.1.9", os: "windows" }))).toBe(true);
    expect(desktopAppOutdated(node({ version: "0.2.2", os: "Linux" }))).toBe(true);
  });
  it("leaves self-updating apps, unknown versions, browsers and other systems alone", () => {
    expect(desktopAppOutdated(node({ version: "0.3.0" }))).toBe(false);
    expect(desktopAppOutdated(node({ version: "0.10.1" }))).toBe(false);
    expect(desktopAppOutdated(node({ version: "0.2.2", app_version: "26.1109.1430" }))).toBe(false);
    expect(desktopAppOutdated(node({}))).toBe(false);
    expect(desktopAppOutdated(node({ version: "garbage" }))).toBe(false);
    expect(desktopAppOutdated(node({ version: "0.2.2", computer: false }))).toBe(false);
    expect(desktopAppOutdated(node({ version: "0.2.2", os: "android" }))).toBe(false);
  });
  it("compares x.y.z numerically", () => {
    expect(versionBefore("0.2.10", "0.3.0")).toBe(true);
    expect(versionBefore("0.10.0", "0.3.0")).toBe(false);
    expect(versionBefore("v0.3.0", FIRST_SELF_UPDATING_NODE)).toBe(false);
    expect(versionBefore("x", "0.3.0")).toBeNull();
  });
});

describe("md-uifix: status words, why a computer cannot run Vixi, Mac without the app", () => {
  it("presenceOf: Online / Working / Offline, last seen only when known", async () => {
    const { presenceOf } = await import("./computers");
    expect(presenceOf({ online: true })).toEqual({ code: "online", lastSeen: null });
    expect(presenceOf({ online: true, working: true }).code).toBe("working");
    expect(presenceOf({ online: false, lastSeen: null })).toEqual({ code: "offline", lastSeen: null });
    expect(presenceOf({ online: undefined, lastSeen: "" }).code).toBe("offline");
    expect(presenceOf({ online: false, lastSeen: "2026-12-01T00:00:00Z" })).toEqual({ code: "offline_seen", lastSeen: "2026-12-01T00:00:00Z" });
  });
  it("runnerWhy maps placement reasons to plain codes, nothing for offline/not a computer", async () => {
    const { runnerWhy, RUNNER_WHY_TEXT } = await import("./computers");
    expect(runnerWhy("no_pack")).toBe("needs_app");
    expect(runnerWhy("no_facts")).toBe("needs_app");
    expect(runnerWhy("no_sandbox")).toBe("no_sandbox");
    expect(runnerWhy("disabled")).toBe("disabled");
    expect(runnerWhy("stale_facts")).toBe("stale");
    expect(runnerWhy("low_battery")).toBe("low_battery");
    expect(runnerWhy("something_new")).toBe("other");
    for (const r of ["offline", "not_computer", "revoked", null, undefined]) expect(runnerWhy(r)).toBeNull();
    expect(RUNNER_WHY_TEXT.needs_app).toMatch(/Vixi AI app/);
  });
  it("a Mac without the app is never 'not available on macOS'", () => {
    const mac = { id: "m", name: "Studio Mac", os: "macos 27.2.1 arm64", online: true, last_seen: null, caps: ["terminal"], computer: true, computer_control_supported: false };
    const s = controlState(mac);
    expect(s).toMatchObject({ code: "files_only", detailCode: "files_only_app" });
    expect(s.detail).toBe("This Mac can run files and commands. Screen control needs the Vixi AI app.");
    expect(s.detail).not.toMatch(/not available on macOS/);
    expect(controlState({ ...mac, os: "linux 6.8", computer_control_supported: undefined }).detailCode).toBe("files_only");
  });
  it("isPairedComputer: node rows only, never control's runtime device", async () => {
    const { isPairedComputer } = await import("./computers");
    expect(isPairedComputer({ platform: "node" })).toBe(true);
    expect(isPairedComputer({ platform: "node", platformHeld: true })).toBe(false);
    for (const p of ["web", "ios", "android", "desktop", "browser"] as const) expect(isPairedComputer({ platform: p })).toBe(false);
  });
});
