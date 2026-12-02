// App state: one small external store. Cached snapshot renders instantly on open; network refresh follows.
import { isSelfHosted, serverReady } from "./server";
import { upsertPayment } from "@hermes/protocol";
import { SESSION_APPROVAL_MODE, SESSION_STEERED, livePending, pendingElsewhere, signNodeApproval, type SessionSteered, type NodeApprovalProof, type Billing, type ComputerNode, type Connection, type CredentialRequest, type InstanceState, type NodeApproval, type Payment, type PaymentMethod, type PaymentsConfig, type Session, type Settings, type User } from "@hermes/client";
import { createHnpHandler, phoneVerbs, registerMessage, type ApprovalRequest } from "@hermes/phonekit";
import { useRef, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { hermes } from "./hermes";
import { applyActivity, applyPresenceToComputers, applyPresenceToSessions, isActivity, isDevicePresence } from "./liveSessions";
import { onViewingChange, presenceBody } from "./viewing";
import { historyOrder, isPayment } from "./payments";
import { withTitle, withoutSession } from "./sessionEdit";
import { paymentKey } from "./paymentKey";
import { wipeAllLocalData } from "./wipe";
import { bestEffort } from "./wipeCore";
import { handleShopifyFrame, refreshShopifyApprovals, refreshStores, resetShopify } from "./shopifyStore";
import { cacheStore } from "./storage";
import { refreshApprovals as refreshWorkApprovals, refreshOrg, startWork } from "./workStore";
import { sanitizeServerCopy } from "@/lib/policy";
import { onTimeFrame, TIME_KINDS } from "./time/store";
import { loadWorkspaces, onWorkspaceFrame, resetWorkspaces, WS_KINDS } from "./workspaces";

export interface EngineInfo { engine: "claude_code" | "codex" | "hermes"; needsChoice: boolean; connected: { claude_code: boolean; codex: boolean } }
export interface PendingPhoneApproval extends ApprovalRequest { resolve: (ok: boolean) => void }

export interface State {
  booted: boolean;
  signedIn: boolean;
  user: User | null;
  instance: InstanceState | null;
  settings: Settings | null;
  sessions: Session[];
  credentialRequests: CredentialRequest[];
  /** Payments v2 (docs/PAYMENTS.md), newest first; kept live by WS `payment` frames. */
  payments: Payment[];
  /** null = not loaded yet. */
  paymentMethods: PaymentMethod[] | null;
  paymentsConfig: PaymentsConfig | null;
  connections: Connection[] | null;
  /** When this app last got a `connection` event for each id (ms): a Connect card's "it changed since the call". */
  connectionChangedAt: Record<string, number>;
  engine: EngineInfo | null;
  /** Plan + billing (docs/BILLING.md); null until loaded or on an older server. Live via WS `billing`. */
  billing: Billing | null;
  live: "off" | "connecting" | "open" | "closed";
  phoneApprovals: PendingPhoneApproval[];
  /** Computer (Mac) actions waiting for a yes/no here; the Mac's own sheet races them (first answer wins). */
  nodeApprovals: NodeApproval[];
  /** Ids the user pushed back with "Later" (they stay in the Inbox). */
  nodeApprovalsLater: string[];
  /** Your computers with their live control state; null until the Computers screen loads it. */
  computers: ComputerNode[] | null;
  lastError: string | null;
  fromCache: boolean;
  /** Why the sign-in screen is showing: `signed_out` = the server ended this session (Sign out everywhere, a password reset). */
  notice: "signed_out" | null;
  /** The last chat another device deleted (WS `session.deleted`): an open session screen for it closes and says so. */
  deletedElsewhere: string | null;
  /** Counts realtime reopens after the first: an open chat re-checks its run and transcript when it changes. */
  resync: number;
  /** The last steer another device sent into a running turn (WS `session.steered`): the open chat shows it now. */
  steered: (SessionSteered & { n: number }) | null;
  /** The last chat whose approval mode changed on another device (WS `session.approval_mode`): its pill refetches. */
  approvalModeChanged: { sessionId: string; n: number } | null;
}

const CACHE_KEY = "hermes.cache.v2";
const OLD_CACHE_KEYS = ["hermes.cache.v1"];
type Cached = Pick<State, "user" | "instance" | "settings" | "sessions" | "connections" | "credentialRequests" | "payments" | "paymentMethods" | "paymentsConfig" | "engine" | "billing">;

const initial: State = {
  booted: false, signedIn: false, user: null, instance: null, settings: null, sessions: [], credentialRequests: [], payments: [], paymentMethods: null, paymentsConfig: null,
  connections: null, connectionChangedAt: {}, engine: null, billing: null, live: "off", phoneApprovals: [], nodeApprovals: [], nodeApprovalsLater: [], computers: null, lastError: null, fromCache: false, notice: null,
  deletedElsewhere: null, resync: 0, steered: null, approvalModeChanged: null,
};

let state: State = initial;
const listeners = new Set<() => void>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

export function getState() { return state; }
export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...p };
  listeners.forEach((l) => l());
  if (state.signedIn && ("sessions" in p || "instance" in p || "settings" in p || "connections" in p || "user" in p || "credentialRequests" in p || "payments" in p || "paymentMethods" in p || "paymentsConfig" in p || "engine" in p || "billing" in p)) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const c: Cached = {
        user: state.user, instance: state.instance, settings: state.settings, sessions: state.sessions.slice(0, 50),
        connections: state.connections, credentialRequests: state.credentialRequests, payments: state.payments.slice(0, 100),
        paymentMethods: state.paymentMethods, paymentsConfig: state.paymentsConfig, engine: state.engine, billing: state.billing,
      };
      void cacheStore.set(CACHE_KEY, c);
    }, 300);
  }
}
const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };
/** Selector results are memoized per state object so derived arrays keep a stable snapshot. */
export function useStore<T>(sel: (s: State) => T): T {
  const ref = useRef<{ s: State; v: T } | null>(null);
  const get = () => {
    if (!ref.current || ref.current.s !== state) ref.current = { s: state, v: sel(state) };
    return ref.current.v;
  };
  return useSyncExternalStore(subscribe, get, get);
}

