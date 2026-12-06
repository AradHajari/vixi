// "Notifications on this device" (chat done / needs your input). One delivery path per device, never two:
// - "native": the mobile shell's own push (host.push registers its APNs/FCM token with control);
// - "webpush": a browser tab: service worker + PushManager subscription registered as provider "webpush";
// - "local": shells without remote push (the Tauri desktop app on Windows, Linux and macOS; a mobile build without Firebase): while the
//   app runs, session.activity frames with the same transitions control pushes on show a local notification through host.notify.
// The stored value is the mode that was turned on, so a later build that gains remote push can upgrade on its own.
import type { HermesClient, Session, SessionActivity } from "@hermes/client";
import { isInternalSessionTitle, type NotifyEvent } from "@hermes/protocol";
import { useCallback, useEffect, useState } from "react";
import type { Host } from "../platform/host";
import { uiText } from "./ui-text";

export type NotifyMode = "native" | "webpush" | "local";
const KEY = "vixi.notify.device";

export function notifyMode(host: Pick<Host, "push" | "notify" | "kind">): NotifyMode | null {
  if (host.push) return "native";
  // Native shell without remote push (no Firebase in this build): local notifications while the app runs. A WebView never picks web push.
  if (host.kind === "mobile") return host.notify ? "local" : null;
  if (host.kind === "desktop" && host.notify) return "local";
  if (typeof window === "undefined") return null;
  if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) return "webpush";
  return host.notify ? "local" : null;
}

/** What this browser needs before it can be notified, where notifyMode is null only for a reason the user can fix:
 *  - "homeScreen": an iPhone/iPad browser tab (Safari, Chrome, any: all WebKit). iOS gives web push only to a web app
 *    added to the Home Screen (iOS 16.4+), never to a tab, so the tab has no PushManager;
 *  - "updateIos": iOS before 16.4, which has no web push even from the Home Screen. */
export type NotifySetup = "homeScreen" | "updateIos";
export type BrowserEnv = { userAgent: string; platform: string; maxTouchPoints: number; standalone: boolean; webPush: boolean };

function browserEnv(): BrowserEnv | null {
  if (typeof window === "undefined" || typeof navigator === "undefined") return null;
  let standalone = (navigator as { standalone?: boolean }).standalone === true;
  try { standalone ||= window.matchMedia("(display-mode: standalone)").matches; } catch { /* no matchMedia */ }
  return {
    userAgent: navigator.userAgent ?? "", platform: navigator.platform ?? "", maxTouchPoints: navigator.maxTouchPoints ?? 0, standalone,
    webPush: "serviceWorker" in navigator && "PushManager" in window && "Notification" in window,
  };
}

export function notifySetup(host: Pick<Host, "push" | "notify" | "kind">, env: BrowserEnv | null = browserEnv()): NotifySetup | null {
  if (host.kind !== "web" || host.push || !env || env.webPush) return null;
  // iPadOS shows the desktop site by default: a Mac user agent, but with touch.
  const ios = /iPhone|iPad|iPod/.test(env.userAgent) || (env.platform === "MacIntel" && env.maxTouchPoints > 1);
  if (!ios) return null;
  const v = /OS (\d+)_(\d+)/.exec(env.userAgent);
  if (v && (Number(v[1]) < 16 || (Number(v[1]) === 16 && Number(v[2]) < 4))) return "updateIos";
  // Installed yet still no web push: an iOS too old to say its version in the user agent (iPadOS desktop mode).
  return env.standalone ? "updateIos" : "homeScreen";
}

