// Calendar notifications on the phone (docs/TIME.md §7.6):
// 1. Local event reminders for the next 48 h (work offline), re-planned whenever the cached events change
//    (calendar.changed refetches → onTimeChange) and when the app comes to the foreground.
// 2. Actions on reminders: Snooze 10 min / Join / Done (iOS categories; Android shows the same buttons).
// 3. Taps on calendar / automation / todo notices (local or pushed by control) open the right screen.
// 4. Quiet hours: the nudges sink (lib/nudges.ts) is registered here, so held nudges are released as local notifications;
//    an automation result pushed while the app is in front during quiet hours is held instead of shown.
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useEffect } from "react";
import { AppState, Linking, Platform } from "react-native";
import { fmtTime } from "@time-ui/components/calendar/dates";
import { nudge, quietPrefs, setNudgeSink } from "../nudges";
import { decide } from "../quietHours";
import { ANDROID_CHANNELS } from "../pushCore";
import { ALL_CATEGORIES, NOTICE_ACTIONS, REMINDER_PREFIX, SNOOZE_MIN, categoryFor, diffReminders, planReminders, routeForTimeNotice, timeNotice } from "./core";
import { startLocationTriggers } from "./location";
import { drainSiriTodos, writeSiriSnapshot } from "./siri";
import { completeTodoById, getTime, hydrateTime, loadSoon, onTimeChange, refreshTime } from "./store";

const native = Platform.OS === "ios" || Platform.OS === "android";
const BUTTON: Record<keyof typeof NOTICE_ACTIONS, string> = { snooze: "Snooze 10 min", join: "Join", done: "Done" };

let categoriesReady: Promise<void> | null = null;
function setupCategories() {
  // Every action opens the app: without a background notification task (expo-task-manager is not in this build) an action
  // that leaves the app closed would be dropped when the app is not running.
  return (categoriesReady ??= Promise.all(ALL_CATEGORIES.map((acts) =>
    Notifications.setNotificationCategoryAsync(`vixi_${acts.join("_")}`, acts.map((a) => ({ identifier: NOTICE_ACTIONS[a], buttonTitle: BUTTON[a], options: { opensAppToForeground: true } }))),
  )).then(() => undefined).catch(() => undefined));
}

// ---------- local reminders ----------

let syncT: ReturnType<typeof setTimeout> | null = null;
let syncing = false;
/** Re-plans the local reminders from the cached events (debounced). */
export function scheduleReminderSync(ms = 1500) {
  if (!native) return;
  if (syncT) clearTimeout(syncT);
  syncT = setTimeout(() => void syncReminders(), ms);
}
export async function syncReminders(now = Date.now()) {
  if (!native || syncing) return;
  syncing = true;
  try {
    const perm = await Notifications.getPermissionsAsync();
    if (!perm.granted) return;
    const s = getTime();
    if (s.settings.eventReminderPush === false) { await cancelAllReminders(); return; }
    const hidden = new Set(s.calendars.filter((c) => !c.visible).map((c) => c.id));
    // Pending (unsaved) drafts are skipped: their ids change when the server confirms them.
    const events = Object.values(s.events).filter((e) => !hidden.has(e.calendarId) && !s.pendingEvents[e.id]);
    const plan = planReminders(events, now, { fmt: (ms) => fmtTime(ms) });
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    const { cancel, add } = diffReminders(scheduled.map((n) => n.identifier), plan);
    await setupCategories();
    await Promise.all(cancel.map((id) => Notifications.cancelScheduledNotificationAsync(id).catch(() => undefined)));
    for (const r of add) {
      const n = timeNotice(r.data);
      await Notifications.scheduleNotificationAsync({
        identifier: r.id,
        content: { title: r.title, body: r.body, data: { ...r.data }, sound: "default", ...(n && categoryFor(n) ? { categoryIdentifier: categoryFor(n)! } : {}) },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(r.at), channelId: ANDROID_CHANNELS.reminders },
      }).catch(() => undefined);
    }
  } catch { /* best effort: retried on the next change / foreground */ } finally { syncing = false; }
}
async function cancelAllReminders() {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  await Promise.all(scheduled.filter((n) => n.identifier.startsWith(REMINDER_PREFIX)).map((n) => Notifications.cancelScheduledNotificationAsync(n.identifier).catch(() => undefined)));
}

