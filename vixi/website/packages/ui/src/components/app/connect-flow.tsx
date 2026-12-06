"use client";
// The connect flow shared by the Connections page and the Connect card in chat (docs/qa/2026-10-29/fixes/
// connect-card-in-chat.md): start a connection of any kind (OAuth popup, device code, paste token, secure sheet, QR link,
// computer pairing, browser extension, Telegram bot) and the dialogs that finish it. `connect(c, { access })` allows one
// more capability on a connected account (least privilege, docs/qa/2026-10-29/fixes/connections-scopes-telegram.md). Moved out of connections.tsx unchanged; the only
// new piece is useConnectFlow (state + connect()) and useOAuthWait (finishes on the `connection` event, polls as fallback).
import { getHost } from "../../platform/host";
import { confirmPairing } from "../../lib/pair-confirm";
import { openSafe, safeOpenUrl } from "../../lib/safe-open";
import { patchConnection, useConnections } from "../../lib/connections";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { isUpgradeRequired, type Connection, type ConnectionStart, type TelegramLink, type UnknownConnectionStart, type WhatsAppLink } from "@hermes/client";
import { brandCopy, relativeTime } from "../../lib/format";
import { errorMessage } from "../../lib/hermes";
import type { AppId } from "../marketing/app-glyph";
import { useT } from "../i18n/provider";
import { ChromeSetupSteps, SafariSetupSteps } from "../browser-setup";
import { ErrorBox, Modal, SecretInput, Spinner, copyText, cx } from "../ui";
import { useApp } from "./app-root";
import { useBrowserPresence } from "./browser-presence";
import { ConnectThisComputer, InstallGuide, openDesktopApp } from "./connect-computer";
import { Icon } from "./icons";
import { DrawnCheck } from "./pages-ui";
import { SocialLogo } from "./social-logo";
import type { SocialProvider } from "@hermes/protocol";
import { GLYPHS } from "../marketing/app-glyph";
import "./connections.css";
import { scrollBehavior } from "../../lib/motion";
import { lazyPart } from "../lazy-part";

// Dialogs and the QR encoder: split out of the first load (sf3-bundle), prefetched on idle.
import { BrowserDialog, InfoDialog, QrCode, QrLinkDialog, TelegramBotDialog } from "./connect/link-dialogs";
export { QrCode };

import { BrandMark, needsPlate, useBrandMark } from "./brand-mark";
const ShopifyConnectDialog = lazyPart(async () => (await import("./shopify-connect")).ShopifyConnectDialog);
const UpgradePrompt = lazyPart(async () => (await import("./billing")).UpgradePrompt);
const LOGO: Record<string, SocialProvider> = { google: "google", microsoft: "microsoft" };
/** Connection icon keys → the landing's integration glyphs (monochrome). */
const GLYPH: Record<string, AppId> = {
  slack: "slack", spotify: "spotify", github: "github", telegram: "telegram", notion: "notion", linear: "linear",
  whatsapp: "whatsapp", signal: "signal", plane: "duffel", claude: "claude", openai: "codex", shopify: "shopify",
};
const LOCAL_ICON: Record<string, string> = {
  key: "key", card: "card", laptop: "laptop", chrome: "chrome", safari: "safari", store: "store", cart: "store", basket: "store", travel: "globe",
  school: "learn", mail: "inbox", api: "code", book: "file-text", home: "home", food: "food", car: "car",
  // Services whose mark is in no open set: the icon of what they are for.
  oura: "moon", pipedrive: "people", monday: "table",
};
/** Icon keys that never have a brand mark: these do not wait for the marks to load. */
const PLAIN = new Set(["key", "card", "laptop", "api"]);

/** The app's tile: one neutral `.tile` for every app. The service's real logo where there is one (full colour before
 *  one colour), else the icon of what the service is for. The first letter is only the last resort for an app nobody
 *  has mapped yet. */
