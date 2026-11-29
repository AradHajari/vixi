// Chat notifications across devices. A registered push token = notifications ON for this phone: control pushes
// "session_done" (a chat finished) and "session_input" (a chat needs you) to every device with a token
// (POST /v1/devices/:id/push-token {token, provider}; DELETE turns it off). The token is the raw APNs / FCM device
// token (no EAS project, so no Expo token). Taps open the chat; in front, the chat you are looking at stays quiet.
// The one foreground handler for all notifications lives here (local leave alerts keep showing as before).
import * as Notifications from "expo-notifications";
import { router, useFocusEffect } from "expo-router";
import { useCallback, useEffect } from "react";
import { AppState, Platform } from "react-native";
import { IOS_PUSH } from "./config";
import { devicePref } from "./devicePrefs";
import { hermes } from "./hermes";
import { ANDROID_CHANNELS, pushPossible, routeForNotice, sessionNotice, shouldShowForeground } from "./pushCore";
import { timeForegroundShow } from "./time/notify";
import { clearViewingSession, setViewingSession, viewingSession } from "./viewing";

const native = Platform.OS === "ios" || Platform.OS === "android";
/** Chat push can work in this build at all (an iOS build without the aps entitlement never gets a token). */
export const pushSupported = () => pushPossible(Platform.OS, IOS_PUSH);
const UNAVAILABLE = "This build of Vixi AI cannot receive notifications yet.";

/** This phone wants chat notifications (account data: cleared on sign-out, like the token's device record). */
export const pushPref = devicePref<boolean>("vixi.push.v1", (raw) => raw === true);

// The chat on screen right now (the chat screen and the Home tab's chat set it), so its own notices are not shown over
// it. Follows screen focus: a chat that sits under another screen is not "on screen".
export function useOpenSession(id: string | null) {
  useFocusEffect(useCallback(() => {
    if (!id) return;
    setViewingSession(id);
    // Already looking at it: clear its delivered notices from the tray.
    void clearDelivered(id);
    return () => clearViewingSession(id);
  }, [id]));
}

async function clearDelivered(sessionId: string) {
  if (!native) return;
  try {
    const shown = await Notifications.getPresentedNotificationsAsync();
    await Promise.all(shown.filter((n) => sessionNotice(n.request.content.data)?.sessionId === sessionId)
      .map((n) => Notifications.dismissNotificationAsync(n.request.identifier)));
  } catch { /* best effort */ }
}

const withTimeout = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

async function register(): Promise<void> {
  const id = hermes.deviceId;
  if (!id) throw new Error("signed out");
  const t = await withTimeout(Notifications.getDevicePushTokenAsync(), 15_000);
  const token = typeof t.data === "string" ? t.data : String(t.data);
  await hermes.request<void>("api", `/v1/devices/${encodeURIComponent(id)}/push-token`, { method: "POST", json: { token, provider: Platform.OS === "ios" ? "apns" : "fcm", localEventReminders: true } }); // lib/time/notify.ts schedules event reminders on the phone
}

export type EnableResult = { ok: true } | { ok: false; reason: "denied" | "unavailable" | "failed"; message: string };

/** Toggle ON: ask permission, register this phone's token. */
export async function enablePush(): Promise<EnableResult> {
  if (!native) return { ok: false, reason: "unavailable", message: "Notifications work in the iPhone and Android apps." };
  // No permission prompt for something this build can't deliver (iOS QA r2).
  if (!pushSupported()) return { ok: false, reason: "unavailable", message: UNAVAILABLE };
  let perm = await Notifications.getPermissionsAsync();
  if (!perm.granted && perm.canAskAgain) perm = await Notifications.requestPermissionsAsync();
  if (!perm.granted) return { ok: false, reason: "denied", message: "Notifications are off for Vixi AI. Turn them on in your phone's Settings, then try again." };
  try {
    await register();
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    // No aps-environment (iOS build without push) or no Firebase config (Android): this build cannot get a token.
    const unavailable = /aps-environment|entitlement|firebase|FirebaseApp|timeout|SERVICE_NOT_AVAILABLE/i.test(msg);
    return unavailable
      ? { ok: false, reason: "unavailable", message: UNAVAILABLE }
      : { ok: false, reason: "failed", message: "Could not turn on notifications. Check your connection and try again." };
  }
  pushPref.set(true);
  return { ok: true };
}

