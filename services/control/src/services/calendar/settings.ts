// Calendar/todo preferences (time_settings.data, merged over DEFAULT_CALENDAR_SETTINGS) and the user's time zone
// (settings.timeZone, saved from the last device opened).
import { CalendarSettingsPatch, type CalendarSettings, DEFAULT_CALENDAR_SETTINGS } from "@hermes/protocol";
import { eq } from "drizzle-orm";
import type { Ctx } from "../../context";
import { timeSettings } from "../../db/schema";
import { parse } from "../../lib/validate";
import { getSettings } from "../settings";
import { validTz } from "./tz";

export async function getTimeSettings(ctx: Ctx, userId: string): Promise<CalendarSettings> {
  const [r] = await ctx.db.select().from(timeSettings).where(eq(timeSettings.userId, userId));
  return { ...DEFAULT_CALENDAR_SETTINGS, ...(r?.data ?? {}) };
}

export async function patchTimeSettings(ctx: Ctx, userId: string, body: unknown): Promise<CalendarSettings> {
  const patch = parse(CalendarSettingsPatch, body);
  const [r] = await ctx.db.select().from(timeSettings).where(eq(timeSettings.userId, userId));
  const data = { ...(r?.data ?? {}), ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
  const now = new Date(ctx.clock.now());
  await ctx.db.insert(timeSettings).values({ userId, data, updatedAt: now }).onConflictDoUpdate({ target: timeSettings.userId, set: { data, updatedAt: now } });
  return { ...DEFAULT_CALENDAR_SETTINGS, ...data };
}

export async function userTz(ctx: Ctx, userId: string): Promise<string> {
  const s = await getSettings(ctx.db, userId).catch(() => null);
  return validTz(s?.timeZone ?? "UTC");
}