export function ConnIcon({ c, size = 44, dim }: { c: Pick<Connection, "icon" | "name"> & { id?: string }; size?: number; dim?: boolean }) {
  const preset = size === 44 ? "tile-lg" : size === 24 ? "tile-sm" : size === 32 ? "" : null;
  const style = preset === null ? { width: size, height: size, ...(size < 24 ? { borderRadius: "var(--r-xs)" } : {}) } : undefined;
  const logo = LOGO[c.id ?? ""] ?? LOGO[c.icon], glyph = GLYPH[c.icon], local = LOCAL_ICON[c.icon];
  const plain = !!logo || PLAIN.has(c.icon);
  const mark = useBrandMark(plain ? undefined : c.id, plain ? undefined : c.icon);
  return (
    <span aria-hidden className={cx("tile cn-icon", preset)} data-dim={dim || undefined} data-plate={needsPlate(mark) ? "" : undefined} style={{ fontSize: size >= 44 ? 16 : size >= 32 ? 14 : 12, ...style }}>
      {logo ? <SocialLogo provider={logo} className="" />
        : mark ? <BrandMark mark={mark} />
        : mark === undefined && !plain ? null
        : glyph ? <svg viewBox="0 0 24 24" focusable="false">{GLYPHS[glyph]}</svg>
        : local ? <Icon name={local} className="" />
        : c.name.slice(0, 1)}
    </span>
  );
}

/** Spinner + words while a flow waits for the other side. */
export function Waiting({ children }: { children: ReactNode }) {
  return <p className="cn-wait" aria-live="polite"><Spinner className="size-3.5" /><span>{children}</span></p>;
}
/** The finished state of a connect dialog: drawn check, one line, an optional muted line. */
export function Done({ title, children, testid }: { title: ReactNode; children?: ReactNode; testid?: string }) {
  return (
    <div className="cn-done" data-testid={testid} role="status">
      <DrawnCheck />
      <p className="cn-done-title">{title}</p>
      {children && <div className="cn-done-text">{children}</div>}
    </div>
  );
}
export function VaultNote({ children }: { children: ReactNode }) {
  return <p className="note"><Icon name="shield" className="" />{children}</p>;
}

export type Flow =
  | { k: "device_code"; c: Connection; userCode: string; verificationUri: string; flowId: string; expiresIn: number; interval: number }
  | { k: "paste_token"; c: Connection; flowId: string; authorizeUrl?: string }
  | { k: "info"; c: Connection; message: string }
  | { k: "qr_link"; c: Connection; message: string }
  | { k: "node_pair"; c: Connection; message: string }
  | { k: "extension"; c: Connection; browser: "chrome" | "safari" }
  | { k: "shop_install"; c: Connection; oauthConfigured: boolean }
  /** `upgrade`: the capability being allowed on a working connection ("base" = read access the user turned off). */
  | { k: "oauth"; c: Connection; url: string; blocked: boolean; popup: Window | null; flowId?: string; upgrade?: string }
  | { k: "telegram_bot"; c: Connection; start: TelegramStart }
  /** Finished: the dialog shows the drawn check for a moment (or until Done). */
  | { k: "done"; c: Connection; account?: string };
type TelegramStart = Extract<ConnectionStart, { kind: "telegram_bot" }>;

/** A phone-sized screen (or the phone app): Telegram opens on this device, so a QR would be pointless. */
const onPhoneNow = () => getHost().kind === "mobile" || (typeof window !== "undefined" && !!window.matchMedia?.("(max-width: 640px)").matches);

const B = (c: ReactNode) => <b className="text-text">{c}</b>;

/** The OAuth flow's inline state, for a caller that draws the waiting / blocked / abandoned states itself. */
export interface OAuthWait { id: string; url: string; blocked: boolean; abandoned: boolean; upgrade?: string; retry(): void; cancel(): void }

