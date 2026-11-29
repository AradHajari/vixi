// @vitest-environment happy-dom
// The agent's cursor on a browser screen: it rests in the bottom-right corner with the step's words, glides to the frame's agentCursor
// (frame px -> percent) for a mouse action, returns to rest after it and fades (the same model as the in-page cursor); the
// steering bar only appears when you can take over.
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenDevice, ScreenFrame } from "@hermes/protocol";
import { ScreenTile } from "./screen-tile";
import { LiveSteerCtx, type LiveSteer } from "./browser-steer";
import { FrameStore } from "./use-screens";
import { I18nProvider } from "../../i18n/provider";
import en from "../../../../../../apps/app-assets/messages/app/en.json";
import ar from "../../../../../../apps/app-assets/messages/app/ar.json";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.spyOn(console, "error").mockImplementation(() => {});

const activity = (over: Partial<NonNullable<ScreenDevice["activity"]>> = {}): NonNullable<ScreenDevice["activity"]> => ({
  sessionId: "s1", callId: "c1", tool: "browser.click", kind: "browser", title: "Clicking “Sign in”", detail: null, app: null, state: "running", startedAt: Date.now(), endedAt: null, ...over,
});
const device = (over: Partial<ScreenDevice> = {}): ScreenDevice => ({
  deviceId: "n1:browser:chrome", name: "Chrome — Sign in", os: "chrome", online: true, canView: true, sessions: ["s1"], activity: activity(), lastActivityAt: 1, kind: "browser",
  browser: { kind: "chrome", nodeId: "n1", tab: "7", title: "Sign in", url: "https://x.test/login", takenOver: false }, ...over,
});
const frame = (over: Partial<ScreenFrame> = {}): ScreenFrame => ({
  deviceId: "n1:browser:chrome", id: 1, w: 480, h: 300, screenW: 960, screenH: 600, at: Date.now(), data: "/9j/4AAQ", cursor: null, agentCursor: { x: 240, y: 150 }, viewport: { w: 960, h: 600 }, ...over,
});

let host: HTMLDivElement, root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

const wrap = (el: ReturnType<typeof createElement>, locale: "en" | "ar" = "en") => createElement(I18nProvider as never, { locale, messages: locale === "ar" ? ar : en }, el);

function mount(d: ScreenDevice, f: ScreenFrame | null, size: "grid" | "focus" = "focus", steer: LiveSteer | null = null) {
  const store = new FrameStore();
  if (f) store.put(f);
  const tile = createElement(ScreenTile, { device: d, store, size, watched: true });
  act(() => root.render(wrap(steer ? createElement(LiveSteerCtx.Provider, { value: steer }, tile) : tile)));
}

