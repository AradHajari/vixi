import { describe, expect, it } from "vitest";
import { TOKENS_KEY } from "@hermes/client";
import { fakeIpc } from "./fake-ipc";
import { keychainStore, tauriHost } from "./host-tauri";
import type { AppInfo } from "./ipc";
import { parseWindowBoot, toOpenMap } from "./window-boot";

const info: AppInfo = {
  version: "0.1.0", env: "staging", apiUrl: "https://api-staging.vixi.example", edgeUrl: "https://edge-staging.vixi.example", webUrl: "https://www-staging.vixi.example",
  os: "macos", deviceName: "Test Mac", tray: true, updatesConfigured: false, nodeBundled: true, nativeApproval: true, logDir: "/tmp",
};
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("window boot", () => {
  it("the first window has no boot: default start, saved sidebar preference", () => {
    expect(parseWindowBoot("")).toEqual({ label: "main", secondary: false, sidebar: null, path: null });
    expect(parseWindowBoot("?win=main")).toMatchObject({ secondary: false });
    expect(parseWindowBoot("?win=../../x&chat=1")).toMatchObject({ secondary: false, path: null }); // only win-N labels
  });
  it("a chat window starts on its chat, closed sidebar", () => {
    expect(parseWindowBoot("?win=win-3&sb=0&chat=abc-123")).toEqual({ label: "win-3", secondary: true, sidebar: false, path: "/app?s=abc-123" });
    expect(parseWindowBoot("?win=win-3&sb=1&chat=a%20b&helper=run1%3Am2").path).toBe("/app?s=a+b&helper=run1%3Am2");
    expect(parseWindowBoot("?win=win-4&sb=0")).toMatchObject({ path: "/app", sidebar: false });
  });
  it("a helper without a chat is ignored", () => {
    expect(parseWindowBoot("?win=win-2&helper=r:m").path).toBe("/app");
  });
  it("maps the shell's list to chat -> window", () => {
    expect([...toOpenMap([{ chat: "a", label: "main" }, { chat: "b|r:m", label: "win-2" }, { nope: 1 }])]).toEqual([["a", "main"], ["b|r:m", "win-2"]]);
    expect(toOpenMap(null).size).toBe(0);
  });
});

describe("host.windows", () => {
  it("exposes this window and mirrors the shell's open-chat list live", async () => {
    const { ipc, emit, calls } = fakeIpc({ chat_windows: () => [{ chat: "c1", label: "main" }] });
    const h = tauriHost(ipc, info, { boot: parseWindowBoot("?win=win-2&sb=0&chat=c2") });
    expect(h.windows).toMatchObject({ label: "win-2", secondary: true, initialSidebar: false });
    const seen: string[][] = [];
    const off = h.windows!.onChange((m) => seen.push([...m.keys()]));
    await tick();
    expect(seen.at(-1)).toEqual(["c1"]);
    emit("chat-windows", [{ chat: "c1", label: "main" }, { chat: "c2", label: "win-2" }]);
    expect(seen.at(-1)).toEqual(["c1", "c2"]);
    off();
    emit("chat-windows", []);
    expect(seen.at(-1)).toEqual(["c1", "c2"]); // unsubscribed
    expect(calls.filter((c) => c.cmd === "chat_windows")).toHaveLength(1); // one listener and one fetch, however many subscribers
    h.dispose();
  });

  it("opens, reports its chat and tells a conflicting window's label", async () => {
    const { ipc, calls } = fakeIpc({ open_chat_window: () => "win-5", window_set_chat: (a) => (a.chatId === "taken" ? "main" : null), window_set_sidebar: () => undefined, chat_windows: () => [] });
    const w = tauriHost(ipc, info).windows!;
    await w.open("c9", "r:m");
    expect(calls.find((c) => c.cmd === "open_chat_window")!.args).toEqual({ chatId: "c9", helper: "r:m" });
    expect(await w.setChat("c9", null, "Trip plan")).toBeNull();
    expect(await w.setChat("taken", null, "x")).toBe("main");
    w.setSidebar(true);
    expect(calls.find((c) => c.cmd === "window_set_sidebar")!.args).toEqual({ open: true });
  });

  it("a notification carries the chat it is about, so the shell can skip the chat in the focused window", async () => {
    const { ipc, calls } = fakeIpc({ notify: () => undefined });
    await tauriHost(ipc, info).notify!({ title: "Vixi AI", body: "done", path: "/app?s=chat-7" });
    expect(calls[0]!.args).toEqual({ title: "Vixi AI", body: "done", chatId: "chat-7" });
  });
});

describe("token reads in several windows", () => {
  it("never cache the session tokens: another window may have rotated them", async () => {
    let stored = "t1";
    const { ipc, calls } = fakeIpc({ secret_get: () => stored });
    const store = keychainStore(ipc, "hermes.");
    expect(await store.get(TOKENS_KEY)).toBe("t1");
    stored = "t2"; // another window refreshed
    expect(await store.get(TOKENS_KEY)).toBe("t2");
    expect(calls.filter((c) => c.cmd === "secret_get")).toHaveLength(2);
    // Other keys (the device key) are still read once.
    await store.get("device"); await store.get("device");
    expect(calls.filter((c) => c.cmd === "secret_get")).toHaveLength(3);
  });
});
