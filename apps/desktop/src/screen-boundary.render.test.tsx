/** The shared crash screen (@vixi/ui ScreenBoundary) as the desktop, shell, Capacitor and web app use it. */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import type { CrashReport } from "@vixi/ui/lib/crash-report";
import { ScreenBoundary, type CrashSender } from "@vixi/ui/components/screen-boundary";
import { setHost, getHost } from "@vixi/ui/platform/host";
import en from "../../app-assets/messages/app/en.json";
import de from "../../app-assets/messages/app/de.json";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement;
let logged: string[];
const fail = { on: true };

function Broken() {
  if (fail.on) throw new Error("Rendered more hooks than during the previous render.");
  return <p data-testid="ok">screen works</p>;
}

beforeEach(() => {
  fail.on = true;
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(" ")); });
  host = document.createElement("div");
  document.body.appendChild(host);
  setHost({ ...getHost(), kind: "desktop", platform: "macos", version: "0.9.1", device: { name: "Mac", platform: "desktop" } });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.restoreAllMocks();
});

const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (id: string) => { await act(async () => { q(id)!.click(); }); };
function mount(ui: React.ReactNode, messages: unknown = en) {
  root = createRoot(host);
  act(() => { root!.render(<I18nProvider locale="en" messages={messages as Messages}>{ui}</I18nProvider>); });
}

describe("ScreenBoundary", () => {
  it("shows the friendly crash screen, logs the real stack, and Try again re-mounts only that screen", async () => {
    mount(<><nav data-testid="sidebar">sidebar</nav><ScreenBoundary name="route:/app/devices"><Broken /></ScreenBoundary></>);
    expect(q("crash-screen")?.textContent).toContain("Something went wrong on this screen");
    expect(q("crash-screen")?.getAttribute("data-boundary")).toBe("route:/app/devices");
    expect(q("sidebar")).not.toBeNull(); // the rest of the app is still there
    expect(logged.some((l) => l.includes("[vixi] route:/app/devices crashed: Rendered more hooks") && l.includes("Component stack:"))).toBe(true);
    fail.on = false;
    await click("crash-retry");
    expect(q("ok")).not.toBeNull();
    expect(q("crash-screen")).toBeNull();
  });

  it("offers a full reload once a retry has failed too", async () => {
    mount(<ScreenBoundary name="route:/app/x"><Broken /></ScreenBoundary>);
    await click("crash-retry");
    expect(q("crash-reload")).not.toBeNull();
    expect(q("crash-screen")?.textContent).toContain("Reloading Vixi AI usually does");
  });

  it("Report sends error, stack, component stack, version and platform; a failed send offers Copy details / Email", async () => {
    const sent: CrashReport[] = [];
    const ok: CrashSender = async (r) => { sent.push(r); };
    mount(<ScreenBoundary name="route:/app/devices" send={ok}><Broken /></ScreenBoundary>);
    await click("crash-report");
    expect(q("crash-report-sent")).not.toBeNull();
    expect(sent).toHaveLength(1);
    const { note, env } = sent[0]!.payload;
    expect(note).toMatch(/^Screen crashed \(route:\/app\/devices\): Rendered more hooks/);
    expect(note).toContain("Stack:");
    expect(note).toContain("Component stack:");
    expect(note).toContain("Broken");
    expect(env).toMatchObject({ appVersion: "0.9.1", shell: "desktop", platform: "desktop" });

    act(() => root!.unmount());
    const down: CrashSender = async () => { throw new TypeError("Load failed"); };
    mount(<ScreenBoundary name="app" variant="app" send={down}><Broken /></ScreenBoundary>);
    expect(q("crash-screen")?.textContent).toContain("Something went wrong");
    await click("crash-report");
    expect(q("crash-report-failed")?.textContent).toContain("Copy details");
    expect(q("crash-report-failed")?.querySelector("a")?.getAttribute("href")).toMatch(/^mailto:support@tavix\.dev/);
  });

  it("Email instead goes through the host's openExternal in the installed app (WKWebView ignores a plain mailto link)", async () => {
    const opened: string[] = [];
    setHost({ ...getHost(), kind: "desktop", openExternal: async (u: string) => { opened.push(u); } });
    const down: CrashSender = async () => { throw new TypeError("Load failed"); };
    mount(<ScreenBoundary name="route:/app/devices" send={down}><Broken /></ScreenBoundary>);
    await click("crash-report");
    const a = q("crash-email") as HTMLAnchorElement;
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => { a.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatch(/^mailto:support@tavix\.dev\?subject=/);
    expect(decodeURIComponent(opened[0]!)).toContain("Rendered more hooks");
  });

  it("a route change clears the crash; an overlay with fallback={null} degrades to nothing", async () => {
    let go: (p: string) => void = () => undefined;
    function Routed() {
      const [path, setPath] = useState("/app/devices");
      go = setPath;
      return <ScreenBoundary name={`route:${path}`} resetKey={path}>{path === "/app/devices" ? <Broken /> : <p data-testid="other">other page</p>}</ScreenBoundary>;
    }
    mount(<><Routed /><ScreenBoundary name="node-banner" fallback={null}><Broken /></ScreenBoundary></>);
    expect(host.querySelectorAll('[data-testid="crash-screen"]')).toHaveLength(1); // the overlay shows nothing
    await act(async () => { go("/app/chats"); });
    expect(q("other")).not.toBeNull();
    expect(q("crash-screen")).toBeNull();
  });

  it("speaks the app's language, and English outside any dictionary", () => {
    mount(<ScreenBoundary name="r"><Broken /></ScreenBoundary>, de);
    expect(q("crash-screen")?.textContent).toContain("Auf diesem Bildschirm ist etwas schiefgelaufen");
    act(() => root!.unmount());
    mount(<ScreenBoundary name="r"><Broken /></ScreenBoundary>, {});
    expect(q("crash-screen")?.textContent).toContain("Something went wrong on this screen");
    expect(logged.some((l) => l.includes("[i18n] missing message"))).toBe(false);
  });
});
