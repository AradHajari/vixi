import { describe, expect, it } from "vitest";
import type { ComputerNode, Session } from "@hermes/client";
import type { ScreenDevice } from "@hermes/protocol";
import { COMPUTER_LINGER_MS, MAX_LIVE_SCREENS, expandedScreen, liveScreens, screenActivityAt, sortLiveScreens } from "./devices-ui";
import {
  CURSOR_BACK_MS, CURSOR_FADE_MS, CURSOR_STILL_MS, cursorNextChange, cursorView, mouseKind, mouseKindOfVerb, restPoint,
  DEFAULT_LIST_PREFS, EMPTY_SELECTION, activeBrowserScreen, cursorAction, cursorLabel, isBrowserScreen, keyInput, runningBrowserCall, steerFraction, verbAction, viewportToFrame, wheelScroll, FRAME_STALE_MS, deviceCounts, deviceOptions, filterByDevice, frameFreshness, groupByDevice, makeDefault, mergeFiltered, orderedSelection, osKind,
  parseListPrefs, pickableComputers, pointPct, removedOrigin, resolveLiveDevice, runningComputerCall, sessionDeviceRefs, tileState, toggleDevice, watchedDevices,
} from "./devices-ui";

const dev = (id: string, name: string, over: Partial<NonNullable<Session["devices"]>[number]> = {}) => ({ id, name, os: "macos", online: true, state: "connected" as const, isDefault: false, lastUsedAt: null, ...over });
const chat = (id: string, at: number, over: Partial<Session> = {}): Session => ({ id, title: id, last_active: at, ...over });
const screen = (deviceId: string, over: Partial<ScreenDevice> = {}): ScreenDevice => ({ deviceId, name: deviceId, os: "macos", online: true, canView: true, sessions: [], activity: null, lastActivityAt: null, ...over });
const activity = (over: Partial<NonNullable<ScreenDevice["activity"]>> = {}): NonNullable<ScreenDevice["activity"]> => ({ sessionId: "s1", callId: "c1", tool: "computer.click", kind: "computer", title: "Clicking", detail: null, app: null, state: "running", startedAt: 1, endedAt: null, ...over });

const list: Session[] = [
  chat("a", 300, { devices: [dev("mac", "MacBook", { isDefault: true }), dev("pc", "Tower", { os: "windows", online: false, state: "disconnected" })] }),
  chat("b", 200, { origin: { kind: "node", deviceId: "mac", name: "MacBook", os: "macos", online: true } }),
  chat("c", 100, { origin: { kind: "cloud", deviceId: null, name: "Vixi cloud", os: null } }),
  chat("d", 400),
];

describe("which devices a chat used", () => {
  it("reads the row's devices, else its node origin, else none (cloud)", () => {
    expect(sessionDeviceRefs(list[0]!).map((d) => [d.id, d.state, d.isDefault])).toEqual([["mac", "connected", true], ["pc", "disconnected", false]]);
    expect(sessionDeviceRefs(list[1]!)).toEqual([{ id: "mac", name: "MacBook", os: "macos", online: true, state: "connected", isDefault: true }]);
    expect(sessionDeviceRefs(list[2]!)).toEqual([]);
    expect(sessionDeviceRefs(list[3]!)).toEqual([]);
  });
  it("names the OS family from whatever the server sends", () => {
    expect([osKind("darwin"), osKind("macOS 15"), osKind("Windows 11"), osKind("ubuntu"), osKind(null), osKind("plan9")]).toEqual(["macos", "macos", "windows", "linux", "other", "other"]);
  });
});

