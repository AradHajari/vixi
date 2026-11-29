// Place reminders + "time to leave" nudges: pure logic (no React Native imports) so it is unit-tested with vitest.
//
// Honest scope (free Apple account, no push, location "When In Use" only):
//  - Place reminders are checked when Vixi AI is opened or comes to the foreground. Background geofencing needs
//    "Always" location, which Vixi AI does not ask for, so nothing fires while the app is closed.
//  - Leave nudges are local notifications scheduled from the next calendar events and an ESTIMATED travel time
//    (straight-line distance with a detour factor and typical speeds). They are re-planned each time the app opens.
//    There is no live traffic: no routing service is called.

export interface LatLng { lat: number; lng: number }

export interface PlaceReminder {
  id: string;
  text: string;
  placeName: string;
  lat: number;
  lng: number;
  radiusM: number;
  /** false = remind once, then mark done. true = remind again after the cooldown each time you are back. */
  repeat: boolean;
  lastFiredAt: number | null;
  doneAt: number | null;
}

export interface PlacePrefs {
  /** In-app place reminders (foreground only). */
  placeReminders: boolean;
  /** "Time to leave" local notifications for calendar events with a location. */
  leaveNudges: boolean;
  /** Extra minutes added on top of the travel estimate. */
  bufferMin: number;
}

export const DEFAULT_PREFS: PlacePrefs = { placeReminders: false, leaveNudges: false, bufferMin: 10 };
export const RADIUS_CHOICES = [100, 250, 500] as const;
export const BUFFER_CHOICES = [5, 10, 15, 20] as const;
export const REPEAT_COOLDOWN_MS = 6 * 3600_000;
/** Ignore a fix that is less precise than this, so a bad cell-tower fix cannot fire a reminder. */
export const MAX_FIX_ACCURACY_M = 200;
export const MAX_NUDGES = 8;
export const NUDGE_HORIZON_MS = 24 * 3600_000;

export function sanitizePrefs(raw: unknown): PlacePrefs {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<PlacePrefs>;
  const buf = Number(r.bufferMin);
  return {
    placeReminders: r.placeReminders === true,
    leaveNudges: r.leaveNudges === true,
    bufferMin: Number.isFinite(buf) ? Math.min(60, Math.max(0, Math.round(buf))) : DEFAULT_PREFS.bufferMin,
  };
}

export function sanitizeReminders(raw: unknown): PlaceReminder[] {
  if (!Array.isArray(raw)) return [];
  const out: PlaceReminder[] = [];
  for (const x of raw) {
    if (!x || typeof x !== "object") continue;
    const r = x as Partial<PlaceReminder>;
    if (typeof r.id !== "string" || typeof r.text !== "string" || !Number.isFinite(r.lat) || !Number.isFinite(r.lng)) continue;
    out.push({
      id: r.id, text: r.text, placeName: typeof r.placeName === "string" ? r.placeName : "this place",
      lat: r.lat as number, lng: r.lng as number,
      radiusM: Number.isFinite(r.radiusM) ? Math.min(2000, Math.max(50, r.radiusM as number)) : 250,
      repeat: r.repeat === true,
      lastFiredAt: Number.isFinite(r.lastFiredAt) ? (r.lastFiredAt as number) : null,
      doneAt: Number.isFinite(r.doneAt) ? (r.doneAt as number) : null,
    });
  }
  return out;
}