/** True while the person signs out themselves (no "you were signed out" note for that). */
let leaving = false;
/** The server ended this session (the realtime socket's 4003 probe or any refresh 401 cleared the tokens): back to sign-in. */
hermes.opts.onAuthChange = (signedIn) => {
  if (signedIn || leaving || !state.signedIn) return;
  stopRealtime();
  void wipeAllLocalData();
  resetShopify();
  state.phoneApprovals.forEach((a) => a.resolve(false));
  resetWorkspaces(); setState({ ...initial, booted: true, notice: "signed_out" });
};

// ---------- boot ----------
export async function boot() {
  await serverReady;
  let signedIn = false;
  let cached: Cached | null = null;
  try {
    [signedIn, cached] = await Promise.all([hermes.restore().catch(() => false), Promise.race([cacheStore.get<Cached>(CACHE_KEY).catch(() => null), new Promise<null>((res) => setTimeout(() => res(null), 2500))])]); // a slow cache read must not hold the splash
  } catch { /* fall through to the sign-in screen rather than a blank one */ }
  setState({ booted: true, signedIn, ...(signedIn && cached ? { ...cached, fromCache: true } : {}) });
  for (const k of OLD_CACHE_KEYS) void cacheStore.remove(k);
  if (signedIn) afterSignIn();
}

export function afterSignIn() {
  setState({ signedIn: true, notice: null });
  startRealtime();
  startWork();
  void refreshAll();
}

export async function signOut() {
  leaving = true;
  try {
    stopRealtime();
    // This phone stops getting chat notices for the account: its push token goes first, while the session still works.
    await bestEffort(() => hermes.clearPushToken(), 2500);
    // Tell the server best effort (offline or slow must not block leaving); the local wipe always runs.
    await bestEffort(() => hermes.logout(), 4000);
    await wipeAllLocalData();
    resetShopify();
    state.phoneApprovals.forEach((a) => a.resolve(false));
    resetWorkspaces(); setState({ ...initial, booted: true });
  } finally { leaving = false; }
}

