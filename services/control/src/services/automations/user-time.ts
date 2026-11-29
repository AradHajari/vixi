// The user's time zone and calendar/todo preferences (time_settings, lane A's table) for lane B jobs.
import { DEFAULT_CALENDAR_SETTINGS, type CalendarSettings } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { settings, timeSettings } from "../../db/schema";
import { safeTz } from "./tz";

export interface QuietHours { start: string; end: string }
export interface UserTime { tz: string; settings: CalendarSettings; quietHours: QuietHours | null }

/**
 * tz = settings.timeZone (saved from the last device) else UTC. Quiet hours: `time_settings.data.quietHours`
 * ({start,end} "HH:MM", proposed addition to CalendarSettings; nothing stores quiet hours today).
 */
export async function userTime(ctx: Pick<Ctx, "db">, userId: string): Promise<UserTime> {
  const [[s], [t]] = await Promise.all([
    ctx.db.select({ data: settings.data }).from(settings).where(eq(settings.userId, userId)),
    ctx.db.select({ data: timeSettings.data }).from(timeSettings).where(eq(timeSettings.userId, userId)),
  ]);
  const tz = safeTz((s?.data as { timeZone?: string | null } | undefined)?.timeZone ?? null);
  const data = (t?.data ?? {}) as Partial<CalendarSettings> & { quietHours?: QuietHours | null };
  const q = data.quietHours;
  const quietHours = q && /^\d{2}:\d{2}$/.test(q.start ?? "") && /^\d{2}:\d{2}$/.test(q.end ?? "") ? { start: q.start, end: q.end } : null;
  return { tz, settings: { ...DEFAULT_CALENDAR_SETTINGS, ...data }, quietHours };
}