const R_EARTH_M = 6_371_000;
const rad = (d: number) => (d * Math.PI) / 180;
export function distanceM(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function validCoords(c: LatLng): boolean {
  return Number.isFinite(c.lat) && Number.isFinite(c.lng) && Math.abs(c.lat) <= 90 && Math.abs(c.lng) <= 180 && !(c.lat === 0 && c.lng === 0);
}

/** Reminders whose place you are at right now. `accuracyM` is the fix's horizontal accuracy. */
export function dueReminders(reminders: PlaceReminder[], here: LatLng, accuracyM: number | null | undefined, now: number): PlaceReminder[] {
  if (!validCoords(here)) return [];
  if (accuracyM != null && accuracyM > MAX_FIX_ACCURACY_M) return [];
  return reminders.filter((r) => {
    if (r.doneAt != null) return false;
    if (distanceM(here, r) > r.radiusM) return false;
    if (r.lastFiredAt == null) return true;
    return r.repeat && now - r.lastFiredAt >= REPEAT_COOLDOWN_MS;
  });
}

export function markFired(reminders: PlaceReminder[], ids: string[], now: number): PlaceReminder[] {
  const set = new Set(ids);
  return reminders.map((r) => (set.has(r.id) ? { ...r, lastFiredAt: now, doneAt: r.repeat ? null : now } : r));
}

// ---- travel-time estimate (clearly an estimate: no routing service, no traffic) ----------------------------------

export type TravelMode = "walk" | "drive";
export interface TravelEstimate { minutes: number; mode: TravelMode; distanceKm: number }

const DETOUR = 1.35; // roads are longer than the straight line
const WALK_KMH = 4.8;
/** Typical door-to-door driving speed by trip length (city streets are slow, highways fast). */
function driveKmh(roadKm: number): number { return roadKm < 5 ? 24 : roadKm < 25 ? 38 : 60; }
const DRIVE_OVERHEAD_MIN = 4; // getting to the car, parking

export function estimateTravel(from: LatLng, to: LatLng): TravelEstimate {
  const roadKm = (distanceM(from, to) / 1000) * DETOUR;
  if (roadKm <= 1.2) return { minutes: Math.max(1, Math.ceil((roadKm / WALK_KMH) * 60)), mode: "walk", distanceKm: roadKm };
  return { minutes: Math.ceil((roadKm / driveKmh(roadKm)) * 60) + DRIVE_OVERHEAD_MIN, mode: "drive", distanceKm: roadKm };
}

export interface NudgeEvent { id: string; title: string; startMs: number; allDay: boolean; coords: LatLng | null }
export interface LeaveNudge {
  key: string; eventId: string; title: string;
  /** When to show the notification. */
  fireAt: number; leaveBy: number; startMs: number; estimate: TravelEstimate;
  /** The leave time had already passed, so this fires right away. */
  late: boolean;
}

/** Plan up to MAX_NUDGES nudges for timed events in the next 24 h that have a place. Earliest first. */
export function planLeaveNudges(events: NudgeEvent[], here: LatLng, bufferMin: number, now: number): LeaveNudge[] {
  if (!validCoords(here)) return [];
  const out: LeaveNudge[] = [];
  for (const e of events) {
    if (e.allDay || !e.coords || !validCoords(e.coords)) continue;
    if (e.startMs <= now || e.startMs - now > NUDGE_HORIZON_MS) continue;
    const estimate = estimateTravel(here, e.coords);
    if (estimate.distanceKm < 0.15) continue; // you are already there
    const leaveBy = e.startMs - (estimate.minutes + bufferMin) * 60_000;
    const late = leaveBy <= now;
    out.push({ key: `${e.id}@${e.startMs}`, eventId: e.id, title: e.title, fireAt: late ? now + 5_000 : leaveBy, leaveBy, startMs: e.startMs, estimate, late });
  }
  return out.sort((a, b) => a.fireAt - b.fireAt).slice(0, MAX_NUDGES);
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function nudgeCopy(n: LeaveNudge): { title: string; body: string } {
  const how = n.estimate.mode === "walk" ? "walk" : "drive";
  const est = `about ${n.estimate.minutes} min ${how}, estimated, no live traffic`;
  return n.late
    ? { title: `Time to go: ${n.title}`, body: `Starts at ${clock(n.startMs)}. It is ${est}.` }
    : { title: `Time to leave for ${n.title}`, body: `Leave now to arrive on time for ${clock(n.startMs)} (${est}).` };
}

export function reminderCopy(r: PlaceReminder): { title: string; body: string } {
  return { title: `You are near ${r.placeName}`, body: r.text };
}

export const BACKGROUND_NOTE =
  "Vixi AI checks your places when you open the app. Reminders will not fire while Vixi AI is closed: that needs \"Always\" location access, which Vixi AI does not ask for.";
export const LOCATION_RATIONALE =
  "Vixi AI uses your location only while the app is open, and only on this phone, to check your saved places and to estimate how long it takes to reach your next event. Your location is never sent to Vixi AI servers and no trail is kept.";
export const NUDGE_NOTE =
  "Leave-time alerts are scheduled when you open Vixi AI, using an estimate from straight-line distance (no live traffic). Open Vixi AI again to refresh them.";