/** True when a local reminder for this event was scheduled or shown: the pushed copy of it is then hidden in front. */
async function haveLocalFor(eventId: string): Promise<boolean> {
  try {
    const [sched, shown] = await Promise.all([Notifications.getAllScheduledNotificationsAsync(), Notifications.getPresentedNotificationsAsync()]);
    return [...sched.map((n) => n.identifier), ...shown.map((n) => n.request.identifier)].some((id) => id.startsWith(`${REMINDER_PREFIX}${eventId}:`));
  } catch { return false; }
}

/**
 * Foreground decision for time notices (push.ts handleNotification asks this first). null = not a time notice.
 * A pushed reminder we also scheduled locally is hidden; an automation result inside quiet hours is held as a nudge.
 */
export async function timeForegroundShow(data: unknown, title: string | null, body: string | null): Promise<boolean | null> {
  const n = timeNotice(data);
  if (!n) return null;
  if (n.kind === "event_reminder" && !n.local && n.eventId && await haveLocalFor(n.eventId)) return false;
  if (n.kind === "automation_run" && !decide("done", new Date(), quietPrefs.get()).deliver) {
    await nudge({ id: `auto:${n.runId ?? n.automationId ?? Date.now()}`, kind: "done", title: title ?? "Vixi AI", body: body ?? undefined, createdAt: Date.now() });
    return false;
  }
  if (n.kind === "automation_run" || n.kind === "event_reminder") void refreshTime();
  return true;
}

// ---------- responses ----------

let lastHandled: string | null = null;
async function onResponse(r: Notifications.NotificationResponse | null) {
  if (!r) return;
  const key = `${r.notification.request.identifier}|${r.actionIdentifier}`;
  if (key === lastHandled) return;
  const content = r.notification.request.content;
  const n = timeNotice(content.data);
  if (!n) return;
  lastHandled = key;
  const id = r.notification.request.identifier;
  switch (r.actionIdentifier) {
    case NOTICE_ACTIONS.snooze:
      await Notifications.scheduleNotificationAsync({
        identifier: `snooze:${id}:${Date.now()}`,
        content: { title: content.title ?? "Reminder", body: content.body ?? undefined, data: content.data, sound: "default", ...(categoryFor(n) ? { categoryIdentifier: categoryFor(n)! } : {}) },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: SNOOZE_MIN * 60, channelId: ANDROID_CHANNELS.reminders },
      }).catch(() => undefined);
      await Notifications.dismissNotificationAsync(id).catch(() => undefined);
      return;
    case NOTICE_ACTIONS.join:
      if (n.joinUrl) await Linking.openURL(n.joinUrl).catch(() => undefined);
      await Notifications.dismissNotificationAsync(id).catch(() => undefined);
      return;
    case NOTICE_ACTIONS.done:
      if (n.todoId) await completeTodoById(n.todoId);
      await Notifications.dismissNotificationAsync(id).catch(() => undefined);
      return;
    case Notifications.DEFAULT_ACTION_IDENTIFIER:
      router.push(routeForTimeNotice(n) as never);
      return;
  }
}

/**
 * Mount once in the root layout when signed in: hydrates the cache, keeps the next 48 h loaded and the local reminders
 * planned, routes taps and actions, and registers the quiet-hours sink.
 */
export function useTimeBackground(active: boolean) {
  useEffect(() => {
    if (!active) return;
    void hydrateTime().then(() => { void refreshTime(); scheduleReminderSync(0); void drainSiriTodos(); });
    const offChange = onTimeChange(() => { scheduleReminderSync(); writeSiriSnapshot(); });
    const app = AppState.addEventListener("change", (s) => { if (s === "active") { void loadSoon(); void drainSiriTodos(); } });
    const offSink = setNudgeSink((x) => {
      if (!native) return;
      void Notifications.scheduleNotificationAsync({ identifier: `nudge:${x.id}`, content: { title: x.title, body: x.body, data: { kind: "nudge", nudgeKind: x.kind } }, trigger: null }).catch(() => undefined);
    });
    const offGeo = startLocationTriggers();
    let sub: { remove(): void } | null = null;
    if (native) {
      void setupCategories();
      if (Platform.OS === "android") void Notifications.setNotificationChannelAsync(ANDROID_CHANNELS.reminders, { name: "Reminders", description: "Event reminders and todos that are due", importance: Notifications.AndroidImportance.HIGH }).catch(() => undefined);
      void Notifications.getLastNotificationResponseAsync().then(onResponse).catch(() => undefined);
      sub = Notifications.addNotificationResponseReceivedListener((r) => void onResponse(r));
    }
    return () => { offChange(); app.remove(); offSink(); offGeo(); sub?.remove(); };
  }, [active]);
}
