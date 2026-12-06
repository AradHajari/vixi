// @vitest-environment happy-dom
// Pairing on the web (md-pair): the approve page's Cancel tells the requesting device at once, a full plan offers
// Replace next to Upgrade (and Replace removes the old computer, then approves the new code), and "Connect this
// computer" can be cancelled while it waits and shows the install guide after ~10 s.
import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/provider";
import messages from "../../../../../apps/website/messages/app/en.json";

const toast = vi.fn();
const remove = vi.fn();
const app = {
  billing: { plan: "free", trialEligible: true },
  client: {} as Record<string, ReturnType<typeof vi.fn>>,
  toast, bumpConnections: vi.fn(),
  devices: { remove, refresh: vi.fn(async () => undefined) },
};
const computers = [
  { id: "old-1", name: "Old iMac", platform: "node", os: "macos", createdAt: "2026-01-01T00:00:00Z", lastSeenAt: null },
  { id: "held", name: "Workflow", platform: "node", os: "linux", platformHeld: true, createdAt: "2026-01-01T00:00:00Z", lastSeenAt: null },
  { id: "phone", name: "iPhone", platform: "ios", os: "ios", createdAt: "2026-01-01T00:00:00Z", lastSeenAt: null },
];
vi.mock("./app-root", () => ({ useApp: () => app }));
vi.mock("./use-devices", () => ({ useDevices: () => ({ devices: computers, computers: [] }) }));
let confirmAnswer = true;
vi.mock("../../lib/confirm", () => ({ askConfirm: vi.fn(async () => confirmAnswer), splitQuestion: (m: string) => ({ title: m }) }));

const { ConnectBrowser } = await import("./connect-browser");
const { PairLimitPrompt, replaceableComputers } = await import("./pair-limit");
const { ConnectThisComputer } = await import("./connect-computer");

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  toast.mockReset(); remove.mockReset(); confirmAnswer = true;
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });
const render = async (el: ReturnType<typeof h>) => { await act(async () => { root.render(h(I18nProvider, { locale: "en", messages, children: el })); }); };
const click = async (sel: string) => { await act(async () => { (host.querySelector(sel) as HTMLElement).click(); }); };
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const byText = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined;

describe("ConnectBrowser (approve page)", () => {
  it("Cancel denies the code so the requesting browser stops waiting at once", async () => {
    const denyPairing = vi.fn(async () => ({ ok: true }));
    app.client = { pairInfo: vi.fn(async () => ({ name: "Work Chrome", os: "chrome", platform: "browser", expiresIn: 500 })), denyPairing, approveNode: vi.fn() };
    await render(h(ConnectBrowser, { code: "ABCD-2345", name: "" }));
    await flush();
    expect(host.querySelector("[data-state=ready]")).not.toBeNull();
    await act(async () => { byText("Cancel")!.click(); });
    expect(denyPairing).toHaveBeenCalledWith("ABCD-2345");
    expect(app.client.approveNode).not.toHaveBeenCalled();
    expect(host.querySelector("[data-state=cancelled]")).not.toBeNull();
  });

  it("a computer the plan has no room for: Upgrade and Replace <old computer>, no Allow", async () => {
    app.client = { pairInfo: vi.fn(async () => ({ name: "New Mac", os: "macos", platform: "node", expiresIn: 500, limit: { feature: "multipleComputers", message: "Your plan includes one computer." } })), approveNode: vi.fn(), revokeDevice: vi.fn() };
    await render(h(ConnectBrowser, { code: "ABCD-2345", name: "" }));
    await flush();
    expect(host.querySelector("[data-testid=upgrade-multipleComputers]")).not.toBeNull();
    const opts = [...host.querySelectorAll("[data-testid=pair-replace-option]")].map((b) => b.textContent);
    expect(opts).toEqual(["Replace Old iMac"]);
    expect(byText("Allow")).toBeUndefined();
  });
});

describe("PairLimitPrompt: Replace", () => {
  it("lists only paired computers (never the platform's own runtime devices or phones)", () => {
    expect(replaceableComputers(computers as never).map((d) => d.id)).toEqual(["old-1"]);
  });

  it("with a code: removes the chosen computer, then approves the new one", async () => {
    const calls: string[] = [];
    app.client = {
      pairInfo: vi.fn(async () => { calls.push("info"); return { name: "New Mac", os: "macos", platform: "node", expiresIn: 500, limit: { feature: "multipleComputers", message: "full" } }; }),
      revokeDevice: vi.fn(async (id: string) => { calls.push(`revoke ${id}`); }),
      approveNode: vi.fn(async (c: string) => { calls.push(`approve ${c}`); return { deviceId: "new", name: "New Mac" }; }),
    };
    const done = vi.fn();
    await render(h(PairLimitPrompt, { message: "full", code: "ABCD-2345", onDone: done }));
    await click("[data-testid=pair-replace-option]");
    await flush();
    expect(calls).toEqual(["info", "revoke old-1", "approve ABCD-2345"]);
    expect(done).toHaveBeenCalledWith("New Mac");
    expect(remove).toHaveBeenCalledWith("old-1");
    expect(toast.mock.calls[0]![0]).toBe("Old iMac removed. New Mac is connected.");
  });

  it("without a code (Connect this computer): removes the old one and lets the caller connect again", async () => {
    app.client = { revokeDevice: vi.fn(async () => undefined), approveNode: vi.fn() };
    const done = vi.fn();
    await render(h(PairLimitPrompt, { message: "full", onDone: done }));
    await click("[data-testid=pair-replace-option]");
    await flush();
    expect(app.client.revokeDevice).toHaveBeenCalledWith("old-1");
    expect(app.client.approveNode).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledWith(null);
  });

  it("nothing happens when the person says no to the replace question", async () => {
    confirmAnswer = false;
    app.client = { revokeDevice: vi.fn(), approveNode: vi.fn() };
    await render(h(PairLimitPrompt, { message: "full", code: "ABCD-2345", onDone: vi.fn() }));
    await click("[data-testid=pair-replace-option]");
    expect(app.client.revokeDevice).not.toHaveBeenCalled();
  });
});

describe("ConnectThisComputer (web)", () => {
  it("shows Cancel while waiting, the install guide after ~10 s, and Cancel stops the wait", async () => {
    vi.useFakeTimers();
    // The app "opened" (the page lost focus), so no install guide at first.
    const loc = { href: "" };
    Object.defineProperty(window, "location", { value: loc, configurable: true });
    await render(h(ConnectThisComputer, { isConnected: async () => false, onConnected: vi.fn() }));
    await act(async () => { (host.querySelector("[data-testid=connect-this-computer] button") as HTMLButtonElement).click(); });
    await act(async () => { window.dispatchEvent(new Event("blur")); await vi.advanceTimersByTimeAsync(2600); });
    expect(host.querySelector("[data-testid=connect-cancel]")).not.toBeNull();
    expect(host.querySelector("[data-testid=install-guide]")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(host.querySelector("[data-testid=install-guide]")).not.toBeNull();
    await click("[data-testid=connect-cancel]");
    expect(host.querySelector("[data-testid=connect-cancel]")).toBeNull();
  });
});
