"use client";
// "Connect this computer": the desktop shell pairs itself in place; the website opens the Vixi AI app (tavix://) and shows
// what to download when it is missing. Shared by Connections (Computer card) and Devices (Add a computer).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { errorMessage } from "../../lib/hermes";
import { pollChain } from "../../lib/poll-chain";
import { getHost } from "../../platform/host";
import { FILES, downloadUrl } from "../../lib/downloads";
import { shellDownloadOrigin } from "../browser-setup";
import { useT } from "../i18n/provider";
import { tf } from "../../lib/i18n/fallback";
import { upgradeNeeded, type ConnectCheck, type ThisOs } from "./connect-computer-logic";
import { ErrorBox, Spinner, cx } from "../ui";
import { Icon } from "./icons";
import "./connections.css";

type OsName = ThisOs;
/** The OS of the computer this page runs on (from the user agent). */
export function detectOs(): OsName {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return /Mac/i.test(ua) && !/iPhone|iPad/i.test(ua) ? "mac" : /Windows/i.test(ua) ? "windows" : /Linux/i.test(ua) && !/Android/i.test(ua) ? "linux" : "other";
}
const INSTALLER: Record<Exclude<OsName, "other">, string> = { mac: FILES.mac, windows: FILES.windows, linux: FILES.linux };

/**
 * Opens the Vixi desktop app through its tavix:// link. Resolves false when nothing took the link (the page never lost focus):
 * the app is not installed, so the caller shows the install guide.
 */
export function openDesktopApp(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    let opened = false;
    const mark = () => { opened = true; };
    window.addEventListener("blur", mark, { once: true });
    document.addEventListener("visibilitychange", mark, { once: true });
    window.location.href = url;
    setTimeout(() => { window.removeEventListener("blur", mark); document.removeEventListener("visibilitychange", mark); resolve(opened); }, 2500);
  });
}

/** Shown when the Vixi app did not open: what to download for this computer, and what to do after. */
export function InstallGuide() {
  const t = useT("app.connections.install");
  const os = detectOs();
  return (
    <div className="card cn-flow vx-rise p-4 text-start" data-testid="install-guide">
      <p className="group-title">{t("title")}</p>
      <ol className="cn-steps">
        <li>{t(os === "other" ? "step1Other" : "step1")}</li>
        <li>{t(os === "mac" ? "step2Mac" : os === "windows" ? "step2Windows" : os === "linux" ? "step2Linux" : "step2")}</li>
        <li>{t("step3")}</li>
      </ol>
      {os === "other"
        ? <a className="btn btn-primary btn-block" href="/downloads" target="_blank" rel="noopener noreferrer">{t("allDownloads")}</a>
        : <a className="btn btn-primary btn-block" href={downloadUrl(INSTALLER[os], shellDownloadOrigin())} download><Icon name="download" className="size-4" />{t(`download_${os}`)}</a>}
      {os !== "other" && (
        <p className="field-help !mt-0 flex flex-wrap justify-center gap-x-4 gap-y-1">
          {os === "linux" && <a className="link" href={downloadUrl(FILES.linuxDeb, shellDownloadOrigin())} download>{t("download_linux_deb")}</a>}
          <a className="link" href="/downloads" target="_blank" rel="noopener noreferrer">{t("allDownloads")}</a>
        </p>
      )}
    </div>
  );
}

/** What the page knows before pairing starts (connect-computer-logic.ts connectCheck), and while it waits. */
export interface ConnectHints {
  /** Checked on each click, before anything starts. */
  check?: () => ConnectCheck;
  /** The computer of this OS that was already online at the click (web only): it may be this one. */
  maybeThis?: () => Promise<string | null> | string | null;
  /** Shown instead of a generic error when the plan has no room for another computer (the existing UpgradePrompt). */
  renderUpgrade?: (message: string, retry?: () => void) => ReactNode;
}

/** How long a browser waits for the Vixi app before it says what is most likely going on. */
const HINT_AFTER_MS = 10_000;
const WAIT_MS = 120_000;
/** With the plan's computer limit in the way the pairing cannot succeed: no two-minute spinner. */
const WAIT_LIMITED_MS = 30_000;