/**
 * Waits for an OAuth flow by polling the flow's own outcome (a reconnect leaves the card itself "connected", so the card
 * can't tell): done when it connects, `failed` when the provider denied or the exchange failed (a failed flow can't be
 * resumed; retry starts a fresh one), "abandoned" when the provider window closed without finishing. A server without
 * flow ids, or a card that wasn't connected before, also finishes as soon as the shared list reads "connected".
 */
function useOAuthWait(flow: Extract<Flow, { k: "oauth" }> | null, onConnected: () => void, onFailed: () => void): { abandoned: boolean; failed: boolean; setAbandoned: (v: boolean) => void } {
  const { client } = useApp();
  const { list } = useConnections();
  const cb = useRef({ onConnected, onFailed });
  cb.current = { onConnected, onFailed };
  const [abandoned, setAbandoned] = useState(false);
  const [failed, setFailed] = useState(false);
  const done = useRef<Flow | null>(null);
  const finish = useCallback((f: Flow) => { if (done.current !== f) { done.current = f; cb.current.onConnected(); } }, []);
  useEffect(() => { setAbandoned(false); setFailed(false); }, [flow]);
  const live = flow ? list?.find((x) => x.id === flow.c.id) : undefined;
  const cardTells = !!flow && (!flow.flowId || flow.c.state !== "connected");
  useEffect(() => { if (flow && cardTells && live?.state === "connected") finish(flow); }, [flow, cardTells, live?.state, finish]);
  useEffect(() => {
    if (!flow) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => { if (!stopped && done.current !== flow) timer = setTimeout(tick, 1500); };
    const tick = async () => {
      try {
        const r = flow.flowId ? await client.pollConnection(flow.c.id, flow.flowId) : (await client.connections()).find((x) => x.id === flow.c.id);
        if (stopped || done.current === flow) return;
        if (r?.state === "connected") {
          stopped = true;
          patchConnection({ id: flow.c.id, state: "connected", ...(r.account ? { account: r.account } : {}) });
          finish(flow); return;
        }
        if (flow.flowId && r?.state === "not_connected") {
          stopped = true; done.current = flow;
          if ((r as { error?: string }).error !== "cancelled") { setFailed(true); cb.current.onFailed(); }
          return;
        }
        // The user closed the provider window without finishing: say so instead of waiting forever.
        if (flow.popup && flow.popup.closed) setAbandoned(true);
      } catch { /* keep polling */ }
      finally { schedule(); }
    };
    schedule();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [client, flow, finish]);
  return { abandoned, failed, setAbandoned };
}

/** Opens a provider sign-in page outside the app (the popup was blocked, or a shell has no popups). */
export function openSignIn(url: string) {
  const safe = safeOpenUrl(url);
  if (safe) void getHost().openExternal(safe);
}

/**
 * Connect any connection the same way the Connections tab does. `connect` must be called from the click handler (the
 * OAuth popup opens synchronously). With `inlineOAuth`, no OAuth modal opens: the caller draws `oauth` itself.
 */
export function useConnectFlow(opts: { inlineOAuth?: boolean; onDisconnect?: (c: Connection) => void } = {}): {
  connect: (c: Connection, how?: { access?: string }) => Promise<void>; busy: string | null; notConfigured: Record<string, string>;
  oauth: OAuthWait | null; dialogs: ReactNode;
} {
  const { client, bumpConnections, openCredential, toast } = useApp();
  const { list, reload } = useConnections();
  const t = useT("app.connections");
  const [busy, setBusy] = useState<string | null>(null);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [notConfigured, setNotConfigured] = useState<Record<string, string>>({});
  const flowRef = useRef(flow);
  flowRef.current = flow;

  const connect = useCallback(async (c: Connection, how: { access?: string } = {}) => {
    setBusy(c.id);
    // Open the popup synchronously (before awaiting) so browsers don't block it.
    // Mobile shells have no popups: a blank WebView window can hand off to an app intent (Gmail), so the sign-in opens
    // straight in the in-app browser once the URL is known.
    const inApp = getHost().kind === "mobile";
    const popup = c.kind === "oauth" && !inApp ? window.open("about:blank", "hermes-connect", "popup,width=520,height=700") : null;
    try {
      const s: ConnectionStart = await client.startConnection(c.id, how.access ? { access: how.access } : {});
      switch (s.kind) {
        case "oauth":
          { const safe = safeOpenUrl(s.url);
            if (inApp && safe) void getHost().openExternal(safe);
            else if (popup && !popup.closed) { if (safe) popup.location.href = safe; else popup.close(); }
            // An unusable sign-in URL: nothing opened, so say so instead of waiting on "Connecting…" forever.
            if (!safe) { toast(t("oauth.failed", { name: c.name }), "error"); if (s.flowId) void client.cancelConnection(c.id, s.flowId).catch(() => undefined); break; } }
          // An upgrade keeps the card connected while the user decides; only a (re)connect reads "Connecting…".
          if (!s.upgrade) patchConnection({ id: c.id, state: "connecting" });
          setFlow({ k: "oauth", c, url: s.url, blocked: !popup && !inApp, popup, flowId: s.flowId, ...(s.upgrade ? { upgrade: how.access ?? "base" } : {}) });
          break;
        case "telegram_bot":
          setFlow({ k: "telegram_bot", c, start: s });
          break;
        case "device_code":
          patchConnection({ id: c.id, state: "connecting" });
          setFlow({ k: "device_code", c, userCode: s.userCode, verificationUri: s.verificationUri, flowId: s.flowId, expiresIn: s.expiresIn, interval: Math.max(1, s.interval ?? 2) });
          break;
        case "paste_token":
          setFlow({ k: "paste_token", c, flowId: s.flowId, authorizeUrl: s.authorizeUrl });
          break;
        case "secret":
          openCredential(s.requestId, { service: c.name, fields: s.fields ?? c.fields, reason: t("credentialReason", { name: c.name, unlocks: c.unlocks.join(", ") }) });
          break;
        case "qr_link":
          setFlow(s.via === "edge" && (c.id === "whatsapp" || c.id === "telegram_account") ? { k: "qr_link", c, message: s.message } : { k: "info", c, message: s.message });
          break;
        case "node_pair":
          setFlow({ k: "node_pair", c, message: s.message });
          break;
        case "extension":
          setFlow({ k: "extension", c, browser: s.browser });
          break;
        case "shop_install":
          setFlow({ k: "shop_install", c, oauthConfigured: s.oauthConfigured });
          break;
        default: {
          // A kind this build doesn't know (a newer server): say so, never fail silently.
          const u = s as UnknownConnectionStart;
          toast(u.message ? brandCopy(u.message) : t("unsupported", { name: c.name }), "error");
        }
      }
    } catch (e) {
      popup?.close();
      const err = e as { status?: number; code?: string };
      if (err.status === 501 || err.code === "not_configured") setNotConfigured((n) => ({ ...n, [c.id]: errorMessage(e) }));
      else toast(errorMessage(e), "error");
    } finally { setBusy(null); }
  }, [client, openCredential, toast, t]);

  const closeFlow = useCallback(() => {
    const f = flowRef.current;
    // Closing an OAuth flow ends it server side (a late popup can't connect after Cancel); "Connecting…" was only local.
    const flowId = f?.k === "oauth" ? f.flowId : f?.k === "telegram_bot" ? f.start.flowId : undefined;
    if (f && flowId) void client.cancelConnection(f.c.id, flowId).catch(() => undefined).then(() => reload());
    setFlow(null); reload();
  }, [client, reload]);
  const connected = useCallback((c: Connection, account?: string) => {
    toast(account ? t("toast.connectedAs", { name: c.name, account }) : t("toast.connected", { name: c.name }), "success");
    bumpConnections();
  }, [toast, t, bumpConnections]);

  /** A dialog that finished: no toast, the dialog itself turns into the success state. */
  const finished = useCallback((c: Connection, account?: string) => { bumpConnections(); setFlow({ k: "done", c, account }); }, [bumpConnections]);

  const oauthFlow = flow?.k === "oauth" ? flow : null;
  const wait = useOAuthWait(oauthFlow, () => {
    if (!oauthFlow) return;
    if (oauthFlow.upgrade) { toast(t("toast.accessAllowed", { name: oauthFlow.c.name }), "success"); bumpConnections(); setFlow(null); }
    else if (opts.inlineOAuth) { connected(oauthFlow.c); setFlow(null); }
    else finished(oauthFlow.c, list?.find((x) => x.id === oauthFlow.c.id)?.account ?? undefined);
  }, () => {
    // The inline card has no failed state of its own: say so and drop back to its button (an upgrade changed nothing).
    if (oauthFlow && opts.inlineOAuth) { toast(t(oauthFlow.upgrade ? "oauth.upgradeFailed" : "oauth.failed", { name: oauthFlow.c.name }), "error"); setFlow(null); reload(); }
  });
  const oauth: OAuthWait | null = oauthFlow ? {
    id: oauthFlow.c.id, url: oauthFlow.url, blocked: oauthFlow.blocked, abandoned: wait.abandoned, upgrade: oauthFlow.upgrade,
    retry: () => { wait.setAbandoned(false); openSignIn(oauthFlow.url); }, cancel: closeFlow,
  } : null;

  const dialogs = (
    <>
      {flow?.k === "device_code" && <DeviceCodeDialog flow={flow} onClose={closeFlow} onConnected={bumpConnections} />}
      {flow?.k === "paste_token" && <PasteTokenDialog flow={flow} onClose={closeFlow} onConnected={() => finished(flow.c)} />}
      {flow?.k === "oauth" && !opts.inlineOAuth && <OAuthDialog key={flow.flowId ?? flow.url} flow={flow} abandoned={wait.abandoned} failed={wait.failed} onReopen={() => wait.setAbandoned(false)} onRetry={() => void connect(flow.c)} onClose={closeFlow} />}
      {flow?.k === "shop_install" && (
        <ShopifyConnectDialog c={flow.c} oauthConfigured={flow.oauthConfigured} onClose={closeFlow}
          onInstall={(url, popup) => { patchConnection({ id: flow.c.id, state: "connecting" }); setFlow({ k: "oauth", c: flow.c, url, blocked: !popup, popup }); }}
          onConnected={(store) => finished(flow.c, store.name || store.shop)} />
      )}
      {(flow?.k === "info" || flow?.k === "node_pair") && <InfoDialog flow={flow} onClose={closeFlow} />}
      {flow?.k === "extension" && (
        <BrowserDialog flow={flow} live={list?.find((x) => x.id === flow.c.id) ?? flow.c} onClose={closeFlow}
          onDisconnect={(c) => { setFlow(null); opts.onDisconnect?.(c); }} />
      )}
      {flow?.k === "qr_link" && <QrLinkDialog flow={flow} onClose={closeFlow} onConnected={bumpConnections} />}
      {flow?.k === "telegram_bot" && (
        <TelegramBotDialog key={flow.start.flowId} flow={flow} onCancel={closeFlow} onClose={() => { setFlow(null); reload(); }}
          onRetry={() => { setFlow(null); void connect(flow.c); }} onConnected={bumpConnections} />
      )}
      {flow?.k === "done" && <ConnectedDialog c={flow.c} account={flow.account} onClose={() => { setFlow(null); reload(); }} />}
    </>
  );
  return { connect, busy, notConfigured, oauth, dialogs };
}

/** Any flow that finished: drawn check, who it connected as, what Vixi can use now. Closes by itself after a moment. */
function ConnectedDialog({ c, account, onClose }: { c: Connection; account?: string; onClose: () => void }) {
  const t = useT("app.connections");
  const common = useT("app.common");
  const cb = useRef(onClose);
  cb.current = onClose;
  useEffect(() => { const timer = setTimeout(() => cb.current(), 2400); return () => clearTimeout(timer); }, []);
  return (
    <Modal open onClose={onClose} size="sm" title={t("toast.connected", { name: c.name })}
      footer={<button type="button" className="btn btn-primary" onClick={onClose} data-testid="connect-done-close">{common("done")}</button>}>
      <Done testid="connect-success" title={account ? t("state.connectedAs", { account }) : t("state.connected")}>{brandCopy(c.unlocks.join(" · "))}</Done>
    </Modal>
  );
}

/** Device code: big code, Copy & Open, polling until connected. */
function DeviceCodeDialog({ flow, onClose, onConnected }: { flow: Extract<Flow, { k: "device_code" }>; onClose: () => void; onConnected: () => void }) {
  const { client } = useApp();
  const t = useT("app.connections.device");
  const common = useT("app.common");
  const [state, setState] = useState<"waiting" | "connected" | "expired" | "error">("waiting");
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const done = useRef(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cb = useRef({ onClose, onConnected });
  cb.current = { onClose, onConnected };
  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current); }, []);
  const finish = useCallback(() => {
    if (done.current) return;
    done.current = true; setState("connected"); cb.current.onConnected();
    closeTimer.current = setTimeout(() => { closeTimer.current = null; cb.current.onClose(); }, 1800);
  }, []);
  useEffect(() => {
    const deadline = Date.now() + flow.expiresIn * 1000;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const intervalMs = Math.max(100, flow.interval * 1000);
    const schedule = () => { if (!stopped && !done.current) timer = setTimeout(tick, intervalMs); };
    const tick = async () => {
      if (stopped || done.current) return;
      if (Date.now() > deadline) { stopped = true; setState("expired"); return; }
      try {
        const r = await client.pollConnection(flow.c.id, flow.flowId);
        if (stopped || done.current) return;
        if (r.state === "connected") { stopped = true; finish(); return; }
      } catch (e) {
        if (!stopped) { stopped = true; setErr(errorMessage(e)); setState("error"); }
        return;
      }
      schedule();
    };
    schedule();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [client, flow, finish]);
  const local = flow.c.id === "codex" && getHost().kind !== "mobile";

  return (
    <Modal open onClose={onClose} size="sm" title={t("title", { name: flow.c.name })} description={state === "connected" ? undefined : t("description")}>
      <div className="cn-flow cn-flow-center" data-testid="device-code" data-state={state}>
        {state === "connected" ? <Done title={t("connected")} /> : (
          <>
            {local && <><LocalLoginButton id="codex" onConnected={finish} /><p className="rule-or w-full">{common("or")}</p></>}
            <p className="cn-code" aria-label={t("codeLabel", { code: flow.userCode.split("").join(" ") })}>{flow.userCode}</p>
            <button
              type="button" className="btn btn-primary btn-lg btn-block" disabled={state !== "waiting"}
              onClick={async () => { setCopied(await copyText(flow.userCode)); openSafe(flow.verificationUri); }}
            >
              <Icon name="copy" className="size-4" />{copied ? t("copiedOpening") : t("copyOpen")}
            </button>
            {state === "waiting" && <Waiting>{t("waiting")}</Waiting>}
            {state === "expired" && <p className="cn-wait" role="status">{t("expired")}</p>}
            {err && <div className="w-full text-start"><ErrorBox>{err}</ErrorBox></div>}
            <p className="field-help !mt-0">{t.rich("orOpen", { link: <a className="link" href={flow.verificationUri} target="_blank" rel="noopener noreferrer">{flow.verificationUri.replace(/^https?:\/\//, "")}</a> })}</p>
          </>
        )}
      </div>
    </Modal>
  );
}

/** Desktop app only: runs this Mac's own Claude Code / Codex login and connects with the result (no token to copy). */
function LocalLoginButton({ id, onConnected }: { id: "claude_code" | "codex"; onConnected: () => void }) {
  const { client } = useApp();
  const t = useT("app.connections.local");
  const host = getHost();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (host.kind === "mobile") return null; // phones have no Claude Code / Codex CLI to run
  if (!host.caps.localCli || !host.localLogin) return <OpenInAppLogin id={id} onConnected={onConnected} />;
  async function run() {
    setBusy(true); setErr(null);
    try {
      const r = await host.localLogin!(id);
      if (r.authJson) await client.completeConnection(id, { values: { "auth.json": r.authJson } });
      else if (r.token) await client.completeConnection(id, { token: r.token });
      else throw new Error("No login came back");
      onConnected();
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <div className="cn-flow w-full" data-testid="local-login">
      <button type="button" className="btn btn-secondary btn-block" disabled={busy} onClick={run}>{busy ? <Spinner /> : <Icon name="laptop" className="size-4" />}{t("button")}</button>
      {busy && <p className="field-help !mt-0 text-center">{t("working")}</p>}
      {err && <ErrorBox>{t("failed")} {err}</ErrorBox>}
    </div>
  );
}

/** Website: opens the Vixi desktop app, which runs this computer's own login and connects; the dialog closes when the card turns connected. */
function OpenInAppLogin({ id, onConnected }: { id: "claude_code" | "codex"; onConnected: () => void }) {
  const { client } = useApp();
  const t = useT("app.connections.local");
  const tc = useT("app.connections.computer");
  const [waiting, setWaiting] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [missing, setMissing] = useState(false);
  const cb = useRef(onConnected);
  cb.current = onConnected;
  useEffect(() => {
    if (!waiting) return;
    const deadline = Date.now() + 240_000;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => { if (!stopped) timer = setTimeout(tick, 2000); };
    const tick = async () => {
      try {
        const list = await client.connections();
        if (stopped) return;
        if (list.find((x) => x.id === id)?.state === "connected") { stopped = true; cb.current(); return; }
        if (Date.now() > deadline) { stopped = true; setWaiting(false); setTimedOut(true); return; }
      } catch { /* keep polling */ }
      finally { schedule(); }
    };
    schedule();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [waiting, client, id]);
  return (
    <div className="cn-flow w-full" data-testid="open-in-app-login">
      <button type="button" className="btn btn-secondary btn-block" disabled={waiting} onClick={() => { setTimedOut(false); setMissing(false); setWaiting(true); void openDesktopApp(`tavix://connections?auto=${id}`).then((ok) => { if (!ok) { setWaiting(false); setMissing(true); } }); }}>
        {waiting ? <Spinner /> : <Icon name="laptop" className="size-4" />}{t("buttonApp")}
      </button>
      {waiting && <p className="field-help !mt-0 text-center">{t("workingApp")}</p>}
      {timedOut && <p className="field-error !mt-0 text-center" role="alert">{t("timeoutApp")}</p>}
      {missing && <InstallGuide />}
      {!missing && !waiting && <p className="field-help !mt-0 text-center"><a className="link" href="/downloads" target="_blank" rel="noopener noreferrer">{tc("getApp")}</a></p>}
    </div>
  );
}

/** Paste token: one field (e.g. `claude setup-token`). */
function PasteTokenDialog({ flow, onClose, onConnected }: { flow: Extract<Flow, { k: "paste_token" }>; onClose: () => void; onConnected: () => void }) {
  const { client } = useApp();
  const t = useT("app.connections.paste");
  const tl = useT("app.connections.local");
  const common = useT("app.common");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const label = flow.c.fields?.[0]?.label ?? t("tokenFallback");
  const local = flow.c.id === "claude_code" && getHost().kind !== "mobile";
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { await client.completeConnection(flow.c.id, { flowId: flow.flowId, token: token.trim() }); setToken(""); onConnected(); }
    catch (e2) { setErr(errorMessage(e2)); } finally { setBusy(false); }
  }
  return (
    <Modal
      open onClose={onClose} title={t("title", { name: flow.c.name })}
      description={flow.c.id === "claude_code" ? t.rich("descriptionClaude", { code: (c) => <code className="font-mono text-text">{c}</code> }) : t("description")}
      footer={<>
        <button type="button" className="btn btn-ghost" onClick={onClose}>{common("cancel")}</button>
        <button type="submit" form="paste-form" className="btn btn-primary" disabled={!token.trim() || busy}>{busy && <Spinner />}{t("connect")}</button>
      </>}
    >
      <form id="paste-form" onSubmit={submit} className="cn-flow" data-testid="paste-token">
        {local && <><LocalLoginButton id="claude_code" onConnected={onConnected} /><p className="rule-or">{tl("orManual")}</p></>}
        {flow.authorizeUrl && (
          <a href={flow.authorizeUrl} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-block"><Icon name="external" className="size-4" />{t("openAuthorize")}</a>
        )}
        <div>
          <label htmlFor="paste-token" className="label">{label.replace(/`/g, "")}</label>
          <SecretInput id="paste-token" value={token} onChange={(v) => { setToken(v); setErr(null); }} autoFocus placeholder="sk-ant-…" />
          {err && <p className="field-error" role="alert" data-testid="paste-error">{err}</p>}
        </div>
        <VaultNote>{t("vaultNote")}</VaultNote>
      </form>
    </Modal>
  );
}

/**
 * OAuth: popup to the provider; useOAuthWait finishes it when the flow connects. A failed or denied flow can't be
 * resumed, so "Try again" starts a fresh one (`onRetry`); an abandoned window just reopens the same sign-in page.
 */
function OAuthDialog({ flow, abandoned, failed, onReopen, onRetry, onClose }: { flow: Extract<Flow, { k: "oauth" }>; abandoned: boolean; failed: boolean; onReopen: () => void; onRetry: () => void; onClose: () => void }) {
  const t = useT("app.connections.oauth");
  const ta = useT("app.connections.access");
  const common = useT("app.common");
  const ti = useT("app.connections.info");
  // The sign-in link is the main action only when the user has to act (popup blocked, window closed).
  const act = abandoned || flow.blocked;
  // "Connecting…" only while it really is: once it failed or the window was closed, the title goes back to "Connect GitHub".
  const title = flow.upgrade && flow.upgrade !== "base" ? t("upgradeTitle", { access: ta(flow.upgrade) }) : failed || abandoned ? ti("title", { name: flow.c.name }) : t("title", { name: flow.c.name });
  return (
    <Modal open onClose={onClose} size="sm" title={title} description={failed || abandoned ? undefined : t("description")}
      footer={failed
        ? <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>{common("cancel")}</button>
          <button type="button" className="btn btn-primary" onClick={onRetry} data-testid="oauth-retry">{common("retry")}</button>
        </>
        : <button type="button" className="btn btn-ghost" onClick={onClose} data-testid="oauth-cancel">{common("cancel")}</button>}>
      <div className="cn-flow cn-flow-center" data-testid="oauth-wait" data-state={failed ? "failed" : abandoned ? "abandoned" : "waiting"}>
        <ConnIcon c={flow.c} />
        {failed ? (
          <p className="cn-done-text !text-text" role="alert" data-testid="oauth-failed">{t(flow.upgrade ? "upgradeFailed" : "failed", { name: flow.c.name })}</p>
        ) : (
          <>
            {abandoned
              ? <p className="cn-done-text !text-text" role="status" data-testid="oauth-abandoned">{t("abandoned", { name: flow.c.name })}</p>
              : flow.blocked ? <p className="cn-done-text !text-text" role="status">{t("blocked")}</p>
              : <Waiting>{t("waiting", { name: flow.c.name })}</Waiting>}
            <a href={flow.url} target="_blank" rel="noopener" className={cx("btn btn-block", act ? "btn-primary" : "btn-secondary")} onClick={onReopen}>
              <Icon name="external" className="size-4" />{abandoned ? common("retry") : t("openSignIn")}
            </a>
          </>
        )}
      </div>
    </Modal>
  );
}