describe("a browser screen's tile", () => {
  it("shows the browser's tab (named after the browser and page), not a computer screen", () => {
    mount(device(), frame());
    expect(host.querySelector("[data-testid=screen-tile]")?.getAttribute("data-kind")).toBe("browser");
    expect(host.querySelector(".lv-tile-name")?.textContent).toBe("Chrome — Sign in");
    expect(host.querySelector(".lv-frame")?.getAttribute("data-source")).toBe("browser");
    expect(host.querySelector("img")?.getAttribute("alt")).toBe("Chrome — Sign in");
  });
  it("a mouse action puts the cursor on the target the frame says and writes the step next to it", () => {
    mount(device(), frame());
    const c = host.querySelector<HTMLElement>("[data-testid=agent-cursor]")!;
    expect(c.style.left).toBe("50%");
    expect(c.style.top).toBe("50%");
    expect(c.getAttribute("data-mode")).toBe("target");
    expect(c.getAttribute("data-action")).toBe("click");
    expect(c.querySelector(".lv-cursor-tag")?.textContent).toBe("Clicking “Sign in”");
  });
  it("moves with the next frame and flips its words above the cursor near the bottom edge", () => {
    const store = new FrameStore();
    store.put(frame());
    act(() => root.render(wrap(createElement(ScreenTile, { device: device(), store, size: "focus", watched: true }))));
    act(() => store.put(frame({ id: 2, agentCursor: { x: 120, y: 290 } })));
    const c = host.querySelector<HTMLElement>("[data-testid=agent-cursor]")!;
    expect(c.style.left).toBe("25%");
    expect(c.getAttribute("data-vside")).toBe("up");
  });
  it("a step with no pointer (reading, typing, scrolling) rests in the bottom-right corner with its words", () => {
    // 480 x 300 picture of a 960 x 600 page: the corner is 24 px + the arrow's reach (18) of the PAGE in from each edge
    mount(device({ activity: activity({ tool: "browser.text", title: "Reading the page" }) }), frame({ agentCursor: null }));
    const c = host.querySelector<HTMLElement>("[data-testid=agent-cursor]")!;
    expect(c.getAttribute("data-mode")).toBe("rest");
    expect(c.hasAttribute("data-rest")).toBe(true);
    expect(c.style.left).toBe("95.625%"); // (480 - 42 * 0.5) / 480
    expect(c.style.top).toBe("93%");      // (300 - 42 * 0.5) / 300
    expect(c.querySelector(".lv-cursor-tag")?.textContent).toBe("Reading the page");
    // typing keeps its dots, still at rest, whatever point the frame carries
    act(() => root.unmount()); root = createRoot(host);
    mount(device({ activity: activity({ tool: "browser.type", title: "Typing in “Email”" }) }), frame({ agentCursor: { x: 100, y: 100 } }));
    const t = host.querySelector<HTMLElement>("[data-testid=agent-cursor]")!;
    expect(t.getAttribute("data-mode")).toBe("rest");
    expect(t.getAttribute("data-action")).toBe("type");
    expect(t.querySelector(".lv-typing")).not.toBeNull();
  });
  it("after a click it is back at rest within ~600 ms, then fades 3 s after the step ended", () => {
    vi.useFakeTimers();
    try {
      const end = Date.now();
      mount(device({ activity: activity({ state: "done", endedAt: end - 200 }) }), frame());
      expect(host.querySelector("[data-testid=agent-cursor]")?.getAttribute("data-mode")).toBe("target"); // 200 ms: still on the button
      act(() => { vi.advanceTimersByTime(450); });
      const c = host.querySelector("[data-testid=agent-cursor]")!;
      expect(c.getAttribute("data-mode")).toBe("rest"); // 650 ms: gone back to the corner
      expect(c.querySelector(".lv-cursor-tag")?.textContent).toBe("Working…");
      expect(c.getAttribute("data-action")).toBeNull();
      act(() => { vi.advanceTimersByTime(2500); });
      expect(host.querySelector("[data-testid=agent-cursor]")).toBeNull(); // 3.15 s: faded
    } finally { vi.useRealTimers(); }
  });
  it("says 'Still working…' once a step has run for 4 s (but a wait keeps saying it waits)", () => {
    vi.useFakeTimers();
    try {
      const store = new FrameStore();
      store.put(frame({ agentCursor: null }));
      act(() => root.render(wrap(createElement(ScreenTile, { device: device({ activity: activity({ tool: "browser.snapshot", title: "Reading the page", startedAt: Date.now() }) }), store, size: "focus", watched: true }))));
      expect(host.querySelector(".lv-cursor-tag")?.textContent).toBe("Reading the page");
      act(() => { vi.advanceTimersByTime(4100); store.put(frame({ id: 2, agentCursor: null })); }); // frames keep arriving: the picture stays fresh
      expect(host.querySelector(".lv-cursor-tag")?.textContent).toBe("Still working…");
      act(() => root.unmount()); root = createRoot(host);
      mount(device({ activity: activity({ tool: "browser.wait", title: "Waiting for the page", startedAt: Date.now() - 9000 }) }), frame({ agentCursor: null }));
      expect(host.querySelector(".lv-cursor-tag")?.textContent).toBe("Waiting for the page");
    } finally { vi.useRealTimers(); }
  });
  it("hidden when no step runs, and no second cursor when the page's own cursor is in the picture", () => {
    mount(device({ activity: null }), frame({ agentCursor: null }));
    expect(host.querySelector("[data-testid=agent-cursor]")).toBeNull();
    act(() => root.unmount()); root = createRoot(host);
    mount(device(), frame({ cursorInFrame: true, agentCursor: null }));
    expect(host.querySelector("[data-testid=agent-cursor]")).toBeNull();
    expect(host.querySelector("[data-testid=tile-activity]")).toBeNull(); // the words are in the picture: only screen readers get them
    expect(host.querySelector("[role=status].sr-only")?.textContent).toBe("Clicking “Sign in”");
  });
  it("offers Take over when you can steer, and the steering bar once it is yours", () => {
    const steer: LiveSteer = { takeover: vi.fn(async () => ({})), input: vi.fn(async () => ({})) };
    mount(device(), frame(), "focus", steer);
    expect(host.querySelector("[data-testid=steer-takeover]")).not.toBeNull();
    expect(host.querySelector(".lv-frame")?.hasAttribute("data-steer")).toBe(false);
    act(() => { host.querySelector<HTMLButtonElement>("[data-testid=steer-takeover]")!.click(); });
    expect(steer.takeover).toHaveBeenCalledWith("n1:browser:chrome", true);
    act(() => root.unmount()); root = createRoot(host);
    mount(device({ browser: { ...device().browser!, takenOver: true } }), frame(), "focus", steer);
    expect(host.querySelector("[data-testid=steer-handback]")).not.toBeNull();
    expect(host.querySelector(".lv-frame")?.hasAttribute("data-steer")).toBe(true);
  });
  it("a click in the picture is sent as fractions of it", () => {
    const steer: LiveSteer = { takeover: vi.fn(async () => ({})), input: vi.fn(async () => ({})) };
    mount(device({ browser: { ...device().browser!, takenOver: true } }), frame(), "focus", steer);
    const img = host.querySelector("img")!;
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 250, right: 400, bottom: 250, x: 0, y: 0, toJSON() {} });
    const surface = host.querySelector(".lv-frame")!;
    act(() => { surface.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 100, clientY: 125 })); });
    expect(steer.input).toHaveBeenCalledWith("n1:browser:chrome", { type: "click", fx: 0.25, fy: 0.5 });
  });
  it("a finger clicks on a short still tap, not when it swipes (the pane scrolls instead)", () => {
    const steer: LiveSteer = { takeover: vi.fn(async () => ({})), input: vi.fn(async () => ({})) };
    mount(device({ browser: { ...device().browser!, takenOver: true } }), frame(), "focus", steer);
    const img = host.querySelector("img")!;
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 250, right: 400, bottom: 250, x: 0, y: 0, toJSON() {} });
    const surface = host.querySelector(".lv-frame")!;
    const touch = (type: string, x: number, y: number) => act(() => { surface.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }), { pointerType: "touch", pointerId: 7 })); });
    touch("pointerdown", 100, 125);
    expect(steer.input).not.toHaveBeenCalled();
    touch("pointerup", 102, 126);
    expect(steer.input).toHaveBeenCalledWith("n1:browser:chrome", { type: "click", fx: 0.255, fy: 0.504 });
    vi.mocked(steer.input).mockClear();
    touch("pointerdown", 100, 125);
    touch("pointerup", 100, 190);
    expect(steer.input).not.toHaveBeenCalled();
  });
  it("a page Vixi left open says so and offers to open it (no stale pill, no takeover needed)", () => {
    const steer: LiveSteer = { takeover: vi.fn(async () => ({})), input: vi.fn(async () => ({})) };
    mount(device({ activity: activity({ state: "done", endedAt: Date.now() - 60_000 }) }), frame(), "focus", steer);
    expect(host.querySelector(".lv-steer-hint")?.textContent).toBe("Vixi left this page open for you.");
    expect(host.querySelector("[data-testid=tile-stale]")).toBeNull();
    act(() => { host.querySelector<HTMLButtonElement>("[data-testid=steer-open]")!.click(); });
    expect(steer.input).toHaveBeenCalledWith("n1:browser:chrome", { type: "activate" });
  });
  it("the steering bar speaks from the dictionary, in the chat's language", () => {
    const steer: LiveSteer = { takeover: vi.fn(async () => ({})), input: vi.fn(async () => ({})) };
    mount(device(), frame(), "focus", steer);
    expect(host.querySelector("[data-testid=steer-takeover]")?.textContent).toBe("Take over");
    expect(host.querySelector(".lv-steer-hint")?.textContent).toBe("Take over to click and type in this browser yourself.");
    act(() => root.unmount()); root = createRoot(host);
    const store = new FrameStore();
    store.put(frame());
    act(() => root.render(wrap(createElement(LiveSteerCtx.Provider, { value: steer }, createElement(ScreenTile, { device: device({ browser: { ...device().browser!, takenOver: true } }), store, size: "focus", watched: true })), "ar")));
    expect(host.querySelector("[data-testid=steer-handback]")?.textContent).toBe("أعد التحكم إلى Vixi");
    expect(host.querySelector(".lv-nav-arrow")).not.toBeNull();
    expect(host.querySelector<HTMLInputElement>(".lv-steer input")?.getAttribute("dir")).toBe("auto");
  });
  it("says the step once: the cursor's words replace the bar over the picture, which stays for screen readers", () => {
    mount(device(), frame());
    expect(host.querySelector("[data-testid=tile-activity]")).toBeNull();
    expect(host.querySelector("[role=status].sr-only")?.textContent).toBe("Clicking “Sign in”");
    act(() => root.unmount()); root = createRoot(host);
    mount(device({ activity: null }), frame({ agentCursor: null }));   // no cursor drawn (nothing runs): the bar carries nothing either
    expect(host.querySelector("[data-testid=agent-cursor]")).toBeNull();
  });
  it("sizes the cursor's words to the room beside it: the side with more room, never past the picture", () => {
    mount(device(), frame({ agentCursor: { x: 450, y: 100 } }));
    const c = host.querySelector<HTMLElement>("[data-testid=agent-cursor]")!;
    expect(c.getAttribute("data-side")).toBe("left");
    expect(c.style.getPropertyValue("--px")).toBe("0.9375");
    expect(c.querySelector(".lv-cursor-tag > .lv-cursor-text")?.textContent).toBe("Clicking “Sign in”");
  });
  it("is view-only in the small grid tile and without a steering channel", () => {
    mount(device(), frame(), "grid", { takeover: vi.fn(), input: vi.fn() } as unknown as LiveSteer);
    expect(host.querySelector("[data-testid=steer-bar]")).toBeNull();
    act(() => root.unmount()); root = createRoot(host);
    mount(device(), frame(), "focus", null);
    expect(host.querySelector("[data-testid=steer-bar]")).toBeNull();
  });
});