describe("sidebar device filter", () => {
  it("filters by device id, cloud (no device) or all", () => {
    expect(filterByDevice(list, "all")).toBe(list);
    expect(filterByDevice(list, "cloud").map((s) => s.id)).toEqual(["c", "d"]);
    expect(filterByDevice(list, "mac").map((s) => s.id)).toEqual(["a", "b"]);
    expect(filterByDevice(list, "pc").map((s) => s.id)).toEqual(["a"]);   // a device the chat used, connected or not
    expect(filterByDevice(list, "gone")).toEqual([]);
  });
  it("counts every device any chat used (newest use first), cloud chats and all", () => {
    const c = deviceCounts(list);
    expect(c.all).toBe(4);
    expect(c.cloud).toBe(2);
    expect(c.devices).toEqual([{ id: "mac", name: "MacBook", os: "macos", count: 2, online: true }, { id: "pc", name: "Tower", os: "windows", count: 1, online: false }]);
    expect(deviceCounts([])).toEqual({ all: 0, cloud: 0, devices: [] });
  });
  it("offers every paired computer, also one whose chats are not in the loaded rows; counts only when the list is whole", () => {
    const computers = [{ id: "studio", name: "Studio", os: "macos", online: false }, { id: "mac", name: "MacBook", os: "macos", online: true }];
    const whole = deviceOptions(computers, deviceCounts(list).devices, true);
    expect(whole.map((d) => [d.id, d.count])).toEqual([["studio", 0], ["mac", 2], ["pc", 1]]);
    const partial = deviceOptions(computers, deviceCounts(list).devices, false);
    expect(partial.every((d) => d.count === null)).toBe(true);
    expect(deviceOptions(null, deviceCounts(list).devices, true).map((d) => d.id)).toEqual(["mac", "pc"]);
  });
  it("a device filter shows the server's rows for it, with the loaded rows' live state on top and newer local chats kept", () => {
    const server: Session[] = [chat("old", 50, { devices: [dev("mac", "MacBook")] }), chat("a", 300, { devices: [dev("mac", "MacBook")], run_state: "idle" })];
    const loaded: Session[] = [{ ...list[0]!, run_state: "running", preview: "live" }, list[1]!, list[2]!];
    const out = mergeFiltered(server, loaded, "mac");
    expect(out.map((s) => s.id)).toEqual(["a", "b", "old"]);            // newest first; "old" only the server knew
    expect(out[0]).toMatchObject({ run_state: "running", preview: "live" }); // the loaded row wins by id
    expect(mergeFiltered(null, loaded, "mac").map((s) => s.id)).toEqual(["a", "b"]);
    expect(mergeFiltered(server, loaded, "all")).toEqual(loaded);
  });
  it("remembers the view per person and survives bad storage", () => {
    expect(parseListPrefs(null)).toEqual(DEFAULT_LIST_PREFS);
    expect(parseListPrefs("{")).toEqual(DEFAULT_LIST_PREFS);
    expect(parseListPrefs(JSON.stringify({ filter: "mac", group: "device" }))).toEqual({ filter: "mac", group: "device" });
    expect(parseListPrefs(JSON.stringify({ filter: "", group: "nope" }))).toEqual({ filter: "all", group: "date" });
  });
});

describe("group by device", () => {
  it("groups newest first, lists a chat under every computer it used, and puts device-less chats under cloud", () => {
    const g = groupByDevice(list, "Vixi cloud");
    expect(g.map((x) => [x.key, x.label, x.cloud, x.items.map((s) => s.id)])).toEqual([
      ["cloud", "Vixi cloud", true, ["d", "c"]],
      ["mac", "MacBook", false, ["a", "b"]],
      ["pc", "Tower", false, ["a"]],
    ]);
    expect(groupByDevice([], "Vixi cloud")).toEqual([]);
  });
});

describe("device picker selection", () => {
  it("toggleDevice connects (first one becomes the default), disconnects, and moves the default on", () => {
    const one = toggleDevice(EMPTY_SELECTION, "a", true);
    expect(one).toEqual({ connected: ["a"], defaultId: "a" });
    const two = toggleDevice(one, "b", true);
    expect(two).toEqual({ connected: ["a", "b"], defaultId: "a" });
    expect(toggleDevice(two, "b", true)).toBe(two);                                   // already connected: nothing changes
    expect(toggleDevice(two, "a", false)).toEqual({ connected: ["b"], defaultId: "b" }); // the default left: the next one takes over
    expect(toggleDevice(two, "b", false)).toEqual({ connected: ["a"], defaultId: "a" });
    expect(toggleDevice(one, "a", false)).toEqual({ connected: [], defaultId: null });
    expect(toggleDevice(one, "zz", false)).toEqual(one);
  });
  it("makeDefault connects if needed; the default is listed first", () => {
    const sel = { connected: ["a", "b"], defaultId: "a" };
    expect(makeDefault(sel, "b")).toEqual({ connected: ["a", "b"], defaultId: "b" });
    expect(makeDefault(sel, "c")).toEqual({ connected: ["a", "b", "c"], defaultId: "c" });
    expect(orderedSelection(makeDefault(sel, "b"))).toEqual(["b", "a"]);
    expect(orderedSelection({ connected: ["a", "b"], defaultId: "gone" })).toEqual(["a", "b"]);
  });
  it("lists machines only (no paired browsers), online first, then by name", () => {
    const n = (id: string, over: Partial<ComputerNode>): ComputerNode => ({ id, name: id, os: "macos", online: true, last_seen: null, caps: [], ...over });
    const out = pickableComputers([n("z", { online: false }), n("chrome", { os: "chrome", computer: false }), n("b", {}), n("a", { computer: true })]);
    expect(out.map((c) => c.id)).toEqual(["a", "b", "z"]);
    expect(pickableComputers(null)).toEqual([]);
  });
});

