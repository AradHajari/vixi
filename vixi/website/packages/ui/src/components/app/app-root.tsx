"use client";
import { mergeCredentialQueue } from "../../lib/credential-queue";
import { clearAccountStorage } from "../../lib/outbox";
import { NAV_STOPPED, appLink, usePathname, useRouter } from "../../platform/router";
import { createContext, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Billing, CredentialRequest, HermesClient, InstanceState, Payment, Settings, User } from "@hermes/client";
import { upsertPayment } from "@hermes/protocol";
import { signInHref } from "../../lib/sign-in-link";
import { approvePairCode, pairErrorMessage, takePairCode } from "../../lib/pair-confirm";
import { DEVICE_PRESENCE, DeviceStore, SESSION_ACTIVITY, type SessionActivity } from "@hermes/client";
import { useTabAttention } from "./tab-attention";
import { notificationPath } from "../../lib/attention";
import { errorMessage, getHermes, getHermesClient, type Hermes } from "../../lib/hermes";
import { notifyPrefsStore } from "../../lib/notify-prefs";
import { enableNotifications, localNotificationsOn, localSessionNotifier, noticeTarget, notificationsOn, notifyMode, NotifyError, reminderAlert, upgradeNotifyMode, type NotifyMode } from "../../lib/device-notify";
import { isSelfHosted } from "../../lib/edition";
import { etaLabel, gateAction, gateMode as queueGateMode, keepIfSame } from "../../lib/instance-gate";
import { getHost } from "../../platform/host";
import { Vixi } from "../brand/mascot";
import { useT } from "../i18n/provider";
import { tf } from "../../lib/i18n/fallback";
import { setUiTranslator } from "../../lib/ui-text";
import { ErrorBox, Spinner, useThemeSync } from "../ui";
import { Icon } from "./icons";
import "./app.css";
import { CredentialModal, EngineChoiceModal } from "./modals";
import { ReportProblemDialog } from "./report-problem";
import { handleReportRequests } from "../../lib/report-problem";
import { instanceGate, needsInstance } from "../../lib/control-plane-pages";
import { ConfirmHost } from "./confirm";
import { ServerControl } from "../server-picker";
import { BillingBanner } from "./billing-banner";
import { ClassInvitesBanner } from "../learn/invites";
import { PaymentsBanner, PaymentsProvider } from "./payments";
import { PasswordModal, VerifyEmailBanner } from "./account-security";
import { keepOnboardingSeen } from "./onboarding-logic";
import { resetDraftStore } from "./chat/draft-store";
import { SidebarProvider, SidebarToggle, useSidebar } from "./side";
import { UiGlyph } from "./chat/tool-icons";

type WsState = "connecting" | "open" | "closed";
export type EngineInfo = Awaited<ReturnType<HermesClient["codingEngine"]>>;
import { Tips } from "./tips";
import { pushToast } from "./toast-stack";
interface ToastAction { label: string; onClick: () => void }
interface Toast { id: number; text: string; kind: "info" | "success" | "error"; leaving?: boolean; action?: ToastAction; key?: string }
/** `key`: a toast with the same key that is still showing is replaced in place (one per topic, e.g. "billing"). */
export interface ToastOpts { action?: ToastAction; ms?: number; key?: string }

interface AppCtx {
  h: Hermes;
  client: HermesClient;
  user: User;
  instance: InstanceState;
  settings: Settings;
  setSettings: (s: Settings) => void;
  ws: WsState;
  credentialQueue: CredentialRequest[];
  /** Show a credential request now (fetching it if the WS event has not arrived yet). */
  openCredential: (id: string, fallback?: Partial<CredentialRequest>) => void;
  resolveCredential: (id: string) => void;
  /** Every payment of this user, live (WS `payment` events; refetched on every (re)connect). */
  payments: Payment[];
  upsertPayment: (p: Payment) => void;
  /** The chat open right now (its payments render inline, the rest in the banner). */
  openSessionId: string | null;
  setOpenSessionId: (id: string | null) => void;
  /** Bumped by WS `payment_method` events (added/default/removed on any device): refetch the methods. */
  methodsVersion: number;
  connectionsVersion: number;
  bumpConnections: () => void;
  engine: EngineInfo | null;
  refreshEngine: () => Promise<void>;
  /** Show a toast (4 s, or `ms`), optionally with one action button. Returns its id for `dismissToast`. */
  toast: (text: string, kind?: Toast["kind"], opts?: ToastOpts) => number;
  dismissToast: (id: number) => void;
  /** Open the in-app Report a problem dialog. */
  openReport: () => void;
  /** Signs out; `next` (an app path) is where to continue after signing in again (e.g. an invite link). */
  signOut: (next?: string) => Promise<void>;
  /** The user's plan (null until loaded, or on an older server without plans). Live via WS `billing` events. */
  billing: Billing | null;
  setBilling: (b: Billing) => void;
  reloadBilling: () => Promise<void>;
  /** Subscribe to realtime `events` frames of one kind (e.g. "capture", "edu"). Returns the unsubscribe. */
  onEvent: (kind: string, fn: (body: unknown) => void) => () => void;
  /** Replace the signed-in user (after a password or email change). */
  setUser: (u: User) => void;
  /** Opens the Set/Change password sheet (`cleared`: explains why the old password was removed). */
  openPassword: (reason?: "cleared") => void;
  /** Why the last wake was refused (e.g. at capacity); the chat shows it above the composer while Vixi wakes. */
  wakeError: string | null;
  retryWake: () => Promise<void>;
  /** The one store of this account's devices and which are online (see use-devices.ts for the hooks). */
  devices: DeviceStore;
  /**
   * Runs `fn` every time the realtime socket comes back after a drop (sleep, a deploy, a network change): whatever
   * events it would have delivered meanwhile are lost, so reload what they keep fresh. Returns the unsubscribe.
   */
  onReconnect: (fn: () => void) => () => void;
  /** Try the realtime socket again now instead of waiting for the next automatic attempt. */
  reconnectNow: () => void;
}

export interface AppClientCtx {
  h: Hermes;
  client: HermesClient;
  user: User;
  setUser: (u: User) => void;
  signOut: (next?: string) => Promise<void>;
  openReport: () => void;
  openPassword: (reason?: "cleared") => void;
  devices: DeviceStore;
}

export interface AppInstanceCtx {
  instance: InstanceState;
  ws: WsState;
  wakeError: string | null;
  retryWake: () => Promise<void>;
  onReconnect: (fn: () => void) => () => void;
  reconnectNow: () => void;
  onEvent: (kind: string, fn: (body: unknown) => void) => () => void;
}

export interface AppToastCtx {
  toast: (text: string, kind?: Toast["kind"], opts?: ToastOpts) => number;
  dismissToast: (id: number) => void;
}