describe("a Safari tab in the background", () => {
  const safari = (over: Partial<ScreenDevice> = {}) => device({ deviceId: "n1:browser:safari", name: "Safari — Sign in", os: "safari", browser: { kind: "safari", nodeId: "n1", tab: "1:2", title: "Sign in", url: "https://x.test", takenOver: false }, ...over });
  it("keeps the last picture and says why it is not moving (lv-paused), instead of a stale 'Last seen' badge", () => {
    mount(safari({ paused: "background" }), frame({ deviceId: "n1:browser:safari", paused: "background" }));
    expect(host.querySelector("img")).not.toBeNull();
    const p = host.querySelector(".lv-paused");
    expect(p?.getAttribute("data-reason")).toBe("background");
    expect(p?.textContent).toMatch(/background in Safari.*last view/);
    expect(host.querySelector("[data-testid=tile-stale]")).toBeNull();
  });
  it("shows the caption even before any picture exists, and clears when a live frame arrives", () => {
    const store = new FrameStore();
    act(() => root.render(wrap(createElement(ScreenTile, { device: safari({ paused: "background" }), store, size: "focus", watched: true }))));
    expect(host.querySelector(".lv-paused")).not.toBeNull();
    act(() => store.put(frame({ deviceId: "n1:browser:safari", id: 2 })));
    act(() => root.render(wrap(createElement(ScreenTile, { device: safari(), store, size: "focus", watched: true }))));
    expect(host.querySelector(".lv-paused")).toBeNull();
    expect(host.querySelector("img")).not.toBeNull();
  });
});

describe("Screen Recording missing for the Safari window capture", () => {
  it("says what to allow instead of showing a stale picture or 'Connecting…'", () => {
    mount(device({ error: "screen_recording_denied" }), frame());
    const b = host.querySelector("[data-testid=tile-blocked]");
    expect(b?.getAttribute("data-reason")).toBe("screen_recording_denied");
    expect(b?.textContent).toMatch(/Allow Screen Recording for Vixi AI/);
    expect(host.querySelector("img")).toBeNull();
  });
});
