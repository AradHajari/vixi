/**
 * Quiet hours (pure logic). The server decides, because a push is delivered while the phone's app is
 * not running: during the user's quiet window an ordinary notification ("Vixi finished") arrives
 * silently (no sound, `passive` on iOS) and approvals and questions keep their sound unless the user
 * asked for those to go quiet too. Nothing is held back: holding "Vixi needs your OK" would silently
 * stall a task, and a held message would need a scheduler for no gain.
 *
 * iOS does not tell apps which Focus is on, so quiet hours are a schedule the user sets.
 */

export interface QuietHours {
  enabled: boolean;
  /** Minutes after local midnight, 0..1439. Start inclusive, end exclusive; may wrap midnight. */
  start: number;
  end: number;
  includesApprovals: boolean;
  /** IANA time zone, e.g. `Europe/Berlin`. */
  timeZone: string;
}

export const DEFAULT_QUIET_HOURS: QuietHours = {
  enabled: false,
  start: 22 * 60,
  end: 7 * 60,
  includesApprovals: false,
  timeZone: "UTC",
};

export type Interruption = "active" | "time-sensitive" | "passive";

/** Whether `zone` is a time zone this runtime knows. */
export function isTimeZone(zone: string): boolean {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

/** Minutes after midnight of `now` in `timeZone` (UTC when the zone is unknown). */
export function localMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: isTimeZone(timeZone) ? timeZone : "UTC",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return (get("hour") % 24) * 60 + get("minute");
}

export function inQuietHours(now: Date, q: QuietHours): boolean {
  if (!q.enabled || q.start === q.end) return false;
  const m = localMinutes(now, q.timeZone);
  return q.start < q.end ? m >= q.start && m < q.end : m >= q.start || m < q.end;
}

/**
 * How loud one notification may be right now. Approvals and questions are `time-sensitive` (they
 * break through a Focus the user allowed Vixi in); everything else is `active`. Inside quiet hours
 * an ordinary notification is `passive`, and so are approvals when the user included them.
 */
export function interruptionFor(urgent: boolean, now: Date, q: QuietHours): Interruption {
  const quiet = inQuietHours(now, q);
  if (urgent) return quiet && q.includesApprovals ? "passive" : "time-sensitive";
  return quiet ? "passive" : "active";
}

/** `"22:00"` → 1320; null when it is not a 24-hour `HH:MM`. */
export function parseClock(value: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function formatClock(minutes: number): string {
  const h = Math.floor(minutes / 60) % 24;
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
