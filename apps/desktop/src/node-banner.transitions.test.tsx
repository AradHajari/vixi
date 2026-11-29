/**
 * QA-001 / BUG-DEVB-1 regression: drives NodeBanner through every state change that changes what it shows (signed out ->
 * signed in and not connected -> connected -> missing macOS access -> offline -> not connected again -> signed out), one
 * 5 s node tick at a time, under a real error boundary. The installed Oct 29 build returned early before `useRef`, so the
 * first signed-in tick with a "connect" need rendered one more hook (React #310) and the whole window went black.
 * Every step must render without a caught error or a hook-order warning.
 */
import { Component, act, type ReactNode } from "react";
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

const ready: ComputerState = {
  reachable: true, paired: true, nodeId: "n", name: "Computer", accessibility: true, screenRecording: true, installed: true, approval: true, stopped: false,
  allowed: [], apps: [], folders: [], accessedToday: [], approver: "ready",
};

class Catch extends Component<{ children: ReactNode; onError: (e: unknown) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: unknown) { this.props.onError(e); }
  render() { return this.state.failed ? <p data-testid="crashed">crashed</p> : this.props.children; }
}

let root: Root | null = null;
let host: HTMLDivElement;
let consoleErrors: string[];

beforeEach(() => {
  vi.useFakeTimers();
  consoleErrors = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { consoleErrors.push(a.map(String).join(" ")); });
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

const hookErrors = () => consoleErrors.filter((e) => /order of Hooks|more hooks|fewer hooks|Minified React error #31[01]/.test(e));
/** The pill while it is showing (a closing Notice keeps its last content mounted for the exit animation). */
const pill = () => host.querySelector('.notice[data-state="open"] [data-testid="node-banner"]');

describe("NodeBanner state transitions (QA-001)", () => {
  it("renders every signed-in / pairing / access / offline transition without a hook-order crash", async () => {
    const world = { signedIn: false, linked: false, state: { ...ready, paired: false } as ComputerState };
    // pair_start never finishes here: the auto-connect stays "busy", like a real pairing waiting for approval.
    const f = fakeIpc({ computer_state: () => world.state, pair_start: () => new Promise(() => undefined), pair_cancel: () => undefined, computer_request_access: () => undefined });
    const client = {
      get signedIn() { return world.signedIn; },
      connections: async () => (world.linked ? [{ id: "computers", state: "connected" }] : []),
      approveNode: vi.fn(async () => undefined),
    };
    const caught: unknown[] = [];
    const info = { nodeBundled: true, os: "macos", webUrl: "https://staging.example" } as AppInfo;
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <I18nProvider locale="en" messages={en as unknown as Messages}>
          <Catch onError={(e) => caught.push(e)}><NodeBanner ipc={f.ipc} info={info} getClient={async () => client as unknown as HermesClient} /></Catch>
        </I18nProvider>,
      );
    });
    const tick = async (label: string) => {
      await act(() => vi.advanceTimersByTimeAsync(5100));
      expect({ label, caught: caught.map(String), hooks: hookErrors(), crashed: !!host.querySelector('[data-testid="crashed"]') })
        .toEqual({ label, caught: [], hooks: [], crashed: false });
    };

    await tick("signed out");
    expect(pill()).toBeNull();

    world.signedIn = true; // the first signed-in tick: need goes null -> connect (the #310 moment)
    await tick("signed in, computer not connected");
    expect(pill()?.textContent).toContain("Connect");

    world.state = { ...ready }; world.linked = true;
    await f.emit("pairing", { state: "done" });
    await f.emit("node-status", {}); // the shell reports the new pairing; the link state is asked again then, not every tick
    await tick("connected");
    expect(pill()).toBeNull();

    world.state = { ...ready, accessibility: false };
    await tick("connected, Accessibility off");
    expect(pill()?.textContent).toContain("Open settings");

    world.state = { ...ready, reachable: false };
    await tick("computer offline");
    expect(pill()).toBeNull();

    world.state = { ...ready, paired: false }; world.linked = false;
    await f.emit("node-status", {});
    await tick("unpaired again");
    expect(pill()).not.toBeNull();

    world.signedIn = false;
    await tick("signed out again");
    expect(pill()).toBeNull();
  });
});