/** Window event fired whenever this device's notifications are turned on or off. */
export const NOTIFY_CHANGE = "vixi-notify-change";
const stored = (): string | null => { try { return localStorage.getItem(KEY); } catch { return null; } };
/** On for `mode`: the stored mode matches, or the legacy "1" (before the mode was stored). */
const read = (mode: NotifyMode) => { const v = stored(); return v === mode || v === "1"; };
const write = (mode: NotifyMode | null) => {
  try { if (mode) localStorage.setItem(KEY, mode); else localStorage.removeItem(KEY); } catch { /* storage blocked */ }
  // Every view showing the switch (Settings, the "Turn on notifications" chip under reminders) follows at once.
  try { window.dispatchEvent(new Event(NOTIFY_CHANGE)); } catch { /* no window (tests, SSR) */ }
};

/** Whether notifications are on for this device (web push: a live subscription exists). */
export async function notificationsOn(host: Host): Promise<boolean> {
  const mode = notifyMode(host);
  if (mode === "webpush") {
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      return !!(await reg?.pushManager.getSubscription()) && Notification.permission === "granted";
    } catch { return false; }
  }
  return mode ? read(mode) : false;
}

const b64uToBytes = (s: string) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

export class NotifyError extends Error { constructor(public code: "denied" | "unavailable" | "failed", message: string) { super(message); } }

/** Turns notifications on for this device. Throws NotifyError when the user/browser refuses. */
export async function enableNotifications(host: Host, client: Pick<HermesClient, "vapidPublicKey" | "setPushToken">): Promise<void> {
  const mode = notifyMode(host);
  if (mode === "native") {
    const r = await host.push!.enable();
    if (r === "denied") throw new NotifyError("denied", "denied");
    if (r === "failed") throw new NotifyError("failed", "failed");
  } else if (mode === "webpush") {
    // The permission prompt first, while the click that asked for it still counts: Safari and Firefox refuse to prompt
    // after a network wait (the key fetch) and answer "denied" without asking.
    if ((await Notification.requestPermission()) !== "granted") throw new NotifyError("denied", "denied");
    const key = await client.vapidPublicKey();
    if (!key) throw new NotifyError("unavailable", "unavailable");
    const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub, key)) { await sub.unsubscribe(); sub = null; } // the server's VAPID key changed
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key) });
    // A subscription the server refused must not stay behind: the switch reads "on" from it (notificationsOn).
    try { await client.setPushToken(JSON.stringify(sub.toJSON()), "webpush"); }
    catch { await sub.unsubscribe().catch(() => false); throw new NotifyError("failed", "failed"); }
  } else if (mode === "local") {
    if (host.notifyPermission && !(await host.notifyPermission())) throw new NotifyError("denied", "denied");
  } else throw new NotifyError("unavailable", "unavailable");
  write(mode);
}

/**
 * Turned on as "local" (a build without remote push), and this build has it: switch to remote push quietly. Only when
 * the OS permission is already granted (never prompts); on failure the stored value stays and the toggle shows off.
 */
export async function upgradeNotifyMode(host: Host, client: Pick<HermesClient, "vapidPublicKey" | "setPushToken">): Promise<void> {
  if (stored() !== "local" || notifyMode(host) !== "native") return;
  try {
    if (!host.notifyPermission || !(await host.notifyPermission())) return;
    await enableNotifications(host, client);
  } catch { /* leave it: the user can turn it on again */ }
}

