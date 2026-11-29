// CalDAV adapter (iCloud, Fastmail, any CalDAV server) on tsdav. Basic auth with an app-specific password.
// Sync: ctag compare, then a full object fetch over the window (sync.ts reconciles deletions). Writes PUT/DELETE iCal with ETag.
// Recurring series live in one object: the master VEVENT + RECURRENCE-ID overrides. "this" edits add/replace an override,
// "this" deletes add an EXDATE, "following" trims the master's RRULE (UNTIL) and drops later overrides (mutate.ts then
// creates the new series). RSVP sets PARTSTAT on the user's ATTENDEE line (the server sends the iTIP reply, RFC 6638).
import { randomUUID } from "node:crypto";
import * as tsdav from "tsdav";
import type { DAVCalendar, DAVCalendarObject } from "tsdav";
import type { Attendee } from "@hermes/protocol";
import type { CalendarRef, Fetch, ProviderAdapter, ProviderCalendar, ProviderEvent, SyncResult, WriteEvent, WriteOpts } from "./types";
import { PreconditionFailed, ProviderAuthError, ProviderNotFound, ProviderUnavailable } from "./types";
import { HttpError } from "../../../lib/errors";
import { fromFloating, validTz, wallOf } from "../tz";

export const ICLOUD_CALDAV = "https://caldav.icloud.com";
const BACK_MS = 180 * 86_400_000, AHEAD_MS = 400 * 86_400_000;

export interface CaldavCreds { serverUrl: string; username: string; password: string }

// ---- minimal iCalendar (RFC 5545) read/write for VEVENT. Objects are edited line by line so properties we don't model
// (ORGANIZER, X-*, VTIMEZONE, attendee params) survive our writes.

export interface Prop { name: string; params: Record<string, string>; value: string }
const unescape = (v: string) => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
const escape = (v: string) => v.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/([,;])/g, "\\$1");

/** One content line → name, params (unquoted), value. Quoted param values may hold ; and :. */
export function parseLine(l: string): Prop | null {
  let i = 0, inQ = false;
  for (; i < l.length; i++) { const ch = l[i]; if (ch === '"') inQ = !inQ; else if (ch === ":" && !inQ) break; }
  if (i >= l.length) return null;
  const head = l.slice(0, i);
  const parts: string[] = [];
  let cur = ""; inQ = false;
  for (const ch of head) { if (ch === '"') inQ = !inQ; if (ch === ";" && !inQ) { parts.push(cur); cur = ""; } else cur += ch; }
  parts.push(cur);
  const params: Record<string, string> = {};
  for (const p of parts.slice(1)) { const e = p.indexOf("="); if (e > 0) params[p.slice(0, e).toUpperCase()] = p.slice(e + 1).replace(/^"|"$/g, ""); }
  return { name: parts[0]!.toUpperCase(), params, value: l.slice(i + 1) };
}

export function fmtLine(p: Prop): string {
  const ps = Object.entries(p.params).map(([k, v]) => `;${k}=${/[;:,]/.test(v) ? `"${v}"` : v}`).join("");
  return `${p.name}${ps}:${p.value}`;
}

const unfold = (ics: string) => ics.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").split(/\r?\n/).filter((l) => l.length > 0);

