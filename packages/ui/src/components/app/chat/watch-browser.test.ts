import { createElement, type ReactNode } from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Ctx, OpenLivePaneCtx, showsLiveDock } from "../workspace/context";
import type { WorkspaceApi } from "../workspace/types";

const { useWatchBrowser } = await import("./tools");

type Watch = ReturnType<typeof useWatchBrowser>;
const cloud = (id: string) => ({ id, name: "browser_exec", args: { code: "goto('https://example.com')" } });
const mine = (id: string) => ({ id, name: "user_browser_navigate", args: { url: "https://example.com" } });

function grab(openPane: (() => void) | null, ws: Partial<WorkspaceApi>): Watch {
  let fn: Watch | null = null;
  const Probe = () => { fn = useWatchBrowser(); return null; };
  const wrap = (children: ReactNode) => createElement(Ctx.Provider, { value: ws as WorkspaceApi, children: createElement(OpenLivePaneCtx.Provider, { value: openPane, children }) });
  renderToStaticMarkup(wrap(createElement(Probe)));
  return fn!;
}

describe("Watch on a browser tool card (UX-BFM-6)", () => {
  it("opens the live pane before showing the browser panel while a cloud-browser step runs", () => {
    const order: string[] = [];
    const watch = grab(() => order.push("openPane"), { show: () => { order.push("show"); }, focusCall: vi.fn() });
    watch(true, cloud("c1"));
    expect(order).toEqual(["openPane", "show"]);
  });
  it("a running step in the user's own browser shows the replay: the live pane is never forced open", () => {
    const openPane = vi.fn(); const show = vi.fn();
    grab(openPane, { show, focusCall: vi.fn() })(true, mine("u1"));
    expect(openPane).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledWith("browser");
  });
  it("jumps to the step's frame once the group is done", () => {
    const openPane = vi.fn(); const focusCall = vi.fn();
    grab(openPane, { show: vi.fn(), focusCall })(false, cloud("c9"));
    expect(focusCall).toHaveBeenCalledWith("c9");
    expect(openPane).not.toHaveBeenCalled();
  });
  it("the browser panel falls back to the replay when the live pane has no tab and no turn runs", () => {
    const dock = createElement("i");
    expect(showsLiveDock({ dock, tabs: 1, streaming: false })).toBe(true);    // a tab: the live pane
    expect(showsLiveDock({ dock, tabs: 0, streaming: true })).toBe(true);     // "Opening the browser…" mid-turn
    expect(showsLiveDock({ dock, tabs: 0, streaming: false })).toBe(false);   // nothing live: the replay
    expect(showsLiveDock({ dock: null, tabs: 2, streaming: true })).toBe(false);
    expect(showsLiveDock(null)).toBe(false);
  });
  it("the chat page provides the live browser above the conversation, where the tool cards render", () => {
    // ToolGroup renders inside the conversation <section>; a provider that wraps only <Workspace/> leaves Watch with null.
    const src = readFileSync(new URL("../chat.tsx", import.meta.url), "utf8");
    for (const ctx of ["OpenLivePaneCtx", "LiveBrowserCtx"]) {
      const provider = src.indexOf(`<${ctx}.Provider`);
      expect(provider).toBeGreaterThan(-1);
      expect(provider).toBeLessThan(src.indexOf('data-testid="conversation"'));
      expect(src.indexOf(`</${ctx}.Provider>`)).toBeGreaterThan(src.indexOf("<Workspace />"));
    }
    // the tool cards read only the stable opener, never the per-frame live dock
    expect(src).toContain("<OpenLivePaneCtx.Provider value={browser.openPane}>");
    const tools = readFileSync(new URL("./tools.tsx", import.meta.url), "utf8");
    expect(tools).not.toContain("useLiveBrowser");
  });
});