function sameKey(sub: PushSubscription, key: string): boolean {
  const k = sub.options?.applicationServerKey;
  if (!k) return true;
  const a = new Uint8Array(k), b = b64uToBytes(key);
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

export async function disableNotifications(host: Host, client: Pick<HermesClient, "clearPushToken">): Promise<void> {
  // The change event goes out only once the subscription is gone: other views re-read notificationsOn() on it, and a
  // web push subscription still alive at that moment would read as "on" (the reminder chips would stay hidden).
  try {
    const mode = notifyMode(host);
    if (mode === "native") await host.push!.disable();
    else if (mode === "webpush") {
      try { const reg = await navigator.serviceWorker.getRegistration("/"); await (await reg?.pushManager.getSubscription())?.unsubscribe(); } catch { /* gone already */ }
      await client.clearPushToken();
    }
  } finally { write(null); }
}

/** Calls `fn(on)` now and after every on/off change on this device (any view). Returns the unsubscribe. */
export function watchDeviceNotifications(host: Host, fn: (on: boolean) => void): () => void {
  let live = true;
  const refresh = () => { void notificationsOn(host).then((v) => { if (live) fn(v); }); };
  refresh();
  try { window.addEventListener(NOTIFY_CHANGE, refresh); } catch { /* no window */ }
  return () => { live = false; try { window.removeEventListener(NOTIFY_CHANGE, refresh); } catch { /* no window */ } };
}

/** This device's notifications, shared by Settings and the chat's "Turn on notifications" chip (one source of truth).
 *  `mode` null = no notifications here as it is (`setup` says what the user can do about it); `on` null = still checking.
 *  `set` throws NotifyError on refusal. */
export function useDeviceNotifications(host: Host, client: Pick<HermesClient, "vapidPublicKey" | "setPushToken" | "clearPushToken">) {
  // Client-only (browser APIs): known after mount, so server and first client render agree.
  const [mode, setMode] = useState<NotifyMode | null>(null);
  const [setup, setSetup] = useState<NotifySetup | null>(null);
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setMode(notifyMode(host));
    setSetup(notifySetup(host));
    return watchDeviceNotifications(host, setOn);
  }, [host]);
  const set = useCallback(async (v: boolean) => {
    setBusy(true);
    try {
      if (v) await enableNotifications(host, client); else await disableNotifications(host, client);
      setOn(v);
    } catch (e) {
      setOn(await notificationsOn(host));
      throw e;
    } finally { setBusy(false); }
  }, [host, client]);
  return { mode, setup, on, busy, set };
}

// ---- local notifications (desktop shells) ---------------------------------------------------------------------------
/** One "needs you" notice per chat per minute: a helper's ask and the root's own waiting state are the same wait. */
const NEEDS_GAP_MS = 60_000;
/** The chat of one helper (the same URL the relay's `helper_input` push carries: `/app?s=<root>&helper=<run>:<member>`). */
export function helperNoticePath(sessionId: string, runId: string, memberId: string): string {
  return `/app?s=${encodeURIComponent(sessionId)}&helper=${encodeURIComponent(`${runId}:${memberId}`)}`;
}
/**
 * Desktop shells (Tauri) can't route a notification click: the click only brings the window forward. When the window is
 * activated within this long after a notice, the notice was most likely what was clicked, so its chat opens.
 */
export const NOTICE_CLICK_MS = 20_000;
export function noticeTarget(last: { path: string; at: number } | null, now: number): string | null {
  return last && now - last.at >= 0 && now - last.at < NOTICE_CLICK_MS ? last.path : null;
}
export type LocalNotice = { kind: "session_input" | "session_done"; body: string };

/** Same rule as control (services/control/src/services/sessions.ts sessionNotice). The words follow the app's language (app.lib.notify). */
export function localNotice(prev: string | undefined, a: Pick<SessionActivity, "runState" | "title"> & { background?: boolean }): LocalNotice | null {
  if (isInternalSessionTitle(a.title)) return null; // a subagent's own chat is not the user's to be told about (QA-022)
  // An agent's or a background task's run chat (docs/AGENTS.md "Run chats stay out of the chat list"): the run's own
  // result notice is the one message, so the chat's done / waiting transitions never notify here.
  if (a.background === true) return null;
  const name = (a.title ?? "").trim() || uiText("notify.yourChat", "Your chat");
  if (a.runState === "waiting_for_approval" && prev !== "waiting_for_approval") return { kind: "session_input", body: uiText("notify.needsOk", "\"{name}\" needs your OK to continue", { name }) };
  if ((a.runState === "completed" || a.runState === "failed") && (prev === "running" || prev === "waiting_for_approval")) {
    return { kind: "session_done", body: a.runState === "failed" ? uiText("notify.failed", "\"{name}\" stopped with an error", { name }) : uiText("notify.done", "\"{name}\" is done", { name }) };
  }
  return null;
}