/** VCALENDAR split into the lines outside VEVENTs (header, VTIMEZONE…) and each VEVENT block (BEGIN…END, nested kept). */
export interface IcsDoc { other: string[]; events: string[][] }
export function splitIcs(ics: string): IcsDoc {
  const other: string[] = [], events: string[][] = [];
  let cur: string[] | null = null;
  for (const l of unfold(ics)) {
    if (l === "BEGIN:VEVENT") { cur = [l]; continue; }
    if (cur) { cur.push(l); if (l === "END:VEVENT") { events.push(cur); cur = null; } continue; }
    if (l !== "END:VCALENDAR") other.push(l);
  }
  return { other, events };
}
export const joinIcs = (d: IcsDoc) => [...d.other, ...d.events.flat(), "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n";

/** Top-level props of a VEVENT block; VALARM triggers surface as X-ALARM-TRIGGER. */
export function propsOf(block: string[]): Prop[] {
  const out: Prop[] = [];
  let depth = 0;
  for (const l of block.slice(1, -1)) {
    if (l.startsWith("BEGIN:")) { depth++; continue; }
    if (l.startsWith("END:")) { depth--; continue; }
    if (depth > 0) { if (l.startsWith("TRIGGER")) out.push({ name: "X-ALARM-TRIGGER", params: {}, value: l.slice(l.indexOf(":") + 1) }); continue; }
    const p = parseLine(l);
    if (p) out.push(p);
  }
  return out;
}

export function parseIcs(ics: string): Array<Prop[]> { return splitIcs(ics).events.map(propsOf); }


function icsDate(p: Prop | undefined, fallbackTz: string): { at: Date | null; date: string | null; tz: string | null } {
  if (!p) return { at: null, date: null, tz: null };
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(p.value.trim());
  if (!m) return { at: null, date: null, tz: null };
  const [, y, mo, d, h, mi, s, z] = m;
  if (!h || p.params.VALUE === "DATE") return { at: null, date: `${y}-${mo}-${d}`, tz: null };
  const floating = new Date(Date.UTC(+y!, +mo! - 1, +d!, +h, +mi!, +s!));
  if (z) return { at: floating, date: null, tz: null };
  const tz = validTz(p.params.TZID ?? fallbackTz);
  return { at: new Date(fromFloating(floating, tz)), date: null, tz };
}

function durationMin(v: string): number | null {
  const m = /^-?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  return Number(m[1] ?? 0) * 10080 + Number(m[2] ?? 0) * 1440 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0);
}

const fmtUtc = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const fold = (l: string) => l.length <= 74 ? l : l.match(/.{1,74}/g)!.join("\r\n ");
/** Normalised occurrence key used in provider ids (`<objectUrl>#<key>`): UTC basic format, or YYYYMMDD for all-day. */
const ridKey = (at: Date | null, date: string | null) => at ? fmtUtc(at) : (date ?? "").replace(/-/g, "");
const PARTSTAT: Record<string, Attendee["response"]> = { ACCEPTED: "accepted", DECLINED: "declined", TENTATIVE: "tentative" };
const mailto = (v: string) => v.replace(/^mailto:/i, "").trim();

