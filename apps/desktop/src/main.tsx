import "../../shell/src/fonts";
import "./shell.css";
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { VixiShell } from "@vixi/ui/shell/shell";
import { ScreenBoundary } from "@vixi/ui/components/screen-boundary";
import { ServerControl } from "@vixi/ui/components/server-picker";
import { Vixi } from "@vixi/ui/components/brand/vixi";
import { getHermes } from "@vixi/ui/lib/hermes";
import { useT } from "@vixi/ui/components/i18n/provider";
import { loadMessages } from "../../shell/src/messages";
import { ApprovalSheet } from "./approval";
import { KEYCHAIN_WAIT_EVENT, tauriHost } from "./host-tauri";
import { uiText } from "@vixi/ui/lib/ui-text";
import { tauriIpc, type AppInfo } from "./ipc";
import { LocaleRoot } from "./locale-root";
import { NodeBanner } from "./node-banner";
import { DismissButton, Notice, NoticeRegion } from "./notice-region";
import { makeProbe, OfflineGate } from "./offline";
import { QuickAsk } from "./quickask";
import { startTrayNext } from "./tray-next";
import { parseWindowBoot } from "./window-boot";


// Kept for support and test drivers: what went wrong in this window, without opening dev tools.
const errors: string[] = [];
(window as unknown as { __vixiErrors: string[] }).__vixiErrors = errors;
window.addEventListener("error", (e) => errors.push(`${e.message} @${e.filename}:${e.lineno}`));
window.addEventListener("unhandledrejection", (e) => errors.push(`rejection: ${e.reason instanceof Error ? e.reason.stack ?? e.reason.message : String(e.reason)}`));

// A render error shows the shared crash screen (@vixi/ui ScreenBoundary: Try again, Report) instead of a blank window:
// VixiShell puts one around every route, `app` below is the last line, and each overlay degrades to nothing on its own
// (fallback={null}). Every catch also lands in __vixiErrors.

const view = location.hash.replace(/^#\/?/, "");

// A chat window (File > New Window, "Open in New Window", a restored window) starts on its chat: `?win=win-3&chat=<id>` becomes `/app?s=<id>`.
const boot = parseWindowBoot(location.search);
if (boot.path) history.replaceState(null, "", boot.path);

// Requests leave from Rust (plugin-http), not from the web view: no CORS allow-list entry for the app's own origin is needed.
const fetchFromRust = tauriFetch as unknown as typeof fetch;

/** "Vixi AI x.y is ready." with a restart button, once the updater has downloaded a new version (rendered inside the shell, in the app's language). */
function UpdatePill() {
  const t = useT("app.desktop.update");
  const [update, setUpdate] = useState<string | null>(null);
  useEffect(() => { const o = tauriIpc.listen<string>("update-available", setUpdate); return () => { void o.then((u) => u()); }; }, []);
  const [hidden, setHidden] = useState(false);
  const last = useRef(update);
  if (update) last.current = update;
  const v = update ?? last.current;
  return (
    <Notice open={!!update && !hidden}>
      <div className="notice-row" role="status" data-testid="update-banner">
        <p className="notice-text">{t("ready", { version: v ?? "" })}</p>
        <div className="notice-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void tauriIpc.invoke("update_install")}>{t("restart")}</button>
          <DismissButton label={t("later")} onClick={() => setHidden(true)} />
        </div>
      </div>
    </Notice>
  );
}

/** macOS is asking for the login password (a new build must be trusted by the keychain item once): say so instead of a silent splash. */
function KeychainPill() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const h = (e: Event) => setOn((e as CustomEvent<boolean>).detail === true);
    window.addEventListener(KEYCHAIN_WAIT_EVENT, h);
    return () => window.removeEventListener(KEYCHAIN_WAIT_EVENT, h);
  }, []);
  return (
    <Notice open={on}>
      <div className="notice-row" role="status" data-testid="keychain-wait">
        <p className="notice-text">{uiText("desktop.keychainWait", "Vixi AI is waiting for macOS. Enter your Mac login password in the keychain prompt and choose Always Allow (it can be behind other windows).")}</p>
      </div>
    </Notice>
  );
}

function Main({ info }: { info: AppInfo }) {
  const f = fetchFromRust;
  const host = useMemo(() => tauriHost(tauriIpc, info, { fetch: f, boot }), [info, f]);
  const probe = useMemo(() => makeProbe(info.apiUrl, f), [info, f]);
  const getClient = useCallback(async () => (await getHermes()).client, []);
  useEffect(() => { void tauriIpc.invoke("window_ready"); }, []);
  useEffect(() => (info.tray ? startTrayNext(tauriIpc, getClient) : undefined), [info.tray, getClient]);
  useEffect(() => { (window as unknown as Record<string, unknown>).__vixi = { host, getHermes }; }, [host]); // test drivers
  return (
    <OfflineGate probe={probe} action={host.server?.current ? <ServerControl server={host.server} /> : undefined}>
      <VixiShell host={host} loadMessages={loadMessages} overlay={<NoticeRegion>
        <ScreenBoundary name="keychain-pill" fallback={null}><KeychainPill /></ScreenBoundary>
        <ScreenBoundary name="update-pill" fallback={null}><UpdatePill /></ScreenBoundary>
        <ScreenBoundary name="node-banner" fallback={null}><NodeBanner ipc={tauriIpc} info={info} getClient={getClient} quiet={boot.secondary} /></ScreenBoundary>
      </NoticeRegion>} />
    </OfflineGate>
  );
}

function Root() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const t = useT("app.desktop.start");
  useEffect(() => { tauriIpc.invoke<AppInfo>("app_info").then(setInfo).catch((e) => setErr(typeof e === "string" ? e : e instanceof Error ? e.message : "")); }, []);
  if (err !== null) return <div role="alert" className="gate vx-fade"><Vixi state="error" size={120} /><p className="gate-lead">{t("failed", { error: err || t("unknown") })}</p></div>;
  if (view === "quickask") return <QuickAsk ipc={tauriIpc} />;
  if (view === "approval") return <ApprovalSheet ipc={tauriIpc} />;
  if (!info) return null;
  return <Main info={info} />;
}

document.documentElement.setAttribute("data-view", view || "main");
createRoot(document.getElementById("root")!).render(<StrictMode><LocaleRoot><ScreenBoundary name="app" variant="app"><Root /></ScreenBoundary></LocaleRoot></StrictMode>);