export interface AppPaymentsCtx {
  payments: Payment[];
  upsertPayment: (p: Payment) => void;
  openSessionId: string | null;
  setOpenSessionId: (id: string | null) => void;
  methodsVersion: number;
}

export interface AppAccountCtx {
  settings: Settings;
  setSettings: (s: Settings) => void;
  billing: Billing | null;
  setBilling: (b: Billing) => void;
  reloadBilling: () => Promise<void>;
  engine: EngineInfo | null;
  refreshEngine: () => Promise<void>;
  connectionsVersion: number;
  bumpConnections: () => void;
  credentialQueue: CredentialRequest[];
  openCredential: (id: string, fallback?: Partial<CredentialRequest>) => void;
  resolveCredential: (id: string) => void;
}

/** Lightweight external store for toasts so toast mutations never re-render AppRoot or its consumers (FE-003 + FE-005). */
export class ToastStore {
  private list: Toast[] = [];
  private listeners = new Set<() => void>();
  private timers = new Map<number, Set<ReturnType<typeof setTimeout>>>();

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  getSnapshot = (): Toast[] => this.list;

  private emit() {
    for (const fn of this.listeners) fn();
  }

  private clearTimers(id: number) {
    const set = this.timers.get(id);
    if (!set) return;
    for (const t of set) clearTimeout(t);
    this.timers.delete(id);
  }

  private schedule(id: number, fn: () => void, ms: number) {
    let set = this.timers.get(id);
    if (!set) { set = new Set(); this.timers.set(id, set); }
    const t = setTimeout(() => {
      set!.delete(t);
      if (set!.size === 0) this.timers.delete(id);
      fn();
    }, Math.max(0, ms));
    set.add(t);
  }

  dismiss = (id: number): void => {
    this.clearTimers(id);
    if (!this.list.some((x) => x.id === id)) return;
    this.list = this.list.map((x) => (x.id === id ? { ...x, leaving: true } : x));
    this.emit();
    this.schedule(id, () => {
      this.list = this.list.filter((x) => x.id !== id);
      this.emit();
    }, 200);
  };

  push = (text: string, kind: Toast["kind"] = "info", opts: ToastOpts = {}): number => {
    const id = Date.now() + Math.random();
    // Long enough to act on: a toast with a button (Undo, Open) or an error stays longer than a plain "Saved".
    const life = opts.ms ?? (opts.action ? 7000 : kind === "error" ? 6000 : 4000);
    const key = opts.key;
    const prev = this.list;
    const next = pushToast(prev, { id, text, kind, action: opts.action, ...(key ? { key } : {}) } as Toast);
    // Cancel timers for any evicted or key-replaced toasts so they never leak or fire stale updates.
    const keptIds = new Set(next.map((x) => x.id));
    for (const old of prev) {
      if (!keptIds.has(old.id)) this.clearTimers(old.id);
    }
    this.list = next;
    this.emit();
    this.expire(id, life);
    return id;
  };

  private expire(id: number, life: number) {
    this.schedule(id, () => {
      this.list = this.list.map((x) => (x.id === id ? { ...x, leaving: true } : x));
      this.emit();
    }, life - 200);
    this.schedule(id, () => {
      this.list = this.list.filter((x) => x.id !== id);
      this.emit();
    }, life);
  }

  /** A toast under the pointer or the keyboard stays (so its button can be reached); `release` lets it leave again. */
  hold = (id: number): void => {
    if (this.list.some((x) => x.id === id && !x.leaving)) this.clearTimers(id);
  };

  release = (id: number, ms = 2000): void => {
    if (this.timers.has(id) || !this.list.some((x) => x.id === id && !x.leaving)) return;
    this.expire(id, ms);
  };

  dispose = (): void => {
    for (const id of [...this.timers.keys()]) this.clearTimers(id);
    this.list = [];
  };
}

const Ctx = createContext<AppCtx | null>(null);
const ClientCtx = createContext<AppClientCtx | null>(null);
const InstanceCtx = createContext<AppInstanceCtx | null>(null);
const ToastCtx = createContext<AppToastCtx | null>(null);
const PaymentsCtx = createContext<AppPaymentsCtx | null>(null);
const AccountCtx = createContext<AppAccountCtx | null>(null);

export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("useApp outside AppRoot");
  return c;
}

/** The app context when there is one (component harnesses and tests render screens without AppRoot). */
export function useAppOptional(): AppCtx | null { return useContext(Ctx) ?? null; }

/** Focused slice hooks (FE-005): subscribe only to the slice you need to avoid unrelated re-renders. */
export function useAppClient(): AppClientCtx {
  const c = useContext(ClientCtx);
  if (!c) throw new Error("useAppClient outside AppRoot");
  return c;
}
export function useAppInstance(): AppInstanceCtx {
  const c = useContext(InstanceCtx);
  if (!c) throw new Error("useAppInstance outside AppRoot");
  return c;
}
export function useAppToast(): AppToastCtx {
  const c = useContext(ToastCtx);
  if (!c) throw new Error("useAppToast outside AppRoot");
  return c;
}
export function useAppPayments(): AppPaymentsCtx {
  const c = useContext(PaymentsCtx);
  if (!c) throw new Error("useAppPayments outside AppRoot");
  return c;
}
export function useAppAccount(): AppAccountCtx {
  const c = useContext(AccountCtx);
  if (!c) throw new Error("useAppAccount outside AppRoot");
  return c;
}

type Phase = { k: "loading" } | { k: "error"; message: string } | { k: "ready" };
/** The device store's safety poll while the page is visible (presence events and reconnects do the real work). */
const DEVICES_POLL_MS = 60_000;

/** Sign-out leaves nothing of this account in the browser: drafts, queued messages, notes, workspace panels, study context. */
function wipeAccountStorage() {
  try { clearAccountStorage(localStorage); } catch { /* storage blocked */ }
  try { clearAccountStorage(sessionStorage); } catch { /* storage blocked */ }
  resetDraftStore(); // and the drafts in memory: chips, running uploads, thumbnails
}

