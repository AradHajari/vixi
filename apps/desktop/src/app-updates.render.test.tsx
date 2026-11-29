/** QA-006: Settings → "Check for updates" and "Restart to update" through the Tauri host, and no card in a build without a feed. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider } from "@vixi/ui/components/i18n/provider";
import type { Messages } from "@vixi/ui/lib/i18n/format";
import { AppUpdatesCard } from "@vixi/ui/components/app/app-updates";
import en from "../../app-assets/messages/app/en.json";
import { fakeIpc } from "./fake-ipc";
import { tauriHost } from "./host-tauri";
import type { AppInfo } from "./ipc";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const info: AppInfo = {
  version: "26.1109.905", env: "production", apiUrl: "https://api.example", edgeUrl: "https://edge.example", webUrl: "https://example",
  os: "macos", deviceName: "Test Mac", tray: true, updatesConfigured: true, nodeBundled: true, nativeApproval: true, logDir: "/tmp",
};

let root: Root | null = null;
let el: HTMLDivElement;
beforeEach(() => { el = document.createElement("div"); document.body.appendChild(el); });
afterEach(() => { act(() => root?.unmount()); root = null; el.remove(); });

async function mount(i: AppInfo, handlers: Parameters<typeof fakeIpc>[0]) {
  const f = fakeIpc(handlers);
  const host = tauriHost(f.ipc, i);
  root = createRoot(el);
  await act(async () => { root!.render(<I18nProvider locale="en" messages={en as unknown as Messages}><AppUpdatesCard host={host} /></I18nProvider>); });
  return f;
}
const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (id: string) => { await act(async () => { q(id)!.click(); }); };

describe("Settings → app updates", () => {
  it("is absent when the build has no update feed", async () => {
    await mount({ ...info, updatesConfigured: false }, {});
    expect(el.textContent).toBe("");
  });

  it("shows the version, says when it is the latest, and offers Restart once one is ready", async () => {
    let next: { version: string; notes: null } | null = null;
    const f = await mount(info, { update_check: () => next, update_install: () => undefined });
    expect(el.textContent).toContain("Vixi AI 26.1109.905");
    expect(q("app-update-status")!.dataset.state).toBe("idle");

    await click("app-update-check");
    expect(q("app-update-status")!.textContent).toBe("You have the latest version.");

    next = { version: "26.1110.1200", notes: null };
    await click("app-update-check");
    expect(q("app-update-status")!.textContent).toBe("Version 26.1110.1200 is ready to install.");
    await click("app-update-restart");
    expect(f.calls.map((c) => c.cmd)).toEqual(["update_check", "update_check", "update_install"]);
  });

  it("turns into Restart when the background check has a version ready", async () => {
    const f = await mount(info, { update_install: () => undefined });
    await act(async () => { f.emit("update-available", "26.1110.1200"); });
    expect(q("app-update-restart")).not.toBeNull();
    expect(q("app-update-status")!.textContent).toContain("26.1110.1200");
  });

  it("explains a failed check and lets the user try again", async () => {
    await mount(info, { update_check: () => { throw new Error("offline"); } });
    await click("app-update-check");
    expect(q("app-update-status")!.dataset.state).toBe("failed");
    expect(q("app-update-status")!.textContent).toContain("Couldn’t check for updates");
    expect(q("app-update-check")).not.toBeNull();
  });
});
