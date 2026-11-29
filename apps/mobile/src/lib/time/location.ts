// Location triggers for automations ("when I leave home"). This build has only while-in-use location and no
// expo-task-manager, so there is no background geofencing: the phone checks its position when Vixi opens or comes to the
// front and when the automations list changes, and POSTs /v1/automations/signal on an arrive/leave transition.
// Real geofences (Always permission + expo-task-manager + Location.startGeofencingAsync) are a follow-up native change
// (docs/handoffs/time-f-native.md).
import * as Location from "expo-location";
import { AppState, Platform } from "react-native";
import { hermes } from "../hermes";
import { cacheStore } from "../storage";
import { locationTransitions } from "./core";
import { getTime, onTimeChange } from "./store";

const KEY = "vixi.time.geo.v1";
const MIN_GAP_MS = 60_000;
let last = 0;
let running = false;

export async function checkLocationTriggers(force = false) {
  if (Platform.OS === "web" || running || (!force && Date.now() - last < MIN_GAP_MS)) return;
  const autos = Object.values(getTime().automations).filter((a) => a.state === "active" && a.trigger.type === "location");
  if (!autos.length) return;
  running = true;
  last = Date.now();
  try {
    const perm = await Location.getForegroundPermissionsAsync();
    if (!perm.granted) return; // never prompts from here: the automation editor asks when a location trigger is saved
    const fix = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    const prev = (await cacheStore.get<Record<string, boolean>>(KEY)) ?? {};
    const { signals, inside } = locationTransitions(autos, { lat: fix.coords.latitude, lng: fix.coords.longitude, accuracyM: fix.coords.accuracy }, prev);
    await cacheStore.set(KEY, inside);
    for (const s of signals) await hermes.time.signal({ kind: "location", automationId: s.automationId, on: s.on, data: { at: new Date().toISOString() } }).catch(() => undefined);
  } catch { /* no fix: try next time */ } finally { running = false; }
}

/** Starts the foreground checks; returns a disposer. */
export function startLocationTriggers(): () => void {
  void checkLocationTriggers(true);
  const app = AppState.addEventListener("change", (s) => { if (s === "active") void checkLocationTriggers(); });
  let n = -1;
  const off = onTimeChange((s) => {
    const c = Object.values(s.automations).filter((a) => a.trigger.type === "location").length;
    if (c !== n) { n = c; void checkLocationTriggers(); }
  });
  return () => { app.remove(); off(); };
}
