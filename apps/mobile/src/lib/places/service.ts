// Native glue for place reminders + leave nudges (expo-location foreground, expo-calendar, local notifications).
// Everything runs on this phone. No push, no "Always" location, no routing service. Pure rules live in ./logic.
import * as Calendar from "expo-calendar/legacy";
import * as Location from "expo-location";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { useSyncExternalStore } from "react";
import { cacheStore } from "../storage";
import { coalesce } from "../serial";
import {
  DEFAULT_PREFS, dueReminders, markFired, nudgeCopy, planLeaveNudges, reminderCopy, sanitizePrefs, sanitizeReminders, validCoords,
  type LatLng, type NudgeEvent, type PlacePrefs, type PlaceReminder,
} from "./logic";

const PREFS_KEY = "tavix.places.prefs.v1";
const REMINDERS_KEY = "tavix.places.reminders.v1";
const GEO_KEY = "tavix.places.geocache.v1";
const NUDGE_KIND = "tavix-leave-nudge";
const native = Platform.OS === "ios" || Platform.OS === "android";

// ---- tiny store (prefs, reminders, in-app banner) ----------------------------------------------------------------
interface PlacesState { prefs: PlacePrefs; reminders: PlaceReminder[]; loaded: boolean; banner: { id: string; title: string; body: string } | null; nudgeCount: number }
let state: PlacesState = { prefs: DEFAULT_PREFS, reminders: [], loaded: false, banner: null, nudgeCount: 0 };
const listeners = new Set<() => void>();
function set(p: Partial<PlacesState>) { state = { ...state, ...p }; listeners.forEach((l) => l()); }
export const getPlaces = () => state;
export function usePlaces<T>(sel: (s: PlacesState) => T): T {
  const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
  // Selectors here return stable references from the state object, so a direct snapshot is safe.
  return useSyncExternalStore(subscribe, () => sel(state), () => sel(state));
}
export const dismissPlaceBanner = () => set({ banner: null });