export function fromIcs(objectUrl: string, etag: string | null, props: Prop[], calTz: string | null, selfEmail?: string | null): ProviderEvent {
  const get = (n: string) => props.find((p) => p.name === n);
  const tz = calTz ?? "UTC";
  const s = icsDate(get("DTSTART"), tz);
  let e = icsDate(get("DTEND"), tz);
  if (!e.at && !e.date && get("DURATION")) {
    const mins = durationMin(get("DURATION")!.value) ?? 0;
    e = s.date ? { at: null, date: new Date(Date.parse(`${s.date}T00:00:00Z`) + mins * 60_000).toISOString().slice(0, 10), tz: null } : { at: new Date(s.at!.getTime() + mins * 60_000), date: null, tz: s.tz };
  }
  if (!e.at && !e.date) e = s.date ? { at: null, date: new Date(Date.parse(`${s.date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), tz: null } : { ...s };
  const rid = get("RECURRENCE-ID");
  const ridD = icsDate(rid, tz);
  const rrule = props.filter((p) => ["RRULE", "EXDATE", "RDATE"].includes(p.name)).map(fmtLine);
  const self = selfEmail?.toLowerCase() ?? null;
  const attendees: Attendee[] = props.filter((p) => p.name === "ATTENDEE").map((p) => {
    const email = mailto(p.value);
    return {
      email, name: p.params.CN ?? null, response: PARTSTAT[p.params.PARTSTAT ?? ""] ?? "needsAction",
      ...(p.params.ROLE === "OPT-PARTICIPANT" ? { optional: true } : {}), ...(self && email.toLowerCase() === self ? { self: true } : {}),
    };
  });
  const org = get("ORGANIZER");
  const status = get("STATUS")?.value === "CANCELLED" ? "cancelled" : get("STATUS")?.value === "TENTATIVE" ? "tentative" : "confirmed";
  const alarms = props.filter((p) => p.name === "X-ALARM-TRIGGER").map((p) => durationMin(p.value)).filter((n): n is number => n !== null);
  const uid = get("UID")?.value ?? objectUrl;
  const orgEmail = org ? mailto(org.value) : null;
  return {
    providerEventId: rid ? `${objectUrl}#${ridKey(ridD.at, ridD.date)}` : objectUrl, icalUid: uid, etag, htmlLink: null,
    title: unescape(get("SUMMARY")?.value ?? ""), notes: get("DESCRIPTION") ? unescape(get("DESCRIPTION")!.value) : null, location: get("LOCATION") ? unescape(get("LOCATION")!.value) : null,
    conferenceUrl: get("URL")?.value ?? null,
    allDay: !!s.date, startAt: s.at, endAt: e.at, startDate: s.date, endDate: e.date, tz: s.tz ?? calTz,
    rrule: !rid && rrule.length ? rrule : null, seriesProviderId: rid ? objectUrl : null,
    originalStart: ridD.at ?? (ridD.date ? new Date(`${ridD.date}T00:00:00Z`) : null), originalStartDate: ridD.date,
    status, attendees, organizer: org ? { email: orgEmail!, name: org.params.CN ?? null, organizer: true, ...(self && orgEmail!.toLowerCase() === self ? { self: true } : {}) } : null,
    myResponse: attendees.find((a) => a.self)?.response ?? null, reminders: alarms.length ? alarms : null, color: null,
    transparency: get("TRANSP")?.value === "TRANSPARENT" ? "transparent" : "opaque", visibility: null,
    providerUpdatedAt: null, deleted: false, raw: { url: objectUrl, uid },
  };
}

function alarmLines(mins: number[]) { return mins.flatMap((m) => ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Reminder", `TRIGGER:-PT${m}M`, "END:VALARM"]); }
function attendeeLine(a: { email: string; name?: string | null; optional?: boolean }) {
  return fmtLine({ name: "ATTENDEE", params: { ...(a.name ? { CN: a.name } : {}), ROLE: a.optional ? "OPT-PARTICIPANT" : "REQ-PARTICIPANT", PARTSTAT: "NEEDS-ACTION" }, value: `mailto:${a.email}` });
}

export function toIcs(uid: string, ev: WriteEvent & { startAt?: Date; endAt?: Date }, now: Date): string {
  const L: string[] = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Vixi AI//Calendar//EN", "BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${fmtUtc(now)}`];
  if (ev.allDay && ev.startDate) {
    L.push(`DTSTART;VALUE=DATE:${ev.startDate.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${(ev.endDate ?? ev.startDate).replace(/-/g, "")}`);
  } else if (ev.startAt && ev.endAt) L.push(`DTSTART:${fmtUtc(ev.startAt)}`, `DTEND:${fmtUtc(ev.endAt)}`);
  L.push(`SUMMARY:${escape(ev.title ?? "")}`);
  if (ev.notes) L.push(`DESCRIPTION:${escape(ev.notes)}`);
  if (ev.location) L.push(`LOCATION:${escape(ev.location)}`);
  for (const r of ev.recurrence ?? []) L.push(r);
  for (const a of ev.attendees ?? []) L.push(attendeeLine(a));
  L.push(...alarmLines(ev.reminders ?? []));
  L.push("END:VEVENT", "END:VCALENDAR");
  return L.map(fold).join("\r\n") + "\r\n";
}

// ---- line-level VEVENT editing

/** How a master writes its DTSTART (RECURRENCE-ID / EXDATE must use the same form). */
type DtForm = { kind: "date" } | { kind: "utc" } | { kind: "tz"; tzid: string } | { kind: "floating"; tz: string };
function dtForm(p: Prop | undefined, calTz: string): DtForm {
  if (!p) return { kind: "utc" };
  if (p.params.VALUE === "DATE" || /^\d{8}$/.test(p.value.trim())) return { kind: "date" };
  if (/Z$/.test(p.value.trim())) return { kind: "utc" };
  if (p.params.TZID) return { kind: "tz", tzid: p.params.TZID };
  return { kind: "floating", tz: calTz };
}
function wallBasic(ms: number, tz: string) {
  const w = wallOf(ms, tz);
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${w.y}${p2(w.mo)}${p2(w.d)}T${p2(w.h)}${p2(w.mi)}${p2(w.s)}`;
}
/** A date-time prop in `form`; `at` is an instant (timed) or midnight UTC of the date (all-day). */
function dtProp(name: string, at: Date, form: DtForm): Prop {
  switch (form.kind) {
    case "date": return { name, params: { VALUE: "DATE" }, value: at.toISOString().slice(0, 10).replace(/-/g, "") };
    case "utc": return { name, params: {}, value: fmtUtc(at) };
    case "tz": return { name, params: { TZID: form.tzid }, value: wallBasic(at.getTime(), validTz(form.tzid)) };
    case "floating": return { name, params: {}, value: wallBasic(at.getTime(), validTz(form.tz)) };
  }
}

/** Replaces top-level props of a VEVENT block. `set[name]` = new props (empty = remove); nested components untouched unless `alarms` given. */
function editBlock(block: string[], set: Record<string, Prop[]>, alarms?: number[] | null): string[] {
  const out: string[] = ["BEGIN:VEVENT"];
  const pending = new Map(Object.entries(set));
  let depth = 0;
  let inAlarm = false;
  for (const l of block.slice(1, -1)) {
    if (l.startsWith("BEGIN:")) { depth++; if (l === "BEGIN:VALARM") inAlarm = true; if (!(inAlarm && alarms !== undefined)) out.push(l); continue; }
    if (l.startsWith("END:")) { depth--; const drop = inAlarm && alarms !== undefined; if (l === "END:VALARM") inAlarm = false; if (!drop) out.push(l); continue; }
    if (depth > 0) { if (!(inAlarm && alarms !== undefined)) out.push(l); continue; }
    const name = parseLine(l)?.name ?? "";
    if (set[name]) {
      // First occurrence of a replaced prop: write all new values here (keeps line order stable).
      if (pending.has(name)) { out.push(...pending.get(name)!.map(fmtLine)); pending.delete(name); }
      continue;
    }
    out.push(l);
  }
  for (const props of pending.values()) out.push(...props.map(fmtLine));
  if (alarms) out.push(...alarmLines(alarms));
  out.push("END:VEVENT");
  return out;
}

const prop = (name: string, value: string, params: Record<string, string> = {}): Prop => ({ name, params, value });

/** Applies a WriteEvent to one VEVENT block (only the fields it sets), bumping SEQUENCE/DTSTAMP. */
export function applyToBlock(block: string[], ev: WriteEvent, now: Date, calTz: string): string[] {
  const props = propsOf(block);
  const get = (n: string) => props.find((p) => p.name === n);
  const set: Record<string, Prop[]> = {};
  if (ev.title !== undefined) set.SUMMARY = [prop("SUMMARY", escape(ev.title))];
  if (ev.notes !== undefined) set.DESCRIPTION = ev.notes ? [prop("DESCRIPTION", escape(ev.notes))] : [];
  if (ev.location !== undefined) set.LOCATION = ev.location ? [prop("LOCATION", escape(ev.location))] : [];
  if (ev.allDay && ev.startDate) {
    set.DTSTART = [dtProp("DTSTART", new Date(`${ev.startDate}T00:00:00Z`), { kind: "date" })];
    set.DTEND = [dtProp("DTEND", new Date(`${ev.endDate ?? ev.startDate}T00:00:00Z`), { kind: "date" })];
    set.DURATION = [];
  } else if (ev.startAt || ev.endAt) {
    const cur = dtForm(get("DTSTART"), calTz);
    const form: DtForm = cur.kind === "tz" ? cur : { kind: "utc" };
    const st = ev.startAt ?? icsDate(get("DTSTART"), calTz).at;
    const old = fromIcs("", null, props, calTz);
    const en = ev.endAt ?? (st && old.startAt && old.endAt ? new Date(st.getTime() + old.endAt.getTime() - old.startAt.getTime()) : null);
    if (st) set.DTSTART = [dtProp("DTSTART", st, form)];
    if (en) set.DTEND = [dtProp("DTEND", en, form)];
    set.DURATION = [];
  }
  if (ev.recurrence !== undefined) {
    const lines = (ev.recurrence ?? []).map(parseLine).filter((p): p is Prop => !!p);
    set.RRULE = lines.filter((p) => p.name === "RRULE");
    set.EXDATE = lines.filter((p) => p.name === "EXDATE");
    set.RDATE = lines.filter((p) => p.name === "RDATE");
  }
  if (ev.attendees !== undefined) {
    const prev = new Map(props.filter((p) => p.name === "ATTENDEE").map((p) => [mailto(p.value).toLowerCase(), p]));
    set.ATTENDEE = ev.attendees.map((a) => {
      const was = prev.get(a.email.toLowerCase());
      if (was) return { ...was, params: { ...was.params, ...(a.name ? { CN: a.name } : {}), ROLE: a.optional ? "OPT-PARTICIPANT" : "REQ-PARTICIPANT" } };
      return parseLine(attendeeLine(a))!;
    });
    // The organizer's own ATTENDEE line (if any) stays.
    const org = get("ORGANIZER");
    if (org) { const o = prev.get(mailto(org.value).toLowerCase()); if (o && !set.ATTENDEE.some((p) => mailto(p.value).toLowerCase() === mailto(org.value).toLowerCase())) set.ATTENDEE.unshift(o); }
  }
  set.SEQUENCE = [prop("SEQUENCE", String(Number(get("SEQUENCE")?.value ?? 0) + 1))];
  set.DTSTAMP = [prop("DTSTAMP", fmtUtc(now))];
  set["LAST-MODIFIED"] = [prop("LAST-MODIFIED", fmtUtc(now))];
  return editBlock(block, set, ev.reminders === undefined ? undefined : ev.reminders ?? []);
}

/** A fresh override VEVENT for one occurrence: the master's props at the occurrence's time, with RECURRENCE-ID. */
function overrideFrom(master: string[], key: string, calTz: string): string[] {
  const props = propsOf(master);
  const m = fromIcs("", null, props, calTz);
  const form = dtForm(props.find((p) => p.name === "DTSTART"), calTz);
  const allDay = form.kind === "date";
  const at = allDay ? new Date(`${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}T00:00:00Z`) : new Date(`${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}T${key.slice(9, 11)}:${key.slice(11, 13)}:${key.slice(13, 15)}Z`);
  const durMs = allDay ? Date.parse(`${m.endDate}T00:00:00Z`) - Date.parse(`${m.startDate}T00:00:00Z`) : m.endAt!.getTime() - m.startAt!.getTime();
  const drop = new Set(["DTSTART", "DTEND", "DURATION", "RRULE", "EXDATE", "RDATE", "RECURRENCE-ID", "SEQUENCE"]);
  const kept = master.filter((l, i) => i === 0 || i === master.length - 1 || !drop.has(parseLine(l)?.name ?? ""));
  const lines = kept.slice(0, -1);
  lines.push(fmtLine(dtProp("RECURRENCE-ID", at, form)), fmtLine(dtProp("DTSTART", at, form)), fmtLine(dtProp("DTEND", new Date(at.getTime() + durMs), form)), "SEQUENCE:0", "END:VEVENT");
  return lines;
}

const blockRid = (b: string[], calTz: string) => { const p = propsOf(b).find((x) => x.name === "RECURRENCE-ID"); if (!p) return null; const d = icsDate(p, calTz); return ridKey(d.at, d.date); };

/** UNTIL of the RRULE among `lines` as an instant (null = open-ended). */
function untilOf(lines: string[]): number | null {
  const r = lines.find((l) => /^RRULE:/i.test(l));
  const m = r && /UNTIL=(\d{8})(?:T(\d{6})Z?)?/i.exec(r);
  if (!m) return null;
  const d = m[1]!, t = m[2] ?? "235959";
  return Date.parse(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}Z`);
}
const keyMs = (k: string) => k.length === 8 ? Date.parse(`${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}T00:00:00Z`) : Date.parse(`${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}T${k.slice(9, 11)}:${k.slice(11, 13)}:${k.slice(13, 15)}Z`);

async function mapRes(res: Response, what: string) {
  if (res.ok) return res;
  if (res.status === 412) throw new PreconditionFailed();
  if (res.status === 404) throw new ProviderNotFound();
  if (res.status === 401 || res.status === 403) throw new ProviderAuthError(`${what}: ${res.status}`, res.status === 403 ? "needs_write" : "needs_auth");
  if (res.status >= 500 || res.status === 429) throw new ProviderUnavailable(`${what}: ${res.status}`);
  throw new Error(`${what}: ${res.status}`);
}

export class CaldavCalendar implements ProviderAdapter {
  private headers: Record<string, string>;
  private cals: DAVCalendar[] | null = null;
  constructor(private f: Fetch, private creds: CaldavCreds, private now: () => Date = () => new Date()) {
    this.headers = { authorization: `Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString("base64")}` };
  }

  private get self() { return this.creds.username.includes("@") ? this.creds.username : null; }

  private async calendars(): Promise<DAVCalendar[]> {
    if (this.cals) return this.cals;
    try {
      const account = await tsdav.createAccount({ account: { serverUrl: this.creds.serverUrl, accountType: "caldav", credentials: { username: this.creds.username, password: this.creds.password } }, headers: this.headers, fetch: this.f });
      this.cals = await tsdav.fetchCalendars({ account, headers: this.headers, fetch: this.f });
      return this.cals;
    } catch (e) {
      const m = String((e as Error)?.message ?? e);
      if (/401|Unauthorized|Invalid credentials/i.test(m)) throw new ProviderAuthError("caldav: sign-in failed", "needs_auth");
      throw new ProviderUnavailable(`caldav: ${m}`);
    }
  }

  private async cal(ref: CalendarRef): Promise<DAVCalendar> {
    const c = (await this.calendars()).find((x) => x.url === ref.providerCalendarId);
    if (!c) throw new ProviderNotFound();
    return c;
  }

  async listCalendars(): Promise<ProviderCalendar[]> {
    return (await this.calendars()).filter((c) => !c.components || c.components.includes("VEVENT")).map((c, i) => ({
      providerCalendarId: c.url, name: typeof c.displayName === "string" ? c.displayName : "Calendar",
      color: typeof c.calendarColor === "string" && /^#[0-9a-f]{6}/i.test(c.calendarColor) ? c.calendarColor.slice(0, 7) : null,
      tz: null, access: "owner", isPrimary: i === 0, visible: true, kind: "regular",
    }));
  }

  async sync(ref: CalendarRef, opts: { now: Date }): Promise<SyncResult> {
    const c = await this.cal(ref);
    const ctag = c.ctag ?? c.syncToken ?? null;
    if (ref.syncToken && ctag && ref.syncToken === ctag) return { events: [], cursor: ctag, full: false };
    const objs = await tsdav.fetchCalendarObjects({
      calendar: c, headers: this.headers, fetch: this.f,
      timeRange: { start: new Date(opts.now.getTime() - BACK_MS).toISOString(), end: new Date(opts.now.getTime() + AHEAD_MS).toISOString() },
    });
    const events = objs.flatMap((o) => parseIcs(String(o.data ?? "")).map((p) => fromIcs(o.url, o.etag ?? null, p, ref.tz, this.self)));
    return { events, cursor: ctag, full: true };
  }

  /** The whole calendar object (master + overrides) behind a provider id. */
  private async load(ref: CalendarRef, url: string): Promise<{ obj: DAVCalendarObject; doc: IcsDoc }> {
    const c = await this.cal(ref);
    const objs = await tsdav.fetchCalendarObjects({ calendar: c, objectUrls: [url], headers: this.headers, fetch: this.f });
    const o = objs[0];
    if (!o?.data) throw new ProviderNotFound();
    return { obj: o, doc: splitIcs(String(o.data)) };
  }

  private async put(url: string, etag: string | null | undefined, doc: IcsDoc) {
    await mapRes(await tsdav.updateCalendarObject({ calendarObject: { url, etag: etag ?? undefined, data: joinIcs(doc) }, headers: this.headers, fetch: this.f }), "caldav PUT");
  }

  async get(ref: CalendarRef, id: string) {
    const url = id.split("#")[0]!;
    let loaded;
    try { loaded = await this.load(ref, url); } catch (e) { if (e instanceof ProviderNotFound) return null; throw e; }
    const all = loaded.doc.events.map((b) => fromIcs(loaded.obj.url, loaded.obj.etag ?? null, propsOf(b), ref.tz, this.self));
    return all.find((e) => e.providerEventId === id) ?? (id.includes("#") ? null : all.find((e) => !e.seriesProviderId) ?? all[0] ?? null);
  }

  /** `<objectUrl>#<YYYYMMDDTHHMMSSZ | YYYYMMDD>`: one occurrence of the series stored at `seriesId` (the object URL). */
  instanceId(seriesId: string, originalStart: Date, allDay: boolean): string {
    return `${seriesId}#${allDay ? originalStart.toISOString().slice(0, 10).replace(/-/g, "") : fmtUtc(originalStart)}`;
  }

  async create(ref: CalendarRef, ev: WriteEvent, _o: WriteOpts) {
    const c = await this.cal(ref);
    const uid = `${randomUUID()}@vixi.ai`;
    const filename = `${uid.split("@")[0]}.ics`;
    const res = await tsdav.createCalendarObject({ calendar: c, filename, iCalString: toIcs(uid, ev, this.now()), headers: this.headers, fetch: this.f });
    await mapRes(res, "caldav PUT");
    const url = new URL(filename, c.url.endsWith("/") ? c.url : `${c.url}/`).toString();
    return (await this.get(ref, url)) ?? fromIcs(url, res.headers.get("etag"), parseIcs(toIcs(uid, ev, this.now()))[0]!, ref.tz, this.self);
  }

  /** Index of the block for `key` (null = master); creates the override from the master when missing. */
  private target(doc: IcsDoc, key: string | null, tz: string, create: boolean): number {
    const master = doc.events.findIndex((b) => !propsOf(b).some((p) => p.name === "RECURRENCE-ID"));
    if (!key) { if (master < 0) throw new ProviderNotFound(); return master; }
    const hit = doc.events.findIndex((b) => blockRid(b, tz) === key);
    if (hit >= 0 || !create) return hit;
    if (master < 0) throw new ProviderNotFound();
    doc.events.push(overrideFrom(doc.events[master]!, key, tz));
    return doc.events.length - 1;
  }

  async patch(ref: CalendarRef, id: string, ev: WriteEvent, o: WriteOpts) {
    const [url, key = null] = id.split("#") as [string, string?];
    const tz = validTz(ref.tz);
    const { obj, doc } = await this.load(ref, url);
    const i = this.target(doc, key, tz, true);
    doc.events[i] = applyToBlock(doc.events[i]!, ev, this.now(), tz);
    if (!key && ev.recurrence !== undefined) {
      // Series trimmed/changed: overrides past the new end belong to nobody (mutate.ts creates the "following" series).
      const until = untilOf(ev.recurrence ?? []);
      if (!ev.recurrence?.length) doc.events = doc.events.filter((b) => !blockRid(b, tz));
      else if (until !== null) doc.events = doc.events.filter((b) => { const k = blockRid(b, tz); return !k || keyMs(k) <= until; });
    }
    await this.put(obj.url, o.etag ?? obj.etag, doc);
    return (await this.get(ref, id)) ?? fromIcs(obj.url, null, propsOf(doc.events[Math.min(i, doc.events.length - 1)]!), ref.tz, this.self);
  }

  async remove(ref: CalendarRef, id: string, o: WriteOpts) {
    const [url, key] = id.split("#") as [string, string?];
    if (key) {
      // One occurrence: EXDATE on the master (same value form as its DTSTART), drop its override.
      const tz = validTz(ref.tz);
      let loaded;
      try { loaded = await this.load(ref, url); } catch (e) { if (e instanceof ProviderNotFound) return; throw e; }
      const { obj, doc } = loaded;
      const mi = this.target(doc, null, tz, false);
      const props = propsOf(doc.events[mi]!);
      const form = dtForm(props.find((p) => p.name === "DTSTART"), tz);
      const ex = fmtLine(dtProp("EXDATE", new Date(keyMs(key)), form));
      const mb = doc.events[mi]!;
      doc.events[mi] = [...mb.slice(0, -1).filter((l) => l !== ex), ex, "END:VEVENT"];
      doc.events = doc.events.filter((b) => blockRid(b, tz) !== key);
      await this.put(obj.url, obj.etag, doc);
      return;
    }
    const res = await tsdav.deleteCalendarObject({ calendarObject: { url, etag: o.etag ?? undefined }, headers: this.headers, fetch: this.f });
    if (res.status === 404) return;
    await mapRes(res, "caldav DELETE");
  }

  async rsvp(ref: CalendarRef, ev: { providerEventId: string }, response: "accepted" | "declined" | "tentative", o: { note?: string; notifyGuests: boolean; selfEmail?: string | null }) {
    const [url, key = null] = ev.providerEventId.split("#") as [string, string?];
    const tz = validTz(ref.tz);
    const { obj, doc } = await this.load(ref, url);
    const i = this.target(doc, key, tz, true);
    const block = doc.events[i]!;
    const mine = [o.selfEmail, this.creds.username].filter((x): x is string => !!x && x.includes("@")).map((x) => x.toLowerCase());
    let found = false;
    const stat = response === "accepted" ? "ACCEPTED" : response === "declined" ? "DECLINED" : "TENTATIVE";
    const now = this.now();
    doc.events[i] = block.map((l) => {
      if (!l.startsWith("ATTENDEE")) return l;
      const p = parseLine(l);
      if (!p || !mine.includes(mailto(p.value).toLowerCase())) return l;
      found = true;
      const { RSVP: _r, ...params } = p.params;
      return fmtLine({ ...p, params: { ...params, PARTSTAT: stat } });
    });
    if (!found) throw new HttpError(400, "invalid", "You're not on the guest list of this event, so there's nothing to answer.");
    doc.events[i] = editBlock(doc.events[i]!, { DTSTAMP: [prop("DTSTAMP", fmtUtc(now))] });
    await this.put(obj.url, obj.etag, doc);
    return this.get(ref, key ? `${url}#${key}` : url);
  }
}