/** Rename a chat; optimistic, restored if the instance refuses. Throws so the caller can show why. */
export async function renameChat(id: string, title: string) {
  const before = state.sessions;
  setState({ sessions: withTitle(before, id, title) });
  try { upsertSession(await hermes.renameSession(id, title)); } catch (e) { setState({ sessions: before }); throw e; }
}
/** Chats this device deleted: their `session.deleted` echo is not "deleted on another device". */
const ownDeletes = new Set<string>();
/** Delete a chat; optimistic, restored if the call fails. */
export async function deleteChat(id: string) {
  const before = state.sessions;
  ownDeletes.add(id);
  setState({ sessions: withoutSession(before, id) });
  try { await hermes.deleteSession(id); } catch (e) { ownDeletes.delete(id); setState({ sessions: before }); throw e; }
}

/** Permanently delete the account (the client also drops the session), then reset like a sign-out. */
export async function sendDeleteCode() { await hermes.sendDeleteCode(); }
/** Emails a confirm code. `verified: true` means the address was already confirmed elsewhere (another device, a code
 *  sign-in), so the cached user is marked confirmed too and the "Confirm your email" card goes away. */
export async function sendVerifyEmailCode() {
  const r = await hermes.sendVerifyEmailCode();
  if (r.verified && state.user && state.user.emailVerified !== true) setState({ user: { ...state.user, emailVerified: true } });
  return r;
}
/** Confirms the address in place (keeps the session and password) and updates the cached user. */
export async function verifyEmail(code: string) { const user = await hermes.verifyEmail(code); setState({ user }); return user; }

export async function deleteAccount(confirmEmail: string, proof: { password?: string; code?: string } = {}) {
  stopRealtime();
  leaving = true;
  try {
    try { await hermes.deleteAccount(confirmEmail, proof); } catch (e) { startRealtime(); throw e; }
    await wipeAllLocalData();
    resetShopify();
    state.phoneApprovals.forEach((a) => a.resolve(false));
    resetWorkspaces(); setState({ ...initial, booted: true });
  } finally { leaving = false; }
}

const errMsg = (e: unknown) => sanitizeServerCopy(e instanceof Error ? e.message : String(e), Platform.OS, (e as { code?: string })?.code);

