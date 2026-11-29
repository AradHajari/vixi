// Recurring event expansion (RFC 5545 RRULE/EXDATE/RDATE) in the event's time zone, DST-correct.
// rrule.js works on "floating" dates (wall time in UTC fields); we convert in and out with tz.ts.
// Instance ids: `<masterId>~<originalStartISO>` (timed, UTC ISO) or `<masterId>~<YYYY-MM-DD>` (all-day).
import * as rrMod from "rrule";
import { addDays, fromFloating, toFloating, validTz } from "./tz";

type RRuleLib = typeof import("rrule");
// Node ESM sees the CJS build (exports on default); bundlers see the ESM build (named exports).
const rr: RRuleLib = ((rrMod as unknown as { RRule?: unknown }).RRule ? rrMod : (rrMod as unknown as { default: RRuleLib }).default) as RRuleLib;

export interface Recurring {
  id: string; startAt: Date; endAt: Date; allDay: boolean; startDate: string | null; endDate: string | null; tz: string | null; rrule: string[] | null;
}
export interface Occurrence { id: string; originalStart: string; start: Date; end: Date; startDate?: string; endDate?: string }

const MAX_OCC = 2000;

export const instanceId = (masterId: string, originalStart: string) => `${masterId}~${originalStart}`;
export function parseInstanceId(id: string): { masterId: string; originalStart: string } | null {
  const i = id.indexOf("~");
  return i > 0 ? { masterId: id.slice(0, i), originalStart: id.slice(i + 1) } : null;
}
/** Key for an original start: UTC ISO for timed, YYYY-MM-DD for all-day. */
export const originalKey = (allDay: boolean, d: Date) => allDay ? d.toISOString().slice(0, 10) : d.toISOString();

/** Parses "EXDATE;TZID=Europe/Paris:20261110T090000,20261117T090000" / "...Z" / ";VALUE=DATE:20261110" into floating dates. */
function parseDateList(line: string, tz: string): Date[] {
  const i = line.indexOf(":");
  if (i < 0) return [];
  const params = line.slice(0, i).split(";").slice(1);
  const tzid = params.find((p) => p.toUpperCase().startsWith("TZID="))?.slice(5);
  return line.slice(i + 1).split(",").map((v) => v.trim()).filter(Boolean).flatMap((v) => {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v);
    if (!m) return [];
    const [, y, mo, d, h = "00", mi = "00", s = "00", z] = m;
    const floating = new Date(Date.UTC(+y!, +mo! - 1, +d!, +h, +mi, +s));
    if (z) return [toFloating(floating.getTime(), tz)];
    if (tzid && validTz(tzid) !== tz) return [toFloating(fromFloating(floating, validTz(tzid)), tz)];
    return [floating];
  });
}

/**
 * rrule.js iterates from DTSTART on every `between`, so an old daily/weekly series costs every occurrence since it began.
 * Those rules repeat exactly every INTERVAL days/weeks in floating time (no DST there), so without COUNT/BYSETPOS the
 * series from DTSTART + k·period is the same set from that point on: start just before the window instead.
 */
function rebase(opts: Partial<import("rrule").Options>, dtstart: Date, lo?: Date): Date {
  if (!lo || opts.count != null || opts.bysetpos != null) return dtstart;
  const day = 86_400_000;
  const unit = opts.freq === rr.RRule.WEEKLY ? 7 * day : opts.freq === rr.RRule.DAILY ? day : opts.freq === rr.RRule.HOURLY ? 3_600_000 : 0;
  if (!unit) return dtstart;
  const period = unit * Math.max(1, opts.interval ?? 1);
  const k = Math.floor((lo.getTime() - dtstart.getTime()) / period) - 1;
  return k > 0 ? new Date(dtstart.getTime() + k * period) : dtstart;
}

const warned = new Set<string>();
/** One bad stored rule (an agent or a provider wrote it) must not break the calendar: log it once and skip the line. */
function skipBad(m: Recurring, line: string, err?: unknown) {
  const k = `${m.id}|${line}`;
  if (warned.has(k)) return;
  if (warned.size > 5000) warned.clear();
  warned.add(k);
  console.warn(`[calendar] skipping invalid recurrence line on event ${m.id}: ${line.slice(0, 120)}${err ? ` (${String(err)})` : ""}`);
}

