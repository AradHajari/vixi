// Pure layout math for the time grid: overlap columns, day segments, the all-day lane, drag snapping and recurring ids.
// Unit tested in layout.test.ts; nothing here touches the DOM.
import type { EventDto } from "@hermes/protocol";
import { addDays, dayKey, DAY_MIN, fromDayKey, MIN, minutesOfDay, startOfDay } from "./dates";

// ---------- overlap columns ----------

export interface Span { id: string; start: number; end: number }
export interface Placed { id: string; col: number; cols: number; span: number }

/**
 * Google-Calendar-style columns: events that overlap (transitively) form a cluster; each gets the first free column, all
 * share the cluster's column count, and an event widens to the right over columns that stay free for its whole time.
 * Zero-length events count as 15 min so they still get a slot.
 */
export function layoutColumns(items: Span[], minLenMs = 15 * MIN): Map<string, Placed> {
  const out = new Map<string, Placed>();
  const sorted = [...items].map((s) => ({ ...s, end: Math.max(s.end, s.start + minLenMs) }))
    .sort((a, b) => a.start - b.start || b.end - a.end || (a.id < b.id ? -1 : 1));
  let cluster: Array<Span & { col: number }> = [];
  let colEnds: number[] = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    const cols = colEnds.length;
    for (const e of cluster) {
      // Widen over the following columns while no event there overlaps this one.
      let span = 1;
      for (let c = e.col + 1; c < cols; c++) {
        if (cluster.some((o) => o.col === c && o.start < e.end && e.start < o.end)) break;
        span++;
      }
      out.set(e.id, { id: e.id, col: e.col, cols, span });
    }
    cluster = []; colEnds = []; clusterEnd = -Infinity;
  };
  for (const e of sorted) {
    if (e.start >= clusterEnd && cluster.length) flush();
    let col = colEnds.findIndex((end) => end <= e.start);
    if (col < 0) { col = colEnds.length; colEnds.push(e.end); } else colEnds[col] = e.end;
    cluster.push({ ...e, col });
    clusterEnd = Math.max(clusterEnd, e.end);
  }
  if (cluster.length) flush();
  return out;
}

/** Ids of events that overlap another event (the "conflict" edge). Touching ends do not count. */
export function conflictIds(items: Span[]): Set<string> {
  const s = [...items].sort((a, b) => a.start - b.start);
  const out = new Set<string>();
  let active: Span[] = [];
  for (const e of s) {
    active = active.filter((a) => a.end > e.start);
    for (const a of active) if (a.end > e.start && e.end > a.start) { out.add(a.id); out.add(e.id); }
    active.push(e);
  }
  return out;
}

// ---------- events per day ----------

export interface Segment<T> { item: T; day: string; startMin: number; endMin: number; startsBefore: boolean; endsAfter: boolean }

/** A timed item cut into one segment per local day it touches (a 10 pm–2 am event draws on two days). */
export function daySegments<T extends { start: number; end: number }>(item: T, days: Date[]): Array<Segment<T>> {
  const out: Array<Segment<T>> = [];
  for (const d of days) {
    const s = +startOfDay(d), e = +addDays(d, 1);
    if (item.end <= s || item.start >= e) continue;
    if (item.end === item.start && item.start !== s && (item.start < s || item.start >= e)) continue;
    const a = Math.max(item.start, s), b = Math.min(Math.max(item.end, item.start + 15 * MIN), e);
    out.push({ item, day: dayKey(d), startMin: item.start <= s ? 0 : minutesOfDay(a), endMin: b >= e ? DAY_MIN : minutesOfDay(b), startsBefore: item.start < s, endsAfter: item.end > e });
  }
  return out;
}

/** Start and end instants (ms) of an event; all-day events span local midnights of their dates (endDate exclusive). */
export function eventSpan(e: Pick<EventDto, "start" | "end" | "allDay" | "startDate" | "endDate">): { start: number; end: number } {
  if (e.allDay) {
    const s = e.startDate ? +fromDayKey(e.startDate) : +startOfDay(Date.parse(e.start));
    const en = e.endDate ? +fromDayKey(e.endDate) : Math.max(+startOfDay(Date.parse(e.end)), s + DAY_MIN * MIN);
    return { start: s, end: Math.max(en, +addDays(s, 1)) };
  }
  return { start: Date.parse(e.start), end: Date.parse(e.end) };
}

/** Should it sit in the all-day lane? All-day events, and timed ones of 24 h or longer. */
export function inAllDayLane(e: Pick<EventDto, "start" | "end" | "allDay" | "startDate" | "endDate">): boolean {
  if (e.allDay) return true;
  return Date.parse(e.end) - Date.parse(e.start) >= DAY_MIN * MIN;
}

export interface LaneItem<T> { item: T; startCol: number; endCol: number; row: number }

