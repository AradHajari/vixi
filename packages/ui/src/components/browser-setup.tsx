"use client";
// "Your own browser" install steps (docs/BROWSER.md), shared by the Connections dialogs and the Download page.
// Copy: messages → browserSetup (the web app reads the English dictionary).
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { appOrigin, getHost } from "../platform/host";
import { useT } from "./i18n/provider";
import { CopyButton } from "./copy-button";
import { Toggle } from "./ui";
import { CHROME_STORE_URL, CHROME_ZIP, FILES, downloadUrl } from "../lib/downloads";

/** Built on request by apps/website/app/dl/vixi-ai-chrome.zip (lib/downloads.ts). */
export const CHROME_ZIP_URL = CHROME_ZIP;
/** The Vixi AI app for Mac (also the Downloads page's macOS tile). */
export const MAC_APP_URL = FILES.mac;

/** Download links stay relative on the web (same origin, so `download` applies); inside a shell they point at the web origin. */
export const shellDownloadOrigin = (): string | null => (getHost().kind === "web" ? null : appOrigin());

function Cmd({ text, label }: { text: string; label: string }) {
  return (
    <div className="mt-2 flex items-stretch gap-2">
      {/* The chip wraps (break-all) at 320 px and scrolls if it still cannot; Copy stays pinned at its own width, 44 px tall on touch. */}
      <pre dir="ltr" className="flex min-h-11 min-w-0 flex-1 items-center overflow-x-auto whitespace-pre-wrap break-all rounded-xl border border-border bg-[var(--code-bg)] px-3 py-2 font-mono text-xs text-text"><code>{text}</code></pre>
      <CopyButton text={text} label={label} className="btn btn-secondary btn-sm shrink-0 max-sm:min-h-11 max-sm:px-4" />
    </div>
  );
}

const b = "font-medium text-text";
const tags = {
  b: (c: ReactNode) => <span className={b}>{c}</span>,
  code: (c: ReactNode) => <code dir="ltr" className="font-mono text-text">{c}</code>,
};

/**
 * Vixi AI for Chrome (also Edge, Brave, Arc): add from the Chrome Web Store, then Connect → Allow (by hand: download, load unpacked). `site`: the site's pill button.
 * `origin`: the public web origin, so the link is absolute inside the desktop and mobile shells (a relative one resolves to the app bundle).
 */
export function ChromeSetupSteps({ origin, site = false }: { origin?: string | null; site?: boolean }) {
  const t = useT("browserSetup");
  const zipUrl = downloadUrl(CHROME_ZIP, origin === undefined ? shellDownloadOrigin() : origin);
  const vixiChrome = !site && !!getHost().vixiChrome; // the desktop app's helper can open its own Chrome window instead
  return (
    <>
    <ol className="not-prose list-decimal space-y-4 ps-5 text-sm text-muted marker:text-faint-text" data-testid="chrome-steps">
      <li>
        <span className={b}>{t("chromeStoreTitle")}</span>
        <div className="mt-2"><a href={CHROME_STORE_URL} target="_blank" rel="noopener noreferrer" className={site ? "btn-pill btn-pill-primary" : "btn btn-primary btn-sm"} data-testid="chrome-store">{t("chromeStoreButton")}</a></div>
        <p className="mt-2 text-xs text-muted">{t("chromeBrowsers")}</p>
      </li>
      <li>
        <span className={b}>{t("chromeConnectTitle")}</span> {t.rich("chromeConnect", tags)}
      </li>
    </ol>
    {/* By hand: the unpacked build (the only way for a browser without the Web Store, or to try another server). */}
    <details className="group not-prose mt-4 text-sm text-muted" data-testid="chrome-manual">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-md text-muted transition-colors hover:text-text [&::-webkit-details-marker]:hidden">
        <svg aria-hidden viewBox="0 0 16 16" className="size-3.5 shrink-0 transition-transform group-open:rotate-90 rtl:-scale-x-100 rtl:group-open:rotate-90" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m6 3 5 5-5 5" /></svg>
        {t("chromeManual")}
      </summary>
      <ol className="mt-2 list-decimal space-y-4 ps-5 marker:text-faint-text" data-testid="chrome-manual-steps">
        <li>
          <span className={b}>{t("chromeDownloadTitle")}</span>
          <div className="mt-2"><a href={zipUrl} download className={site ? "btn-pill btn-pill-secondary" : "btn btn-secondary btn-sm"} data-testid="chrome-download">{t("chromeDownload")}</a></div>
        </li>
        <li>
          <span className={b}>{t("chromeAddTitle")}</span> {t.rich("chromeAdd", tags)}
          <Cmd text="chrome://extensions" label={t("chromeCopy")} />
        </li>
      </ol>
    </details>
    {vixiChrome && <VixiChromeOption />}
    </>
  );
}