describe("live tiles", () => {
  it("tileState: offline, loading (a placeholder), unsupported, live or idle", () => {
    expect(tileState(screen("a", { online: false }))).toBe("offline");
    expect(tileState(screen("a", { canView: false }))).toBe("unsupported");
    expect(tileState(screen("a", { activity: activity() }))).toBe("live");
    expect(tileState(screen("a", { activity: activity({ state: "done", endedAt: 2 }) }))).toBe("idle");
    expect(tileState(screen("a"))).toBe("idle");
    // A placeholder for a device the view has not listed yet never claims "can't show its screen".
    expect(tileState(screen("a", { canView: false }), { placeholder: true })).toBe("loading");
    expect(tileState(screen("a", { canView: false, online: false }), { placeholder: true })).toBe("offline");
  });
  it("watchedDevices: only tiles on screen get frames", () => {
    const devices = [screen("a"), screen("b"), screen("c", { online: false }), screen("d", { canView: false })];
    expect(watchedDevices({ open: false, devices, focus: null, pager: false, page: null })).toEqual([]);
    expect(watchedDevices({ open: true, devices, focus: null, pager: false, page: null })).toEqual(["a", "b"]);   // the grid
    expect(watchedDevices({ open: true, devices, focus: "b", pager: false, page: null })).toEqual(["b"]);        // focused
    expect(watchedDevices({ open: true, devices, focus: "c", pager: false, page: null })).toEqual([]);           // offline: nothing to ask for
    expect(watchedDevices({ open: true, devices, focus: "a", pager: true, page: "b" })).toEqual(["b"]);          // phone: the page shown
    expect(watchedDevices({ open: true, devices, focus: null, pager: true, page: null })).toEqual([]);
  });
  it("a picture is only live while frames keep arriving", () => {
    expect(frameFreshness({ receivedAt: null, now: 10_000, stream: "connected" })).toBe("fresh"); // no picture yet: nothing to dim
    expect(frameFreshness({ receivedAt: 9_000, now: 10_000, stream: "connected" })).toBe("fresh");
    expect(frameFreshness({ receivedAt: 10_000 - FRAME_STALE_MS - 1, now: 10_000, stream: "connected" })).toBe("stale");
    expect(frameFreshness({ receivedAt: 9_900, now: 10_000, stream: "reconnecting" })).toBe("reconnecting");
    expect(frameFreshness({ receivedAt: 1_000, now: 10_000, stream: "idle" })).toBe("stale");
  });
  it("pointPct places a frame-pixel point as percentages, clamped", () => {
    expect(pointPct({ x: 50, y: 25 }, { w: 200, h: 100 })).toEqual({ left: "25%", top: "25%" });
    expect(pointPct({ x: 500, y: -5 }, { w: 200, h: 100 })).toEqual({ left: "100%", top: "0%" });
    expect(pointPct(null, { w: 200, h: 100 })).toBeNull();
    expect(pointPct({ x: 1, y: 1 }, { w: 0, h: 100 })).toBeNull();
  });
  it("runningComputerCall finds the newest running computer step of the live turn", () => {
    const tool = (id: string, status: string, node?: string) => ({ id, name: "computer_use", status, args: node ? { node } : {} });
    expect(runningComputerCall([{ role: "assistant", status: "streaming", tools: [tool("1", "done"), tool("2", "running", "Studio")] }])).toEqual({ id: "2", node: "Studio" });
    expect(runningComputerCall([{ role: "assistant", status: "done", tools: [tool("1", "running")] }])).toBeNull();
    expect(runningComputerCall([{ role: "assistant", status: "streaming", tools: [{ id: "t", name: "terminal", status: "running", args: null }] }])).toBeNull();
  });
});

