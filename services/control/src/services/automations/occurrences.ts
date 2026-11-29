// Automation occurrences for the calendar "Vixi AI tasks" layer (lane A's GET /v1/calendar/events?include=ai and
// GET /v1/automations/occurrences). Time triggers expand with schedule.ts; calendar_relative expands against the
// user's events (anchor ± offset). Plus the calendar_relative next-fire lookup the engine uses.
import { type AiOccurrenceDto, describeTrigger, type EventDto, isTimeTrigger } from "@hermes/protocol";
import { and, eq, isNull } from "drizzle-orm";
import type { Ctx } from "../../context";
import { automations } from "../../db/schema";
import { listEvents } from "../todos/calendar-port";
import { type AutomationRow, setCalendarNext } from "./engine";
import { eventMatches } from "./router";
import { nextFires } from "./schedule";

const MAX_PER_AUTOMATION = 200;
const durationOf = (a: AutomationRow) => (a.kind === "reminder" ? 5 : 15);

function occ(a: AutomationRow, at: number): AiOccurrenceDto {
  let text: string = a.trigger.type; try { text = describeTrigger(a.trigger); } catch { /* keep type */ }
  return { automationId: a.id, name: a.name, icon: a.icon, at: new Date(at).toISOString(), durationMin: durationOf(a), kind: a.kind, color: a.color, triggerText: text };
}

/** Relative fire times for one automation over a list of (expanded) events. */
export function relativeFires(a: AutomationRow, events: EventDto[], ownDomain: string | null = null): Array<{ at: number; event: EventDto }> {
  if (a.trigger.type !== "calendar_relative") return [];
  const t = a.trigger;
  const out: Array<{ at: number; event: EventDto }> = [];
  for (const e of events) {
    if (e.status === "cancelled" || e.allDay || e.myResponse === "declined") continue;
    if (!eventMatches(t.filter, e, ownDomain)) continue;
    const anchor = Date.parse(t.anchor === "end" ? e.end : e.start);
    out.push({ at: anchor + t.offsetMin * 60_000, event: e });
  }
  return out.sort((x, y) => x.at - y.at);
}

/** Occurrences of the user's visible (show_on_calendar, active) automations in [from, to). */
export async function occurrences(ctx: Ctx, userId: string, from: string | Date, to: string | Date): Promise<AiOccurrenceDto[]> {
  const fromMs = new Date(from).getTime(), toMs = new Date(to).getTime();
  if (!(toMs > fromMs)) return [];
  const rows = await ctx.db.select().from(automations).where(and(eq(automations.userId, userId), eq(automations.state, "active"), eq(automations.showOnCalendar, true), isNull(automations.deletedAt)));
  const out: AiOccurrenceDto[] = [];
  let events: EventDto[] | null = null;
  for (const a of rows) {
    const endMs = Math.min(toMs, a.endsAt?.getTime() ?? Infinity);
    if (isTimeTrigger(a.trigger.type)) {
      const left = a.maxRuns !== null ? Math.max(0, a.maxRuns - a.runCount) : MAX_PER_AUTOMATION;
      for (const at of nextFires(a.trigger, fromMs - 1, Math.min(left, MAX_PER_AUTOMATION), { tz: a.tz ?? "UTC", createdAt: a.createdAt.getTime() }, endMs - 1)) out.push(occ(a, at));
    } else if (a.trigger.type === "calendar_relative") {
      const off = a.trigger.offsetMin * 60_000;
      events ??= await listEvents(ctx, userId, { from: new Date(fromMs - Math.max(0, off) - 86_400_000).toISOString(), to: new Date(toMs - Math.min(0, off) + 86_400_000).toISOString() }).catch(() => []);
      for (const f of relativeFires(a, events)) if (f.at >= fromMs && f.at < endMs) out.push(occ(a, f.at));
    }
  }
  return out.sort((x, y) => x.at.localeCompare(y.at));
}

/** Engine hook: next calendar_relative fire after `afterMs` (looks 8 days ahead). */
setCalendarNext(async (ctx, a, afterMs) => {
  if (a.trigger.type !== "calendar_relative") return null;
  const off = a.trigger.offsetMin * 60_000;
  const events = await listEvents(ctx, a.userId, { from: new Date(afterMs - Math.max(0, off) - 3600_000).toISOString(), to: new Date(afterMs - Math.min(0, off) + 8 * 86_400_000).toISOString() });
  const f = relativeFires(a, events).find((x) => x.at > afterMs);
  if (!f) return null;
  return { at: f.at, reason: { source: "calendar", kind: "relative", eventId: f.event.id, title: f.event.title, start: f.event.start, end: f.event.end, location: f.event.location, attendees: f.event.attendees.map((x) => x.email).slice(0, 20) } };
});