export async function refreshAll() {
  await Promise.all([refreshMe(), refreshSessions(), refreshInbox(), refreshNodeApprovals(), refreshConnections(), refreshEngine(), refreshPaymentsConfig(), refreshPaymentMethods(), refreshBilling(), refreshStores(), refreshShopifyApprovals(), loadWorkspaces()]);
}
export async function refreshMe() {
  try {
    const r = await hermes.me();
    setState({ user: r.user, instance: r.instance, settings: r.settings, fromCache: false, lastError: null });
    // Reminders and schedules follow the zone of the device in use: saved without asking (UX-CONN-13).
    void hermes.syncTimeZone(r.settings).then((s) => { if (s) setState({ settings: s }); }).catch(() => undefined);
  } catch (e) { handleErr(e); }
}
export async function refreshSessions() {
  try {
    const s = await hermes.sessions(50);
    setState({ sessions: sortSessions(s.filter((x) => !x.background)) });   // an agent's own runs live under Agents / Tasks
  } catch (e) { handleErr(e, true); }
}
export async function refreshInbox() {
  try {
    const [c] = await Promise.all([hermes.credentialRequests("pending"), refreshPayments()]);
    setState({ credentialRequests: c });
  } catch (e) { handleErr(e); }
}
export async function refreshPayments() {
  try {
    const list = await hermes.payments({ limit: 100 });
    // Keep anything newer that arrived over the WS while the list was in flight.
    setState((s) => ({ payments: historyOrder(s.payments.reduce((acc, p) => upsertPayment(acc, p), list)) }));
  } catch (e) { handleErr(e, true); }
}
export async function refreshBilling() {
  if (isSelfHosted()) return; // no plans: with no billing, what depends on it stays hidden
  try { setState({ billing: await hermes.billing() }); } catch { /* older server without plans */ }
}
export async function refreshPaymentMethods() {
  try { setState({ paymentMethods: await hermes.paymentMethods() }); } catch (e) { handleErr(e, true); }
}
export async function refreshPaymentsConfig() {
  try { setState({ paymentsConfig: (await hermes.config()).payments ?? null }); } catch { /* offline: keep cached */ }
}
/** Applies a payment returned by an API call or pushed over the WS. */
export function applyPayment(p: Payment) {
  setState((s) => ({ payments: upsertPayment(s.payments, p) }));
}
export async function refreshConnections() {
  try { setState({ connections: await hermes.connections() }); } catch (e) { handleErr(e); }
}
/** Pending Mac actions. The server list is the truth; the `node_approval` event and the foreground only nudge a refetch. */
export async function refreshNodeApprovals() {
  try {
    const list = livePending(await hermes.nodeApprovals());
    setState((s) => ({ nodeApprovals: list, nodeApprovalsLater: s.nodeApprovalsLater.filter((id) => list.some((a) => a.id === id)) }));
  } catch { /* older instance or offline: keep what we have */ }
}
export async function refreshComputers() {
  try { setState({ computers: await hermes.computers() }); } catch (e) { handleErr(e, true); }
}
/**
 * Answers a Mac action. An Allow is signed by this phone's biometric payment key (Face ID / fingerprint happens inside `paymentKey.sign`) over
 * (request id, the Mac's device id, decision, time, nonce); the Mac verifies it itself and the instance only relays it. A Decline is unsigned.
 * Returns false when the Mac (or time) already decided it. Throws (and leaves the request on screen) when the signing or the Mac's check fails.
 */
export async function answerNodeApproval(a: NodeApproval, allow: boolean, prompt = "Allow Vixi to act on your Mac"): Promise<boolean> {
  let proof: NodeApprovalProof | undefined;
  if (allow) {
    const me = hermes.deviceId;
    if (!me) throw new Error("Sign in first.");
    proof = await signNodeApproval(a, me, (m) => paymentKey.sign(m, prompt));
  }
  try {
    const won = await hermes.answerNodeApproval(a.id, allow, proof);
    setState((s) => ({ nodeApprovals: s.nodeApprovals.filter((x) => x.id !== a.id) }));
    return won;
  } finally { void refreshNodeApprovals(); }
}
export const postponeNodeApproval = (id: string) => setState((s) => ({ nodeApprovalsLater: [...s.nodeApprovalsLater, id] }));
/** "Later" undone: the sheet shows this one again. */
export const reviewNodeApproval = (id: string) => setState((s) => ({ nodeApprovalsLater: s.nodeApprovalsLater.filter((x) => x !== id) }));
export async function refreshEngine() {
  try { setState({ engine: await hermes.codingEngine() }); } catch { /* optional */ }
}

function handleErr(e: unknown, quiet = false) {
  const status = (e as { status?: number }).status;
  if (status === 401 || !hermes.signedIn) {
    if (!state.signedIn) return;
    stopRealtime();
    void wipeAllLocalData();
    resetWorkspaces(); setState({ ...initial, booted: true, notice: "signed_out" });
    return;
  }
  if (!quiet) setState({ lastError: errMsg(e) });
}

const ts = (v: unknown) => (typeof v === "number" ? (v < 1e12 ? v * 1000 : v) : typeof v === "string" ? Date.parse(v) || 0 : 0);
export function sortSessions(s: Session[]) {
  return [...s].sort((a, b) => ts(b.last_active ?? b.started_at) - ts(a.last_active ?? a.started_at));
}
export function upsertSession(s: Session) {
  setState((st) => ({ sessions: sortSessions([s, ...st.sessions.filter((x) => x.id !== s.id)]) }));
}