describe("Watch live picks the device by id or call id, never by a name two computers share", () => {
  const devices = [screen("d1", { name: "MacBook Pro" }), screen("d2", { name: "MacBook Pro", activity: activity({ callId: "c9" }) }), screen("d3", { name: "Studio" })];
  const o = { devices, computers: [{ id: "d1", name: "MacBook Pro" }, { id: "d2", name: "MacBook Pro" }, { id: "d3", name: "Studio", host_name: "studio.local" }], sessionId: "s1", defaultId: "d1" };
  it("an id wins over everything", () => {
    expect(resolveLiveDevice({ id: "d3", name: "MacBook Pro", callId: "c9" }, o)).toBe("d3");
  });
  it("the running step's call id names the screen it runs on", () => {
    expect(resolveLiveDevice({ callId: "c9", name: "MacBook Pro" }, o)).toBe("d2");
  });
  it("a shared name falls to the one computer this chat is working on, not to whichever comes first", () => {
    expect(resolveLiveDevice({ name: "macbook pro" }, o)).toBe("d2");
    expect(resolveLiveDevice({ name: "MacBook Pro" }, { ...o, devices: devices.map((d) => ({ ...d, activity: null })) })).toBe("d1"); // nobody working: the chat's default
  });
  it("a unique name (or host name) is enough", () => {
    expect(resolveLiveDevice({ name: "Studio" }, o)).toBe("d3");
    expect(resolveLiveDevice({ name: "studio.local" }, o)).toBe("d3");
  });
  it("no target: the default; nothing known: null", () => {
    expect(resolveLiveDevice(null, o)).toBe("d1");
    expect(resolveLiveDevice({ name: "nope" }, { devices: [], sessionId: null })).toBeNull();
  });
});

describe("framesWanted (QA #66)", async () => {
  const { framesWanted } = await import("./devices-ui");
  it("asks for frames only during a run or a pinned tile, never hidden; a blurred but visible window keeps them", () => {
    expect(framesWanted({ runActive: true, pinned: false, visible: true })).toBe(true);
    expect(framesWanted({ runActive: false, pinned: false, visible: true })).toBe(false);   // the run ended
    expect(framesWanted({ runActive: false, pinned: true, visible: true })).toBe(true);
    expect(framesWanted({ runActive: true, pinned: true, visible: false })).toBe(false);
  });
});

describe("removedOrigin (a chat whose computer was removed)", () => {
  const origin = { kind: "node" as const, deviceId: "n1", name: "ios-r2-node", os: "macos" as const };
  it("names the removed computer once the device rows are loaded and nothing answers to it", () => {
    expect(removedOrigin(origin, [{ id: "d9", revokedAt: null }], [])).toEqual({ id: "n1", name: "ios-r2-node" });
    expect(removedOrigin(origin, [{ id: "n1", revokedAt: "2026-11-19" }], null)).toEqual({ id: "n1", name: "ios-r2-node" });
  });
  it("is never claimed for a paired computer (offline included), a live node, before loading, or a cloud chat", () => {
    expect(removedOrigin(origin, [{ id: "n1", revokedAt: null }], [])).toBeNull();
    expect(removedOrigin(origin, [], [{ id: "x", node_id: "n1" } as ComputerNode])).toBeNull();
    expect(removedOrigin(origin, null, [])).toBeNull();
    expect(removedOrigin({ kind: "cloud", deviceId: null, name: "Vixi cloud" } as never, [], [])).toBeNull();
    expect(removedOrigin(undefined, [], [])).toBeNull();
  });
});