/**
 * In line for a start (Vixi AI at capacity): ask for notifications if this phone was never asked, so "Your Vixi is
 * ready" can reach it. Never re-asks, never overrides someone who turned notifications off. Resolves to whether they're on.
 */
export async function askPushWhileQueued(): Promise<boolean> {
  if (!native || !pushSupported()) return false;
  await pushPref.ready();
  try {
    const perm = await Notifications.getPermissionsAsync();
    if (perm.status === "undetermined") return (await enablePush()).ok;
    return perm.granted && pushPref.get();
  } catch { return false; }
}

/** Toggle OFF: remove the token so control stops pushing to this phone. */
export async function disablePush(): Promise<void> {
  pushPref.set(false);
  const id = hermes.deviceId;
  if (id) await hermes.request<void>("api", `/v1/devices/${encodeURIComponent(id)}/push-token`, { method: "DELETE" }).catch(() => undefined);
}

/** After sign-in / app start: re-send the token when notifications are on (tokens rotate; a new sign-in is a new device). */
export async function syncPush(): Promise<void> {
  if (!native) return;
  await pushPref.ready();
  if (!pushPref.get() || !hermes.deviceId) return;
  try {
    const perm = await Notifications.getPermissionsAsync();
    if (perm.granted) await register();
  } catch { /* best effort: retried next start */ }
}

let started = false;
/** Call once at app start: foreground handler, Android channels, token rotation. */
export function startNotifications() {
  if (!native || started) return;
  started = true;
  Notifications.setNotificationHandler({
    handleNotification: async (n) => {
      // Signed out: nothing is shown (a notice that was already on its way when the token was removed).
      if (!hermes.signedIn) return { shouldPlaySound: false, shouldSetBadge: false, shouldShowBanner: false, shouldShowList: false };
      const timeShow = await timeForegroundShow(n.request.content.data, n.request.content.title, n.request.content.body).catch(() => null);
      if (timeShow !== null) return { shouldPlaySound: timeShow, shouldSetBadge: false, shouldShowBanner: timeShow, shouldShowList: timeShow };
      const show = shouldShowForeground(n.request.content.data, { active: AppState.currentState === "active", openSessionId: viewingSession() });
      return { shouldPlaySound: false, shouldSetBadge: false, shouldShowBanner: show, shouldShowList: show };
    },
  });
  if (Platform.OS === "android") {
    void Notifications.setNotificationChannelAsync(ANDROID_CHANNELS.default, { name: "Chats and reminders", importance: Notifications.AndroidImportance.DEFAULT }).catch(() => undefined);
    void Notifications.setNotificationChannelAsync(ANDROID_CHANNELS.approvals, { name: "Needs you", description: "Approvals and chats waiting for your answer", importance: Notifications.AndroidImportance.HIGH }).catch(() => undefined);
  }
  Notifications.addPushTokenListener(() => { void syncPush(); });
}

let lastHandled: string | null = null;
function openFromResponse(r: Notifications.NotificationResponse | null) {
  if (!r || r.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER || !hermes.signedIn) return;
  const key = r.notification.request.identifier;
  if (key === lastHandled) return;
  const n = sessionNotice(r.notification.request.content.data);
  if (!n) return;
  lastHandled = key;
  router.push(routeForNotice(n));
}

/** Tapping a chat notice opens that chat (also when the tap launched the app). Mount once navigation is ready. */
export function useNotificationRouting(ready: boolean) {
  useEffect(() => {
    if (!native || !ready) return;
    void Notifications.getLastNotificationResponseAsync().then(openFromResponse).catch(() => undefined);
    const sub = Notifications.addNotificationResponseReceivedListener(openFromResponse);
    return () => sub.remove();
  }, [ready]);
}