/** What the notifier needs from a chat list row. */
type NoticeRow = Pick<Session, "id" | "run_state" | "run_id" | "title"> & { workspace?: unknown; background?: boolean };
const wsId = (w: unknown): string | null => (w && typeof w === "object" && typeof (w as { id?: unknown }).id === "string" ? (w as { id: string }).id : null);

/**
 * A session.activity sink for the app shell: shows a local notification on a transition when this device uses local
 * notifications, they are on, and the user is not already looking at that chat (window focused with it open).
 *
 * `sink.sync(rows)` takes the chat list (on start and after every socket reconnect). The first one only records each
 * chat's state, so a later "completed" frame has a "running" to compare with. Later ones also notify for a run that
 * ended while the socket was down: its "done" frame was lost, but the list says it is no longer running.
 */
export function localSessionNotifier(host: Host, openSessionId: () => string | null,
  /** The person's notification settings (lib/notify-prefs.ts): false = this chat / event is switched off. */
  allowed: (event: NotifyEvent, sessionId: string, workspaceId: string | null) => boolean = () => true) {
  const workspaceOf = new Map<string, string | null>();
  const last = new Map<string, string>();
  const sent = new Set<string>();
  /** When each chat last raised a "needs you" notice (its own or a helper's): one notice per wait (docs/SWARM.md §14.2). */
  const needsAt = new Map<string, number>();
  let seeded = false;
  // Looking = that chat is open on a visible screen. Focus counts only on desktop windows: a mobile WebView (Capacitor
  // resume) is visible before it has focus, and the reconnect's list (sync) replays its ended runs right then, so a
  // visible open chat is being looked at there too (#33).
  const lookingAt = (sid: string, fromSync = false) => typeof document !== "undefined" && document.visibilityState === "visible" && openSessionId() === sid
    && (host.kind === "mobile" || fromSync || document.hasFocus());
  const post = (body: string, path: string, opensOnFocus = false) => {
    // Only a helper's ask raised while the window was in the background can be what brings it forward (a "done" notice
    // never moves the person: activating the window for any other reason must not jump chats).
    if (opensOnFocus) sink.last = typeof document !== "undefined" && document.hasFocus?.() ? null : { path, at: Date.now() };
    void host.notify?.({ title: "Vixi AI", body, path }).catch(() => undefined);
  };
  const apply = (a: Pick<SessionActivity, "sessionId" | "runState" | "runId" | "title"> & { workspace?: unknown; background?: boolean }, fromSync = false) => {
    const prev = last.get(a.sessionId);
    last.set(a.sessionId, a.runState);
    if (a.workspace !== undefined) workspaceOf.set(a.sessionId, wsId(a.workspace));
    if (notifyMode(host) !== "local" || !host.notify || !read("local")) return;
    const n = localNotice(prev, a);
    if (!n) return;
    const key = `${a.sessionId}|${a.runId ?? "-"}|${n.kind}`;
    if (sent.has(key)) return;
    sent.add(key);
    if (lookingAt(a.sessionId, fromSync)) return;
    if (!allowed(n.kind === "session_input" ? "approval" : "done", a.sessionId, workspaceOf.get(a.sessionId) ?? null)) return;
    if (n.kind === "session_input") {
      const now = Date.now();
      // A helper's ask already said this chat needs you (the root reports waiting while a helper asks): no second notice.
      if (now - (needsAt.get(a.sessionId) ?? -Infinity) < NEEDS_GAP_MS) return;
      needsAt.set(a.sessionId, now);
    }
    post(n.body, `/app?s=${encodeURIComponent(a.sessionId)}`);
  };
  const sink = (a: SessionActivity) => {
    if (!a || typeof a.sessionId !== "string") return;
    apply(a);
  };
  /** The last notice raised (desktop shells open its chat when the window is activated right after it: helperNoticeTarget). */
  sink.last = null as { path: string; at: number } | null;
  /**
   * A helper's approval or question opened (account event `swarm.ask`): "A helper needs your OK" with a link to that
   * helper's chat. Once per ask, never for the chat on screen, and not within a minute of another "needs you" notice of
   * the same chat. The text is generic on purpose (nothing of the task on a lock screen).
   */
  sink.ask = (sessionId: string, ask: { request_id: string; kind: string; swarm_run_id: string; member_id: string }) => {
    if (notifyMode(host) !== "local" || !host.notify || !read("local")) return;
    const key = `ask|${ask.request_id}`;
    if (sent.has(key)) return;
    sent.add(key);
    if (lookingAt(sessionId)) return;
    if (!allowed(ask.kind === "question" ? "question" : "approval", sessionId, workspaceOf.get(sessionId) ?? null)) return;
    const now = Date.now();
    if (now - (needsAt.get(sessionId) ?? -Infinity) < NEEDS_GAP_MS) return;
    needsAt.set(sessionId, now);
    const body = ask.kind === "question"
      ? uiText("notify.helperQuestion", "A helper has a question for you.")
      : uiText("notify.helperApproval", "A helper needs your OK to continue.");
    post(body, helperNoticePath(sessionId, ask.swarm_run_id, ask.member_id), true);
  };
  sink.sync = (rows: readonly NoticeRow[]) => {
    const first = !seeded;
    seeded = true;
    for (const r of rows) {
      if (!r || typeof r.id !== "string") continue;
      if (r.workspace !== undefined) workspaceOf.set(r.id, wsId(r.workspace));
      // An idle row of the list means "nothing runs": for a chat last seen running, that is a run that ended unseen.
      const state = typeof r.run_state === "string" && r.run_state ? r.run_state : "idle";
      if (first || !last.has(r.id)) { last.set(r.id, state); continue; }
      const was = last.get(r.id);
      const ended = state === "idle" && (was === "running" || was === "waiting_for_approval") ? "completed" : state;
      apply({ sessionId: r.id, runState: ended, runId: r.run_id ?? null, title: r.title ?? null, background: r.background === true }, true);
    }
  };
  return sink;
}