export async function loadPlaces() {
  if (state.loaded) return;
  const [p, r] = await Promise.all([cacheStore.get<unknown>(PREFS_KEY), cacheStore.get<unknown>(REMINDERS_KEY)]);
  set({ prefs: sanitizePrefs(p), reminders: sanitizeReminders(r), loaded: true });
}
export async function savePrefs(p: Partial<PlacePrefs>) {
  const prefs = sanitizePrefs({ ...state.prefs, ...p });
  set({ prefs });
  await cacheStore.set(PREFS_KEY, prefs);
  if (!prefs.leaveNudges) await cancelNudges();
}
async function saveReminders(reminders: PlaceReminder[]) { set({ reminders }); await cacheStore.set(REMINDERS_KEY, reminders); }
export async function addReminder(r: Omit<PlaceReminder, "id" | "lastFiredAt" | "doneAt">) {
  const id = `pr_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await saveReminders([...state.reminders, { ...r, id, lastFiredAt: null, doneAt: null }]);
}
export const removeReminder = (id: string) => saveReminders(state.reminders.filter((r) => r.id !== id));
export const reopenReminder = (id: string) => saveReminders(state.reminders.map((r) => (r.id === id ? { ...r, doneAt: null, lastFiredAt: null } : r)));

// ---- permissions -------------------------------------------------------------------------------------------------
export type PermState = "granted" | "denied" | "undetermined";
export async function locationPermission(): Promise<PermState> {
  if (!native) return "denied";
  return (await Location.getForegroundPermissionsAsync()).status as PermState;
}
/** Asks for "When In Use" only. Never requests background / Always. */
export async function requestLocation(): Promise<boolean> {
  if (!native) return false;
  return (await Location.requestForegroundPermissionsAsync()).granted;
}
export async function requestNotifications(): Promise<boolean> {
  if (!native) return false;
  const cur = await Notifications.getPermissionsAsync();
  if (cur.granted) return true;
  return (await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } })).granted;
}
export async function requestCalendar(): Promise<boolean> {
  if (!native) return false;
  return (await Calendar.requestCalendarPermissionsAsync()).granted;
}

/** The place you are at right now (for "use my location" when saving a place). Foreground only. */
export async function currentPlace(): Promise<{ lat: number; lng: number; name: string | null } | null> {
  if (!native || (await locationPermission()) !== "granted") return null;
  const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
  const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
  if (!validCoords(here)) return null;
  let name: string | null = null;
  try {
    const [a] = await Location.reverseGeocodeAsync({ latitude: here.lat, longitude: here.lng });
    name = a ? [a.name, a.street].filter(Boolean).slice(0, 1).join("") || a.city || null : null;
  } catch { /* offline: the user types a name */ }
  return { ...here, name };
}

async function fix(): Promise<{ here: LatLng; accuracy: number | null } | null> {
  if ((await locationPermission()) !== "granted") return null;
  const last = await Location.getLastKnownPositionAsync({ maxAge: 120_000, requiredAccuracy: 150 }).catch(() => null);
  const pos = last ?? (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }).catch(() => null));
  if (!pos) return null;
  return { here: { lat: pos.coords.latitude, lng: pos.coords.longitude }, accuracy: pos.coords.accuracy ?? null };
}

// ---- place reminders: run when the app opens / returns to the foreground -----------------------------------------
export async function checkPlaceReminders(now = Date.now()) {
  await loadPlaces();
  if (!native || !state.prefs.placeReminders || !state.reminders.length) return;
  const f = await fix();
  if (!f) return;
  const due = dueReminders(state.reminders, f.here, f.accuracy, now);
  if (!due.length) return;
  await saveReminders(markFired(state.reminders, due.map((d) => d.id), now));
  const first = due[0]!;
  const c = reminderCopy(first);
  set({ banner: { id: first.id, title: c.title, body: due.length > 1 ? `${c.body} (+${due.length - 1} more)` : c.body } });
}

// ---- leave nudges: local notifications re-planned whenever the app opens ----------------------------------------
async function cancelNudges() {
  if (!native) return;
  const all = await Notifications.getAllScheduledNotificationsAsync();
  await Promise.all(all.filter((n) => (n.content.data as { kind?: string } | undefined)?.kind === NUDGE_KIND).map((n) => Notifications.cancelScheduledNotificationAsync(n.identifier)));
  set({ nudgeCount: 0 });
}

async function geocode(place: string): Promise<LatLng | null> {
  const cache = (await cacheStore.get<Record<string, LatLng | null>>(GEO_KEY)) ?? {};
  if (place in cache) return cache[place] ?? null;
  let hit: LatLng | null = null;
  try {
    // Geocoding is done by the OS (Apple) and sends the address text, not your position.
    const [g] = await Location.geocodeAsync(place);
    if (g) hit = { lat: g.latitude, lng: g.longitude };
  } catch { return null; } // do not cache transient failures
  const keys = Object.keys(cache);
  if (keys.length > 200) delete cache[keys[0]!];
  cache[place] = hit;
  await cacheStore.set(GEO_KEY, cache);
  return hit;
}

async function upcomingEvents(now: number): Promise<NudgeEvent[]> {
  if (!(await Calendar.getCalendarPermissionsAsync()).granted) return [];
  const cals = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
  const evs = await Calendar.getEventsAsync(cals.map((c) => c.id), new Date(now), new Date(now + 24 * 3600_000));
  const withPlace = evs.filter((e) => !e.allDay && e.location && e.location.trim()).slice(0, 12);
  const out: NudgeEvent[] = [];
  for (const e of withPlace) {
    out.push({ id: e.id, title: e.title || "Event", startMs: new Date(e.startDate).getTime(), allDay: false, coords: await geocode(e.location!.trim()) });
  }
  return out;
}

/** Cancel old nudges and schedule fresh ones. Returns how many were scheduled. */
export async function planNudges(now = Date.now()): Promise<number> {
  await loadPlaces();
  if (!native) return 0;
  await cancelNudges();
  if (!state.prefs.leaveNudges) return 0;
  const notif = await Notifications.getPermissionsAsync();
  const f = notif.granted ? await fix() : null;
  if (!f) return 0;
  const plan = planLeaveNudges(await upcomingEvents(now), f.here, state.prefs.bufferMin, now);
  for (const n of plan) {
    const c = nudgeCopy(n);
    await Notifications.scheduleNotificationAsync({
      content: { title: c.title, body: c.body, data: { kind: NUDGE_KIND, key: n.key } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(n.fireAt) },
    });
  }
  set({ nudgeCount: plan.length });
  return plan.length;
}

let started = false;
/** Call once at app start. Local notifications showing while the app is open is the one handler in lib/push.ts. */
export function startPlaces() {
  if (!native || started) return;
  started = true;
}
// Foreground, Settings toggles and app start can all ask at once: run one refresh at a time (two concurrent plans would
// both cancel and then both schedule, giving duplicate leave alerts). A request that arrives meanwhile runs once after.
const refresher = coalesce(async () => {
  try { await checkPlaceReminders(); } catch { /* best effort */ }
  try { await planNudges(); } catch { /* best effort */ }
});
export async function refreshPlaces() {
  if (!native) return;
  await refresher();
}
/** Forget everything held in memory for the account that left (storage is cleared separately). */
export function resetPlaces() { state = { prefs: DEFAULT_PREFS, reminders: [], loaded: false, banner: null, nudgeCount: 0 }; listeners.forEach((l) => l()); }