describe("the agent's hand on a screen (cursor animation and its words)", () => {
  const bro = (tool: string, over: Partial<NonNullable<ScreenDevice["activity"]>> = {}) => activity({ kind: "browser", tool, title: "Clicking “Sign in”", ...over });
  it("computer steps animate as before; nothing animates once the step ended", () => {
    expect([cursorAction(activity({ tool: "computer.click" })), cursorAction(activity({ tool: "computer.type_text" })), cursorAction(activity({ tool: "computer.scroll" })), cursorAction(activity({ tool: "computer.drag" })), cursorAction(activity({ tool: "computer.wait" }))])
      .toEqual(["click", "type", "scroll", "drag", "move"]);
    expect(cursorAction(activity({ state: "done" }))).toBeNull();
    expect(cursorAction(null)).toBeNull();
    expect(cursorAction(activity({ kind: "terminal", tool: "terminal" }))).toBeNull();
  });
  it("browser steps animate too (browser.* and user_browser_*)", () => {
    expect([cursorAction(bro("browser.click")), cursorAction(bro("user_browser_click")), cursorAction(bro("browser.type")), cursorAction(bro("browser.press")), cursorAction(bro("browser.scroll")), cursorAction(bro("browser.drag")),
      cursorAction(bro("browser.navigate")), cursorAction(bro("browser.snapshot")), cursorAction(bro("browser.hover"))]).toEqual(["click", "click", "type", "type", "scroll", "drag", "move", "move", "move"]);
    expect(cursorAction(bro("browser.click", { state: "failed" }))).toBeNull();
  });
  it("the node's own step verb picks the animation", () => {
    expect([verbAction("Clicking"), verbAction("Typing"), verbAction("Scrolling"), verbAction("Dragging"), verbAction("Waiting"), verbAction(null)]).toEqual(["click", "type", "scroll", "drag", "move", null]);
  });
  it("writes the action in words next to the cursor while it runs and while it lingers, plain Vixi between steps", () => {
    expect(cursorLabel("Vixi", bro("browser.click"))).toBe("Vixi · Clicking “Sign in”");
    expect(cursorLabel("Vixi", bro("browser.click", { state: "done", endedAt: 5 }))).toBe("Vixi · Clicking “Sign in”");
    expect(cursorLabel("Vixi", null)).toBe("Vixi");
    expect(cursorLabel("Vixi", activity({ kind: "terminal", tool: "terminal", title: "$ ls" }))).toBe("Vixi");
    expect(cursorLabel("Vixi", bro("browser.click", { title: "" }))).toBe("Vixi");
  });
});

