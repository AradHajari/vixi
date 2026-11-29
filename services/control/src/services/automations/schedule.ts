// Next fire times for time triggers (at / every / cron / rrule), time-zone and DST correct, no dependencies.
// cron: 5 fields, lists/ranges/steps/names, dom+dow both restricted = either matches (Vixie cron).
// rrule: FREQ MINUTELY..YEARLY, INTERVAL, COUNT, UNTIL, BYDAY (with ordinals for MONTHLY/YEARLY), BYMONTHDAY, BYMONTH,
// BYHOUR, BYMINUTE. Wall times are in the trigger tz (or the user's), so "every day at 8" stays 8:00 across DST.
import type { Trigger } from "@hermes/protocol";
import { addDays, daysInMonth, dowOf, parseYmd, safeTz, tzParts, ymd, zonedToUtc } from "./tz";

/** A trigger the user (or agent) wrote that cannot be scheduled: the API answers 400 with this plain message, never 500. */
export class InvalidTriggerError extends Error {}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function expandField(f: string, lo: number, hi: number, names: string[], nameOffset: number): Set<number> {
  const out = new Set<number>();
  const val = (v: string) => (/^\d+$/.test(v) ? Number(v) : names.indexOf(v.toLowerCase()) + nameOffset);
  for (const part of f.split(",")) {
    const [range, stepS] = part.split("/");
    const step = stepS ? Number(stepS) : 1;
    let a: number, b: number;
    if (range === "*") { a = lo; b = hi; }
    else { const [x, y] = range!.split("-"); a = val(x!); b = y !== undefined ? val(y) : stepS ? hi : a; }
    for (let i = a; i <= b; i += step) out.add(i);
  }
  return out;
}

export interface CronSpec { min: number[]; hour: number[]; dom: Set<number>; mon: Set<number>; dow: Set<number>; domStar: boolean; dowStar: boolean }
export function parseCron(expr: string): CronSpec {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) throw new InvalidTriggerError("A cron schedule needs 5 fields: minute hour day-of-month month day-of-week.");
  const [mi, ho, dom, mon, dow] = f as [string, string, string, string, string];
  const dowSet = expandField(dow, 0, 7, DAYS, 0);
  if (dowSet.has(7)) { dowSet.delete(7); dowSet.add(0); }
  return {
    min: [...expandField(mi, 0, 59, [], 0)].sort((a, b) => a - b), hour: [...expandField(ho, 0, 23, [], 0)].sort((a, b) => a - b),
    dom: expandField(dom, 1, 31, [], 0), mon: expandField(mon, 1, 12, MONTHS, 1), dow: dowSet,
    domStar: dom === "*" || dom.startsWith("*/") , dowStar: dow === "*" || dow.startsWith("*/"),
  };
}

function cronDayMatches(c: CronSpec, date: string): boolean {
  const { mo, d } = parseYmd(date);
  if (!c.mon.has(mo)) return false;
  const domOk = c.dom.has(d), dowOk = c.dow.has(dowOf(date));
  if (c.domStar && c.dowStar) return true;
  if (c.domStar) return dowOk;
  if (c.dowStar) return domOk;
  return domOk || dowOk;
}

/** First cron fire strictly after `afterMs` (null when none in ~5 years, e.g. Feb 30). */
export function nextCron(expr: string, tz: string, afterMs: number): number | null {
  const c = parseCron(expr);
  tz = safeTz(tz);
  let date = ymd(tzParts(afterMs, tz));
  for (let i = 0; i < 366 * 5; i++, date = addDays(date, 1)) {
    if (!cronDayMatches(c, date)) continue;
    const p = parseYmd(date);
    for (const h of c.hour) for (const mi of c.min) {
      const t = zonedToUtc({ ...p, h, mi }, tz);
      // A gap-shifted time must still land on this day's wall clock order; skip duplicates produced by the shift.
      if (t > afterMs) {
        const back = tzParts(t, tz);
        if (back.h !== h && c.hour.includes(back.h) && c.min.includes(back.mi)) continue; // an existing slot covers it
        return t;
      }
    }
  }
  return null;
}

// ───────────── rrule ─────────────

const RDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
export interface RruleSpec {
  freq: "MINUTELY" | "HOURLY" | "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY"; interval: number; count: number | null; until: number | null;
  byDay: Array<{ n: number | null; dow: number }>; byMonthDay: number[]; byMonth: number[]; byHour: number[]; byMinute: number[];
}
export function parseRrule(s: string): RruleSpec {
  const body = s.trim().replace(/^RRULE:/i, "");
  const kv: Record<string, string> = {};
  for (const part of body.split(";")) { const [k, v] = part.split("="); if (k && v !== undefined) kv[k.toUpperCase()] = v; }
  const freq = kv.FREQ?.toUpperCase() as RruleSpec["freq"];
  if (freq === ("SECONDLY" as string)) throw new InvalidTriggerError("FREQ=SECONDLY is not supported: the shortest repeat is FREQ=MINUTELY (and your plan may set a longer minimum).");
  if (!freq) throw new InvalidTriggerError("The repeat rule needs a FREQ, for example FREQ=WEEKLY;BYDAY=MO.");
  if (!["MINUTELY", "HOURLY", "DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) throw new InvalidTriggerError(`Unknown repeat frequency ${kv.FREQ}. Use MINUTELY, HOURLY, DAILY, WEEKLY, MONTHLY or YEARLY.`);
  const nums = (v?: string) => (v ? v.split(",").map(Number).filter((n) => Number.isFinite(n)) : []);
  let until: number | null = null;
  if (kv.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(kv.UNTIL);
    until = m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 23), +(m[5] ?? 59), +(m[6] ?? 59)) : Date.parse(kv.UNTIL);
    if (!Number.isFinite(until)) throw new InvalidTriggerError(`UNTIL ${kv.UNTIL} is not a date. Use a form like 20271231T235959Z.`);
  }
  const byDay = (kv.BYDAY ? kv.BYDAY.split(",") : []).map((x) => {
    const m = /^([+-]?\d{1,2})?([A-Z]{2})$/i.exec(x.trim());
    if (!m || RDAYS.indexOf(m[2]!.toUpperCase()) < 0) throw new InvalidTriggerError(`BYDAY ${x} is not a weekday. Use MO, TU, WE, TH, FR, SA or SU.`);
    return { n: m[1] ? Number(m[1]) : null, dow: RDAYS.indexOf(m[2]!.toUpperCase()) };
  });
  const interval = Math.max(1, Number(kv.INTERVAL ?? 1) || 1);
  return { freq, interval, count: kv.COUNT ? Number(kv.COUNT) : null, until, byDay, byMonthDay: nums(kv.BYMONTHDAY), byMonth: nums(kv.BYMONTH), byHour: nums(kv.BYHOUR), byMinute: nums(kv.BYMINUTE) };
}

function nthWeekdayOk(date: string, n: number, dow: number): boolean {
  const { y, mo, d } = parseYmd(date);
  if (dowOf(date) !== dow) return false;
  if (n > 0) return Math.ceil(d / 7) === n;
  return Math.ceil((daysInMonth(y, mo) - d + 1) / 7) === -n;
}
const daysBetween = (a: string, b: string) => { const x = parseYmd(a), y = parseYmd(b); return Math.round((Date.UTC(y.y, y.mo - 1, y.d) - Date.UTC(x.y, x.mo - 1, x.d)) / 86_400_000); };

function rruleDayMatches(r: RruleSpec, start: string, date: string): boolean {
  const s = parseYmd(start), p = parseYmd(date);
  if (r.byMonth.length && !r.byMonth.includes(p.mo)) return false;
  const dom = r.byMonthDay.length ? r.byMonthDay.some((n) => (n > 0 ? n === p.d : daysInMonth(p.y, p.mo) + n + 1 === p.d)) : null;
  const plainDays = r.byDay.filter((b) => b.n === null).map((b) => b.dow);
  const dowHit = r.byDay.length ? r.byDay.some((b) => (b.n === null ? b.dow === dowOf(date) : nthWeekdayOk(date, b.n, b.dow))) : null;
  switch (r.freq) {
    case "DAILY": return daysBetween(start, date) % r.interval === 0 && (dom ?? true) && (plainDays.length ? plainDays.includes(dowOf(date)) : true);
    case "WEEKLY": {
      const weekStart = (x: string) => addDays(x, -((dowOf(x) + 6) % 7)); // weeks start Monday (WKST=MO)
      if ((daysBetween(weekStart(start), weekStart(date)) / 7) % r.interval !== 0) return false;
      return r.byDay.length ? plainDays.includes(dowOf(date)) : dowOf(date) === dowOf(start);
    }
    case "MONTHLY": {
      if (((p.y - s.y) * 12 + p.mo - s.mo) % r.interval !== 0) return false;
      if (dom !== null || dowHit !== null) return (dom ?? true) && (dowHit ?? true);
      return p.d === s.d;
    }
    case "YEARLY": {
      if ((p.y - s.y) % r.interval !== 0) return false;
      if (!r.byMonth.length && p.mo !== s.mo) return false;
      if (dom !== null || dowHit !== null) return (dom ?? true) && (dowHit ?? true);
      return p.d === s.d;
    }
    default: return true;
  }
}

