"use client";
/**
 * The crash screen every client shares: a render error in one screen shows "Something went wrong on this screen" with
 * Try again (re-mounts only that screen; after a retry that fails again it offers a full reload), Report (error, stack,
 * component stack, app version and platform to POST /v1/feedback; Copy details / Email instead if that fails) and the
 * real stack in the console. Put one around each route (shell.tsx RouteBoundary, the web app's layout) so one broken
 * screen never blanks the whole app, and one around the whole app as the last line.
 *
 * Copy is app.crash.*, with English built in: the outermost boundary sits outside the I18nProvider, and a crash screen
 * that needs a dictionary to say anything would be no crash screen at all.
 */
import { Component, Fragment, useState, type ErrorInfo, type ReactNode } from "react";
import { buildCrashReport, crashMailto, crashText, toError, type Crash, type CrashReport } from "../lib/crash-report";
import { peekHost } from "../platform/host";
import { usePathname } from "../platform/router";
import { Vixi } from "./brand/mascot";
import { useT } from "./i18n/provider";

/** Sends a crash report; throws when it could not be sent. */
export type CrashSender = (r: CrashReport) => Promise<unknown>;

const sendViaApi: CrashSender = async (r) => {
  // No host yet (an installed app that crashed before the shell mounted): the client would be built for the wrong place
  // and cached, so do not build it; Copy details / Email instead take over.
  if (!peekHost()) throw new Error("the app has not started yet");
  // Loaded on demand: the crash screen is also the website's global error page, and lib/hermes brings the whole client.
  const { getHermes } = await import("../lib/hermes");
  const { client } = await getHermes();
  r.payload.env.signedIn = !!client.signedIn;
  return client.sendFeedback(r.id, r.payload);
};

/** "Email instead": a plain mailto link does nothing in the installed apps (WKWebView in the macOS Tauri app does not
 *  hand mailto to Mail, and the opener plugin only takes target=_blank links), so outside a browser tab it goes through
 *  the host's openExternal, as report-problem.tsx does. Before the shell has set a host, the Tauri app is reached through
 *  its own open_external command. A browser tab keeps the link's default behaviour. Returns true when it took the click. */