/** Builds the rule set for a master: RRULE lines (DTSTART supplied as floating), EXDATE and RDATE. */
/** Null when the master has no usable RRULE/RDATE line (then it is drawn once, see expand). */
function ruleSet(m: Recurring, tz: string, dtstart: Date, lo?: Date) {
  const set = new rr.RRuleSet();
  let rules = 0;
  for (const raw of m.rrule ?? []) {
    const line = raw.trim();
    const up = line.toUpperCase();
    if (up.startsWith("RRULE:")) {
      let opts: Partial<import("rrule").Options>;
      try { opts = rr.RRule.parseString(line.slice(6)); } catch (e) { skipBad(m, line, e); continue; }
      if (opts.freq === undefined || Number.isNaN(opts.freq)) { skipBad(m, line); continue; }
      rules++;
      // UNTIL in UTC → floating in tz; a date-only UNTIL is inclusive of that day.
      if (opts.until) {
        const zulu = /UNTIL=\d{8}T\d{6}Z/i.test(line);
        opts.until = zulu ? toFloating(opts.until.getTime(), tz) : /UNTIL=\d{8}(;|$)/i.test(line) ? new Date(opts.until.getTime() + 86_399_000) : opts.until;
      }
      try { set.rrule(new rr.RRule({ ...opts, dtstart: rebase(opts, dtstart, lo), tzid: null })); } catch (e) { skipBad(m, line, e); rules--; }
    } else if (up.startsWith("EXDATE")) for (const d of parseDateList(line, tz)) set.exdate(m.allDay ? new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), dtstart.getUTCHours(), dtstart.getUTCMinutes())) : d);
    else if (up.startsWith("RDATE")) { rules++; for (const d of parseDateList(line, tz)) set.rdate(d); }
    else skipBad(m, line);
  }
  return rules ? set : null;
}

function between(m: Recurring, set: InstanceType<RRuleLib["RRuleSet"]>, lo: Date, hi: Date): Date[] | null {
  try { return set.between(lo, hi, true).slice(0, MAX_OCC); } catch (e) { skipBad(m, (m.rrule ?? []).join(" | "), e); return null; }
}

/** A master whose recurrence lines are all unusable is drawn once at its own start, so it stays visible and deletable. */
function once(m: Recurring, from: Date, to: Date): Occurrence[] {
  if (m.allDay) {
    const sd = m.startDate ?? m.startAt.toISOString().slice(0, 10);
    const o = occurrenceStart(m, sd);
    return o.end <= from || o.start >= to ? [] : [{ id: instanceId(m.id, sd), originalStart: sd, ...o }];
  }
  if (m.endAt <= from || m.startAt >= to) return [];
  const key = m.startAt.toISOString();
  return [{ id: instanceId(m.id, key), originalStart: key, start: m.startAt, end: m.endAt }];
}

/**
 * Occurrences of a recurring master overlapping [from, to). `exceptionKeys` are original starts (originalKey) that are
 * overridden or cancelled by stored exception rows; they are skipped here and drawn from their own rows.
 */
