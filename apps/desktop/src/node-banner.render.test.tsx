/** Renders NodeBanner through a signed-in tick: guards React #310 (a hook after an early return) on fresh installs. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HermesClient } from "@hermes/client";
import type { ComputerState } from "./computer-state";
import { fakeIpc } from "./fake-ipc";
import type { AppInfo } from "./ipc";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import en from "../../app-assets/messages/app/en.json";
import { NodeBanner } from "./node-banner";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base: ComputerState = {
  reachable: true, paired: true, nodeId: "n", name: "Computer", accessibility: true, screenRecording: true, installed: true, approval: true, stopped: false,
  allowed: [], apps: [], folders: [], accessedToday: [], approver: "ready",
};

let root: Root | null = null;
let host: HTMLDivElement;
let errors: string[];

beforeEach(() => {
  vi.useFakeTimers();
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(" ")); });
  host = document.createElement("div");
  document.body.appendChild(host);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function mount(state: ComputerState, os: AppInfo["os"], linked: boolean, handlers: Record<string, (a: Record<string, unknown>) => unknown> = {}, quiet = false) {
  const f = fakeIpc({ computer_state: () => state, pair_start: () => undefined, pair_cancel: () => undefined, computer_request_access: () => undefined, ...handlers });
  const client = { signedIn: true, connections: vi.fn(async () => (linked ? [{ id: "computers", state: "connected" }] : [])), approveNode: vi.fn(async () => undefined) };
  const info = { nodeBundled: true, os, webUrl: "https://staging.example" } as AppInfo;
  root = createRoot(host);
  await act(async () => { root!.render(<I18nProvider locale="en" messages={en as unknown as Messages}><NodeBanner ipc={f.ipc} info={info} getClient={async () => client as unknown as HermesClient} quiet={quiet} /></I18nProvider>); });
  await act(() => vi.advanceTimersByTimeAsync(5100));
  return { ...f, client };
}

const hookErrors = () => errors.filter((e) => /order of Hooks|more hooks|fewer hooks/.test(e));
const pairStarts = (calls: Array<{ cmd: string }>) => calls.filter((c) => c.cmd === "pair_start").length;

describe("NodeBanner in a second window", () => {
  it("shows no connect pill and never auto-pairs in a secondary window, while the first window still does", async () => {
    const q = await mount({ ...base, paired: false, autoConnect: true }, "macos", false, {}, true);
    expect(host.querySelector('[data-testid="node-banner"]')).toBeNull();
    expect(pairStarts(q.calls)).toBe(0);
    act(() => root?.unmount());
    const first = await mount({ ...base, paired: false, autoConnect: true }, "macos", false, {}, false);
    expect(host.querySelector('[data-testid="node-banner"]')).not.toBeNull();
    expect(pairStarts(first.calls)).toBe(1);
  });
  it("a paired, linked computer shows nothing in either window", async () => {
    await mount(base, "macos", true, {}, true);
    expect(host.querySelector('[data-testid="node-banner"]')).toBeNull();
  });
});

describe("NodeBanner render", () => {
  it("signed-in, unpaired Linux node renders the connect pill without a hooks error", async () => {
    const { calls } = await mount({ ...base, paired: false, autoConnect: true }, "linux", false);
    expect(host.querySelector('[data-testid="node-banner"]')).not.toBeNull();
    expect(pairStarts(calls)).toBe(1); // first-ever setup: auto-connect, once
    expect(hookErrors()).toEqual([]);
  });

  it("never connects by itself after this computer was removed or signed out by the account", async () => {
    const removed = await mount({ ...base, paired: false, autoConnect: false }, "linux", false);
    expect(host.querySelector('[data-need="connect"]')).not.toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(11000));
    expect(pairStarts(removed.calls)).toBe(0);
    act(() => root?.unmount());
    const revoked = await mount({ ...base, paired: false, reachable: false, revoked: true, helper: "revoked" }, "linux", false);
    const pill = host.querySelector('[data-need="revoked"]');
    expect(pill?.textContent).toContain("signed out");
    await act(() => vi.advanceTimersByTimeAsync(11000));
    expect(pairStarts(revoked.calls)).toBe(0);
    await act(async () => { pill!.querySelector<HTMLButtonElement>('[data-testid="node-action"]')!.click(); });
    expect(pairStarts(revoked.calls)).toBe(1); // only the click connects
    expect(hookErrors()).toEqual([]);
  });

  it("a code the event missed is picked up from pair_status, and a failure names its reason", async () => {
    let status: Record<string, unknown> = { state: "idle" };
    const f = await mount({ ...base, paired: false, autoConnect: true }, "linux", false, { pair_start: () => { status = { state: "code", code: "WXYZ-2345" }; }, pair_status: () => status });
    expect(pairStarts(f.calls)).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(5100)); // no `pairing` event at all: the tick asks
    expect(f.client.approveNode).toHaveBeenCalledWith("WXYZ-2345");
    expect(host.querySelector('[data-testid="node-note"]')?.textContent).toContain("Waiting for approval");
    await act(() => vi.advanceTimersByTimeAsync(5100));
    expect(f.client.approveNode).toHaveBeenCalledTimes(1);
    await act(async () => { f.emit("pairing", { state: "failed", reason: "upgrade_required", message: "Free allows one computer." }); });
    expect(host.textContent).toContain("Free allows one computer.");
    expect(host.querySelector('[data-testid="node-upgrade"]')).not.toBeNull();
  });

  it("a helper that is down gets a Restart helper button; a node that cannot reach Vixi says when it tries again", async () => {
    const down = await mount({ ...base, reachable: false, helper: "backoff" }, "linux", true, { node_control: () => undefined });
    expect(host.querySelector('[data-need="offline"]')?.textContent).toContain("Restart helper");
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="node-action"]')!.click(); });
    expect(down.calls.filter((c) => c.cmd === "node_control").map((c) => c.args)).toEqual([{ action: "restart" }]);
    act(() => root?.unmount());
    await mount({ ...base, link: { state: "backoff", next_retry_s: 12, last_error: "timed out" } }, "linux", true);
    const text = host.querySelector('[data-need="offline"]')?.textContent ?? "";
    expect(text).toContain("Trying again in 12 s");
    expect(text).toContain("Reconnect");
    expect(text).toContain("timed out");
  });

  it("asks the account-wide link state once a minute, not on every 5 s tick", async () => {
    const f = await mount(base, "linux", true);
    const n0 = f.client.connections.mock.calls.length;
    expect(n0).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(50_000));
    expect(f.client.connections.mock.calls.length).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(f.client.connections.mock.calls.length).toBe(2);
  });

  it("judges 'linked' by this computer's own device row, not the account-wide computers connection (items 29/77)", async () => {
    // Another computer keeps the account's `computers` connection "connected"; this one was revoked.
    const devices = vi.fn(async () => [{ id: "dev_other", revokedAt: null }, { id: "dev_me", revokedAt: "2026-11-18T10:00:00Z" }]);
    const f = await mount({ ...base, deviceId: "dev_me" }, "linux", true);
    (f.client as unknown as { devices: typeof devices }).devices = devices;
    await act(() => vi.advanceTimersByTimeAsync(60_100));
    expect(devices).toHaveBeenCalled();
    expect(host.querySelector('[data-need="connect"]')).not.toBeNull();
    devices.mockResolvedValue([{ id: "dev_me", revokedAt: null }]);
    await act(() => vi.advanceTimersByTimeAsync(60_100));
    expect(host.querySelector('[data-state="open"] [data-need="connect"]')).toBeNull();
  });

  it("asks the node for a fresh permission probe only while the pill asks for a permission (items 21/69)", async () => {
    const granted = await mount(base, "macos", true);
    await act(() => vi.advanceTimersByTimeAsync(10_200));
    expect(granted.calls.filter((c) => c.cmd === "computer_state").every((c) => !c.args?.fresh)).toBe(true);
    act(() => root?.unmount());
    const missing = await mount({ ...base, screenRecording: false }, "macos", true);
    await act(() => vi.advanceTimersByTimeAsync(10_200));
    expect(host.querySelector('[data-need="access"]')).not.toBeNull();
    expect(missing.calls.filter((c) => c.cmd === "computer_state").at(-1)?.args).toEqual({ fresh: true });
  });

  it("polls nothing while the window is hidden and catches up when it is shown", async () => {
    const f = await mount(base, "linux", true);
    const states = () => f.calls.filter((c) => c.cmd === "computer_state").length;
    const hide = (v: boolean) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => v }); document.dispatchEvent(new Event("visibilitychange")); };
    hide(true);
    const before = states();
    await act(() => vi.advanceTimersByTimeAsync(20000));
    expect(states()).toBe(before);
    await act(async () => { f.emit("node-status", {}); }); // the shell still reports changes
    expect(states()).toBe(before + 1);
    await act(async () => { hide(false); });
    expect(states()).toBe(before + 2);
    delete (document as unknown as { hidden?: boolean }).hidden;
  });

  it("Show a code works while the pill is hidden", async () => {
    const { calls, emit } = await mount({ ...base, paired: false, autoConnect: true }, "linux", false);
    const notNow = host.querySelector<HTMLButtonElement>('button[aria-label="Not now"]')!;
    await act(async () => { notNow.click(); });
    await act(() => vi.advanceTimersByTimeAsync(250));
    expect(host.querySelector('[data-testid="node-banner"]')).toBeNull();
    await act(async () => { window.dispatchEvent(new CustomEvent("vixi:show-pair-code")); });
    expect(pairStarts(calls)).toBe(2);
    await act(async () => { emit("pairing", { state: "code", code: "ABC123" }); });
    expect(host.querySelector('[data-testid="pair-code"]')?.textContent).toContain("ABC123");
    expect(hookErrors()).toEqual([]);
  });

  it("macOS missing Accessibility renders the access pill", async () => {
    const { calls } = await mount({ ...base, accessibility: false }, "macos", true);
    const pill = host.querySelector('[data-testid="node-banner"]');
    expect(pill?.textContent).toContain("Open settings");
    expect(pairStarts(calls)).toBe(0);
    expect(hookErrors()).toEqual([]);
  });
});
