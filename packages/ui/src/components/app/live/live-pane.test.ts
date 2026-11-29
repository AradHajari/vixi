// @vitest-environment happy-dom
// The Live list: every screen in one column ordered by latest activity (newest on top, the running step first), the newest open,
// older ones compact rows that never ask for frames, computers with their own actions (no remote mouse or keyboard).
import { createElement, act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenDevice, ScreenFrame } from "@hermes/protocol";
import { LivePane } from "./live-pane";
import { LiveSteerCtx, type LiveSteer } from "./browser-steer";
import { useWatch, type LivePaneState } from "./use-live-pane";
import { FrameStore } from "./use-screens";
import { I18nProvider } from "../../i18n/provider";
import en from "../../../../../../apps/app-assets/messages/app/en.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.spyOn(console, "error").mockImplementation(() => {});

const NOW = Date.now();
const act1 = (over: Partial<NonNullable<ScreenDevice["activity"]>> = {}): NonNullable<ScreenDevice["activity"]> => ({
  sessionId: "s1", callId: "c1", tool: "browser.click", kind: "browser", title: "Clicking “Sign in”", detail: null, app: null, state: "running", startedAt: NOW, endedAt: null, ...over,
});
const tab = (n: number, over: Partial<ScreenDevice> = {}): ScreenDevice => ({
  deviceId: `n1:browser:chrome:${n}`, name: `Chrome — Page ${n}`, os: "chrome", online: true, canView: true, sessions: ["s1"], activity: null, lastActivityAt: NOW - n * 1000, kind: "browser",
  browser: { kind: "chrome", nodeId: "n1", tab: String(n), title: `Page ${n}`, url: `https://x${n}.test/`, takenOver: false }, ...over,
});
const mac = (over: Partial<ScreenDevice> = {}): ScreenDevice => ({
  deviceId: "n2", name: "Mac-742.lan — Mail", os: "macos", online: true, canView: true, sessions: ["s1"], activity: null, lastActivityAt: NOW - 7_000, kind: "computer",
  computer: { takenOver: false, app: "Mail" }, ...over,
});
const frame = (id: string, over: Partial<ScreenFrame> = {}): ScreenFrame => ({
  deviceId: id, id: 1, w: 480, h: 300, screenW: 960, screenH: 600, at: Date.now(), data: "/9j/4AAQ", cursor: { x: 100, y: 80 }, agentCursor: { x: 240, y: 150 }, ...over,
});
const state = (over: Partial<LivePaneState> = {}): LivePaneState => ({
  focus: null, setFocus: vi.fn(), full: false, setFull: vi.fn(), pager: false, setPager: vi.fn(), page: null, setPage: vi.fn(), expanded: null, setExpanded: vi.fn(), reveal: vi.fn(), ...over,
});

let host: HTMLDivElement, root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const wrap = (el: ReactNode) => createElement(I18nProvider as never, { locale: "en", messages: en }, el);
const steerStub = (): LiveSteer => ({ takeover: vi.fn(() => Promise.resolve()), input: vi.fn(() => Promise.resolve()) });

function mount(devices: ScreenDevice[], o: { store?: FrameStore; st?: LivePaneState; steer?: LiveSteer | null } = {}) {
  const store = o.store ?? new FrameStore();
  const pane = createElement(LivePane, { devices, store, browser: null, state: o.st ?? state(), watched: [] });
  act(() => root.render(wrap(o.steer ? createElement(LiveSteerCtx.Provider, { value: o.steer }, pane) : pane)));
  return store;
}
const order = () => [...host.querySelectorAll<HTMLElement>("[data-testid=screen-tile], [data-testid=screen-row]")].map((e) => e.dataset.device);

