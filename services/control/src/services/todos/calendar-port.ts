// The only place lane B touches lane A's calendar + undo services (TIME.md §C). If A's signatures move, fix them here.
import type { ChangeActor, EventDto, EventInput, FindTimeSlot } from "@hermes/protocol";
import type { Ctx } from "../../context";
import * as cal from "../calendar/index";

export interface Actor { actor: ChangeActor; sessionId?: string | null; memberId?: string | null }
/** Lane A's actor shape. */
export const calActor = (a: Actor): cal.Actor => ({ kind: a.actor === "provider" ? "user" : a.actor, sessionId: a.sessionId ?? null });

export const listEvents = async (ctx: Ctx, userId: string, q: { from: string; to: string; calendars?: string[]; q?: string }): Promise<EventDto[]> =>
  (await cal.listEvents(ctx, userId, q)).events;
export const createEvent = (ctx: Ctx, userId: string, input: EventInput, a: Actor): Promise<EventDto> =>
  cal.createEvent(ctx, userId, input, calActor(a));
export const findTime = async (ctx: Ctx, userId: string, body: { durationMin: number; from: string; to: string; workingHoursOnly?: boolean; count?: number; attendees?: string[]; calendars?: string[] }): Promise<FindTimeSlot[]> =>
  (await cal.findTime(ctx, userId, { workingHoursOnly: true, count: 3, ...body })).slots;

export { cal };