// ---------- realtime + hands ----------
let conn: ReturnType<typeof hermes.connect> | null = null;
let appStateSub: { remove(): void } | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let sessionsTimer: ReturnType<typeof setTimeout> | null = null;
let presenceTimer: ReturnType<typeof setInterval> | null = null;
let offViewing: (() => void) | null = null;
let opens = 0;
let bump = 0;
/** Contract D: foreground + the chat on screen. Sent on open, on app state and open-chat changes, and every 60 s in front. */
const sendPresence = () => { conn?.send({ ch: "presence", kind: "foreground", body: presenceBody(AppState.currentState === "active") }); };
const debouncedRefresh = (fn: () => void) => {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(fn, 150);
};

const phonePlatform = Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "web";
const hands = createHnpHandler({
  platform: phonePlatform,
  verbs: Platform.OS === "web" ? {} : phoneVerbs,
  send: (body) => { conn?.send({ ch: "hands", kind: "rpc", body }); },
  approve: (req) =>
    new Promise<boolean>((resolve) => {
      const entry: PendingPhoneApproval = {
        ...req,
        resolve: (ok) => {
          setState((s) => ({ phoneApprovals: s.phoneApprovals.filter((a) => a.callId !== req.callId) }));
          resolve(ok);
        },
      };
      setState((s) => ({ phoneApprovals: [...s.phoneApprovals, entry] }));
      setTimeout(() => entry.resolve(false), Math.max(0, req.deadline - Date.now()));
    }),
});

