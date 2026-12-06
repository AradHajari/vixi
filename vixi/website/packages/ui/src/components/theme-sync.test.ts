// @vitest-environment happy-dom
// The live light/dark listener (ui.tsx startThemeSync / useThemeSync): the OS appearance, another tab and a re-render
// that restores the server default all land on <html data-theme>, before sign-in as much as inside the app.
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTheme, startThemeSync } from "./ui";
import { VixiShell } from "../shell/shell";
import { webHost } from "../platform/host";

/** A controllable `matchMedia`: the OS scheme and reduced motion, with real change events. */
function fakeMedia() {
  const state = { dark: false, reduce: false };
  const lists = new Map<string, EventTarget & { media: string; readonly matches: boolean }>();
  const listeners = { add: 0, remove: 0 };
  const mm = (q: string) => {
    let l = lists.get(q);
    if (!l) {
      const t = new EventTarget();
      const add = t.addEventListener.bind(t), remove = t.removeEventListener.bind(t);
      l = Object.defineProperties(t, {
        media: { value: q },
        matches: { get: () => (q.includes("dark") ? state.dark : q.includes("reduced-motion") ? state.reduce : false) },
        addEventListener: { value: (...a: Parameters<EventTarget["addEventListener"]>) => { listeners.add++; add(...a); } },
        removeEventListener: { value: (...a: Parameters<EventTarget["removeEventListener"]>) => { listeners.remove++; remove(...a); } },
      }) as EventTarget & { media: string; readonly matches: boolean };
      lists.set(q, l);
    }
    return l;
  };
  const setDark = (d: boolean) => { state.dark = d; lists.get("(prefers-color-scheme: dark)")?.dispatchEvent(new Event("change")); };
  return { mm, state, setDark, listeners };
}

/** Node 25+ has its own global localStorage (undefined without --localstorage-file) that shadows happy-dom's: a plain one. */
function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => { m.delete(k); },
    setItem: (k, v) => { m.set(k, String(v)); },
  };
}

const html = () => document.documentElement;
const flush = () => new Promise((r) => setTimeout(r, 0)); // MutationObserver callbacks
let media: ReturnType<typeof fakeMedia>;
let releases: Array<() => void> = [];
const start = () => { const r = startThemeSync(); releases.push(r); return r; };

beforeEach(() => {
  media = fakeMedia();
  vi.stubGlobal("matchMedia", media.mm);
  vi.stubGlobal("localStorage", memoryStorage());
  html().dataset.theme = "light";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});
afterEach(() => {
  releases.forEach((r) => r());
  releases = [];
  delete (document as { startViewTransition?: unknown }).startViewTransition;
  vi.unstubAllGlobals();
});

describe("startThemeSync", () => {
  it("follows a live OS light/dark switch while the preference is System (nothing saved)", () => {
    start();
    expect(html().dataset.theme).toBe("light");
    media.setDark(true);
    expect(html().dataset.theme).toBe("dark");
    expect(document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content).toBe("dark");
    expect(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.content).toBe("#000000");
    media.setDark(false);
    expect(html().dataset.theme).toBe("light");
  });

  it("puts the resolved theme on at once when it starts (the boot script's value may be stale)", () => {
    media.state.dark = true;
    start();
    expect(html().dataset.theme).toBe("dark");
  });

  it("keeps an explicit choice when the OS switches", () => {
    localStorage.setItem("hermes:theme", "light");
    start();
    media.setDark(true);
    expect(html().dataset.theme).toBe("light");
  });

  it("picks up a choice made in another tab", () => {
    start();
    localStorage.setItem("hermes:theme", "dark");
    dispatchEvent(new StorageEvent("storage", { key: "hermes:theme", newValue: "dark" }));
    expect(html().dataset.theme).toBe("dark");
  });

  it("puts the theme back when a re-render restores the server default", async () => {
    media.state.dark = true;
    start();
    html().dataset.theme = "light"; // what React writes back from <html data-theme="light">
    await flush();
    expect(html().dataset.theme).toBe("dark");
  });

  it("shares one set of listeners between every root that holds it, and stops with the last release", () => {
    const a = start(), b = start();
    expect(media.listeners.add).toBe(1);
    a();
    media.setDark(true);
    expect(html().dataset.theme).toBe("dark"); // the other root still holds it
    a(); // a second release of the same holder is a no-op
    media.setDark(false);
    expect(html().dataset.theme).toBe("light");
    b();
    expect(media.listeners.remove).toBe(1);
    media.setDark(true);
    expect(html().dataset.theme).toBe("light"); // nobody listens any more
  });
});

describe("the switch cross-fades (root view transition), never under reduced motion", () => {
  const withTransitions = () => {
    const vt = vi.fn((update: () => void) => { update(); return {}; });
    (document as { startViewTransition?: unknown }).startViewTransition = vt;
    return vt;
  };

  it("fades a live OS switch, but not the silent correction when it starts", () => {
    const vt = withTransitions();
    media.state.dark = true;
    start();
    expect(vt).not.toHaveBeenCalled();
    expect(html().dataset.theme).toBe("dark");
    media.setDark(false);
    expect(vt).toHaveBeenCalledTimes(1);
    expect(html().dataset.theme).toBe("light");
    media.setDark(false); // no change: no transition
    expect(vt).toHaveBeenCalledTimes(1);
  });

  it("fades the toggle / Settings choice too", () => {
    const vt = withTransitions();
    applyTheme("dark");
    expect(vt).toHaveBeenCalledTimes(1);
    expect(html().dataset.theme).toBe("dark");
    expect(localStorage.getItem("hermes:theme")).toBe("dark");
  });

  it("switches instantly under reduced motion, in a hidden page, and without view transitions", () => {
    const vt = withTransitions();
    start();
    media.state.reduce = true;
    media.setDark(true);
    expect(vt).not.toHaveBeenCalled();
    expect(html().dataset.theme).toBe("dark");
    media.state.reduce = false;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    media.setDark(false);
    expect(vt).not.toHaveBeenCalled();
    expect(html().dataset.theme).toBe("light");
    delete (document as { startViewTransition?: unknown }).startViewTransition;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    media.setDark(true);
    expect(html().dataset.theme).toBe("dark");
  });
});

describe("before sign-in (the bug: only AppRoot listened)", () => {
  it("the installed apps' sign-in screen (VixiShell /signin, outside AppRoot) follows a live OS switch", async () => {
    history.replaceState(null, "", "/signin");
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {}))); // the form's feature lookup: no network in a unit test
    const el = document.createElement("div");
    document.body.appendChild(el);
    const root = createRoot(el);
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await act(async () => { root.render(createElement(VixiShell, { host: webHost(), loadMessages: async () => ({}), locale: "en" })); });
    await act(async () => { await flush(); });
    expect(el.querySelector("main#main")).not.toBeNull(); // the AuthFrame, not the app
    expect(el.querySelector(".app-shell")).toBeNull();
    expect(html().dataset.theme).toBe("light");
    await act(async () => { media.setDark(true); });
    expect(html().dataset.theme).toBe("dark");
    await act(async () => { media.setDark(false); });
    expect(html().dataset.theme).toBe("light");
    await act(async () => { root.unmount(); });
    el.remove();
  });
});
