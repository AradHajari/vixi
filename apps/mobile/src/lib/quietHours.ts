// Quiet hours for local nudges (pure logic; tested in quietHours.test.ts).
// iOS only exposes the user's Focus through INFocusStatusCenter, which needs the Communication Notifications
// capability (and still only says "a Focus is on", not which one). Vixi AI does not have that, so quiet hours are a
// schedule the user sets, and the Settings copy says so (FOCUS_NOTE). Urgent nudges (approvals, payments, security)
// are never held: holding "Vixi needs your OK" would silently stall a task.

export interface QuietPrefs { enabled: boolean; startMin: number; endMin: number }
export const DEFAULT_QUIET: QuietPrefs = { enabled: false, startMin: 22 * 60, endMin: 7 * 60 };

export const FOCUS_NOTE =
  "Vixi AI follows this schedule, not your iPhone's Focus. Apple only shares Focus status with apps that hold the Communication Notifications capability, which Vixi AI doesn't have. If you want Vixi AI quiet during a Focus, set the same hours here or allow it per Focus in iOS Settings > Focus.";

export type NudgeKind = "approval" | "payment" | "security" | "reminder" | "digest" | "suggestion" | "done";
const URGENT = new Set<NudgeKind>(["approval", "payment", "security"]);
export const isUrgent = (k: NudgeKind) => URGENT.has(k);

export interface Nudge { id: string; kind: NudgeKind; title: string; body?: string; createdAt: number }

const DAY_MIN = 24 * 60;
const clampMin = (n: unknown, d: number) => (typeof n === "number" && Number.isFinite(n) ? Math.min(DAY_MIN - 1, Math.max(0, Math.round(n))) : d);

export function parseQuiet(raw: unknown): QuietPrefs {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<QuietPrefs>;
  return { enabled: r.enabled === true, startMin: clampMin(r.startMin, DEFAULT_QUIET.startMin), endMin: clampMin(r.endMin, DEFAULT_QUIET.endMin) };
}

const minutesOf = (d: Date) => d.getHours() * 60 + d.getMinutes();

/** Start inclusive, end exclusive; wraps midnight (22:00 to 07:00). start === end means no quiet window. */
export function inQuietHours(now: Date, p: QuietPrefs): boolean {
  if (!p.enabled || p.startMin === p.endMin) return false;
  const m = minutesOf(now);
  return p.startMin < p.endMin ? m >= p.startMin && m < p.endMin : m >= p.startMin || m < p.endMin;
}

/** When the current quiet window ends (local time); `now` itself if not quiet. */
export function quietEnd(now: Date, p: QuietPrefs): Date {
  if (!inQuietHours(now, p)) return now;
  const end = new Date(now);
  end.setHours(Math.floor(p.endMin / 60), p.endMin % 60, 0, 0);
  if (end.getTime() <= now.getTime()) end.setDate(end.getDate() + 1);
  return end;
}

export type Decision = { deliver: true } | { deliver: false; releaseAt: number };
export function decide(kind: NudgeKind, now: Date, p: QuietPrefs): Decision {
  if (isUrgent(kind) || !inQuietHours(now, p)) return { deliver: true };
  return { deliver: false, releaseAt: quietEnd(now, p).getTime() };
}

export const MAX_HELD = 20;
export const MAX_HELD_AGE_MS = 24 * 3600_000;

/** Adds a held nudge: the same id replaces the old one, newest kept, capped. */
export function hold(queue: Nudge[], n: Nudge): Nudge[] {
  return [...queue.filter((x) => x.id !== n.id), n].slice(-MAX_HELD);
}

/** Splits the queue into what can go out now and what stays held. Stale nudges (over a day old) are dropped. */
export function release(queue: Nudge[], now: Date, p: QuietPrefs): { due: Nudge[]; held: Nudge[] } {
  const fresh = queue.filter((n) => now.getTime() - n.createdAt <= MAX_HELD_AGE_MS);
  if (inQuietHours(now, p)) return { due: fresh.filter((n) => isUrgent(n.kind)), held: fresh.filter((n) => !isUrgent(n.kind)) };
  return { due: fresh, held: [] };
}

export const fmtMinutes = (m: number) => {
  const h = Math.floor(m / 60), mm = m % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(mm).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
/** Step a time by `delta` minutes with wraparound (settings stepper). */
export const stepMinutes = (m: number, delta: number) => (((m + delta) % DAY_MIN) + DAY_MIN) % DAY_MIN;
