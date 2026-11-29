// Time-zone math without dependencies (Intl only): wall clock in a zone ⇄ UTC instants, DST gaps and overlaps handled.
// Used by the automation scheduler (cron / rrule / every with tz), todo rollover (user-local midnight) and plan-day.

export interface Wall { y: number; mo: number; d: number; h: number; mi: number; s?: number }
export interface WallParts extends Wall { dow: number }

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
    fmtCache.set(tz, f);
  }
  return f;
}
const DOWS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function safeTz(tz: string | null | undefined): string {
  if (!tz) return "UTC";
  try { fmt(tz); return tz; } catch { return "UTC"; }
}

/** Wall-clock parts of instant `ms` in `tz`. */
export function tzParts(ms: number, tz: string): WallParts {
  const p: Record<string, string> = {};
  for (const x of fmt(tz).formatToParts(new Date(ms))) p[x.type] = x.value;
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), s: Number(p.second), dow: DOWS[p.weekday!] ?? 0 };
}

/** UTC offset (ms) of `tz` at instant `ms` (local = utc + offset). */
export function tzOffset(ms: number, tz: string): number {
  const p = tzParts(ms, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s ?? 0) - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant a wall-clock time happens in `tz`. Gap (spring forward, 02:30 does not exist): the same distance after the
 * gap (03:30), like cron implementations do. Overlap (fall back, 01:30 happens twice): the first one.
 */
export function zonedToUtc(w: Wall, tz: string): number {
  const naive = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s ?? 0);
  const offs = [...new Set([tzOffset(naive - 14 * 3600_000, tz), tzOffset(naive, tz), tzOffset(naive + 14 * 3600_000, tz)])];
  const cands = offs.map((o) => naive - o);
  const hits = cands.filter((t) => { const p = tzParts(t, tz); return p.y === w.y && p.mo === w.mo && p.d === w.d && p.h === w.h && p.mi === w.mi; });
  if (hits.length) return Math.min(...hits);
  return Math.max(...cands); // gap: shifted forward by the change
}

export const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (w: { y: number; mo: number; d: number }) => `${w.y}-${pad(w.mo)}-${pad(w.d)}`;
/** "YYYY-MM-DD" of instant `ms` in `tz`. */
export function localDate(ms: number, tz: string): string { return ymd(tzParts(ms, tz)); }
export function parseYmd(s: string): { y: number; mo: number; d: number } { const [y, mo, d] = s.split("-").map(Number); return { y: y!, mo: mo!, d: d! }; }
/** Calendar arithmetic on a date-only value. */
export function addDays(date: string, n: number): string {
  const { y, mo, d } = parseYmd(date);
  const t = new Date(Date.UTC(y, mo - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
export function dowOf(date: string): number { const { y, mo, d } = parseYmd(date); return new Date(Date.UTC(y, mo - 1, d)).getUTCDay(); }
export function daysInMonth(y: number, mo: number): number { return new Date(Date.UTC(y, mo, 0)).getUTCDate(); }
/** Start (instant) of a local day. */
export function startOfLocalDay(date: string, tz: string): number { const p = parseYmd(date); return zonedToUtc({ ...p, h: 0, mi: 0 }, tz); }
/** "HH:MM" → minutes. */
export function hm(s: string): number { const [h, m] = s.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); }
/** Is the local time of `ms` inside [start, end) (wraps midnight when end < start). */
export function inWindow(ms: number, tz: string, w: { start: string; end: string }): boolean {
  const p = tzParts(ms, tz);
  const m = p.h * 60 + p.mi, a = hm(w.start), b = hm(w.end);
  return a <= b ? m >= a && m < b : m >= a || m < b;
}
/** Next instant ≥ ms when the local window opens (ms itself when already inside). */
export function nextWindowOpen(ms: number, tz: string, w: { start: string; end: string }): number {
  if (inWindow(ms, tz, w)) return ms;
  const today = localDate(ms, tz);
  const a = hm(w.start);
  for (const d of [today, addDays(today, 1)]) {
    const t = zonedToUtc({ ...parseYmd(d), h: Math.floor(a / 60), mi: a % 60 }, tz);
    if (t >= ms) return t;
  }
  return ms;
}