/** Occurrences of an rrule anchored at `dtstartMs` (wall time in tz), from the start, first `> afterMs`, up to `limit`. */
export function rruleBetween(rule: string, dtstartMs: number, tz: string, afterMs: number, untilMs: number, limit = 1): number[] {
  const r = parseRrule(rule);
  tz = safeTz(tz);
  const out: number[] = [];
  let seen = 0;
  const end = Math.min(untilMs, r.until ?? Infinity);
  const take = (t: number) => {
    if (t < dtstartMs || t > end) return t > end ? "stop" : "skip";
    seen++;
    if (r.count !== null && seen > r.count) return "stop";
    if (t > afterMs) { out.push(t); if (out.length >= limit) return "stop"; }
    return "ok";
  };
  if (r.freq === "MINUTELY" || r.freq === "HOURLY") {
    const hourly = r.freq === "HOURLY";
    const step = r.interval * (hourly ? 3_600_000 : 60_000);
    // Skip ahead when there is no COUNT to honour.
    let t = dtstartMs;
    if (r.count === null && afterMs > t) t += Math.floor((afterMs - t) / step) * step;
    const mins = [...r.byMinute].sort((a, b) => a - b);
    for (let i = 0; i < 200_000; i++, t += step) {
      // HOURLY + BYMINUTE: several instants inside each hour step; MINUTELY + BYMINUTE only limits (RFC 5545).
      const base = tzParts(t, tz);
      const instants = hourly && mins.length ? mins.map((m) => t + (m - base.mi) * 60_000) : [t];
      let stop = false;
      for (const at of instants) {
        const p = tzParts(at, tz);
        if (!hourly && mins.length && !mins.includes(p.mi)) continue;
        if (r.byHour.length && !r.byHour.includes(p.h)) continue;
        if (!rruleDayMatches({ ...r, freq: "DAILY", interval: 1 }, ymd(p), ymd(p))) continue;
        if (take(at) === "stop") { stop = true; break; }
      }
      if (stop) break;
    }
    return out;
  }
  const s = tzParts(dtstartMs, tz);
  const start = ymd(s);
  const hours = r.byHour.length ? [...r.byHour].sort((a, b) => a - b) : [s.h];
  const mins = r.byMinute.length ? [...r.byMinute].sort((a, b) => a - b) : [s.mi];
  let date = start;
  // Without COUNT, jump close to `afterMs` (a day before) so long-running rules stay cheap.
  if (r.count === null) { const a = ymd(tzParts(afterMs, tz)); if (a > start) { const back = addDays(a, -1); date = back > start ? back : start; } }
  for (let i = 0; i < 366 * 10; i++, date = addDays(date, 1)) {
    if (!rruleDayMatches(r, start, date)) continue;
    const p = parseYmd(date);
    for (const h of hours) for (const mi of mins) {
      const res = take(zonedToUtc({ ...p, h, mi }, tz));
      if (res === "stop") return out;
    }
  }
  return out;
}

// ───────────── triggers ─────────────

/** Throws InvalidTriggerError when a time trigger cannot be scheduled (bad cron / rrule). Event triggers pass. */
export function validateTrigger(t: Trigger): void {
  if (t.type === "cron") parseCron(t.cron);
  else if (t.type === "rrule") parseRrule(t.rrule);
}

export interface ScheduleCtx { tz: string; createdAt: number }

/** Next fire strictly after `afterMs` for time triggers; null for event triggers or when finished. */
export function nextFire(t: Trigger, afterMs: number, c: ScheduleCtx): number | null {
  const tz = safeTz(t.tz ?? c.tz);
  switch (t.type) {
    case "at": { const at = Date.parse(t.at); return at > afterMs ? at : null; }
    case "every": {
      const period = t.minutes * 60_000;
      const anchor = t.startAt ? Date.parse(t.startAt) : c.createdAt + period;
      if (anchor > afterMs) return anchor;
      return anchor + (Math.floor((afterMs - anchor) / period) + 1) * period;
    }
    case "cron": return nextCron(t.cron, tz, afterMs);
    case "rrule": return rruleBetween(t.rrule, Date.parse(t.dtstart), tz, afterMs, Infinity, 1)[0] ?? null;
    default: return null;
  }
}

/** Up to `n` upcoming fires after `fromMs` (and before `toMs`). */
export function nextFires(t: Trigger, fromMs: number, n: number, c: ScheduleCtx, toMs = Infinity): number[] {
  if (t.type === "rrule") return rruleBetween(t.rrule, Date.parse(t.dtstart), safeTz(t.tz ?? c.tz), fromMs, toMs, n);
  const out: number[] = [];
  let after = fromMs;
  for (let i = 0; i < n; i++) {
    const x = nextFire(t, after, c);
    if (x === null || x > toMs) break;
    out.push(x); after = x;
  }
  return out;
}

/** Period of a time trigger in minutes (for plan min-interval checks and the missed-run grace). null = one-shot/event. */
export function periodMin(t: Trigger, c: ScheduleCtx): number | null {
  if (t.type === "every") return t.minutes;
  if (t.type === "at") return null;
  if (t.type === "cron" || t.type === "rrule") {
    const base = c.createdAt;
    const f = nextFires(t, base, 6, c);
    if (f.length < 2) return null;
    let min = Infinity;
    for (let i = 1; i < f.length; i++) min = Math.min(min, (f[i]! - f[i - 1]!) / 60_000);
    return Math.round(min);
  }
  if (t.type === "web_change" || t.type === "smart") return t.everyMin;
  return null;
}

/** Missed-run grace: half the period, clamped to 2 min … 2 h (one-shots get the full 2 h). */
export function graceMs(t: Trigger, c: ScheduleCtx): number {
  const p = periodMin(t, c);
  const half = p === null ? 120 : p / 2;
  return Math.min(120, Math.max(2, half)) * 60_000;
}