export function startRealtime() {
  if (conn) return;
  setState({ live: "connecting" });
  conn = hermes.connect({
    onState: (s) => {
      setState({ live: s });
      if (s === "open") {
        sendPresence();
        // Every reopen after the first: frames sent while the socket was down are gone, so reload the list and what
        // waits on the user, and let the open chat re-check its run (useChat watches `resync`).
        if (opens++ > 0) {
          void refreshSessions(); void refreshInbox(); void refreshNodeApprovals();
          if (state.computers) void refreshComputers();
          setState((st) => ({ resync: st.resync + 1 }));
        }
        if (hermes.deviceId) conn?.send({ ch: "hands", kind: "rpc", body: registerMessage(hermes.deviceId, phonePlatform as "android", "0.1.0") });
      }
    },
    onFrame: (f) => {
      if (f.ch === "presence" && f.kind === "instance") {
        setState({ instance: f.body as InstanceState });
      } else if (f.ch === "events") {
        if (handleShopifyFrame(f.kind, f.body)) { /* Store Ops: approvals, stores, agents, tasks, changes */ }
        else if (TIME_KINDS.has(f.kind)) onTimeFrame(f.kind, f.body); // calendar.changed / todo.changed / automation.changed / automation.run
        else if (WS_KINDS.has(f.kind)) onWorkspaceFrame(f.kind, f.body); // workspace.updated / .deleted / .suggestion, session.workspace
        else if (f.kind === "payment" || f.kind === "mandate") {
          // v2 bodies are full payments (legacy `mandate` frames carry the same body); anything else → refetch.
          if (isPayment(f.body)) applyPayment(f.body);
          else debouncedRefresh(() => void refreshPayments());
        } else if (f.kind === "payment_method") void refreshPaymentMethods();
        else if (f.kind === "node_approval") void refreshNodeApprovals();
        else if (f.kind === "credential_request" || f.kind === "approval") { debouncedRefresh(() => void refreshInbox()); void refreshWorkApprovals(); }
        else if (f.kind === "org" || f.kind === "work_approval") void refreshOrg();
        else if (f.kind === "connection") {
          const id = f.body && typeof f.body === "object" ? (f.body as { id?: unknown }).id : null;
          if (typeof id === "string") setState((s) => ({ connectionChangedAt: { ...s.connectionChangedAt, [id]: Date.now() } }));
          void refreshConnections().then(refreshEngine);
        }
        else if (f.kind === "run_done") void refreshSessions();
        // A reminder ran: its chat normally arrives through session.activity first; this covers a missed frame.
        else if (f.kind === "reminder_done") {
          if (sessionsTimer) clearTimeout(sessionsTimer);
          sessionsTimer = setTimeout(() => void refreshSessions(), 400);
        }
        else if (f.kind === "session.deleted" && typeof (f.body as { sessionId?: unknown } | null)?.sessionId === "string") {
          // The instance no longer has this chat (deleted, archived or hidden on any device): it leaves the list live.
          const id = (f.body as { sessionId: string }).sessionId;
          setState({ sessions: withoutSession(state.sessions, id), ...(ownDeletes.has(id) ? {} : { deletedElsewhere: id }) });
        }
        else if (f.kind === "session.activity" && isActivity(f.body)) {
          // Another device (or this one) started/finished a run: the row's badge and spinner follow live.
          const r = applyActivity(state.sessions, f.body);
          if (r.sessions !== state.sessions) setState({ sessions: sortSessions(r.sessions) });
          if (r.unknown || r.ended) {
            if (sessionsTimer) clearTimeout(sessionsTimer);
            sessionsTimer = setTimeout(() => void refreshSessions(), 400);
          }
        }
        else if (f.kind === SESSION_STEERED) {
          const b = f.body as SessionSteered | null;
          if (b && typeof b.sessionId === "string" && typeof b.runId === "string" && typeof b.text === "string") setState({ steered: { sessionId: b.sessionId, runId: b.runId, text: b.text, n: ++bump } });
        }
        else if (f.kind === SESSION_APPROVAL_MODE) {
          const id = (f.body as { sessionId?: unknown } | null)?.sessionId;
          if (typeof id === "string") setState({ approvalModeChanged: { sessionId: id, n: ++bump } });
        }
        else if (f.kind === "device.presence" && isDevicePresence(f.body)) {
          // Contract C: a computer came online or went offline. Rows, chips and the Computers list follow at once.
          const sessions = applyPresenceToSessions(state.sessions, f.body);
          const computers = applyPresenceToComputers(state.computers, f.body);
          if (sessions !== state.sessions || computers !== state.computers) setState({ sessions, computers });
        }
        else if (f.kind === "billing" && !isSelfHosted()) {
          const b = f.body as Billing | null;
          if (b && typeof b === "object" && typeof b.plan === "string") setState({ billing: b });
        }
      } else if (f.ch === "hands") {
        void hands.handle(f.body);
      }
    },
  });
  appStateSub = AppState.addEventListener("change", (s) => {
    sendPresence();
    if (s === "active") void refreshAll();
  });
  offViewing = onViewingChange(sendPresence);
  presenceTimer = setInterval(() => { if (AppState.currentState === "active") sendPresence(); }, 60_000);
}

export function stopRealtime() {
  conn?.close();
  conn = null;
  appStateSub?.remove();
  appStateSub = null;
  offViewing?.();
  offViewing = null;
  if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; }
  opens = 0;
  setState({ live: "off" });
}

// ---------- derived ----------
/** Payments waiting on the user (approve, or finish 3-D Secure). Expiry is re-checked by the components' tick. */
export const pendingPayments = (s: State) => pendingElsewhere(s.payments, null);
export const attentionConnections = (s: State) => (s.connections ?? []).filter((c) => c.state === "needs_attention");
export const inboxCount = (s: State) =>
  s.credentialRequests.filter((c) => c.status === "pending").length + pendingPayments(s).length + attentionConnections(s).length + s.phoneApprovals.length + s.nodeApprovals.length;
export const approvalPending = (s: State) => pendingPayments(s).length > 0 || s.phoneApprovals.length > 0 || s.nodeApprovals.length > 0;
/** The Mac action the approval sheet shows now: the soonest to expire that the user has not pushed back. */
export const currentNodeApproval = (s: State) => s.nodeApprovals.find((a) => !s.nodeApprovalsLater.includes(a.id)) ?? null;