/** One click: the desktop app pairs itself; from the web the Vixi app is opened (tavix://) and does it. The card turns connected on its own. */
/** `onStart` runs first on each click (Devices snapshots the computers online then); `isConnected` is polled until true. */
/** `row`: one quiet group row (Devices): "This computer", the app link under it, a small Connect at the end. */
export function ConnectThisComputer({ isConnected, onConnected, onStart, hints, row = false }: { isConnected: () => Promise<boolean>; onConnected: () => void; onStart?: () => Promise<void>; hints?: ConnectHints; row?: boolean }) {
  const t = useT("app.connections.computer");
  const tc = useT("app.connections");
  const tl = useT("app.settings.localRunner");
  const common = useT("app.common");
  const host = getHost();
  const [waiting, setWaiting] = useState(false);
  const [missing, setMissing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** The plan has no room for another computer (message from the server, or "" for the default wording). */
  const [upgrade, setUpgrade] = useState<string | null>(null);
  /** "This computer is already connected" (sure), or "if this is <name>, it already is" (a guess, from a browser). */
  const [already, setAlready] = useState<{ name: string; sure: boolean } | null>(null);
  const cb = useRef(onConnected);
  cb.current = onConnected;
  const check = useRef(isConnected);
  check.current = isConnected;
  const hintsRef = useRef(hints);
  hintsRef.current = hints;
  const limited = useRef(false);
  useEffect(() => {
    if (!waiting) return;
    const started = Date.now();
    const deadline = started + (limited.current ? WAIT_LIMITED_MS : WAIT_MS);
    let asked = false;
    let guess: string | null = null;
    // One check at a time (a slow edge never stacks them), and none lands after the dialog closed: onConnected fires once.
    return pollChain(async (stopped) => {
      // A failed check (Vixi waking) is a "not yet": the wait still times out.
      if (await Promise.resolve().then(() => check.current()).catch(() => false)) {
        if (stopped()) return true;
        setUpgrade(null); setAlready(null); cb.current();
        return true;
      }
      if (!asked && Date.now() - started > HINT_AFTER_MS) {
        asked = true;
        // From a browser, ten quiet seconds mostly mean the app is not installed (or not opened): the install guide now,
        // while the wait goes on, instead of a two-minute guess.
        if (!host.connectThisComputer && !limited.current) setMissing(true);
        guess = (await Promise.resolve(hintsRef.current?.maybeThis?.()).catch(() => null)) ?? null;
        if (stopped()) return true;
        if (guess) setAlready((a) => a ?? { name: guess!, sure: false });
      }
      if (Date.now() > deadline) {
        setWaiting(false);
        // When the likely reason is already on screen (the plan's limit, or "already connected"), no second, vaguer one.
        if (!limited.current && !guess) setErr(t("timeout"));
        return true;
      }
    }, 1500);
  }, [waiting, t, host]);
  /** Stop waiting now: the person changed their mind or wants to do something else first. */
  function cancel() { setWaiting(false); setErr(null); }
  async function go() {
    setErr(null); setMissing(false); setUpgrade(null); setAlready(null);
    limited.current = false;
    const pre = hintsRef.current?.check?.() ?? { kind: "go" as const };
    // This computer is already connected: nothing to start, and nothing to wait two minutes for.
    if (pre.kind === "already") { setAlready({ name: pre.name, sure: true }); return; }
    if (pre.kind === "upgrade") {
      limited.current = true;
      setUpgrade("");
      if (pre.maybeThis) setAlready({ name: pre.maybeThis, sure: false });
    }
    setWaiting(true);
    try {
      await onStart?.();
      if (host.connectThisComputer) await host.connectThisComputer();
      else if (!(await openDesktopApp("tavix://connect-computer"))) { setWaiting(false); setMissing(true); }
    } catch (e) {
      setWaiting(false);
      // The server refused because of the plan: the upgrade prompt, not a generic error box.
      const need = upgradeNeeded(e);
      if (need !== null) setUpgrade(need); else setErr(errorMessage(e));
    }
  }
  const getApp = !host.connectThisComputer && !missing && !waiting && <a className="link" href="/downloads" target="_blank" rel="noopener noreferrer">{t("getApp")}</a>;
  const waitingText = waiting && (host.connectThisComputer ? t("waitingApp") : t("waitingWeb"));
  const alreadyNote = already && (
    <p className="field-help !mt-0 text-center !text-text" role="status" data-testid="connect-already" data-sure={already.sure || undefined}>
      {already.sure
        ? tf(t, "hint.alreadyConnected", "This computer is already connected as {name}.", { name: already.name })
        : tf(t, "hint.maybeConnected", "If this computer is {name}, it is already connected. Nothing more to do.", { name: already.name })}
    </p>
  );
  const upgradeNote = upgrade !== null && (hintsRef.current?.renderUpgrade?.(upgrade, () => void go()) ?? <ErrorBox>{upgrade || tf(t, "hint.limit", "Your plan includes one computer. Upgrade to add another.")}</ErrorBox>);
  const cancelButton = waiting && <button type="button" className="btn btn-ghost btn-sm" data-testid="connect-cancel" onClick={cancel}>{common("cancel")}</button>;
  if (row) {
    return (
      <div data-testid="connect-this-computer">
        <div className="group-row">
          <span aria-hidden className="tile dev-tile-ink"><Icon name="laptop" className="" /></span>
          <span className="pg-row-text">
            <span className="group-title">{tl("title")}</span>
            {waitingText ? <span className="group-detail" role="status">{waitingText}</span> : getApp && <span className="group-detail">{getApp}</span>}
          </span>
          {/* The words on the button are short; its name stays the full "Connect this computer". */}
          <span className="pg-row-end">{cancelButton}<button type="button" className="btn btn-secondary btn-sm" aria-label={t("button")} title={t("button")} disabled={waiting} onClick={go}>{waiting && <Spinner />}{tc("connect")}</button></span>
        </div>
        {(already || upgrade !== null || missing || err) && (
          <div className="cn-flow dev-connect-notes">
            {alreadyNote}
            {upgradeNote}
            {missing && <InstallGuide />}
            {err && <ErrorBox>{err}</ErrorBox>}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="cn-flow" data-testid="connect-this-computer">
      {/* Once the install guide shows, its Download is the one primary action. */}
      <button type="button" className={cx("btn btn-lg btn-block", missing ? "btn-secondary" : "btn-primary")} disabled={waiting} onClick={go}>{waiting ? <Spinner /> : <Icon name="laptop" className="size-4" />}{t("button")}</button>
      {waitingText && <p className="field-help !mt-0 text-center" role="status">{waitingText}</p>}
      {cancelButton && <div className="flex justify-center">{cancelButton}</div>}
      {alreadyNote}
      {upgradeNote}
      {missing && <InstallGuide />}
      {getApp && <p className="field-help !mt-0 text-center">{getApp}</p>}
      {err && <ErrorBox>{err}</ErrorBox>}
    </div>
  );
}
