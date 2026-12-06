// Settings → Notifications: the privacy and control rows (hide message text, mute this device, quiet hours). Server render
// with the real English strings; the prefs come from the shared store (lib/notify-prefs.ts).
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_NOTIFY_PREFS } from "@hermes/protocol";
import { I18nProvider } from "../i18n/provider";
import type { Messages } from "../../lib/i18n/format";
import en from "../../../../../apps/website/messages/app/en.json";
import { notifyPrefsStore } from "../../lib/notify-prefs";

const client = { notifyPrefs: vi.fn(), setNotifyPref: vi.fn() };
vi.mock("./app-root", async (orig) => ({ ...(await orig<object>()), useApp: () => ({ client, toast: () => undefined }) }));
const { NotifyPrivacyRows } = await import("./settings");

const render = (deviceId: string | null) => renderToStaticMarkup(createElement(I18nProvider, { locale: "en", messages: en as unknown as Messages, children: createElement(NotifyPrivacyRows, { deviceId }) }));

describe("notification privacy rows", () => {
  it("shows the three controls with the synced values", async () => {
    client.notifyPrefs.mockResolvedValueOnce({ ...DEFAULT_NOTIFY_PREFS, previews: "hide", mutedDevices: ["d1"], quiet: { on: true, start: "22:00", end: "07:00", tz: null } });
    await notifyPrefsStore(client as never).load();
    const h = render("d1");
    expect(h).toContain("Hide message text on the lock screen");
    expect(h).toContain("Mute this device");
    expect(h).toContain("Quiet hours");
    expect(h).toMatch(/id="notify-previews"[^>]*aria-checked="true"|aria-checked="true"[^>]*id="notify-previews"/);
    expect(h).toMatch(/id="notify-mute"[^>]*aria-checked="true"|aria-checked="true"[^>]*id="notify-mute"/);
    expect(h).toContain('value="22:00"');
    expect(h).toContain('value="07:00"');
  });
  it("no mute row without a device id; no hour fields while quiet hours are off", async () => {
    client.notifyPrefs.mockResolvedValueOnce({ ...DEFAULT_NOTIFY_PREFS });
    await notifyPrefsStore(client as never).load();
    const h = render(null);
    expect(h).not.toContain("Mute this device");
    expect(h).not.toContain('data-testid="notify-quiet-hours"');
  });
});