/** Desktop shells ("local" mode) with notifications switched on: the app itself raises system notifications. */
export function localNotificationsOn(host: Pick<Host, "push" | "notify" | "kind">): boolean {
  return notifyMode(host) === "local" && !!host.notify && read("local");
}

// ---- reminders (reminder_done frames: a scheduled job's chat has its reply) -----------------------------------------
export type ReminderAlert = {
  sessionId: string | null;
  summary: string | null;
  /** Where Open / a tap goes: the reminder's chat. */
  path: string;
  /** In-app toast with an Open action: not when the user is already looking at that chat (it updates by itself). */
  toast: boolean;
  /** System notification from the app itself (desktop shells: control's push never reaches them): when the app is
   *  not in front. Web push / native push devices get control's push instead. */
  notify: boolean;
};

export function reminderAlert(body: unknown, view: { openSessionId: string | null; visible: boolean; focused: boolean; localOn: boolean }): ReminderAlert {
  const r = (body && typeof body === "object" ? body : {}) as { sessionId?: unknown; summary?: unknown };
  const sessionId = typeof r.sessionId === "string" && r.sessionId ? r.sessionId : null;
  const summary = typeof r.summary === "string" && r.summary.trim() ? r.summary.trim() : null;
  const watching = sessionId !== null && view.openSessionId === sessionId && view.visible;
  return {
    sessionId, summary,
    path: sessionId ? `/app?s=${encodeURIComponent(sessionId)}` : "/app",
    toast: !watching,
    notify: view.localOn && !(view.visible && view.focused),
  };
}