describe("browser screens: mapping and steering", () => {
  it("maps viewport CSS px into frame px (the picture may be smaller than the page)", () => {
    expect(viewportToFrame({ x: 140, y: 60 }, { w: 960, h: 600 }, { w: 480, h: 300 })).toEqual({ x: 70, y: 30 });
    expect(viewportToFrame({ x: 1, y: 1 }, { w: 0, h: 600 }, { w: 480, h: 300 })).toBeNull();
    expect(pointPct({ x: 70, y: 30 }, { w: 480, h: 300 })).toEqual({ left: `${(70 / 480) * 100}%`, top: "10%" });
  });
  it("turns a pointer position in the picture into fractions, and nothing outside it", () => {
    const rect = { left: 100, top: 50, width: 400, height: 200 };
    expect(steerFraction(rect, 300, 150)).toEqual({ fx: 0.5, fy: 0.5 });
    expect(steerFraction(rect, 99, 150)).toBeNull();
    expect(steerFraction(rect, 300, 251)).toBeNull();
    expect(steerFraction({ left: 0, top: 0, width: 0, height: 0 }, 0, 0)).toBeNull();
  });
  it("turns the wheel into px, lines and pages included, within the tool's limit", () => {
    expect(wheelScroll({ deltaX: 0, deltaY: 120 })).toEqual({ dx: 0, dy: 120 });
    expect(wheelScroll({ deltaX: 0, deltaY: 3, deltaMode: 1 })).toEqual({ dx: 0, dy: 48 });
    expect(wheelScroll({ deltaX: 0, deltaY: 100, deltaMode: 2 }).dy).toBe(5000);
  });
  it("sends printable keys as text and named keys and shortcuts as key presses", () => {
    expect(keyInput({ key: "a" })).toEqual({ type: "text", text: "a" });
    expect(keyInput({ key: " " })).toEqual({ type: "text", text: " " });
    expect(keyInput({ key: "Enter" })).toEqual({ type: "key", key: "Enter" });
    expect(keyInput({ key: "Tab", shiftKey: true })).toEqual({ type: "key", key: "Shift+Tab" });
    expect(keyInput({ key: "A", metaKey: true })).toEqual({ type: "key", key: "Meta+a" });
    expect(keyInput({ key: "Shift" })).toBeNull();
    expect(keyInput({ key: "F5", ctrlKey: true })).toBeNull();
  });
  it("tells browser screens from computer screens", () => {
    expect(isBrowserScreen(screen("a"))).toBe(false);
    expect(isBrowserScreen(screen("b", { kind: "browser" }))).toBe(true);
  });
  it("puts the browser Vixi is working in (in this chat) in front", () => {
    const mac = screen("mac", { activity: activity({ tool: "computer.click" }) });
    const chrome = screen("n:browser:chrome", { kind: "browser", activity: activity({ kind: "browser", tool: "browser.click" }) });
    const idle = screen("n:browser:safari", { kind: "browser", activity: activity({ kind: "browser", tool: "browser.click", state: "done", endedAt: 2 }) });
    const other = screen("o:browser:chrome", { kind: "browser", activity: activity({ kind: "browser", tool: "browser.click", sessionId: "s2" }) });
    expect(activeBrowserScreen([mac, idle, other, chrome], "s1")?.deviceId).toBe("n:browser:chrome");
    expect(activeBrowserScreen([mac, idle, other], "s1")).toBeNull();
    // "Watch live" on a running browser step lands on that browser, not the computer
    expect(resolveLiveDevice({ name: null }, { devices: [chrome], sessionId: "s1" })).toBe("n:browser:chrome");
  });
  it("sees a running own-browser step in the live turn", () => {
    const msgs = [{ role: "assistant", status: "streaming", tools: [{ id: "t1", name: "user_browser_click", status: "running" }, { id: "t0", name: "user_browser_tabs", status: "running" }] }];
    expect(runningBrowserCall(msgs)).toEqual({ id: "t1" });
    expect(runningBrowserCall([{ role: "assistant", status: "streaming", tools: [{ id: "t2", name: "browser_navigate", status: "running" }] }])).toBeNull();
    expect(runningBrowserCall([{ role: "assistant", status: "done", tools: [{ id: "t1", name: "user_browser_click", status: "running" }] }])).toBeNull();
  });
});

describe("the Live list order and filter", () => {
  const act = (state: "running" | "done", at: number) => ({ sessionId: "s", callId: "c", tool: "browser.click", kind: "browser" as const, title: "t", detail: null, app: null, state, startedAt: at, endedAt: state === "done" ? at : null });
  const d = (id: string, over: Partial<ScreenDevice> = {}): ScreenDevice => ({ deviceId: id, name: id, os: "x", online: true, canView: true, sessions: [], activity: null, lastActivityAt: null, ...over });
  const NOW = 1_000_000_000;
  it("sorts running first, then newest activity, then name; does not mutate", () => {
    const list = [d("b", { lastActivityAt: 10 }), d("a", { lastActivityAt: 10 }), d("c", { lastActivityAt: 99 }), d("z", { lastActivityAt: 1, activity: act("running", 1) })];
    expect(sortLiveScreens(list).map((x) => x.deviceId)).toEqual(["z", "c", "a", "b"]);
    expect(list.map((x) => x.deviceId)).toEqual(["b", "a", "c", "z"]);
  });
  it("reads the newest of lastActivityAt and the activity's own time", () => {
    expect(screenActivityAt(d("a", { lastActivityAt: 5, activity: act("done", 9) }))).toBe(9);
    expect(screenActivityAt(d("a"))).toBe(0);
  });
  it("lists browser tabs always, a computer while Vixi works on it, a few seconds after, and while its last picture is held", () => {
    const tab = d("t", { kind: "browser", lastActivityAt: 1 });
    const fresh = d("m1", { kind: "computer", lastActivityAt: NOW - COMPUTER_LINGER_MS + 1000 });
    const old = d("m2", { kind: "computer", lastActivityAt: NOW - COMPUTER_LINGER_MS - 1000 });
    const never = d("m3", { kind: "computer" });
    const run = d("m4", { kind: "computer", activity: act("running", NOW) });
    expect(liveScreens([tab, fresh, old, never, run], { now: NOW }).map((x) => x.deviceId)).toEqual(["m4", "m1", "t"]);
    expect(liveScreens([tab, old, never], { now: NOW, keep: (id) => id === "m2" }).map((x) => x.deviceId)).toEqual(["t"]);   // opening it does not keep it
    expect(liveScreens([tab, old, never], { now: NOW, has: (id) => id === "m2" }).map((x) => x.deviceId)).toEqual(["m2", "t"]); // a computer whose last picture is held stays
    expect(liveScreens([old, never], { now: NOW })).toEqual([]);
    expect(liveScreens([old, never], { now: NOW, fallbackAll: true })).toEqual([]);                                         // never a desktop for its own sake
  });
  it("caps what is rendered", () => {
    const many = Array.from({ length: MAX_LIVE_SCREENS + 10 }, (_, i) => d(`t${i}`, { kind: "browser", lastActivityAt: i }));
    expect(liveScreens(many, { now: NOW })).toHaveLength(MAX_LIVE_SCREENS);
  });
  it("the open tile is the person's pick while it is listed, else the newest", () => {
    expect(expandedScreen(["a", "b"], "b")).toBe("b");
    expect(expandedScreen(["a", "b"], "gone")).toBe("a");
    expect(expandedScreen([], null)).toBeNull();
  });
});

