// What the "not running yet" screen shows (web, Capacitor and the Mac app all render packages/ui's InstanceGate).
import type { InstanceState } from "@hermes/client";

export type GateMode = "error" | "queued" | "creating" | "waking" | "ready";

export function gateMode(i: InstanceState, ready: boolean): GateMode {
  if (ready) return "ready";
  if (i.status === "error") return "error";
  if (i.queue) return "queued"; // Vixi AI is at capacity: in line, nothing is starting yet
  // Never started = wokeAt null, nothing else (lastActiveAt is the instance's own activity; a foreground ping is not a start).
  return i.status === "provisioning" || !i.wokeAt ? "creating" : "waking";
}

export type EtaLabel = { key: "etaMinutes"; minutes: number } | { key: "etaSoon" } | { key: "etaUnknown" };

/** null = no honest estimate ("as soon as a spot frees up"); under a minute = "any moment now"; else whole minutes, rounded up. */
export function etaLabel(etaSec: number | null | undefined): EtaLabel {
  if (etaSec == null || !Number.isFinite(etaSec)) return { key: "etaUnknown" };
  if (etaSec < 60) return { key: "etaSoon" };
  return { key: "etaMinutes", minutes: Math.ceil(etaSec / 60) };
}

/**
 * Keeps the current object when a poll brought back the same instance state, so a poll every 1.5 to 5 s while waiting
 * does not re-render the whole app shell for nothing (QA-087: the wake screen re-injected its CSS preloads on every tick).
 */
export function keepIfSame(prev: InstanceState | null, next: InstanceState): InstanceState {
  return prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

/**
 * The app shell's gate loop (app-root): what to do on this tick while the instance is not running. A wake goes out only
 * while the person can see the app: a background tab, a minimized desktop window or a phone app behind another one must
 * not wake Vixi again moments after the reaper put it to sleep (a forgotten tab would otherwise keep the instance up for
 * good). Becoming visible again wakes at once (the caller ticks on visibilitychange).
 */
export function gateAction(o: {
  status: InstanceState["status"];
  queued: boolean;
  visible: boolean;
  socketOpen: boolean;
  now: number;
  lastWake: number;
  lastPoll: number;
}): "wake" | "poll" | "idle" {
  const asleep = o.status === "asleep" || o.status === "draining";
  if (asleep && !o.visible) return "idle";
  if (asleep && o.now - o.lastWake > (o.queued ? 30_000 : 10_000)) return "wake";
  if (!o.visible && o.now - o.lastPoll < 30_000) return "idle";
  if (o.now - o.lastPoll >= (o.queued ? 5000 : o.socketOpen ? 4000 : 1500)) return "poll";
  return "idle";
}
