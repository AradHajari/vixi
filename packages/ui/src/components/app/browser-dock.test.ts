import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n/provider";
import messages from "../../../../../apps/app-assets/messages/app/en.json";
import { EMPTY_BROWSER_VIEW, type BrowserTab } from "@hermes/protocol";

vi.mock("./app-root", () => ({ useApp: () => ({ client: { browserInput: async () => ({}) }, toast: () => {} }) }));
vi.mock("./browser-cursor", () => ({ BrowserCursor: () => null }));

const { BrowserDock } = await import("./browser-dock");
const { dockOpen } = await import("../../lib/browser-dock");

const tab = (over: Partial<BrowserTab> = {}): BrowserTab => ({
  id: "t1", title: "Airline", url: "https://air.example/login", active: true, loading: false, openedBy: "agent", handoff: null, busy: false, lastActivityAt: 0, ...over,
});

function render(t: BrowserTab | null, streaming = false) {
  const tabs = t ? [t] : [];
  return renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages, children: createElement(BrowserDock, {
    view: { ...EMPTY_BROWSER_VIEW, state: "ready", tabs }, frames: {}, tabs, shown: tabs, front: t, streaming,
    onPick: () => {}, onDismiss: () => {}, onDone: () => {},
  }) }));
}

function renderEmpty(starting: boolean) {
  return renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages, children: createElement(BrowserDock, {
    view: EMPTY_BROWSER_VIEW, frames: {}, tabs: [], shown: [], front: null, streaming: true, starting,
    onPick: () => {}, onDismiss: () => {}, onDone: () => {},
  }) }));
}

describe("BrowserDock", () => {
  it("shows a start-up spinner, not 'isn't open', while the cloud browser is starting", () => {
    const html = renderEmpty(true);
    expect(html).toContain("browser-starting");
    expect(html).toContain("Starting Vixi’s browser");
    expect(html).not.toContain("browser-empty");
  });
  it("says the browser is closed only when nothing is starting", () => {
    const html = renderEmpty(false);
    expect(html).toContain("browser-empty");
    expect(html).not.toContain("browser-starting");
  });
  it("shows the handoff request and lets the user drive the page", () => {
    const html = render(tab({ handoff: { message: "Please sign in to the airline", at: 1 } }));
    expect(html).toContain("Vixi needs you");
    expect(html).toContain("Please sign in to the airline");
    expect(html).toContain(">Done<");
    expect(html).toContain('data-interactive="true"');
  });
  it("is read-only while the agent is working in the tab", () => {
    const html = render(tab({ busy: true }), true);
    expect(html).toContain("Vixi is working here");
    expect(html).toContain('data-interactive="false"');
    expect(html).not.toContain("browser-handoff");
  });
  it("labels a finished tab as the user's to use, and it takes their input", () => {
    const html = render(tab());
    expect(html).toContain("Yours to use");
    expect(html).not.toContain(">Finished<");
    expect(html).toContain('data-interactive="true"');
  });
});

describe("dockOpen", () => {
  it("opens at the first browser tool (starting), not only at the first tab", () => {
    expect(dockOpen("auto", 0, true)).toBe(true);
    expect(dockOpen("auto", 0)).toBe(false);
    expect(dockOpen("auto", 2)).toBe(true);
  });
  it("honours the user's choice over starting", () => {
    expect(dockOpen("closed", 3, true)).toBe(false);
    expect(dockOpen("open", 0)).toBe(true);
  });
});