const HANDLED_KEY = "vixi:credential-requests-handled";
function readHandledCredentials(): string[] {
  try { const v = JSON.parse(localStorage.getItem(HANDLED_KEY) ?? "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(-100) : []; } catch { return []; }
}
function writeHandledCredentials(ids: Set<string>) {
  try { localStorage.setItem(HANDLED_KEY, JSON.stringify([...ids].slice(-100))); } catch { /* storage blocked */ }
}

export function AppRoot({ children }: { children: ReactNode }) {
  useThemeSync();
  const tr = useT("app.nav");
  // Plain helpers (errorMessage, relativeTime, ...) read their copy from this translator.
  setUiTranslator(useT("app.lib"));
  const trRef = useRef(tr);
  trRef.current = tr;
  const router = useRouter();
  const routerRef = useRef(router);
  routerRef.current = router;
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const [phase, setPhase] = useState<Phase>({ k: "loading" });
  const [h, setH] = useState<Hermes | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [instance, setInstance] = useState<InstanceState | null>(null);
  // Vixi came up while you watched it start: it celebrates for a beat before the chat opens (not under reduced motion).
  const [readyBeat, setReadyBeat] = useState(false);
  const readyFrom = useRef<InstanceState | null>(null);
  const prevInstance = useRef<InstanceState | null>(null);
  useEffect(() => {
    const prev = prevInstance.current;
    prevInstance.current = instance;
    if (instance?.status !== "running" || !prev || prev.status === "running" || prev.status === "error") return;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // The chat stayed usable while Vixi woke (inline gate): no celebration over a composer someone is typing into.
    if (instanceGate(pathnameRef.current, prev.status, !prev.wokeAt && !prev.lastActiveAt) === "inline") return;
    readyFrom.current = prev;
    setReadyBeat(true);
  }, [instance]);
  useEffect(() => {
    if (!readyBeat) return;
    const t = setTimeout(() => setReadyBeat(false), 1100);
    return () => clearTimeout(t);
  }, [readyBeat]);
  const [settings, setSettingsRaw] = useState<Settings | null>(null);
  // Every settings reply goes through here: a reply that predates the finished welcome never brings it back (keepOnboardingSeen).
  const setSettings = useCallback((s: Settings) => setSettingsRaw((prev) => keepOnboardingSeen(prev, s)), []);
  const [ws, setWs] = useState<WsState>("connecting");
  const wsRef = useRef(ws);
  wsRef.current = ws;
  const [credentialQueue, setCredQueue] = useState<CredentialRequest[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [openSessionId, setOpenSessionId] = useState<string | null>(null);
  const [methodsVersion, setMethodsVersion] = useState(0);
  // Ids the user already handled (saved, declined, dismissed). A list fetched before that must not bring them back.
  // Kept in this browser too (a reload must not bring a dismissed sheet back and swallow the composer).
  const handled = useRef<Set<string>>(null as unknown as Set<string>);
  if (handled.current === null) handled.current = new Set(readHandledCredentials());
  const addCredentials = useCallback((rs: CredentialRequest[]) => {
    setCredQueue((q) => mergeCredentialQueue(q, rs, handled.current));
  }, []);
  const addPayments = useCallback((ps: Payment[]) => setPayments((list) => ps.reduce(upsertPayment, list)), []);
  const upsertOne = useCallback((p: Payment) => setPayments((list) => upsertPayment(list, p)), []);
  const [connectionsVersion, setConnectionsVersion] = useState(0);
  const [engine, setEngine] = useState<EngineInfo | null>(null);
  const toastStoreRef = useRef<ToastStore | null>(null);
  if (toastStoreRef.current === null) toastStoreRef.current = new ToastStore();
  const toastStore = toastStoreRef.current;
  useEffect(() => () => { toastStore.dispose(); }, [toastStore]);
  const [wakeError, setWakeError] = useState<string | null>(null);
  const [billing, setBilling] = useState<Billing | null>(null);
  // Keep the query: an invite link (/app/work/join?token=…) must survive the trip through sign-in or sign-up.
  // `signed_out`: the server ended this session (Sign out everywhere, a password reset, another tab): the sign-in page says so.
  // The hash too: /app/settings#usage comes back to that section (QA #95).
  const toSignIn = useCallback((reason?: "signed_out") => {
    const w = typeof window === "undefined" ? null : window.location;
    // Refs, not closure values: `load` depends on this, and a new identity per route change re-ran the whole account load
    // (Splash, a black frame, every request again) on each navigation.
    routerRef.current.replace(signInHref({ pathname: pathnameRef.current, search: w?.search ?? "", hash: w?.hash ?? "" }, reason));
  }, []);
  const [passwordOpen, setPasswordOpen] = useState<null | { reason?: "cleared" }>(null);
  const openPassword = useCallback((reason?: "cleared") => setPasswordOpen({ reason }), []);
  // Standalone pages (approve a browser's pairing code) only need the account: no app shell, no instance gate, no wake.
  const bare = (pathname ?? "").startsWith("/app/connect/"); // not /app/connections
  const signedOut = useRef(false);
  const listeners = useRef(new Map<string, Set<(body: unknown) => void>>());
  const onEvent = useCallback((kind: string, fn: (body: unknown) => void) => {
    let set = listeners.current.get(kind);
    if (!set) listeners.current.set(kind, (set = new Set()));
    set.add(fn);
    return () => { set!.delete(fn); };
  }, []);
  const reconnectFns = useRef(new Set<() => void>());
  const onReconnect = useCallback((fn: () => void) => {
    reconnectFns.current.add(fn);
    return () => { reconnectFns.current.delete(fn); };
  }, []);
  const connRef = useRef<{ retryNow: () => void; viewingChanged: () => unknown } | null>(null);
  const reconnectNow = useCallback(() => connRef.current?.retryNow(), []);
  // Shells without remote push (desktop, a mobile build without Firebase): chat "done" / "needs your input" as local notifications while the app runs.
  const openSessionRef = useRef<string | null>(null);
  openSessionRef.current = openSessionId;
  const notifier = useRef<ReturnType<typeof localSessionNotifier> | null>(null);
  useEffect(() => {
    // The person's notification settings (global, per event, workspace / project / chat) decide too (docs/NOTIFICATIONS.md).
    const c = h?.client;
    const prefs = c ? notifyPrefsStore(c) : null;
    const sink = localSessionNotifier(getHost(), () => openSessionRef.current, (event, sessionId, workspaceId) => prefs?.allowed(event, { sessionId, workspaceId }) ?? true);
    notifier.current = sink;
    if (prefs && user) void prefs.load();
    const offPrefs = prefs ? onEvent("settings.notify", () => void prefs.load()) : () => undefined;
    const offActivity = onEvent(SESSION_ACTIVITY, (b) => sink(b as SessionActivity));
    return () => { offPrefs(); offActivity(); };
  }, [onEvent, h?.client, user]);
  // Desktop shells that cannot report a notice click: activated right after a notice = open its chat. The Tauri app reports
  // clicks (host.noticeClicks: the click opens the chat through onDeepLink), so it does not guess.
  useEffect(() => {
    if (getHost().kind !== "desktop" || getHost().noticeClicks || typeof window === "undefined") return;
    const onFocus = () => {
      const path = noticeTarget(notifier.current?.last ?? null, Date.now());
      if (!path || !notifier.current) return;
      notifier.current.last = null;
      routerRef.current.push(path);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  // The chat on screen changed: the server hears it now (contract D), not at the next 60 s repeat.
  useEffect(() => { connRef.current?.viewingChanged(); }, [openSessionId]);
  // A background tab flashes its title and dots its favicon while a chat needs the user (or just finished).
  useTabAttention(onEvent);
  // A web push notification clicked while this tab could not be navigated by the service worker: open that chat here.
  useEffect(() => {
    const sw = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
    if (!sw) return;
    const onMsg = (e: MessageEvent) => { const path = notificationPath(e.data); if (path) routerRef.current.push(path); };
    sw.addEventListener("message", onMsg);
    return () => sw.removeEventListener("message", onMsg);
  }, []);

  const dismissToast = useCallback((id: number) => toastStore.dismiss(id), [toastStore]);
  const toast = useCallback((text: string, kind: Toast["kind"] = "info", opts: ToastOpts = {}) => toastStore.push(text, kind, opts), [toastStore]);
  const [reportOpen, setReportOpen] = useState(false);
  const openReport = useCallback(() => setReportOpen(true), []);
  // Other shells (the Capacitor shake handler) ask for the dialog through a window event. The dialog is only mounted once the
  // app is ready, so on the splash and load-error screens the request is left unclaimed and the shell falls back to email.
  const reportable = useRef(false);
  useEffect(() => handleReportRequests(() => {
    if (!reportable.current) return false;
    setReportOpen(true);
    return true;
  }), []);

  // 1. Load client + account.
  const load = useCallback(async () => {
    setPhase({ k: "loading" });
    try {
      // The account read goes out with /v1/config, not after it (sf2-perf: one round trip less before the app shows).
      const early = await getHermesClient();
      if (!early.signedIn) { toSignIn(); return; }
      early.opts.onAuthChange = (signedIn) => {
        if (signedIn || signedOut.current) return;
        // Signed out by the server (or in another tab): leave nothing of the account behind, then say why.
        signedOut.current = true;
        wipeAccountStorage();
        toSignIn("signed_out");
      };
      const [hx, me] = await Promise.all([getHermes(), early.me()]);
      setH(hx); setUser(me.user); setInstance(me.instance); setSettingsRaw(me.settings); // the account's own read: nothing to keep from before
      setPhase({ k: "ready" });
      // Reminders and schedules follow the zone of the device in use: saved without asking (UX-CONN-13).
      void hx.client.syncTimeZone(me.settings).then((s) => { if (s) setSettings(s); }).catch(() => undefined);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 401) { toSignIn(); return; }
      setPhase({ k: "error", message: errorMessage(e) });
    }
  }, [toSignIn]);
  useEffect(() => { void load(); }, [load]);

  // A sign-in notice (?notice=password_cleared from finishAuth) is shown once, then dropped from the address.
  useEffect(() => {
    if (phase.k !== "ready" || typeof window === "undefined") return;
    const q = new URLSearchParams(window.location.search);
    const notice = q.get("notice");
    if (!notice) return;
    q.delete("notice");
    const rest = q.toString(); // not q.size: Safari before 17 lacks it, which would drop the other parameters
    router.replace(`${pathname || "/app"}${rest ? `?${rest}` : ""}${window.location.hash}`);
    if (notice === "password_cleared") setPasswordOpen({ reason: "cleared" });
  }, [phase.k, pathname, router]);

  const client = h?.client ?? null;
  // A helper's ask (account event swarm.ask, docs/SWARM.md §14.2) raises its own local notice that opens that helper.
  useEffect(() => client?.events?.on("swarm.ask", (b) => notifier.current?.ask(b.sessionId, b.ask)), [client]);

  // One device store per signed-in account (never module state: a second account must not see the first one's computers).
  const userId = user?.id ?? null;
  // Live computer status is read from the instance only once it runs (the effect on `status` below says when).
  const devices = useMemo(() => (client ? new DeviceStore(client, { userId, instanceRunning: false }) : null), [client, userId]);
  useEffect(() => {
    if (!devices) return;
    void devices.refresh().catch(() => undefined);
    const offPresence = onEvent(DEVICE_PRESENCE, (b) => devices.applyPresence(b));
    // A computer paired, renamed or removed on another device arrives as a `connection` event.
    const offConn = onEvent("connection", () => devices.refreshSoon());
    const offRe = onReconnect(() => void devices.refresh().catch(() => undefined));
    const reload = () => { if (document.visibilityState === "visible") void devices.refresh().catch(() => undefined); };
    document.addEventListener("visibilitychange", reload);
    window.addEventListener("online", reload);
    // The one slow poll left (it replaces three fast ones): a Mac's permission and control state has no event of its own.
    // Only while the account has a computer: one that pairs later arrives through the `connection`/presence events above.
    const iv = setInterval(() => { if (devices.getState().computers?.length) reload(); }, DEVICES_POLL_MS);
    return () => { offPresence(); offConn(); offRe(); document.removeEventListener("visibilitychange", reload); window.removeEventListener("online", reload); clearInterval(iv); devices.dispose(); };
  }, [devices, onEvent, onReconnect]);

  // A laptop that travels: re-check the device's time zone when the app comes back to the front (at most every 10 min).
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  useEffect(() => {
    if (!client || !user) return;
    let last = Date.now();
    const onVis = () => {
      const s = settingsRef.current;
      if (document.visibilityState !== "visible" || !s || Date.now() - last < 600_000) return;
      last = Date.now();
      void client.syncTimeZone(s).then((n) => { if (n) setSettings(n); }).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [client, user]);

  // 2. Realtime: presence + events.
  useEffect(() => {
    if (!client || !user) return;
    let opens = 0;
    const conn = client.connect({
      // Contract D: the chat on screen, so the server skips its "done" push. A window behind another app is not being
      // looked at, so it claims nothing (foreground itself stays "the page is visible", as before).
      viewing: () => (document.hasFocus() ? openSessionRef.current : null),
      onState: (st) => {
        setWs(st);
        // Events pushed while the socket was down are lost: catch up on (re)connect.
        if (st === "open") {
          // The first open needs no catch-up: the loads below (on sign-in / once running) are already on their way.
          if (opens++ > 0) {
            client.credentialRequests().then(addCredentials, () => undefined);
            client.payments({ limit: 100 }).then(addPayments, () => undefined);
            setConnectionsVersion((v) => v + 1);
          }
          // Local "done" notices compare against the last state seen: the list gives them one on start, and tells them
          // about a run that ended while the socket was down.
          if (localNotificationsOn(getHost())) client.controlSessions(200).then((rows) => notifier.current?.sync(rows), () => undefined);
        }
      },
      // Not on the first open: every page loads its own data when it mounts.
      onReconnect: () => {
        for (const fn of [...reconnectFns.current]) { try { fn(); } catch { /* a listener's bug must not break the socket */ } }
      },
      onFrame: (f) => {
        if (f.ch === "presence" && f.kind === "instance") setInstance((p) => keepIfSame(p, f.body as InstanceState));
        if (f.ch === "events") {
          for (const fn of listeners.current.get(f.kind) ?? []) {
            try { fn(f.body); } catch { /* a listener's bug must not break the socket */ }
          }
          if (f.kind === "credential_request") {
            const r = f.body as CredentialRequest;
            if (r && r.status !== "pending") {
              // Answered elsewhere, cancelled by the run that asked, or expired: an open sheet closes live, and the id
              // needs no "handled" entry any more (it can never come back as pending).
              setCredQueue((q) => q.filter((x) => x.id !== r.id));
              if (handled.current.delete(r.id)) writeHandledCredentials(handled.current);
            } else addCredentials([r]);
          } else if (f.kind === "payment" || f.kind === "mandate") {
            // Same body under both kinds (legacy `mandate` for old clients); upsert is idempotent.
            const p = f.body as Payment;
            if (p && typeof p === "object" && typeof p.id === "string") addPayments([p]);
          } else if (f.kind === "payment_method") {
            setMethodsVersion((v) => v + 1);
          } else if (f.kind === "connection") {
            setConnectionsVersion((v) => v + 1);
          } else if (f.kind === "reminder_done") {
            const host = getHost();
            const a = reminderAlert(f.body, { openSessionId: openSessionRef.current, visible: document.visibilityState === "visible", focused: document.hasFocus(), localOn: localNotificationsOn(host) });
            const text = a.summary ? trRef.current("reminder", { summary: a.summary }) : trRef.current("reminderReady");
            if (a.toast) toast(text, "success", a.sessionId ? { action: { label: trRef.current("open"), onClick: () => routerRef.current.push(a.path) } } : undefined);
            if (a.notify) void host.notify?.({ title: "Vixi AI", body: text, path: a.path }).catch(() => undefined);
          } else if (f.kind === "automation.run") {
            // A finished automation run (TIME.md §6): a toast with Open while the app is in front; silent runs say nothing.
            const r = f.body as { status?: string; name?: string; summary?: string | null; sessionId?: string | null } | null;
            // A toast is a glance: one short line of the result, the rest is behind Open (agents report often, docs/AGENTS.md).
            const brief = (x: string) => { const one = x.replace(/\s+/g, " ").trim(); return one.length > 140 ? `${one.slice(0, 139).trimEnd()}…` : one; };
            if (r && (r.status === "ok" || r.status === "needs_input" || r.status === "failed") && document.visibilityState === "visible") {
              const text = r.status === "needs_input" ? trRef.current("automationNeedsYou", { name: r.name ?? "Vixi" }) : r.status === "failed" ? trRef.current("automationFailed", { name: r.name ?? "Vixi" }) : r.summary ? `${r.name ?? "Vixi"}: ${brief(r.summary)}` : trRef.current("automationDone", { name: r.name ?? "Vixi" });
              toast(text, r.status === "failed" ? "error" : "success", r.sessionId ? { key: "automation-run", action: { label: trRef.current("open"), onClick: () => routerRef.current.push(`/app?s=${encodeURIComponent(r.sessionId!)}`) } } : { key: "automation-run" });
            }
          } else if (f.kind === "billing" && !isSelfHosted()) {
            const b = f.body as Billing;
            if (b && typeof b === "object" && typeof b.plan === "string") setBilling(b);
          }
        }
      },
    });
    connRef.current = conn;
    const vis = () => conn.setForeground(document.visibilityState === "visible");
    const focus = () => conn.viewingChanged();
    const online = () => conn.retryNow();
    document.addEventListener("visibilitychange", vis);
    window.addEventListener("focus", focus);
    window.addEventListener("blur", focus);
    window.addEventListener("online", online);
    return () => {
      document.removeEventListener("visibilitychange", vis); window.removeEventListener("focus", focus); window.removeEventListener("blur", focus); window.removeEventListener("online", online);
      connRef.current = null; conn.close();
    };
  }, [client, user]);

  // 3. Instance gate: poll until running; wake if asleep. In line at capacity (wake answers 202 + `queue`), a wake every
  // 30 s keeps the place and a poll every 5 s backs up the live presence frames that move the position.
  const status = instance?.status;
  const queued = !!instance?.queue;
  const lastWake = useRef(0);
  // QA-084: reads of the instance are held back while it answers "in line"; the moment it runs they go out again.
  // The computers' live state only exists on the instance: read it the moment Vixi runs.
  useEffect(() => {
    if (!client || status !== "running") return;
    client.clearInstanceHold();
  }, [client, status]);
  // Asleep, waking or in line: the device store reads only control's rows; turning running reloads the live status.
  useEffect(() => { devices?.setInstanceRunning(status === "running"); }, [devices, status]);
  useEffect(() => {
    if (!client || !status || status === "running" || bare) return;
    let stop = false;
    let lastPoll = 0;
    const tick = async () => {
      const now = Date.now();
      try {
        const act = gateAction({ status, queued, visible: document.visibilityState === "visible", socketOpen: wsRef.current === "open", now, lastWake: lastWake.current, lastPoll });
        if (act === "wake") {
          lastWake.current = now;
          lastPoll = now;
          try {
            const s = await client.wake();
            if (!stop) { setInstance((p) => keepIfSame(p, s)); setWakeError(null); }
          } catch (e) {
            // A real failure (being in line is a 202, not an error): tell the user, keep retrying.
            if (!stop) setWakeError(errorMessage(e));
          }
        } else if (act === "poll") {
          // With the socket up the edge pushes every instance transition (presence frame): the read is only a fallback.
          lastPoll = now;
          const s = await client.instance();
          if (!stop) setInstance((p) => keepIfSame(p, s));
        }
      } catch { /* keep polling */ }
    };
    void tick();
    const t = setInterval(tick, 1500);
    // Back in front: wake (or read) at once instead of on the next interval.
    const onVisible = () => { if (document.visibilityState === "visible") void tick(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { stop = true; clearInterval(t); document.removeEventListener("visibilitychange", onVisible); };
  }, [client, status, queued, bare]);
  useEffect(() => { if (status === "running" || queued) setWakeError(null); }, [status, queued]);
  // Desktop shells without push (Mac app, Tauri): the "ready" notice is local, shown when the line ends while the app is in the background.
  const gateT = useT("app.nav.gate");
  const waited = useRef(false);
  useEffect(() => {
    if (queued) { waited.current = true; return; }
    if (status !== "running" || !waited.current) return;
    waited.current = false;
    const host = getHost();
    if (notifyMode(host) !== "local" || document.visibilityState === "visible" || !host.notify) return;
    void notificationsOn(host).then((on) => { if (on) void host.notify!({ title: gateT("readyTitle"), body: gateT("readyNotice"), path: "/app" }).catch(() => undefined); });
  }, [status, queued, gateT]);

  const refreshEngine = useCallback(async () => {
    if (!client) return;
    try { setEngine(await client.codingEngine()); } catch { /* non-fatal */ }
  }, [client]);

  // A scanned desktop QR (/app/connections?pair=…) while Vixi is asleep or in line: the Connections page is behind the
  // gate, but pairing is control-only, so the Allow sheet shows over the gate (QA #48). With the page open, it asks itself.
  const tc = useT("app.connections");
  useEffect(() => {
    // Status not known yet: wait (a running Vixi shows the page, which takes the code and can show the upgrade card).
    if (!client || !user || !status || typeof window === "undefined") return;
    if (instanceGate(pathname, status, false) === "none") return;   // the page is showing: it takes the code
    const code = takePairCode(pathname, window.location.search);
    if (!code) return;
    window.history.replaceState(null, "", window.location.pathname);
    approvePairCode(client, code).then((name) => {
      if (name === null) return;
      toast(tc("info.added", { name }), "success");
      setConnectionsVersion((n) => n + 1);
    }, (e) => toast(pairErrorMessage(e), "error"));
  }, [client, user, pathname, status, toast, tc]);

  // 4. Once running: pending requests, mandates, engine.
  const running = status === "running";
  useEffect(() => {
    if (!client || !running) return;
    client.credentialRequests().then(addCredentials, () => undefined);
  }, [client, running]);
  const reloadBilling = useCallback(async () => {
    if (!client || isSelfHosted()) return; // no plans: with no billing, everything that depends on it stays hidden
    try { setBilling(await client.billing()); } catch { /* older server without plans: no billing UI */ }
  }, [client]);
  useEffect(() => { if (client && user) void reloadBilling(); }, [client, user, reloadBilling]);
  // A plan change (upgrade, downgrade, lapse), however it arrived: the running computer re-reads its settings now, so the
  // new plan's models are offered at once instead of after its next settings poll (up to a minute of "part of a paid
  // plan" right after upgrading).
  const plan = billing?.plan ?? null;
  const planSeen = useRef<string | null>(null);
  useEffect(() => {
    if (!plan) return;
    if (client && running && planSeen.current && planSeen.current !== plan) void client.refreshInstanceSettings().catch(() => undefined);
    planSeen.current = plan;
  }, [client, plan, running]);
  // Payments live on the control plane: load them as soon as we're signed in (no need to wait for the instance).
  useEffect(() => {
    if (client && user) client.payments({ limit: 100 }).then(addPayments, () => undefined);
  }, [client, user, addPayments]);
  useEffect(() => { if (running) void refreshEngine(); }, [running, connectionsVersion, refreshEngine]);

  const openCredential = useCallback((id: string, fallback?: Partial<CredentialRequest>) => {
    setCredQueue((q) => {
      if (q.some((x) => x.id === id)) return [q.find((x) => x.id === id)!, ...q.filter((x) => x.id !== id)];
      return [{ id, service: fallback?.service ?? "Vixi", fields: fallback?.fields ?? [], reason: fallback?.reason ?? "", scope: fallback?.scope ?? "", status: "pending", createdAt: new Date().toISOString() }, ...q];
    });
    // Fetch the canonical request (fields/reason) in case the event has not arrived yet.
    client?.credentialRequests().then((rs) => {
      const r = rs.find((x) => x.id === id);
      if (r) setCredQueue((q) => q.map((x) => (x.id === id ? r : x)));
    }, () => undefined);
  }, [client]);

  const signOut = useCallback(async (next?: string) => {
    if (!client) return;
    signedOut.current = true;
    wipeAccountStorage();
    await client.logout();
    router.replace(typeof next === "string" && next.startsWith("/") ? `/signin?next=${encodeURIComponent(next)}` : "/signin");
  }, [client, router]);

  const retryWake = useCallback(async () => {
    if (!client) return;
    try { setInstance(await client.wake()); setWakeError(null); } catch (e) { setWakeError(errorMessage(e)); }
  }, [client]);

  const resolveCredential = useCallback((id: string) => {
    handled.current.add(id);
    writeHandledCredentials(handled.current);
    setCredQueue((q) => q.filter((x) => x.id !== id));
  }, []);
  const bumpConnections = useCallback(() => setConnectionsVersion((v) => v + 1), []);

  const clientValue = useMemo<AppClientCtx | null>(() => (h && user && devices ? {
    h, client: h.client, user, setUser, signOut, openReport, openPassword, devices,
  } : null), [h, user, signOut, openReport, openPassword, devices]);

  const instanceValue = useMemo<AppInstanceCtx | null>(() => (instance ? {
    instance, ws, wakeError, retryWake, onReconnect, reconnectNow, onEvent,
  } : null), [instance, ws, wakeError, retryWake, onReconnect, reconnectNow, onEvent]);

  const toastValue = useMemo<AppToastCtx>(() => ({ toast, dismissToast }), [toast, dismissToast]);

  const paymentsValue = useMemo<AppPaymentsCtx>(() => ({
    payments, upsertPayment: upsertOne, openSessionId, setOpenSessionId, methodsVersion,
  }), [payments, upsertOne, openSessionId, methodsVersion]);

  const accountValue = useMemo<AppAccountCtx | null>(() => (settings ? {
    settings, setSettings, billing, setBilling, reloadBilling,
    engine, refreshEngine, connectionsVersion, bumpConnections,
    credentialQueue, openCredential, resolveCredential,
  } : null), [settings, setSettings, billing, reloadBilling, engine, refreshEngine, connectionsVersion, bumpConnections, credentialQueue, openCredential, resolveCredential]);

  const value = useMemo<AppCtx | null>(() => (clientValue && instanceValue && accountValue ? {
    ...clientValue,
    ...instanceValue,
    ...toastValue,
    ...paymentsValue,
    ...accountValue,
  } : null), [clientValue, instanceValue, toastValue, paymentsValue, accountValue]);

  // Notifications turned on as local in a build without remote push: once this build has it, switch quietly (never prompts).
  const upgraded = useRef(false);
  const signedIn = !!value;
  useEffect(() => {
    if (!signedIn || !client || upgraded.current) return;
    upgraded.current = true;
    void upgradeNotifyMode(getHost(), client);
  }, [signedIn, client]);

  reportable.current = phase.k === "ready" && value !== null;
  if (phase.k === "loading" || (phase.k === "ready" && !value)) return <Splash />;
  if (phase.k === "error") {
    return (
      <Centered>
        <Vixi state="error" size={112} />
        <h1 className="app-state-title">{tr("loadError.title")}</h1>
        <p className="app-state-body">{tr("loadError.body")}</p>
        <div className="mt-6 w-full max-w-sm text-start"><ErrorBox onRetry={load}>{phase.message}</ErrorBox></div>
        {getHost().server?.current && <ServerControl />}
      </Centered>
    );
  }
  const v = value!;
  // The chat is usable while Vixi sleeps or wakes ("inline": it shows its own status row); first start, errors and the
  // other instance pages keep the full gate, and so does the ready beat after a full-gate wake.
  const gateMode = instanceGate(pathname, v.instance.status, !v.instance.wokeAt && !v.instance.lastActiveAt);
  const gate = gateMode === "full" || (readyBeat && needsInstance(pathname));
  return (
    <ClientCtx.Provider value={clientValue}>
      <InstanceCtx.Provider value={instanceValue}>
        <ToastCtx.Provider value={toastValue}>
          <PaymentsCtx.Provider value={paymentsValue}>
            <AccountCtx.Provider value={accountValue}>
              <Ctx.Provider value={v}>
                <PaymentsProvider>
                  {/* Plan & billing, Vixi AI for Work and the study views live on the control plane, so they don't wait for the instance. */}
                  {/* The pairing page (/app/connect/*) never wakes Vixi, so it skips the gate, but it keeps the rail, tabs and header. */}
                  {/* A page that suspends (its chunk or data is still loading) must not reach the layout's boundary: React would hide the whole shell (a black frame). This one sits inside the shell, so only the page area waits. */}
                  {bare ? <Shell bar><Suspense fallback={null}>{children}</Suspense></Shell> : (
                    <Shell bar={gate}>
                      {gate
                        ? <InstanceGate instance={readyBeat ? readyFrom.current ?? v.instance : v.instance} wakeError={wakeError} onRetry={() => void retryWake()} ready={readyBeat} />
                        : <Suspense fallback={null}>{children}</Suspense>}
                    </Shell>
                  )}
                </PaymentsProvider>
                {!bare && <><CredentialModal /><EngineChoiceModal /></>}
                <PasswordModal open={!!passwordOpen} onClose={() => setPasswordOpen(null)} cleared={passwordOpen?.reason === "cleared"} />
                <ReportProblemDialog open={reportOpen} onClose={() => setReportOpen(false)} />
                <ConfirmHost />
                <ToastViewport store={toastStore} />
              </Ctx.Provider>
            </AccountCtx.Provider>
          </PaymentsCtx.Provider>
        </ToastCtx.Provider>
      </InstanceCtx.Provider>
    </ClientCtx.Provider>
  );
}


function ToastViewport({ store }: { store: ToastStore }) {
  const toasts = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return (
    <div aria-live="polite" className="app-toasts">
      {toasts.map((t) => (
        <div key={t.id} role={t.kind === "error" ? "alert" : "status"} className="app-toast" data-kind={t.kind} data-leaving={t.leaving ? "true" : undefined}
          onPointerEnter={() => store.hold(t.id)} onPointerLeave={() => store.release(t.id)} onFocus={() => store.hold(t.id)} onBlur={() => store.release(t.id)}>
          <span aria-hidden className="app-toast-icon">
            <Icon name={t.kind === "success" ? "check" : t.kind === "error" ? "alert" : "info"} strokeWidth={t.kind === "success" ? 2.4 : 1.8} />
          </span>
          <span className="min-w-0 flex-1">{t.text}</span>
          {t.action && (
            <button type="button" className="btn btn-sm btn-secondary" onClick={() => { t.action!.onClick(); store.dismiss(t.id); }}>
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <main id="main" className="app-state vx-fade min-h-dvh bg-bg">{children}</main>;
}

/** Boot: nothing for the first moment (most loads finish in it), then Vixi fades in so a slow load is not a blank page. */
function Splash() {
  const t = useT("app.nav");
  return (
    <Centered>
      <span className="app-boot"><Vixi state="idle" size={72} priority /></span>
      <p className="sr-only" role="status">{t("loading")}</p>
    </Centered>
  );
}

const STEPS = ["reserving", "starting", "connecting"];
const STEP_ICONS = ["cube", "bolt", "lock"];

/** Not running yet: a calm, centred state inside the shell (navigation stays put). Vixi shows what is happening. */
function InstanceGate({ instance, wakeError, onRetry, ready = false }: { instance: InstanceState; wakeError: string | null; onRetry: () => void; ready?: boolean }) {
  const t = useT("app.nav.gate");
  const common = useT("app.common");
  const mode = queueGateMode(instance, ready);
  // Setup steps only while something is really starting (not for an asleep row, and never while in line).
  const starting = instance.status === "provisioning" || instance.status === "waking";
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!starting) return;
    const t0 = Date.now();
    const t = setInterval(() => setElapsed(Date.now() - t0), 500);
    return () => clearInterval(t);
  }, [instance.status, starting]);
  if (mode === "error") {
    return (
      <div className="app-state">
        <Vixi state="error" size={112} />
        <h1 className="app-state-title">{t("errorTitle")}</h1>
        <p className="app-state-body">{t("errorBody")}</p>
        <button type="button" className="btn btn-primary mt-6" onClick={onRetry}><Icon name="refresh" className="size-4" />{common("retry")}</button>
      </div>
    );
  }
  if (mode === "queued") return <QueuedGate instance={instance} />;
  const creating = mode === "creating" || (ready && !instance.wokeAt);
  const step = Math.min(STEPS.length - 1, Math.floor(elapsed / 9000));
  return (
    <div className="app-state">
      <div data-testid={creating ? "creating" : "waking"} className="flex w-full max-w-sm flex-col items-center">
        {/* Vixi at work while it is being set up, breathing while it wakes, then one happy hop once it is up. */}
        {ready ? <Vixi key="done" state="done" pose="celebrate" size={128} priority />
          : creating ? <Vixi key="build" state="working" pose="build" size={128} priority />
          : starting ? <Vixi key="wake" state="thinking" size={128} priority />
          : <Vixi key="sleep" state="sleep" size={128} priority />}
        <h1 className="app-state-title" aria-live="polite" key={ready ? "r" : "w"}>{ready ? t("readyTitle") : creating ? t("creatingTitle") : t("wakingTitle")}</h1>
        <p className="app-state-body">{ready ? t("readyBody") : creating ? t("creatingBody") : t("wakingBody")}</p>
        {wakeError && (
          <div role="status" data-testid="wake-error" className="app-note vx-rise mt-6 w-full text-start">
            {wakeError} <span className="text-muted">{t("keepTrying")}</span>{" "}
            <button type="button" onClick={onRetry} className="link">{t("tryNow")}</button>
          </div>
        )}
        {creating && (starting || ready) && (
          <ol className="group vx-rise mt-8 w-full text-start" aria-label={t("stepsLabel")}>
            {STEPS.map((s, i) => {
              const state = i < step || ready ? "done" : i === step ? "running" : "todo";
              return (
                <li key={s} className="group-row app-step" data-state={state}>
                  <span className="tile tile-sm" aria-hidden><Icon name={STEP_ICONS[i]!} /></span>
                  <span className="min-w-0 flex-1 truncate">{t(`steps.${s}`)}</span>
                  {state === "done" ? <Icon name="check" className="app-step-ok vx-pop size-4 shrink-0" strokeWidth={2.4} />
                    : state === "running" ? <Spinner className="size-4 text-muted" />
                    : null}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}

/** Vixi AI is at capacity: an honest "you're in line" with the position, a real ETA (or none), and one-tap "notify me". */
function QueuedGate({ instance }: { instance: InstanceState }) {
  const t = useT("app.nav.gate");
  const q = instance.queue!;
  const eta = etaLabel(q.etaSec);
  const positionText = t("position", { ahead: Math.max(0, q.position - 1) });
  const etaText = eta.key === "etaMinutes" ? t("etaMinutes", { minutes: eta.minutes }) : t(eta.key);
  return (
    <div className="app-state">
      <div data-testid="queued" className="flex w-full max-w-sm flex-col items-center">
        <Vixi state="idle" pose="peek" size={128} priority />
        <h1 className="app-state-title">{t("queuedTitle")}</h1>
        <p className="app-state-body">{instance.wokeAt ? t("queuedBody") : t("queuedBodyNew")}</p>
        {/* One row: the place in line and the honest ETA. */}
        <div className="group vx-rise mt-8 w-full text-start" aria-label={t("queuedLabel")}>
          <div className="group-row" data-testid="queue-position">
            <span className="tile tile-sm" aria-hidden><Icon name="people" /></span>
            <span className="group-title min-w-0 flex-1 truncate">{positionText}</span>
            <span className="group-value" data-testid="queue-eta">{etaText}</span>
          </div>
        </div>
        {/* Announced politely, and only when the words change. */}
        <p className="sr-only" role="status" aria-live="polite">{`${positionText}. ${etaText}`}</p>
        <QueueNotify />
        {/* An honest way out: nothing here needs the page kept open. */}
        <p className="mt-6 text-balance text-fs-13 leading-relaxed text-muted" data-testid="queue-leave">{t("queuedLeave")}</p>
      </div>
    </div>
  );
}

/**
 * "Notify me when it's ready": one tap, the browser's/OS's own prompt. Hidden where this device can't be notified.
 * Web push and the phone shells register a push token, and control keeps a notifiable person's place in line for
 * CAPACITY_QUEUE_NOTIFY_FORGET_MS, so "you can close this page" holds. The desktop shells notify locally, which only works
 * while the app runs, so they say so instead.
 */
function QueueNotify() {
  const t = useT("app.nav.gate");
  const tn = useT("app.settings.notifications");
  const { client } = useAppClient();
  const { toast } = useAppToast();
  const host = getHost();
  const [mode, setMode] = useState<NotifyMode | null>(null);
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setMode(notifyMode(host));
    void notificationsOn(host).then((v) => { if (live) setOn(v); });
    return () => { live = false; };
  }, [host]);
  if (!mode || on === null) return null;
  if (on) {
    return (
      <p className="vx-fade mt-6 flex items-center justify-center gap-1.5 text-fs-14 text-muted" data-testid="queue-notify-on">
        <Icon name="check" className="size-4 shrink-0 text-success" strokeWidth={2.4} />{mode === "local" ? t("notifyOnLocal") : t("notifyOn")}
      </p>
    );
  }
  const enable = async () => {
    setBusy(true);
    try { await enableNotifications(host, client); setOn(true); }
    catch (e) { toast(e instanceof NotifyError ? (e.code === "denied" ? tn("denied") : tn("unavailable")) : errorMessage(e), "error"); }
    finally { setBusy(false); }
  };
  return (
    <button type="button" className="btn btn-secondary mt-6" disabled={busy} onClick={() => void enable()} data-testid="queue-notify">
      <Icon name="bell" className="size-4" />{t("notifyMe")}
    </button>
  );
}

/**
 * The frame of the app: the rail and list panel (side.tsx) and the page. The rail holds every section, so phones have no
 * tab bar: on phones rail and panel are one drawer, and the composer keeps the bottom of the screen.
 */
function Shell({ children, bar = false }: { children: ReactNode; /** The page has no header of its own (the instance gate in place of the chat). */ bar?: boolean }) {
  const t = useT("app.nav");
  const pathname = usePathname() || "/app";
  const { ws, instance, reconnectNow } = useAppInstance();
  // On the web a move to another page needs the server. The host does not start one it cannot finish (the browser's
  // "no internet" page would replace the app): the page stays, and this says why.
  const { toast } = useAppToast();
  const offlineT = useT("app.chat.attachments");
  const errT = useT("app.lib.errors");
  useEffect(() => { appLink.down = ws !== "open"; return () => { appLink.down = false; }; }, [ws]);
  useEffect(() => {
    const stopped = (e: Event) => toast((e as CustomEvent<{ offline?: boolean }>).detail?.offline ? offlineT("offlineRetry") : errT("cantReach"), "info", { key: "nav-stopped" });
    window.addEventListener(NAV_STOPPED, stopped);
    return () => window.removeEventListener(NAV_STOPPED, stopped);
  }, [toast, offlineT, errT]);
  // Print views (study objects, chat export) are bare pages: no sidebar, no banners.
  const printView = pathname.startsWith("/app/learn/print/");
  // Realtime: say so only when it stays down for a moment (never flashes on boot or a quick reconnect).
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (ws === "open") { setOffline(false); return; }
    const t = setTimeout(() => setOffline(true), 2500);
    return () => clearTimeout(t);
  }, [ws]);
  if (printView) return <main id="main">{children}</main>;
  return (
    <div className="app-shell">
      <a href="#main" className="app-skip">{t("skip")}</a>
      <Tips />
      <SidebarProvider>
        <main id="main" className="app-main">
          <PaymentsBanner />
          <VerifyEmailBanner />
          <BillingBanner />
          <ClassInvitesBanner />
          {/* After the in-flow banners, so the floating pill stacks under them instead of covering them. */}
          {offline && instance.status === "running" && (
            <div className="app-banner-slot"><div role="status" className="app-banner" data-testid="offline-banner">
              <span className="dot text-warn" aria-hidden />{t("reconnecting")}
              <button type="button" className="link ms-2 font-medium" data-testid="offline-retry" onClick={reconnectNow}>{tf(t, "retryNow", "Retry now")}</button>
            </div></div>
          )}
          {/* The chat has its own header (with the sidebar button in it); every other page gets a slim bar while the sidebar is away. */}
          {(bar || pathname !== "/app") && <PageBar />}
          <div className="relative min-h-0 flex-1">
            <div key={pathname} className="vx-route h-full">{children}</div>
          </div>
        </main>
      </SidebarProvider>
    </div>
  );
}

/** Non-chat pages while the sidebar is hidden: the button that brings it back, and New chat. */
function PageBar() {
  const t = useT("app.nav");
  const side = useSidebar();
  const router = useRouter();
  if (side.open && side.desktop) return null;
  return (
    <div className="app-pagebar">
      <SidebarToggle />
      <button type="button" className="icon-btn icon-btn-lg ms-auto" aria-label={t("sidebar.newChat")} title={t("sidebar.newChat")} onClick={() => router.push("/app")}>
        <UiGlyph name="compose" />
      </button>
    </div>
  );
}

/** Page title (display type) and one plain sentence; optional actions on the right. */
export { PageHeader } from "./page-kit";
