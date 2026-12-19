/** Mirrors the core's MAX_MEMORY_TEXT without pulling the store into browser bundles. */
export const MAX_MEMORY_TEXT = 300;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "now", "2 min. ago", "in 3 days", in the browser's locale. */
export const relativeTime = (at: number, now: number, locale?: string): string => {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" });
  const diff = at - now;
  const abs = Math.abs(diff);
  if (abs < 45_000) return format.format(0, "second");
  if (abs < 45 * MINUTE) return format.format(Math.round(diff / MINUTE), "minute");
  if (abs < 22 * HOUR) return format.format(Math.round(diff / HOUR), "hour");
  if (abs < 26 * DAY) return format.format(Math.round(diff / DAY), "day");
  if (abs < 320 * DAY) return format.format(Math.round(diff / (30 * DAY)), "month");
  return format.format(Math.round(diff / (365 * DAY)), "year");
};

export const shortDeviceId = (deviceId: string): string => deviceId.slice(0, 8);

/** `repo:github.com/a/b` → `github.com/a/b`. */
export const scopeLabel = (scope: string): string => {
  const separator = scope.indexOf(":");
  return separator === -1 ? scope : scope.slice(separator + 1) || scope;
};

export const slotLabel = (slot: string): string =>
  (slot.split(".").at(-1) ?? slot).replaceAll("_", " ").toLowerCase();

/** Local calendar day, `YYYY-MM-DD`. */
export const dayKey = (at: number): string => {
  const date = new Date(at);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
};

export const groupByDay = <T extends { readonly at: number }>(
  entries: ReadonlyArray<T>,
): ReadonlyArray<{
  readonly day: string;
  readonly at: number;
  readonly entries: ReadonlyArray<T>;
}> => {
  const groups: Array<{ day: string; at: number; entries: T[] }> = [];
  for (const entry of entries) {
    const day = dayKey(entry.at);
    const last = groups.at(-1);
    if (last?.day === day) last.entries.push(entry);
    else groups.push({ day, at: entry.at, entries: [entry] });
  }
  return groups;
};

export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