/**
 * No extension (F11): the desktop app's helper opens the installed Chrome on its own Vixi profile and drives it. Sign-ins
 * made in that window stay; the person's everyday Chrome profile is never opened. host.vixiChrome → the helper's `browsers.set`.
 */
function VixiChromeOption() {
  const t = useT("browserSetup");
  return (
    <section className="not-prose mt-5 space-y-2 border-t border-border pt-4 text-sm text-muted" data-testid="vixi-chrome-option">
      <p><span className={b}>{t("vixiChromeTitle")}</span> {t("vixiChromeBody")}</p>
      <BrowserSwitch host={getHost().vixiChrome!} label={t("vixiChromeSwitch")} offText={t("vixiChromeHelperOff")} testId="vixi-chrome-switch" />
    </section>
  );
}

/**
 * Safari on a Mac, through the Vixi AI app with Safari turned on. No terminal: the app connects itself, and the switch is
 * in the app at Connections → Safari (this list, rendered there with the live switch). `origin` is kept for callers;
 * `site`: the site's pill button.
 */
export function SafariSetupSteps({ site = false }: { origin?: string; site?: boolean }) {
  const t = useT("browserSetup");
  const inApp = !!getHost().safari; // the Mac app itself: no download step, the switch instead of the words
  return (
    <ol className="not-prose list-decimal space-y-4 ps-5 text-sm text-muted marker:text-faint-text" data-testid="safari-steps">
      {!inApp && (
        <li>
          <span className={b}>{t("safariInstallTitle")}</span> {t("safariInstall")}
          <div className="mt-2"><a href={downloadUrl(MAC_APP_URL, shellDownloadOrigin())} download className={site ? "btn-pill btn-pill-primary" : "btn btn-primary btn-sm"} data-testid="safari-download">{t("safariDownload")}</a></div>
        </li>
      )}
      <li>
        <span className={b}>{t("safariEnableTitle")}</span> {inApp ? <SafariSwitch /> : t.rich("safariEnable", tags)}
      </li>
      <li>
        <span className={b}>{t("safariAllowTitle")}</span> {t.rich("safariAllow", tags)}
      </li>
      <li>
        {t.rich("safariFirst", tags)} {t.rich("safariSettings", tags)}
        {inApp && getHost().safari?.requestAccess && (
          <div className="mt-2">
            <button type="button" className="btn-pill btn-pill-secondary" data-testid="safari-open-settings"
              onClick={() => void getHost().safari?.requestAccess?.().catch(() => undefined)}>{t("safariOpenSettings")}</button>
          </div>
        )}
      </li>
    </ol>
  );
}

/** The Mac app's Safari switch (host.safari → the helper's `browsers.set`; Touch ID to turn it on when approvals are set up). */
function SafariSwitch() {
  const t = useT("browserSetup");
  return <BrowserSwitch host={getHost().safari!} label={t("safariSwitch")} offText={t("safariHelperOff")} testId="safari-switch" />;
}

/** One helper browser switch (Safari, the Vixi Chrome window): null while the helper is not running, errors inline. */
function BrowserSwitch({ host, label, offText, testId }: {
  host: { enabled(): Promise<boolean | null>; set(on: boolean): Promise<void> }; label: string; offText: string; testId: string;
}) {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => host.enabled().then(setOn, () => setOn(null)), [host]);
  useEffect(() => { void load(); }, [load]);
  async function flip(v: boolean) {
    setBusy(true); setErr(null);
    try { await host.set(v); setOn(v); }
    catch (e) { const m = typeof e === "string" ? e : e instanceof Error ? e.message : ""; if (m && m !== "cancelled") setErr(m); void load(); }
    finally { setBusy(false); }
  }
  return (
    <div className="mt-2 space-y-1" data-testid={testId}>
      <label className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface-2 px-3 py-2.5">
        <span className="text-text">{label}</span>
        <Toggle checked={!!on} onChange={(v) => void flip(v)} label={label} disabled={busy || on === null} />
      </label>
      {on === null && <p className="text-xs text-muted">{offText}</p>}
      {err && <p role="alert" className="text-xs text-danger">{err}</p>}
    </div>
  );
}
