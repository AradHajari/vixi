// Small date helpers for the calendar (no date library: the grid only needs local-day math and Intl formatting).
// Everything is in the device's local zone; wire times are ISO with offset and all-day dates are YYYY-MM-DD.

export type CalView = "day" | "3day" | "week" | "month" | "agenda";
export const CAL_VIEWS: CalView[] = ["day", "3day", "week", "month", "agenda"];
export const MIN = 60_000;
export const DAY_MIN = 1440;

export function startOfDay(d: Date | number): Date { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
/** Calendar-day add (DST-safe: keeps the wall clock, not 24 h). */
export function addDays(d: Date | number, n: number): Date { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
export function addMinutes(d: Date | number, n: number): Date { return new Date(+d + n * MIN); }
export function addMonths(d: Date | number, n: number): Date { const x = new Date(d); const day = x.getDate(); x.setDate(1); x.setMonth(x.getMonth() + n); x.setDate(Math.min(day, daysInMonth(x))); return x; }
export function daysInMonth(d: Date): number { return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); }
export function startOfWeek(d: Date | number, weekStart: number): Date { const x = startOfDay(d); const diff = (x.getDay() - weekStart + 7) % 7; return addDays(x, -diff); }
export function startOfMonth(d: Date | number): Date { const x = startOfDay(d); x.setDate(1); return x; }
export function isSameDay(a: Date | number, b: Date | number): boolean { const x = new Date(a), y = new Date(b); return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate(); }
/** Minutes since local midnight of the day `d` falls on. */
export function minutesOfDay(d: Date | number): number { const x = new Date(d); return x.getHours() * 60 + x.getMinutes() + x.getSeconds() / 60; }
/** Local YYYY-MM-DD. */
export function dayKey(d: Date | number): string { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; }
/** Local midnight of a YYYY-MM-DD. */
export function fromDayKey(k: string): Date { const [y, m, d] = k.split("-").map(Number) as [number, number, number]; return new Date(y, m - 1, d); }
/** Minutes between two instants. */
export function diffMin(a: Date | number, b: Date | number): number { return Math.round((+b - +a) / MIN); }
/** "HH:MM" → minutes. */
export function hmToMin(s: string | null | undefined, fallback: number): number { const m = /^(\d{1,2}):(\d{2})$/.exec(s ?? ""); return m ? Number(m[1]) * 60 + Number(m[2]) : fallback; }
/** Local date + minutes of day → Date. */
export function atMinutes(day: Date | number, min: number): Date { const x = startOfDay(day); x.setMinutes(Math.round(min)); return x; }

/** The days a view shows around `anchor`, and the [from, to) instants to fetch. */
export function viewRange(view: CalView, anchor: Date, weekStart: number): { days: Date[]; from: Date; to: Date } {
  if (view === "month") {
    const first = startOfWeek(startOfMonth(anchor), weekStart);
    const days = Array.from({ length: 42 }, (_, i) => addDays(first, i));
    return { days, from: first, to: addDays(first, 42) };
  }
  if (view === "agenda") {
    const s = startOfDay(anchor);
    return { days: Array.from({ length: 30 }, (_, i) => addDays(s, i)), from: s, to: addDays(s, 30) };
  }
  const n = view === "day" ? 1 : view === "3day" ? 3 : 7;
  const s = view === "week" ? startOfWeek(anchor, weekStart) : startOfDay(anchor);
  const days = Array.from({ length: n }, (_, i) => addDays(s, i));
  return { days, from: s, to: addDays(s, n) };
}

/** Next/previous page of a view. */
export function shiftAnchor(view: CalView, anchor: Date, dir: 1 | -1): Date {
  switch (view) {
    case "day": return addDays(anchor, dir);
    case "3day": return addDays(anchor, 3 * dir);
    case "week": return addDays(anchor, 7 * dir);
    case "month": return addMonths(anchor, dir);
    case "agenda": return addDays(anchor, 14 * dir);
  }
}

/** 6×7 days of the month grid that holds `anchor`. */
export function monthGrid(anchor: Date, weekStart: number): Date[] { return viewRange("month", anchor, weekStart).days; }

// ---------- formatting (Intl, cached per locale) ----------
const cache = new Map<string, Intl.DateTimeFormat>();
function fmt(locale: string | undefined, o: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const k = `${locale ?? ""}|${JSON.stringify(o)}`;
  let f = cache.get(k);
  if (!f) { f = new Intl.DateTimeFormat(locale, o); cache.set(k, f); }
  return f;
}
export const fmtTime = (d: Date | number, locale?: string) => fmt(locale, { hour: "numeric", minute: "2-digit" }).format(d);
/** "9 AM" for hour labels (minutes dropped). */
export const fmtHour = (d: Date | number, locale?: string) => fmt(locale, { hour: "numeric" }).format(d);
export const fmtWeekday = (d: Date | number, locale?: string, style: "short" | "long" | "narrow" = "short") => fmt(locale, { weekday: style }).format(d);
export const fmtDayNum = (d: Date | number, locale?: string) => fmt(locale, { day: "numeric" }).format(d);
export const fmtMonthYear = (d: Date | number, locale?: string) => fmt(locale, { month: "long", year: "numeric" }).format(d);
export const fmtMonthShort = (d: Date | number, locale?: string) => fmt(locale, { month: "short" }).format(d);
export const fmtLongDay = (d: Date | number, locale?: string) => fmt(locale, { weekday: "long", month: "long", day: "numeric" }).format(d);
export const fmtShortDay = (d: Date | number, locale?: string) => fmt(locale, { weekday: "short", month: "short", day: "numeric" }).format(d);
export const fmtDateTime = (d: Date | number, locale?: string) => fmt(locale, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);

/** "9:00 – 10:30 AM"-style range (Intl formatRange where available). */
export function fmtTimeRange(a: Date | number, b: Date | number, locale?: string): string {
  const f = fmt(locale, { hour: "numeric", minute: "2-digit" }) as Intl.DateTimeFormat & { formatRange?: (x: Date | number, y: Date | number) => string };
  try { if (f.formatRange) return f.formatRange(a, b); } catch { /* old engines */ }
  return `${f.format(a)} – ${f.format(b)}`;
}

/** Page title for a view ("November 2026", "Nov 2 – 8, 2026", "Wednesday, November 4"). */
/** Header title. `compact` (phones): no year while the range is in the current year, and a short weekday for Day. */
export function viewTitle(view: CalView, days: Date[], locale?: string, compact = false): string {
  const a = days[0]!, b = days[days.length - 1]!;
  const thisYear = compact && a.getFullYear() === new Date().getFullYear() && b.getFullYear() === a.getFullYear();
  if (view === "day") return compact ? fmt(locale, { weekday: "short", month: "short", day: "numeric", ...(thisYear ? {} : { year: "numeric" }) }).format(a) : fmtLongDay(a, locale);
  if (view === "month") return thisYear ? fmt(locale, { month: "long" }).format(days[15]!) : fmtMonthYear(days[15]!, locale);
  const f = fmt(locale, { month: "short", day: "numeric", ...(thisYear ? {} : { year: "numeric" }) }) as Intl.DateTimeFormat & { formatRange?: (x: Date, y: Date) => string };
  try { if (f.formatRange) return f.formatRange(a, b); } catch { /* old engines */ }
  return `${f.format(a)} – ${f.format(b)}`;
}

/** Short zone name for the header ("EST", "GMT+1") and the IANA id. */
export function zoneLabel(locale?: string): { short: string; iana: string } {
  let iana = "UTC";
  try { iana = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { /* keep UTC */ }
  let short = iana;
  try { short = fmt(locale, { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? iana; } catch { /* keep iana */ }
  return { short, iana };
}

/** "in 3 h", "in 2 days", "5 min ago" (Intl.RelativeTimeFormat). */
export function relativeFromNow(at: Date | number, now = Date.now(), locale?: string): string {
  const ms = +at - now;
  const abs = Math.abs(ms);
  const [n, unit] = abs < 60 * MIN ? [Math.round(ms / MIN), "minute" as const]
    : abs < 24 * 60 * MIN ? [Math.round(ms / (60 * MIN)), "hour" as const] : [Math.round(ms / (24 * 60 * MIN)), "day" as const];
  // Hermes (Expo iOS/Android) has no Intl.RelativeTimeFormat: constructing it threw and blanked the Automations screen.
  if (typeof Intl !== "undefined" && typeof Intl.RelativeTimeFormat === "function") {
    try { return new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "short" }).format(n, unit); } catch { /* fall through */ }
  }
  const short = { minute: "min", hour: "h", day: n === 1 || n === -1 ? "day" : "days" }[unit];
  if (n === 0) return unit === "day" ? "today" : "now";
  return n > 0 ? `in ${n} ${short}` : `${-n} ${short} ago`;
}