describe("the Live list", () => {
  it("lists every tab and a recent computer, newest activity on top", () => {
    mount([tab(3), tab(1), mac(), tab(2)]);
    expect(order()).toEqual(["n1:browser:chrome:1", "n1:browser:chrome:2", "n1:browser:chrome:3", "n2"]);
  });
  it("puts the step running now first, then ties by name", () => {
    mount([tab(1, { lastActivityAt: 5000 }), tab(2, { lastActivityAt: 5000, name: "Chrome — A" }), tab(3, { lastActivityAt: 1000, activity: act1() })]);
    expect(order()).toEqual(["n1:browser:chrome:3", "n1:browser:chrome:2", "n1:browser:chrome:1"]);
  });
  it("opens the newest tile and shows the rest as compact rows", () => {
    mount([tab(1), tab(2), tab(3)]);
    expect(host.querySelectorAll("[data-testid=screen-tile]")).toHaveLength(1);
    expect(host.querySelector("[data-testid=screen-tile]")?.getAttribute("data-device")).toBe("n1:browser:chrome:1");
    expect(host.querySelectorAll("[data-testid=screen-row]")).toHaveLength(2);
    expect(host.querySelector("[data-testid=live-pane]")?.getAttribute("data-layout")).toBe("list");
  });
  it("opens the row the person picked (one at a time) when it is still listed", () => {
    mount([tab(1), tab(2), tab(3)], { st: state({ expanded: "d:n1:browser:chrome:3" }) });
    expect(host.querySelector("[data-testid=screen-tile]")?.getAttribute("data-device")).toBe("n1:browser:chrome:3");
    expect(order()).toEqual(["n1:browser:chrome:1", "n1:browser:chrome:2", "n1:browser:chrome:3"]);
  });
  it("tapping a row asks to open it", () => {
    const st = state();
    mount([tab(1), tab(2)], { st });
    act(() => host.querySelector<HTMLButtonElement>("[data-testid=screen-row] .lv-row-main")!.click());
    expect(st.setExpanded).toHaveBeenCalledWith("d:n1:browser:chrome:2");
  });
  it("hides a computer Vixi is not working on, even when it is the only thing", () => {
    mount([tab(1), mac({ lastActivityAt: null }), mac({ deviceId: "n3", lastActivityAt: NOW - 3_600_000 })]);
    expect(order()).toEqual(["n1:browser:chrome:1"]);
    mount([mac({ lastActivityAt: null })]);
    expect(order()).toEqual([]);
  });
  it("shows a computer only while a computer step is running; opening it does not keep it", () => {
    mount([tab(1), mac({ lastActivityAt: null, activity: act1({ kind: "computer", tool: "computer.click" }) })]);
    expect(order()).toEqual(["n2", "n1:browser:chrome:1"]);
    mount([tab(1), mac({ lastActivityAt: null })], { st: state({ expanded: "d:n2" }) });
    expect(order()).not.toContain("n2");
  });
  it("keeps a computer Vixi used (its last picture is held) with that picture", () => {
    const store = new FrameStore();
    store.put(frame("n2"));
    mount([tab(1), mac({ lastActivityAt: NOW - 600_000 })], { store });
    expect(order()).toEqual(["n1:browser:chrome:1", "n2"]);
  });
});

describe("rows and frames", () => {
  it("a collapsed row never subscribes to the frame store; only the open tile does", () => {
    const store = new FrameStore();
    store.put(frame("n1:browser:chrome:2"));
    const sub = vi.spyOn(store, "subscribe");
    mount([tab(1), tab(2)], { store });
    const ids = sub.mock.calls.map((c) => c[0]);
    expect(ids).toEqual(["n1:browser:chrome:1"]);
    // the row still shows the last picture the store holds
    expect(host.querySelector("[data-testid=screen-row] .lv-thumb img")).not.toBeNull();
  });
  it("the open tile and one picture per idle browser tab are watched; a computer only while its tile is open", () => {
    const seen: string[][] = [];
    function Probe({ devices, st }: { devices: ScreenDevice[]; st: LivePaneState }) { seen.push(useWatch(true, devices, st)); return null; }
    const devices = [tab(1), tab(2), tab(3), mac()];
    act(() => root.render(createElement(Probe, { devices, st: state() })));
    expect(seen.at(-1)).toEqual(["n1:browser:chrome:1", "n1:browser:chrome:2", "n1:browser:chrome:3"]);   // the computer is not streamed
    act(() => root.render(createElement(Probe, { devices, st: state({ expanded: "d:n2" }) })));
    expect(seen.at(-1)).toEqual(["n2", "n1:browser:chrome:1", "n1:browser:chrome:2", "n1:browser:chrome:3"]);
    act(() => root.render(createElement(Probe, { devices, st: state({ pager: true, page: "d:n1:browser:chrome:3" }) })));
    expect(seen.at(-1)).toEqual(["n1:browser:chrome:3"]);
  });
});

describe("kind and title", () => {
  it("each tile and row names its kind and carries its own title", () => {
    mount([tab(1), tab(2), mac({ lastActivityAt: NOW - 500 })], { steer: steerStub() });
    const kinds = [...host.querySelectorAll<HTMLElement>("[data-testid=screen-tile], [data-testid=screen-row]")].map((e) => [e.dataset.device, e.querySelector(".lv-kind")?.textContent]);
    expect(kinds).toEqual([["n2", "Computer"], ["n1:browser:chrome:1", "Browser"], ["n1:browser:chrome:2", "Browser"]]);
    expect(host.querySelector("[data-testid=screen-tile] .lv-tile-name")?.textContent).toBe("Mac-742.lan — Mail");
    expect(host.querySelector("[data-testid=screen-row] .lv-row-title")?.textContent).toBe("Chrome — Page 1");
  });
});

