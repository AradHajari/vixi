// Time-zone helpers without a tz library: wall time ⇄ UTC through Intl (DST-correct).

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    fmtCache.set(tz, f);
  }
  return f;
}

export function validTz(tz: string | null | undefined): string {
  if (!tz) return "UTC";
  try { fmt(tz); return tz; } catch { return "UTC"; }
}

export interface Wall { y: number; mo: number; d: number; h: number; mi: number; s: number }

/** The wall clock in `tz` at instant `ms`. */
export function wallOf(ms: number, tz: string): Wall {
  const parts = fmt(validTz(tz)).formatToParts(new Date(ms));
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { y: g("year"), mo: g("month"), d: g("day"), h: g("hour") % 24, mi: g("minute"), s: g("second") };
}

/** Offset of `tz` from UTC at instant `ms`, in minutes (east positive). Cached per 15-minute bucket: zone transitions
 * fall on quarter hours, and Intl formatting is the hot spot of recurring expansion (~25 µs a call). */
const offCache = new Map<string, number>();
export function offsetMin(ms: number, tz: string): number {
  const bucket = Math.floor(ms / 900_000);
  const key = `${tz}|${bucket}`;
  let o = offCache.get(key);
  if (o === undefined) {
    const at = bucket * 900_000;
    const w = wallOf(at, tz);
    o = Math.round((Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - at) / 60_000);
    if (offCache.size > 100_000) offCache.clear();
    offCache.set(key, o);
  }
  return o;
}

/** The instant whose wall clock in `tz` is `w` (gaps resolve forward, overlaps to the first occurrence). */
export function wallToUtc(w: Wall, tz: string): number {
  const asUtc = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
  tz = validTz(tz);
  const cands = [...new Set([offsetMin(asUtc - 43_200_000, tz), offsetMin(asUtc, tz), offsetMin(asUtc + 43_200_000, tz)])].map((o) => asUtc - o * 60_000);
  // A candidate is right when its own offset maps it back to the wall time.
  const valid = cands.filter((ms) => ms + offsetMin(ms, tz) * 60_000 === asUtc);
  // Overlap: the first occurrence; gap: shift forward (the later candidate).
  return valid.length ? Math.min(...valid) : Math.max(...cands);
}

/** "Floating" Date: the wall time in tz stored in the UTC fields (how rrule.js wants it). */
export const toFloating = (ms: number, tz: string): Date => { const t = Math.floor(ms / 1000) * 1000; return new Date(t + offsetMin(t, validTz(tz)) * 60_000); };
export const fromFloating = (d: Date, tz: string): number =>
  wallToUtc({ y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() }, tz);

/** YYYY-MM-DD of instant in tz. */
export function localDate(ms: number, tz: string): string {
  const w = wallOf(ms, tz);
  return `${w.y}-${String(w.mo).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`;
}

/** Midnight of a YYYY-MM-DD in tz, as an instant. */
export function dateStartUtc(date: string, tz: string): number {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  return wallToUtc({ y, mo, d, h: 0, mi: 0, s: 0 }, tz);
}

export function addDays(date: string, n: number): string {
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, mo - 1, d + n)).toISOString().slice(0, 10);
}

/** ISO with the tz offset ("2026-11-04T09:00:00-05:00"). */
export function isoInTz(ms: number, tz: string): string {
  const w = wallOf(ms, tz);
  const off = offsetMin(ms, tz);
  const sign = off < 0 ? "-" : "+";
  const a = Math.abs(off);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${w.y}-${p(w.mo)}-${p(w.d)}T${p(w.h)}:${p(w.mi)}:${p(w.s)}${sign}${p(Math.floor(a / 60))}:${p(a % 60)}`;
}

/** Day of week (0 = Sunday) of an instant in tz. */
export function dowOf(ms: number, tz: string): number {
  const w = wallOf(ms, tz);
  return new Date(Date.UTC(w.y, w.mo - 1, w.d)).getUTCDay();
}
