// Local nudges pass through here so quiet hours apply in one place. A producer calls `nudge(...)`; non-urgent ones
// inside the quiet window are held (persisted) and delivered when the window ends or the app next comes to the
// foreground. The sink is whatever shows a nudge (a local notification or an in-app banner); none exists yet, so
// until a producer and sink are registered this is inert.
import { AppState } from "react-native";
import { devicePref } from "./devicePrefs";
import { decide, DEFAULT_QUIET, hold, parseQuiet, release, type Nudge } from "./quietHours";
import { cacheStore } from "./storage";

export const quietPrefs = devicePref("hermes.quiet.v1", parseQuiet);
const HELD_KEY = "hermes.nudges.held.v1";

type Sink = (n: Nudge) => void;
let sink: Sink | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

const loadHeld = async () => (await cacheStore.get<Nudge[]>(HELD_KEY)) ?? [];

export async function flushHeldNudges(now = new Date()) {
  if (!sink) return;
  const { due, held } = release(await loadHeld(), now, quietPrefs.get());
  await cacheStore.set(HELD_KEY, held);
  due.forEach((n) => sink?.(n));
  schedule(held, now);
}

function schedule(held: Nudge[], now: Date) {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!held.length) return;
  const d = decide("reminder", now, quietPrefs.get());
  if (!d.deliver) timer = setTimeout(() => void flushHeldNudges(), Math.min(2 ** 31 - 1, Math.max(1000, d.releaseAt - now.getTime())));
}

export async function nudge(n: Nudge, now = new Date()) {
  const d = decide(n.kind, now, quietPrefs.get());
  if (d.deliver) { sink?.(n); return "delivered" as const; }
  const held = hold(await loadHeld(), n);
  await cacheStore.set(HELD_KEY, held);
  schedule(held, now);
  return "held" as const;
}

/** Registers the sink and starts flushing on foreground. Returns a disposer. */
export function setNudgeSink(s: Sink): () => void {
  sink = s;
  const sub = AppState.addEventListener("change", (st) => { if (st === "active") void flushHeldNudges(); });
  void quietPrefs.ready().then(() => flushHeldNudges());
  return () => { sub.remove(); if (timer) clearTimeout(timer); timer = null; sink = null; };
}

/** Sign-out: held nudges belong to the account that is leaving. */
export async function wipeNudges() {
  await cacheStore.remove(HELD_KEY);
  await quietPrefs.reset();
}
export { DEFAULT_QUIET };