export function expand(m: Recurring, from: Date, to: Date, exceptionKeys: Set<string> = new Set()): Occurrence[] {
  if (!m.rrule?.length) return [];
  const out: Occurrence[] = [];
  if (m.allDay) {
    const sd = m.startDate ?? m.startAt.toISOString().slice(0, 10);
    const ed = m.endDate ?? addDays(sd, 1);
    const days = Math.max(1, Math.round((Date.parse(ed) - Date.parse(sd)) / 86_400_000));
    const dtstart = new Date(Date.parse(`${sd}T00:00:00Z`));
    // Window in floating dates, widened by the event length.
    const lo = new Date(from.getTime() - (days + 1) * 86_400_000), hi = new Date(to.getTime() + 86_400_000);
    const set = ruleSet(m, "UTC", dtstart, lo);
    if (!set) return once(m, from, to);
    const days_ = between(m, set, lo, hi);
    if (!days_) return once(m, from, to);
    for (const d of days_) {
      const date = d.toISOString().slice(0, 10);
      if (exceptionKeys.has(date)) continue;
      const tz = validTz(m.tz);
      const start = new Date(fromFloating(new Date(`${date}T00:00:00Z`), tz));
      const endDate = addDays(date, days);
      const end = new Date(fromFloating(new Date(`${endDate}T00:00:00Z`), tz));
      if (end <= from || start >= to) continue;
      out.push({ id: instanceId(m.id, date), originalStart: date, start, end, startDate: date, endDate });
    }
    return out;
  }
  const tz = validTz(m.tz);
  const dur = m.endAt.getTime() - m.startAt.getTime();
  const dtstart = toFloating(m.startAt.getTime(), tz);
  // Floating window padded by a day either side (offsets), then filtered by real instants.
  const lo = new Date(toFloating(from.getTime() - dur, tz).getTime() - 86_400_000);
  const hi = new Date(toFloating(to.getTime(), tz).getTime() + 86_400_000);
  const set = ruleSet(m, tz, dtstart, lo);
  if (!set) return once(m, from, to);
  const floats = between(m, set, lo, hi);
  if (!floats) return once(m, from, to);
  for (const f of floats) {
    const s = fromFloating(f, tz);
    const start = new Date(s), end = new Date(s + dur);
    if (end <= from || start >= to) continue;
    const key = start.toISOString();
    if (exceptionKeys.has(key)) continue;
    out.push({ id: instanceId(m.id, key), originalStart: key, start, end });
  }
  return out;
}

/** The instant (timed) of an occurrence key, for building provider instance ids. */
export function occurrenceStart(m: Recurring, key: string): { start: Date; end: Date; startDate?: string; endDate?: string } {
  if (m.allDay) {
    const sd = m.startDate ?? m.startAt.toISOString().slice(0, 10);
    const days = Math.max(1, Math.round((Date.parse(m.endDate ?? addDays(sd, 1)) - Date.parse(sd)) / 86_400_000));
    const tz = validTz(m.tz);
    return { start: new Date(fromFloating(new Date(`${key}T00:00:00Z`), tz)), end: new Date(fromFloating(new Date(`${addDays(key, days)}T00:00:00Z`), tz)), startDate: key, endDate: addDays(key, days) };
  }
  const s = Date.parse(key);
  return { start: new Date(s), end: new Date(s + m.endAt.getTime() - m.startAt.getTime()) };
}

/** Is `key` a real occurrence of the series (guards scope edits on made-up ids)? */
export function isOccurrence(m: Recurring, key: string): boolean {
  const { start, end } = occurrenceStart(m, key);
  return expand(m, new Date(start.getTime() - 1000), new Date(end.getTime() + 1000)).some((o) => o.originalStart === key);
}

/** RRULE lines with the series ended just before `before` (UNTIL in UTC; COUNT removed). For "this and following". */
export function trimRecurrence(lines: string[], before: Date, allDay: boolean): string[] {
  const until = allDay
    ? new Date(before.getTime() - 86_400_000).toISOString().slice(0, 10).replace(/-/g, "")
    : new Date(before.getTime() - 1000).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return lines.map((l) => {
    if (!/^RRULE:/i.test(l)) return l;
    const parts = l.slice(6).split(";").filter((p) => !/^(UNTIL|COUNT)=/i.test(p));
    return `RRULE:${[...parts, `UNTIL=${until}`].join(";")}`;
  });
}

/** Occurrences of the series that happened before `before` (to carry a COUNT over a split). */
export function countBefore(m: Recurring, before: Date): number {
  return expand(m, new Date(m.startAt.getTime() - 1), before).length;
}

/** RRULE lines for the new "following" series: COUNT reduced by occurrences already used, UNTIL kept. */
export function continueRecurrence(m: Recurring, before: Date): string[] {
  const used = countBefore(m, before);
  return (m.rrule ?? []).map((l) => {
    const c = /COUNT=(\d+)/i.exec(l);
    return c ? l.replace(/COUNT=\d+/i, `COUNT=${Math.max(1, Number(c[1]) - used)}`) : l;
  });
}
