// Free time across every visible calendar (+ Google freeBusy for attendees), inside working hours from settings.
import { FindTimeBody, type FindTimeSlot } from "@hermes/protocol";
import type { Ctx } from "../../context";
import { parse } from "../../lib/validate";
import { adapterFor } from "./accounts";
import { listEvents } from "./read";
import { getTimeSettings, userTz } from "./settings";
import { dowOf, localDate, wallOf, wallToUtc } from "./tz";
import { userCalendars } from "./store";

const STEP_MS = 15 * 60_000;
interface Busy { start: number; end: number }

function merge(b: Busy[]): Busy[] {
  const s = [...b].sort((x, y) => x.start - y.start);
  const out: Busy[] = [];
  for (const x of s) {
    const last = out[out.length - 1];
    if (last && x.start <= last.end) last.end = Math.max(last.end, x.end);
    else out.push({ ...x });
  }
  return out;
}

const hm = (s: string) => { const [h, m] = s.split(":").map(Number) as [number, number]; return { h, m }; };

export async function findTime(ctx: Ctx, userId: string, body: unknown): Promise<{ slots: FindTimeSlot[]; tz: string; attendeesChecked: string[]; attendeesUnknown: string[] }> {
  const b = parse(FindTimeBody, body);
  const from = Math.max(Date.parse(b.from), ctx.clock.now());
  const to = Date.parse(b.to);
  const tz = await userTz(ctx, userId);
  const settings = await getTimeSettings(ctx, userId);
  const dur = b.durationMin * 60_000;
  if (to - from < dur) return { slots: [], tz, attendeesChecked: [], attendeesUnknown: b.attendees ?? [] };

  const { events } = await listEvents(ctx, userId, { from: new Date(from), to: new Date(to), calendars: b.calendars ?? null });
  const busy: Busy[] = events
    .filter((e) => !e.allDay && e.status !== "cancelled" && e.myResponse !== "declined")
    .map((e) => ({ start: Date.parse(e.start), end: Date.parse(e.end) }));

  // Attendees: Google freeBusy through the user's Google account when connected.
  const checked: string[] = [];
  const unknown: string[] = [];
  if (b.attendees?.length) {
    const g = (await userCalendars(ctx, userId)).find((x) => x.a.provider === "google" && x.a.status !== "needs_auth");
    if (g) {
      try {
        const ad = await adapterFor(ctx, g.a, g.c);
        const fb = await ad.freeBusy!(b.attendees, new Date(from), new Date(to));
        for (const email of b.attendees) {
          const list = fb[email];
          if (!list) { unknown.push(email); continue; }
          checked.push(email);
          for (const x of list) busy.push({ start: x.start.getTime(), end: x.end.getTime() });
        }
      } catch (e) {
        ctx.log.warn({ err: String(e), userId }, "freeBusy failed");
        unknown.push(...b.attendees);
      }
    } else unknown.push(...b.attendees);
  }
  const merged = merge(busy);
  const ws = hm(settings.workStart), we = hm(settings.workEnd);
  const workDays = new Set(settings.workDays);

  const candidates: FindTimeSlot[] = [];
  let t = Math.ceil(from / STEP_MS) * STEP_MS;
  let bi = 0;
  while (t + dur <= to && candidates.length < 2000) {
    const end = t + dur;
    if (b.workingHoursOnly) {
      const w = wallOf(t, tz);
      const dayStart = wallToUtc({ y: w.y, mo: w.mo, d: w.d, h: ws.h, mi: ws.m, s: 0 }, tz);
      const dayEnd = wallToUtc({ y: w.y, mo: w.mo, d: w.d, h: we.h, mi: we.m, s: 0 }, tz);
      if (!workDays.has(dowOf(t, tz)) || t >= dayEnd) { t = wallToUtc({ y: w.y, mo: w.mo, d: w.d + 1, h: ws.h, mi: ws.m, s: 0 }, tz); continue; }
      if (t < dayStart) { t = dayStart; continue; }
      if (end > dayEnd) { t = wallToUtc({ y: w.y, mo: w.mo, d: w.d + 1, h: ws.h, mi: ws.m, s: 0 }, tz); continue; }
    }
    while (bi < merged.length && merged[bi]!.end <= t) bi++;
    const clash = merged.slice(bi).find((x) => x.start < end && x.end > t);
    if (clash) { t = Math.ceil(clash.end / STEP_MS) * STEP_MS; continue; }
    const w = wallOf(t, tz);
    // Prefer on-the-hour / half-hour starts, late morning, and sooner days.
    const daysOut = (t - from) / 86_400_000;
    let score = 100 - daysOut * 3;
    if (w.mi === 0) score += 6; else if (w.mi === 30) score += 3;
    const hour = w.h + w.mi / 60;
    score -= Math.abs(hour - 10.5) * 1.5;
    candidates.push({ start: new Date(t).toISOString(), end: new Date(end).toISOString(), score: Math.round(score * 10) / 10 });
    t += STEP_MS * 2;
  }
  // Spread picks across days: best slot per day first, then the rest.
  const byDay = new Map<string, FindTimeSlot[]>();
  for (const c of candidates) { const d = localDate(Date.parse(c.start), tz); byDay.set(d, [...(byDay.get(d) ?? []), c]); }
  const firsts = [...byDay.values()].map((l) => l.sort((x, y) => y.score - x.score)[0]!).sort((x, y) => y.score - x.score);
  const picked = firsts.slice(0, b.count);
  if (picked.length < b.count) {
    const rest = candidates.filter((c) => !picked.includes(c)).sort((x, y) => y.score - x.score);
    picked.push(...rest.slice(0, b.count - picked.length));
  }
  picked.sort((x, y) => x.start.localeCompare(y.start));
  return { slots: picked.map((s) => ({ ...s, reason: checked.length ? `Free for you and ${checked.length} guest${checked.length > 1 ? "s" : ""}` : "Free on your calendars" })), tz, attendeesChecked: checked, attendeesUnknown: unknown };
}
