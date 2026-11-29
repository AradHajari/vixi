// Calendar event reminders as server pushes (`kind: "event_reminder"`), for devices that don't schedule them
// themselves: web / desktop push subscriptions and older phone builds. Phones on lane F builds schedule the next
// 48 h locally and register their push token with `localEventReminders: true` (push_tokens.local_event_reminders,
// 0070), and sendPushSkippingLocalReminders leaves them out, so nobody gets the same reminder twice.
// Minutely (automationMinutely): users with at least one non-local push device and CalendarSettings.eventReminderPush
// on; each event's `reminders` (minutes before start; null = 10) firing in the last 90 s; once per
// event/start/offset (Redis NX). The window runs from the last successful sweep (at least 90 s, at most 15 min), so a late
// tick catches up instead of losing reminders; the per-user list is ordered so the MAX_USERS cut is stable. Declined, cancelled and all-day events without explicit reminders are skipped.
import type { EventDto } from "@hermes/protocol";
import { and, eq, isNull } from "drizzle-orm";
import type { Ctx } from "../../context";
import { devices, pushTokens } from "../../db/schema";
import type { PushMessage } from "../notify";
import { sendPushSkippingLocalReminders } from "../push";
import { cal } from "../todos/calendar-port";
import { automationKeys } from "./engine";
import { userTime } from "./user-time";

export const DEFAULT_REMINDER_MIN = 10;
const LOOKAHEAD_MS = 24 * 3600_000;
const WINDOW_MS = 90_000;
/** A late or missed tick looks back to the last successful sweep, at most this far (older reminders are stale). */
const CATCH_UP_MAX_MS = 15 * 60_000;
const MAX_USERS = 500;

let send: (ctx: Ctx, m: PushMessage) => Promise<unknown> = sendPushSkippingLocalReminders;
/** Tests capture the pushes. */
export function setEventReminderPush(f: ((ctx: Ctx, m: PushMessage) => Promise<unknown>) | null) { send = f ?? sendPushSkippingLocalReminders; }

/** Reminder instants of one event that fall in (from, to]. */
export function dueReminders(e: Pick<EventDto, "start" | "allDay" | "reminders" | "status" | "myResponse">, from: number, to: number): number[] {
  if (e.status === "cancelled" || e.myResponse === "declined") return [];
  if (e.allDay && !e.reminders?.length) return [];
  const start = Date.parse(e.start);
  const offs = e.reminders ?? [DEFAULT_REMINDER_MIN];
  return offs.filter((m) => { const at = start - m * 60_000; return at > from && at <= to; });
}

function body(e: EventDto, offsetMin: number, tz: string): string {
  const when = offsetMin === 0 ? "Starting now" : offsetMin < 60 ? `In ${offsetMin} min` : `At ${new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(e.start))}`;
  return `${when}${e.location ? ` · ${e.location}` : ""}`;
}

export async function sendEventReminders(ctx: Ctx): Promise<number> {
  const nowMs = ctx.clock.now();
  const last = Number(await ctx.redis.get(`${automationKeys(ctx)}:evrem:last-sweep`).catch(() => null));
  const windowMs = Number.isFinite(last) && last > 0 ? Math.min(CATCH_UP_MAX_MS, Math.max(WINDOW_MS, nowMs - last)) : WINDOW_MS;
  const users = (await ctx.db.selectDistinct({ userId: pushTokens.userId }).from(pushTokens).innerJoin(devices, eq(devices.id, pushTokens.deviceId))
    .where(and(eq(pushTokens.localEventReminders, false), isNull(devices.revokedAt))).orderBy(pushTokens.userId).limit(MAX_USERS)).map((r) => r.userId);
  let n = 0;
  for (const userId of users) {
    try {
      const { tz, settings } = await userTime(ctx, userId);
      if (settings.eventReminderPush === false) continue;
      const events = await cal.listEvents(ctx, userId, { from: new Date(nowMs - windowMs).toISOString(), to: new Date(nowMs + LOOKAHEAD_MS).toISOString() }).then((r) => r.events);
      for (const e of events) {
        for (const off of dueReminders(e, nowMs - windowMs, nowMs)) {
          const first = await ctx.redis.set(`${automationKeys(ctx)}:evrem:${userId}:${e.id}:${e.start}:${off}`, "1", "EX", 2 * 86_400, "NX");
          if (!first) continue;
          await send(ctx, { userId, title: e.title || "Event", body: body(e, off, tz), url: `/app/calendar?event=${encodeURIComponent(e.id)}`, kind: "event_reminder", data: { eventId: e.id, start: e.start } });
          n++;
        }
      }
    } catch (err) { ctx.log.warn({ err: String(err), userId }, "event reminders failed"); }
  }
  await ctx.redis.set(`${automationKeys(ctx)}:evrem:last-sweep`, String(nowMs), "EX", 3600).catch(() => undefined);
  return n;
}