/** Rows for the all-day lane (and month weeks): each item spans [startCol, endCol] of `days`, packed into the first free row. */
export function laneRows<T extends { start: number; end: number; id: string }>(items: T[], days: Date[]): Array<LaneItem<T>> {
  if (!days.length) return [];
  const first = +startOfDay(days[0]!), last = +addDays(days[days.length - 1]!, 1);
  const cols = days.map((d) => +startOfDay(d));
  const colOf = (t: number) => { let c = 0; for (let i = 0; i < cols.length; i++) if (cols[i]! <= t) c = i; return c; };
  const visible = items.filter((i) => i.end > first && i.start < last)
    .sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start) || (a.id < b.id ? -1 : 1));
  const rowsEnd: number[] = [];
  return visible.map((item) => {
    const startCol = colOf(Math.max(item.start, first));
    const endCol = colOf(Math.min(item.end, last) - 1);
    let row = rowsEnd.findIndex((end) => end < startCol);
    if (row < 0) { row = rowsEnd.length; rowsEnd.push(endCol); } else rowsEnd[row] = endCol;
    return { item, startCol, endCol, row };
  });
}

// ---------- drag math ----------

export const SNAP_MIN = 15;
export const MIN_DURATION = 15;
/** Nearest multiple of `step` minutes. */
export function snap(min: number, step = SNAP_MIN): number { return Math.round(min / step) * step; }
/** A pointer's y (px from the top of the day column) → minutes of day, snapped and clamped. */
export function yToMinutes(y: number, hourPx: number, step = SNAP_MIN): number { return clamp(snap((y / hourPx) * 60, step), 0, DAY_MIN); }
export function clamp(n: number, lo: number, hi: number): number { return Math.min(hi, Math.max(lo, n)); }

/** Moving by `deltaMin` (and `deltaDays`): snapped start; keeps the duration. */
export function moveBy(start: number, end: number, deltaMin: number, deltaDays = 0, step = SNAP_MIN): { start: number; end: number } {
  const dur = end - start;
  const moved = +addDays(start, deltaDays) + deltaMin * MIN;
  // Snap the wall-clock minute of the new start (not the epoch) so 9:07 events land on :00/:15.
  const d = new Date(moved);
  const m = minutesOfDay(d);
  const s = +startOfDay(d) + snap(m, step) * MIN;
  return { start: s, end: s + dur };
}

/** Dragging the bottom edge to minute `toMin` of the start's day (min 15 min). */
export function resizeTo(start: number, toMin: number, dayStart: number, step = SNAP_MIN): number {
  const end = dayStart + snap(toMin, step) * MIN;
  return Math.max(end, start + MIN_DURATION * MIN);
}

/** A drag on empty space from minute `a` to `b` → the new event's [start, end] minutes (at least `defaultMin` when it was a click). */
export function createRange(a: number, b: number, defaultMin: number, step = SNAP_MIN): { startMin: number; endMin: number } {
  const lo = snap(Math.min(a, b), step), hi = snap(Math.max(a, b), step);
  if (Math.abs(b - a) < step || hi - lo < step) {
    const s = Math.floor(Math.min(a, b) / step) * step;
    return { startMin: clamp(s, 0, DAY_MIN - step), endMin: clamp(s + defaultMin, step, DAY_MIN) };
  }
  return { startMin: lo, endMin: hi };
}

// ---------- recurring ids ----------

/** `<masterId>~<originalStartISO>` → its parts; null for a plain (non-instance) id. */
export function parseInstanceId(id: string): { masterId: string; originalStart: string } | null {
  const i = id.indexOf("~");
  if (i <= 0 || i === id.length - 1) return null;
  return { masterId: id.slice(0, i), originalStart: id.slice(i + 1) };
}
export function instanceId(masterId: string, originalStart: string): string { return `${masterId}~${originalStart}`; }
/** Part of a series (an expanded instance, an exception, or the master itself)? Edits then ask this/following/all. */
export function isRecurring(e: Pick<EventDto, "id" | "recurrence" | "recurringEventId">): boolean {
  return !!(e.recurringEventId || (e.recurrence && e.recurrence.length) || parseInstanceId(e.id));
}
/** The series id of an event (master id), or null. */
export function seriesOf(e: Pick<EventDto, "id" | "recurringEventId">): string | null {
  return e.recurringEventId ?? parseInstanceId(e.id)?.masterId ?? null;
}

// ---------- fractional sort keys (todo reorder) ----------

const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz";
/** A key strictly between `a` and `b` (either may be null = open end). Base-36 strings compared lexically; never ends in "0". */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && b !== null && a >= b) throw new Error("keyBetween: a must sort before b");
  return mid(a ?? "", b);
}
function mid(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while (n < b.length && (a[n] ?? "0") === b[n]) n++;
    if (n > 0) return b.slice(0, n) + mid(a.slice(n), b.slice(n));
  }
  const da = a ? DIGITS.indexOf(a[0]!) : 0;
  const db = b !== null ? DIGITS.indexOf(b[0]!) : DIGITS.length;
  if (db - da > 1) return DIGITS[Math.floor((da + db) / 2)]!;
  if (b !== null && b.length > 1) return b[0]!;
  return DIGITS[da]! + mid(a.slice(1), null);
}
