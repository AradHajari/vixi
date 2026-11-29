// calendar.changed fan-out (edge WS) + in-process listeners (lane B: calendar_change / calendar_relative triggers).
import type { CalendarChangedBody, ChangeActor, EventDto } from "@hermes/protocol";
import type { Ctx } from "../../context";

export type CalendarChangeKind = "created" | "updated" | "cancelled" | "invited";
export interface CalendarChangeEvent { userId: string; kind: CalendarChangeKind; event: EventDto | null; eventId: string; calendarId: string; actor: ChangeActor; changeId?: string | null }
type Listener = (ctx: Ctx, e: CalendarChangeEvent) => Promise<void> | void;
const listeners: Listener[] = [];
/** Lane B: `onCalendarChange(fn)`; called after every mirror change (user, agent, automation and provider sync). */
export function onCalendarChange(fn: Listener) { listeners.push(fn); }

export async function emitChanges(ctx: Ctx, list: CalendarChangeEvent[]) {
  for (const e of list) for (const l of listeners) {
    try { await l(ctx, e); } catch (err) { ctx.log.warn({ err: String(err), userId: e.userId }, "calendar listener failed"); }
  }
}

export async function publishChanged(ctx: Ctx, userId: string, body: CalendarChangedBody) {
  await ctx.events.event(userId, "calendar.changed", body);
}