describe("a computer's tile", () => {
  it("shows take over and show app, with no click, type or address controls and no pointer capture", () => {
    const steer = steerStub();
    const store = new FrameStore(); store.put(frame("n2"));
    mount([mac({ lastActivityAt: NOW })], { steer, store });
    const bar = host.querySelector("[data-testid=steer-bar]")!;
    expect(bar.textContent).toContain("Take over to pause Vixi and use this computer yourself.");
    expect(bar.querySelector("[data-testid=steer-takeover]")?.textContent).toBe("Take over");
    expect(bar.querySelector("[data-testid=steer-open]")?.textContent).toBe("Show Mail");
    expect(bar.querySelector("input")).toBeNull();
    expect(bar.querySelector("[aria-label=Reload]")).toBeNull();
    const frameBox = host.querySelector(".lv-frame")!;
    expect(frameBox.hasAttribute("data-steer")).toBe(false);
    expect(frameBox.getAttribute("role")).toBeNull();
    act(() => { frameBox.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
    expect(steer.input).not.toHaveBeenCalled();
    act(() => bar.querySelector<HTMLButtonElement>("[data-testid=steer-takeover]")!.click());
    expect(steer.takeover).toHaveBeenCalledWith("n2", true);
    act(() => bar.querySelector<HTMLButtonElement>("[data-testid=steer-open]")!.click());
    expect(steer.input).toHaveBeenCalledWith("n2", { type: "activate" });
  });
  it("says Show app when the app is unknown, and You're in control with Hand back once taken over", () => {
    const steer = steerStub();
    mount([mac({ lastActivityAt: NOW, computer: { takenOver: true, app: null } })], { steer });
    const bar = host.querySelector("[data-testid=steer-bar]")!;
    expect(bar.textContent).toContain("You’re in control");
    expect(bar.querySelector("[data-testid=steer-open]")?.textContent).toBe("Show app");
    act(() => bar.querySelector<HTMLButtonElement>("[data-testid=steer-handback]")!.click());
    expect(steer.takeover).toHaveBeenCalledWith("n2", false);
  });
  it("still draws the real mouse pointer and the agent pointer with the step's words", () => {
    const store = new FrameStore(); store.put(frame("n2"));
    mount([mac({ lastActivityAt: NOW, activity: act1({ kind: "computer", tool: "computer.click", title: "Clicking “Send” in Mail" }) })], { store, steer: steerStub() });
    expect(host.querySelector("[data-testid=user-cursor]")).not.toBeNull();
    expect(host.querySelector("[data-testid=agent-cursor] .lv-cursor-tag")?.textContent).toBe("Clicking “Send” in Mail");
  });
  it("a computer row has the same two actions and says when it is yours", () => {
    const steer = steerStub();
    mount([tab(1, { lastActivityAt: NOW }), mac({ computer: { takenOver: true, app: "Mail" } })], { steer });
    const row = host.querySelector("[data-testid=screen-row][data-device=n2]")!;
    expect(row.querySelector("[data-testid=steer-open]")?.textContent).toBe("Show Mail");
    expect(row.querySelector("[data-testid=steer-handback]")).not.toBeNull();
    expect(row.querySelector(".lv-row-meta")?.textContent).toContain("You’re in control");
  });
});

describe("the phone pager", () => {
  it("lists every screen in the picker, newest first, one tile per page", () => {
    mount([tab(3), tab(1), tab(2), tab(4)], { st: state({ pager: true }) });
    const tabs = [...host.querySelectorAll<HTMLElement>("[role=tab]")];
    expect(tabs.map((t) => t.getAttribute("aria-label"))).toEqual(["Show Chrome — Page 1", "Show Chrome — Page 2", "Show Chrome — Page 3", "Show Chrome — Page 4"]);
    expect(host.querySelector(".lv-pager-chips")).not.toBeNull();   // more than three: a scrolling chip row
    expect(host.querySelectorAll("[role=tabpanel]")).toHaveLength(4);
  });
  it("up to three screens use the segmented control", () => {
    mount([tab(2), tab(1)], { st: state({ pager: true }) });
    expect(host.querySelector(".seg.lv-pager-seg")).not.toBeNull();
  });
});