export function openMailtoOutsideBrowser(url: string): boolean {
  const host = peekHost();
  if (host && host.kind !== "web") {
    void host.openExternal(url).catch(() => { location.href = url; });
    return true;
  }
  const tauri = typeof window === "undefined" ? undefined : (window as { __TAURI_INTERNALS__?: { invoke?: (cmd: string, args?: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__;
  if (!host && typeof tauri?.invoke === "function") {
    void tauri.invoke("open_external", { url }).catch(() => { location.href = url; });
    return true;
  }
  return false;
}

const isNextSignal = (e: Error) => { const d = (e as { digest?: unknown }).digest; return typeof d === "string" && /^NEXT_(REDIRECT|NOT_FOUND|HTTP_ERROR_FALLBACK)/.test(d); };

/** A retry counts as failed when the same screen crashes again within this long. */
const RETRY_WINDOW_MS = 30_000;

export interface ScreenBoundaryProps {
  /** Names the boundary in reports and logs ("route:/app/devices", "app", "node-banner"). */
  name: string;
  children: ReactNode;
  /** A new value clears a caught error (the route changed, the theme was rebuilt). */
  resetKey?: unknown;
  /** Render this instead of the crash screen (an overlay that fails degrades to nothing, never to "no app"). */
  fallback?: ReactNode;
  /** "screen": one screen inside the app (the rest keeps working). "app": the whole window. */
  variant?: "screen" | "app";
  /** Also told about every caught error (the desktop keeps them in window.__vixiErrors for support and test drivers). */
  onError?: (error: Error, info: { componentStack: string; boundary: string }) => void;
  /** Report transport (tests); default POST /v1/feedback through the app's client. */
  send?: CrashSender;
}

interface State { error: Error | null; componentStack: string; attempt: number; retriedAt: number; retryFailed: boolean }

export class ScreenBoundary extends Component<ScreenBoundaryProps, State> {
  state: State = { error: null, componentStack: "", attempt: 0, retriedAt: 0, retryFailed: false };

  static getDerivedStateFromError(e: unknown): Partial<State> { return { error: toError(e) }; }

  componentDidCatch(e: unknown, info: ErrorInfo) {
    const error = toError(e);
    if (isNextSignal(error)) return;
    const componentStack = info.componentStack ?? "";
    console.error(`[vixi] ${this.props.name} crashed: ${error.message}\n${error.stack ?? ""}\nComponent stack:${componentStack}`);
    const log = (globalThis as { __vixiErrors?: string[] }).__vixiErrors;
    if (Array.isArray(log)) log.push(`${this.props.name}: ${error.message}`);
    this.props.onError?.(error, { componentStack, boundary: this.props.name });
    this.setState((s) => ({ componentStack, retryFailed: s.retriedAt > 0 && Date.now() - s.retriedAt < RETRY_WINDOW_MS }));
  }

  componentDidUpdate(prev: ScreenBoundaryProps) {
    if (prev.resetKey !== this.props.resetKey && (this.state.error || this.state.retriedAt)) {
      this.setState((s) => ({ error: null, componentStack: "", attempt: s.attempt + 1, retriedAt: 0, retryFailed: false }));
    }
  }

  /** Re-mounts the children (a new key), so the screen starts from scratch without reloading the app. */
  retry = () => this.setState((s) => ({ error: null, componentStack: "", attempt: s.attempt + 1, retriedAt: Date.now() }));

  render() {
    const { error, componentStack, attempt, retryFailed } = this.state;
    if (!error) return <Fragment key={attempt}>{this.props.children}</Fragment>;
    // Next.js control flow (notFound(), redirect()) travels as thrown errors: hand them on to Next's own boundaries.
    if (isNextSignal(error)) throw error;
    if (this.props.fallback !== undefined) return this.props.fallback;
    return (
      <CrashScreen
        crash={{ boundary: this.props.name, message: error.message, stack: error.stack, componentStack }}
        variant={this.props.variant ?? "screen"} retryFailed={retryFailed} onRetry={this.retry} send={this.props.send ?? sendViaApi}
      />
    );
  }
}

/** Clears its error when the route changes, so leaving a broken screen always works. */
export function RouteBoundary({ children }: { children: ReactNode }) {
  const path = usePathname() || "/";
  return <ScreenBoundary name={`route:${path}`} resetKey={path}>{children}</ScreenBoundary>;
}

export const CRASH_EN = {
  titleScreen: "Something went wrong on this screen",
  titleApp: "Something went wrong",
  bodyScreen: "The rest of Vixi AI still works. Try again, or report it so we can fix it.",
  bodyApp: "Vixi AI hit a problem. Try again, or report it so we can fix it.",
  retry: "Try again",
  reload: "Reload Vixi AI",
  retryFailed: "That didn't fix it. Reloading Vixi AI usually does.",
  report: "Report",
  sending: "Sending…",
  sent: "Thanks. We got the report.",
  sendFailed: "Couldn't send the report. Copy the details or email them to us instead.",
  copy: "Copy details",
  copied: "Copied",
  email: "Email instead",
  details: "Error details",
} as const;
export type CrashCopyKey = keyof typeof CRASH_EN;

/** app.crash.<key> in the app's language, or the built-in English outside a dictionary. */
export function useCrashCopy(): (k: CrashCopyKey) => string {
  const t = useT("app.crash");
  return (k) => (t.has(k) ? t(k) : CRASH_EN[k]);
}

function envNow(): Parameters<typeof buildCrashReport>[0]["env"] {
  const host = peekHost();
  const nav = typeof navigator === "undefined" ? null : navigator;
  return {
    version: host?.version || process.env.NEXT_PUBLIC_APP_VERSION || "dev",
    shell: host?.kind ?? "unknown",
    platform: !host ? "unknown" : host.kind === "web" ? "web" : host.device?.platform ?? host.platform,
    path: typeof location === "undefined" ? "/" : location.pathname,
    userAgent: nav?.userAgent ?? "",
    locale: nav?.language ?? null,
    online: nav ? nav.onLine !== false : true,
  };
}

type Phase = "idle" | "sending" | "sent" | "failed";

/** The crash screen itself (also used by the web app's error.tsx / global-error.tsx, which get Next's error and reset). */
export function CrashScreen({ crash, variant, retryFailed, onRetry, send = sendViaApi }: { crash: Crash; variant: "screen" | "app"; retryFailed?: boolean; onRetry: () => void; send?: CrashSender }) {
  const c = useCrashCopy();
  const [phase, setPhase] = useState<Phase>("idle");
  const [report, setReport] = useState<CrashReport | null>(null);
  const [copied, setCopied] = useState(false);
  const current = () => report ?? buildCrashReport({ crash, env: envNow() });

  const onReport = async () => {
    const r = current();
    setReport(r); setPhase("sending");
    try { await send(r); setPhase("sent"); } catch (e) { console.error("[vixi] crash report not sent", e); setPhase("failed"); }
  };
  const onCopy = async () => {
    const ok = await navigator.clipboard?.writeText(crashText(current())).then(() => true, () => false);
    setCopied(!!ok);
  };

  const app = variant === "app";
  return (
    <div
      role="alert" data-testid="crash-screen" data-boundary={crash.boundary}
      className={`flex flex-col items-center justify-center px-[var(--gutter,16px)] py-10 text-center text-text ${app ? "min-h-dvh bg-bg" : "min-h-[60vh]"}`}
    >
      <div className="flex w-full max-w-md flex-col items-center">
        <Vixi state="error" size={112} />
        <h1 className="page-title mt-6 !text-fs-24 !leading-[30px]">{c(app ? "titleApp" : "titleScreen")}</h1>
        <p className="mt-2 max-w-[40ch] text-fs-15 leading-[22px] text-muted">{retryFailed ? c("retryFailed") : c(app ? "bodyApp" : "bodyScreen")}</p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          {retryFailed
            ? <button type="button" className="btn btn-primary" data-testid="crash-reload" onClick={() => location.reload()}>{c("reload")}</button>
            : <button type="button" className="btn btn-primary" data-testid="crash-retry" onClick={onRetry}>{c("retry")}</button>}
          {retryFailed && <button type="button" className="btn btn-ghost" onClick={onRetry}>{c("retry")}</button>}
          {phase !== "sent" && (
            <button type="button" className="btn btn-ghost" data-testid="crash-report" disabled={phase === "sending"} onClick={() => void onReport()}>
              {phase === "sending" ? c("sending") : c("report")}
            </button>
          )}
        </div>
        {phase === "sent" && <p role="status" className="vx-fade mt-4 text-fs-14 text-muted" data-testid="crash-report-sent">{c("sent")}</p>}
        {phase === "failed" && (
          <div className="vx-fade mt-4 grid justify-items-center gap-2 text-fs-14" data-testid="crash-report-failed">
            <p className="text-danger-text">{c("sendFailed")}</p>
            <div className="flex flex-wrap justify-center gap-2">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void onCopy()}>{copied ? c("copied") : c("copy")}</button>
              <a className="btn btn-ghost btn-sm" data-testid="crash-email" href={crashMailto(current())}
                onClick={(e) => { if (openMailtoOutsideBrowser(e.currentTarget.href)) e.preventDefault(); }}>{c("email")}</a>
            </div>
          </div>
        )}
        <details className="mt-6 w-full text-start text-fs-13 text-muted">
          <summary className="cursor-pointer text-center text-faint-text">{c("details")}</summary>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-[12px] bg-[var(--hover)] p-3 font-mono text-fs-12 leading-[18px]" data-testid="crash-message">{crash.message}</pre>
        </details>
      </div>
    </div>
  );
}