describe("the preview cursor's state machine (rest -> glide -> action -> rest -> fade)", () => {
  const F = { w: 960, h: 600, screenW: 1920, screenH: 1200 };           // a 1920 x 1200 screen shown at half size
  const base = { frame: F, stillLabel: "Still working…", workingLabel: "Working…" };
  const act = (over: Record<string, unknown> = {}) => ({ sessionId: "s", callId: "c", tool: "computer.click", kind: "computer" as const, title: "Clicking “Send” in Mail", detail: null, app: "Mail", state: "running" as const, startedAt: 10_000, endedAt: null as number | null, ...over });
  const T = { x: 300, y: 200 };

  it("rests in the bottom-right corner, 24 px of the real screen in from each edge (the arrow's reach included)", () => {
    expect(restPoint(F)).toEqual({ x: 960 - 21, y: 600 - 21 });
    expect(restPoint({ ...F, w: 480, h: 300, viewport: { w: 960, h: 600 } })).toEqual({ x: 480 - 21, y: 300 - 21 });
    expect(restPoint(F, 1).y).toBe(600 - 21 - 17);   // a second agent stacks above the first
  });
  it("a step with no mouse is a status at rest with its words, whatever target the frame has", () => {
    const v = cursorView({ ...base, activity: act({ tool: "browser.text", kind: "browser", title: "Reading the page" }), target: T, now: 10_500 })!;
    expect(v).toMatchObject({ mode: "rest", label: "Reading the page", mouse: null, at: restPoint(F) });
    const typing = cursorView({ ...base, activity: act({ tool: "computer.type_text", title: "Typing in Mail" }), target: T, now: 10_500 })!;
    expect(typing).toMatchObject({ mode: "rest", action: "type" });
  });
  it("a mouse action glides to its target with the action's words, ripple for clicks", () => {
    expect(cursorView({ ...base, activity: act(), target: T, now: 10_100 })).toMatchObject({ mode: "target", at: T, mouse: "click", action: "click", label: "Clicking “Send” in Mail" });
    expect(cursorView({ ...base, activity: act({ tool: "browser.hover", kind: "browser", title: "Hovering over “Menu”" }), target: T, now: 10_100 })).toMatchObject({ mode: "target", mouse: "hover", action: "move" });
    expect(cursorView({ ...base, activity: act({ tool: "browser.drag", kind: "browser", title: "Dragging" }), target: T, now: 10_100 })).toMatchObject({ mode: "target", mouse: "drag", action: "drag" });
    expect(cursorView({ ...base, activity: act({ tool: "browser.click", kind: "browser", title: "Double-clicking “Row”" }), target: T, now: 10_100 })?.mouse).toBe("dblclick");
    expect(cursorView({ ...base, activity: act({ tool: "computer.right_click" }), target: T, now: 10_100 })?.mouse).toBe("rightclick");
  });
  it("without a known target a mouse step shows its words at rest (never a made-up spot)", () => {
    expect(cursorView({ ...base, activity: act(), target: null, now: 10_100 })).toMatchObject({ mode: "rest", label: "Clicking “Send” in Mail" });
  });
  it("goes back to rest CURSOR_BACK_MS after the action, saying 'Working…', and is gone CURSOR_FADE_MS after the step", () => {
    const done = act({ state: "done", endedAt: 11_000 });
    expect(cursorView({ ...base, activity: done, target: T, now: 11_000 + CURSOR_BACK_MS - 1 })?.mode).toBe("target");
    expect(cursorView({ ...base, activity: done, target: T, now: 11_000 + CURSOR_BACK_MS })).toMatchObject({ mode: "rest", label: "Working…", action: null });
    expect(cursorView({ ...base, activity: done, target: T, now: 11_000 + CURSOR_FADE_MS })).not.toBeNull();
    expect(cursorView({ ...base, activity: done, target: T, now: 11_000 + CURSOR_FADE_MS + 1 })).toBeNull();
    // a status step keeps its words until it fades
    const read = act({ tool: "browser.text", kind: "browser", title: "Reading the page", state: "done", endedAt: 11_000 });
    expect(cursorView({ ...base, activity: read, target: null, now: 12_000 })?.label).toBe("Reading the page");
  });
  it("a running step past CURSOR_STILL_MS says 'Still working…' (a wait never does); hidden with no step", () => {
    const read = act({ tool: "browser.text", kind: "browser", title: "Reading the page" });
    expect(cursorView({ ...base, activity: read, target: null, now: 10_000 + CURSOR_STILL_MS - 1 })?.label).toBe("Reading the page");
    expect(cursorView({ ...base, activity: read, target: null, now: 10_000 + CURSOR_STILL_MS })?.label).toBe("Still working…");
    expect(cursorView({ ...base, activity: act({ tool: "browser.wait", kind: "browser", title: "Waiting for the page" }), target: null, now: 99_000 })?.label).toBe("Waiting for the page");
    expect(cursorView({ ...base, activity: null, target: T, now: 10_000 })).toBeNull();
  });
  it("tells a node's own agents apart by verb: busy mouse verb on its point, others at rest, stacked", () => {
    const a = act();
    expect(cursorView({ ...base, activity: a, target: T, now: 10_100, verb: "Double-clicking", busy: true, title: "Double-clicking" })).toMatchObject({ mode: "target", mouse: "dblclick" });
    expect(cursorView({ ...base, activity: a, target: null, now: 10_100, verb: "Typing", busy: true, index: 1, title: "Typing" })).toMatchObject({ mode: "rest", at: restPoint(F, 1), action: "type" });
  });
  it("names the mouse kinds from tools and verbs", () => {
    expect([mouseKind("browser.click", ""), mouseKind("user_browser_click", "Right-clicking"), mouseKind("browser.select", ""), mouseKind("computer.double_click", ""), mouseKind("browser.hover", ""), mouseKind("computer.drag", ""), mouseKind("browser.scroll", ""), mouseKind("browser.type", ""), mouseKind("computer.press_key", "")])
      .toEqual(["click", "rightclick", "click", "dblclick", "hover", "drag", null, null, null]);
    expect([mouseKindOfVerb("Clicking"), mouseKindOfVerb("Double-clicking"), mouseKindOfVerb("Right-clicking"), mouseKindOfVerb("Dragging"), mouseKindOfVerb("Typing"), mouseKindOfVerb("Using the menu"), mouseKindOfVerb(null)])
      .toEqual(["click", "dblclick", "rightclick", "drag", null, null, null]);
  });
  it("schedules the next change: the 'Still working…' mark while running, then the return to rest and the fade", () => {
    expect(cursorNextChange(act(), 10_100)).toBe(CURSOR_STILL_MS - 100);
    expect(cursorNextChange(act({ state: "done", endedAt: 11_000 }), 11_100)).toBe(CURSOR_BACK_MS - 100);
    expect(cursorNextChange(act({ state: "done", endedAt: 11_000 }), 11_700)).toBe(CURSOR_FADE_MS - 700 + 1);
    expect(cursorNextChange(act({ state: "done", endedAt: 11_000 }), 20_000)).toBeNull();
    expect(cursorNextChange(null, 1)).toBeNull();
  });
});
