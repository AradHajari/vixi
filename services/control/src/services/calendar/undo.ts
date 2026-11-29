// Undo for calendar changes: the inverse op through mutate.ts (provider first, then mirror), never logged again.
import type { EventDto, EventInput } from "@hermes/protocol";
import type { Ctx } from "../../context";
import { HttpError } from "../../lib/errors";
import { type ChangeRow, registerUndo } from "../changes";
import { type Actor, createEvent, deleteEvent, restoreOccurrence, rsvp, updateEvent } from "./mutate";

type Snap = Partial<EventDto> & { scope?: "this" | "following" | "all"; exceptionId?: string; masterId?: string; newMasterId?: string; oldRecurrence?: string[] | null };

function fields(d: Snap, withRecurrence: boolean): Partial<EventInput> {
  const out: Partial<EventInput> = {
    title: d.title, notes: d.notes ?? null, location: d.location ?? null, reminders: d.reminders ?? null,
    attendees: (d.attendees ?? []).filter((a) => !a.self).map((a) => ({ email: a.email, ...(a.name ? { name: a.name } : {}), ...(a.optional ? { optional: true } : {}) })),
    ...(d.color ? { color: d.color } : {}), ...(d.tz ? { tz: d.tz } : {}),
  };
  if (d.allDay && d.startDate) Object.assign(out, { allDay: true, startDate: d.startDate, endDate: d.endDate });
  else Object.assign(out, { allDay: false, start: d.start, end: d.end });
  if (withRecurrence) out.recurrence = d.recurrence ?? null;
  return out;
}

async function undoEvent(ctx: Ctx, userId: string, c: ChangeRow) {
  const actor: Actor = { kind: c.actor === "provider" ? "user" : c.actor, sessionId: c.sessionId };
  const before = (c.before ?? {}) as Snap;
  const after = (c.after ?? {}) as Snap;
  const o = { skipLog: true };
  switch (c.op) {
    case "create":
      await deleteEvent(ctx, userId, c.entityId, { scope: after.recurrence?.length ? "all" : "this" }, actor, o);
      return;
    case "delete": {
      const isSeries = !!before.recurrence?.length && !before.originalStart;
      await createEvent(ctx, userId, { ...fields(before, isSeries), calendarId: before.calendarId }, actor, o);
      return;
    }
    case "cancel":
      if (!after.exceptionId) throw new HttpError(409, "conflict", "This change can't be undone.");
      await restoreOccurrence(ctx, userId, after.exceptionId);
      return;
    case "trim":
      await updateEvent(ctx, userId, after.masterId!, { recurrence: after.oldRecurrence ?? null, scope: "all" }, actor, o);
      return;
    case "split":
      if (after.newMasterId) await deleteEvent(ctx, userId, after.newMasterId, { scope: "all" }, actor, o);
      await updateEvent(ctx, userId, after.masterId!, { recurrence: after.oldRecurrence ?? null, scope: "all" }, actor, o);
      return;
    case "rsvp": {
      const r = before.myResponse;
      if (r !== "accepted" && r !== "declined" && r !== "tentative") throw new HttpError(409, "conflict", "There was no earlier answer to go back to.");
      await rsvp(ctx, userId, (after.id as string) ?? c.entityId, { response: r, notifyGuests: true }, actor, o);
      return;
    }
    case "update": {
      const scope = before.scope ?? "this";
      const target = after.exceptionId ?? before.id ?? c.entityId;
      const body: Record<string, unknown> = { ...fields(before, scope === "all" && !!before.recurrence && !before.originalStart), scope: after.exceptionId ? "this" : scope };
      if (before.calendarId && after.calendarId && before.calendarId !== after.calendarId) body.calendarId = before.calendarId;
      await updateEvent(ctx, userId, String(target), body, actor, o);
      return;
    }
    default:
      throw new HttpError(409, "conflict", "This change can't be undone.");
  }
}

registerUndo("event", undoEvent);
