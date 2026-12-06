"use client";
// "Turn on notifications" under a reminder step (UX-CONN-12): the user can switch them on right where they set the
// reminder, without a trip to Settings. Hidden on platforms without notifications and once they are on (every chip
// follows the same device state: useDeviceNotifications + the vixi-notify-change event). An iPhone/iPad browser tab
// cannot be notified until Vixi AI is on the Home Screen: there the chip links to Settings, which says how.
import { useEffect, useState } from "react";
import { getHost } from "../../../platform/host";
import Link from "../../../platform/router";
import { NotifyError, useDeviceNotifications } from "../../../lib/device-notify";
import { errorMessage } from "../../../lib/hermes";
import { useT } from "../../i18n/provider";
import { useApp } from "../app-root";
import { UiGlyph } from "./tool-icons";

export function NotifyChip() {
  const t = useT("app.chat.tools");
  const { client } = useApp();
  const host = getHost();
  const { mode, setup, on, busy, set } = useDeviceNotifications(host, client);
  const [done, setDone] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => setDone(false), 2000);
    return () => clearTimeout(id);
  }, [done]);

  if (done) {
    return <span className="badge vx-fade" role="status" data-testid="notify-chip-done"><UiGlyph name="check" className="size-3.5 text-success" strokeWidth={2} />{t("notifyDone")}</span>;
  }
  // iPhone/iPad browser tab: notifications come only from the Home Screen web app; Settings says how (QA-010).
  if (setup === "homeScreen") {
    return <Link href="/app/settings#notifications" className="ct-notify-note link" data-testid="notify-chip-setup">{t("notifyHomeScreen")}</Link>;
  }
  if (!mode || on !== false || gone) return null;
  if (problem) {
    // Phone and Mac apps: one tap opens the app's notification settings (the system won't ask twice); back from
    // there, the pill returns so turning them on is a tap again. Browsers can't open their site settings: text only.
    if (mode !== "webpush" && host.openNotifySettings) {
      const openSettings = () => { void host.openNotifySettings!().then(() => setProblem(null), () => undefined); };
      return <button type="button" className="ct-notify-note link" onClick={openSettings} data-testid="notify-chip-blocked">{problem}</button>;
    }
    return <span className="ct-notify-note" role="status" data-testid="notify-chip-blocked">{problem}</span>;
  }
  const enable = async () => {
    try {
      await set(true);
      setDone(true);
    } catch (e) {
      if (e instanceof NotifyError && e.code === "unavailable") setGone(true);
      // A browser points to its site settings; the phone and desktop apps have no browser, only the system's settings.
      else setProblem(e instanceof NotifyError ? t(mode === "webpush" ? "notifyBlocked" : "notifyBlockedApp") : errorMessage(e));
    }
  };
  return (
    <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void enable()} data-testid="notify-chip">
      <UiGlyph name="bell" className="size-4" />
      {t("notifyOn")}
    </button>
  );
}
