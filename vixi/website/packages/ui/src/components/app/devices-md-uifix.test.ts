// @vitest-environment happy-dom
// md-uifix (multi-device UI review): Devices › Computers says why an online computer cannot run Vixi, one status
// vocabulary (never "last seen never"), computers listed once, a list failure in words, the plan-limit prompt names the
// computer, a wrong code reads "That code didn't work", a Mac without the app is never "not available on macOS".
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HermesApiError, type ComputerNode, type RunnerPlacement } from "@hermes/client";
import { I18nProvider } from "../i18n/provider";
import messages from "../../../../../apps/website/messages/app/en.json";

const cliMac: ComputerNode = { id: "mac-1", name: "Studio Mac", os: "macos 27.2.1 arm64", online: true, last_seen: null, caps: ["terminal"], computer: true, computer_control_supported: false };
const oldLaptop: ComputerNode = { id: "old-1", name: "Old Laptop", os: "macos", online: false, last_seen: null, caps: ["terminal"], computer: true };
const devicesList = [
  { id: "web-1", name: "Chrome on macOS", platform: "web", os: "macos", current: true, createdAt: "2026-12-01T00:00:00Z", lastSeenAt: null },
  { id: "mac-1", name: "Studio Mac", platform: "node", os: "macos", createdAt: "2026-12-01T00:00:00Z", lastSeenAt: null },
  { id: "old-1", name: "Old Laptop", platform: "node", os: "macos", createdAt: "2026-12-01T00:00:00Z", lastSeenAt: null },
  { id: "ph-1", name: "iPhone", platform: "ios", os: "ios", createdAt: "2026-12-01T00:00:00Z", lastSeenAt: null },
];
let state: { computers: ComputerNode[] | null; devices: unknown[] | null; error: unknown; devicesError: unknown } = { computers: [cliMac, oldLaptop], devices: devicesList, error: null, devicesError: null };
let placement: RunnerPlacement = {
  primary: { kind: "cloud", deviceId: null }, handoff: null, reason: "no_eligible",
  devices: [{ id: "mac-1", name: "Studio Mac", platform: "node", online: true, role: "ineligible", reason: "no_pack" }, { id: "old-1", name: "Old Laptop", platform: "node", online: false, role: "ineligible", reason: "offline" }],
};
const store = { refresh: vi.fn(async () => undefined), remove: vi.fn(), rename: vi.fn(), online: (id: string) => (id === "mac-1" ? true : id === "old-1" ? false : undefined), lastSeen: () => null, getState: () => state };
const app = {
  billing: { plan: "free", trialEligible: true },
  client: { runnerPlacement: vi.fn(async () => placement), computers: vi.fn(async () => []) },
  toast: vi.fn(), bumpConnections: vi.fn(), instance: { status: "running" }, onEvent: () => () => undefined,
  devices: store,
};
vi.mock("./app-root", () => ({ useApp: () => app }));
vi.mock("./use-devices", () => ({ useDevices: () => state }));
vi.mock("../../platform/router", async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

const { Computers } = await import("./computers");
const { Devices } = await import("./devices");
const { PairLimitPrompt } = await import("./pair-limit");
const { pairErrorMessage } = await import("../../lib/pair-confirm");

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  state = { computers: [cliMac, oldLaptop], devices: devicesList, error: null, devicesError: null };
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const render = async (el: ReturnType<typeof h>) => { await act(async () => { root.render(h(I18nProvider, { locale: "en", messages, children: el })); }); await act(async () => { await Promise.resolve(); }); };
const q = (sel: string) => [...host.querySelectorAll(sel)];

describe("Computers: why Vixi runs in the cloud, one status vocabulary", () => {
  it("an online computer that cannot run Vixi says why on its row; status is Online, capability separate", async () => {
    await render(h(Computers));
    const rows = q('[data-testid="computer-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.querySelector('[data-testid="computer-why"]')?.textContent).toBe("Can't run Vixi: it needs the Vixi AI app.");
    expect(rows[0]!.querySelector('[data-testid="computer-status"]')?.textContent).toBe("Online");
    expect(rows[0]!.querySelector('[data-testid="computer-capability"]')?.textContent).toBe("Files and commands");
    expect(rows[1]!.querySelector('[data-testid="computer-why"]')).toBeNull();
    expect(rows[1]!.querySelector('[data-testid="computer-status"]')?.textContent).toBe("Offline");
    expect(host.textContent).not.toMatch(/never/);
  });
  it("a Mac without the app: screen control needs the app, never 'not available on macOS'", async () => {
    await render(h(Computers));
    expect(host.querySelector('[data-testid="computer-files-only"]')?.textContent).toBe("This Mac can run files and commands. Screen control needs the Vixi AI app.");
    expect(host.textContent).not.toMatch(/not available on macOS/);
  });
  it("no computers: Vixi runs in the cloud, connect one; never 'none of your computers'", async () => {
    state = { ...state, computers: [], devices: [devicesList[0]!] };
    placement = { ...placement, devices: [] };
    await render(h(Computers));
    expect(host.querySelector('[data-testid="computers-runs-on"]')?.textContent).toBe("Vixi runs in the cloud. Connect a computer to run it there.");
    expect(host.textContent).not.toMatch(/none of your computers/);
  });
  it("all computers offline: says so instead of 'none can run it'", async () => {
    state = { ...state, computers: [oldLaptop] };
    await render(h(Computers));
    expect(host.querySelector('[data-testid="computers-runs-on"]')?.textContent).toBe("Vixi runs in the cloud while your computers are offline.");
  });
});

describe("Devices: computers once, a failure in words", () => {
  it("Signed in lists browsers and phones only; every computer keeps Remove in its Computers row", async () => {
    await render(h(Devices));
    const signedIn = q('[data-testid="device-row"]').map((r) => r.getAttribute("data-platform"));
    expect(signedIn).toEqual(["web", "ios"]);
    expect(q('[data-testid="computer-remove"]')).toHaveLength(2);
    expect(host.textContent).not.toMatch(/last seen never|active never/);
  });
  it("the list cannot be read: a sentence and Try again, no raw code, no empty Signed in heading", async () => {
    state = { computers: null, devices: null, error: new HermesApiError(503, "unavailable", "unavailable"), devicesError: new HermesApiError(503, "unavailable", "unavailable") };
    await render(h(Devices));
    const box = host.querySelector('[data-testid="devices-failed"]');
    expect(box?.textContent).toContain("Can't load your devices right now.");
    expect(box?.textContent).toContain("Try again");
    expect(host.querySelector("#signed-in")).toBeNull();
    expect(host.textContent).not.toMatch(/unavailable/);
  });
});

describe("pairing words", () => {
  it("the plan-limit prompt names the computer asking, the lock sits with the text", async () => {
    await render(h(PairLimitPrompt, { message: "Connecting more than one computer is part of Vixi AI Pro.", name: "Old Laptop", onDone: () => undefined }));
    expect(host.querySelector('[data-testid="pair-limit-who"]')?.textContent).toBe("Old Laptop wants to connect. Your plan has room for 1 computer.");
    const p = host.querySelector('[data-testid="upgrade-multipleComputers"]')!;
    expect(p.children).toHaveLength(2);   // the icon and one text block (text + link), so the icon never sits alone on a line
    expect(p.children[1]!.textContent).toContain("Connecting more than one computer");
  });
  it("a wrong code reads 'That code didn't work', never the server's English", () => {
    expect(pairErrorMessage(new HermesApiError(404, "not_found", "Code not found or expired"))).toBe("That code didn't work. Check it and try again.");
    expect(pairErrorMessage(new HermesApiError(400, "invalid", "code: Invalid string"))).toBe("That code didn't work. Check it and try again.");
  });
});

describe("chat device menu", () => {
  it("cloud hint wraps (no truncate); rows say Online / Working / Offline, never 'last seen never'", async () => {
    const { DevicePicker } = await import("./live/device-picker");
    const api = {
      computers: [cliMac, oldLaptop, { ...oldLaptop, id: "pc-2", name: "Tower", last_seen: "2026-12-01T00:00:00Z" }], failed: false,
      selection: { connected: ["mac-1"], defaultId: "mac-1" }, connected: [], busy: null,
      connect: vi.fn(), disconnect: vi.fn(), setDefault: vi.fn(), applyPending: vi.fn(), reload: vi.fn(),
      lastSeen: (id: string) => (id === "pc-2" ? Date.now() - 3 * 3600_000 : null),
    };
    await render(h(DevicePicker, { api: api as never, newChat: true, canWatch: () => false, onWatch: () => undefined, isWorking: (id: string) => id === "mac-1" }));
    await act(async () => { (host.querySelector('[data-testid="device-pill"]') as HTMLButtonElement).click(); });
    const hint = document.querySelector('[data-testid="device-cloud-hint"]');
    expect(hint?.className).not.toMatch(/truncate/);
    const st = [...document.querySelectorAll('[data-testid="device-status"]')].map((e) => e.textContent);
    expect(st[0]).toBe("Working");
    expect(st[1]).toBe("Offline");
    expect(st[2]).toMatch(/^Offline · last seen 3 h/);
  });
});
