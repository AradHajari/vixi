// Settings → Calendar and todos → Morning brief (CalendarSettings.morningBriefAt, "HH:MM" or null). Until 2026-11 the
// toggle was saved and nothing ran (F7, docs/benchmarks/answers/F7.md). Now the setting owns one agent automation, keyed
// by legacy_job_id "settings:morning-brief" (unique per user): turning it on creates or resumes it at that local time,
// changing the time edits its cron, turning it off pauses it (the run history stays). Deleting it on the Automations page
// and turning the setting on again brings it back.
// Kept in step (repair pass): the brief runs in the user's current time zone (re-synced when Settings → time zone
// changes); Settings reads it back (deleted or paused on the Automations page = the toggle shows off; a time saved before
// this existed gets its automation on the next read, and once for everyone at control start); turning it on adopts an
// existing "Morning brief" the user made from the Automations template instead of adding a second one.
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { automations, timeSettings } from "../../db/schema";
import { createAutomation, setPaused, updateAutomation } from "../automations/engine";
import { userTime } from "../automations/user-time";
import { getTimeSettings, patchTimeSettings as patchSettings } from "./settings";

export const MORNING_BRIEF_KEY = "settings:morning-brief";
export const MORNING_BRIEF_PROMPT = [
  "Morning brief for the user, at the start of their day. Use their tools, then write one short message:",
  "1. Today's events (calendar_events for today): times and titles, and anything that needs preparing or leaving early for.",
  "2. Their todos (todo_view today): overdue first, then what is planned for today; at most 6 lines. Offer to move stale ones.",
  "3. The weather for their city (weather; no location = their time-zone city): one line, with umbrella or jacket advice when it matters.",
  "Skip a section that is empty. No greeting filler. If there is nothing at all, reply [SILENT].",
].join("\n");

const cronAt = (hm: string): string => {
  const [h, m] = hm.split(":").map((x) => Number(x));
  return `${m} ${h} * * *`;
};

const briefRow = async (ctx: Ctx, userId: string) =>
  (await ctx.db.select().from(automations).where(and(eq(automations.userId, userId), eq(automations.legacyJobId, MORNING_BRIEF_KEY))))[0];

/** The user's own "Morning brief" from the Automations template (agent, cron, not deleted, not owned by Settings). */
async function templateBrief(ctx: Ctx, userId: string) {
  const rows = await ctx.db.select().from(automations).where(and(eq(automations.userId, userId), eq(automations.name, "Morning brief"),
    eq(automations.kind, "agent"), isNull(automations.deletedAt), isNull(automations.legacyJobId)));
  return rows.find((r) => r.trigger.type === "cron");
}

export async function syncMorningBrief(ctx: Ctx, userId: string, at: string | null): Promise<void> {
  let row = await briefRow(ctx, userId);
  const who = { actor: "user" as const };
  if (at === null) {
    if (row && !row.deletedAt && row.state === "active") await setPaused(ctx, userId, row.id, true, who, "Morning brief turned off in Settings");
    return;
  }
  const { tz } = await userTime(ctx, userId);
  const trigger = { type: "cron" as const, cron: cronAt(at), tz };
  if (!row) {
    const own = await templateBrief(ctx, userId);
    if (own) { // adopt it (their prompt stays); Settings now owns its time
      await ctx.db.update(automations).set({ legacyJobId: MORNING_BRIEF_KEY, updatedAt: new Date(ctx.clock.now()) }).where(eq(automations.id, own.id));
      row = (await briefRow(ctx, userId))!;
    }
  }
  if (!row) {
    await createAutomation(ctx, userId, {
      name: "Morning brief", icon: "sun", kind: "agent", showOnCalendar: false, trigger,
      action: { prompt: MORNING_BRIEF_PROMPT, deliver: "app", silentOk: true },
    }, { ...who, legacyJobId: MORNING_BRIEF_KEY });
    return;
  }
  if (row.deletedAt) { // deleted on the Automations page: bring the same row back, paused until the checks below pass
    await ctx.db.update(automations).set({ deletedAt: null, state: "paused", updatedAt: new Date(ctx.clock.now()) }).where(eq(automations.id, row.id));
  }
  const cur = row.trigger as { type: string; cron?: string; tz?: string };
  if (row.deletedAt || cur.type !== "cron" || cur.cron !== trigger.cron || (cur.tz ?? row.tz) !== tz) {
    await updateAutomation(ctx, userId, row.id, { trigger }, who);
  }
  const [now] = await ctx.db.select({ state: automations.state }).from(automations).where(eq(automations.id, row.id));
  if (now?.state !== "active") await setPaused(ctx, userId, row.id, false, who);
}

/** Settings → time zone changed: an active brief follows it (07:30 stays 07:30 where the user now is). */
export async function followTimeZone(ctx: Ctx, userId: string): Promise<void> {
  const row = await briefRow(ctx, userId);
  if (!row || row.deletedAt || row.trigger.type !== "cron") return;
  const { tz } = await userTime(ctx, userId);
  const cur = row.trigger as { cron: string; tz?: string };
  if ((cur.tz ?? row.tz) === tz) return;
  await updateAutomation(ctx, userId, row.id, { trigger: { type: "cron", cron: cur.cron, tz } }, { actor: "user" });
}

/**
 * GET /v1/calendar/settings: the toggle tells the truth. A brief deleted or paused on the Automations page reads as off
 * (the setting is cleared); a time saved before the setting owned an automation gets one now.
 */
export async function reconcileMorningBrief(ctx: Ctx, userId: string) {
  const s = await getTimeSettings(ctx, userId);
  if (!s.morningBriefAt) return s;
  const row = await briefRow(ctx, userId);
  if (row && (row.deletedAt || row.state !== "active")) return patchSettings(ctx, userId, { morningBriefAt: null });
  if (!row) {
    try { await syncMorningBrief(ctx, userId, s.morningBriefAt); } catch (e) {
      ctx.log.warn({ err: String(e), userId }, "morning brief backfill refused (plan limit?)");
      return patchSettings(ctx, userId, { morningBriefAt: null });
    }
  }
  return s;
}

/** Once at control start: every saved Morning brief time without its automation gets one (pre-F7 settings). */
export async function backfillMorningBriefs(ctx: Ctx): Promise<{ checked: number; created: number }> {
  const rows = await ctx.db.select({ userId: timeSettings.userId }).from(timeSettings)
    .where(sql`${timeSettings.data}->>'morningBriefAt' is not null`);
  let created = 0;
  for (const { userId } of rows) {
    if (await briefRow(ctx, userId)) continue;
    try { await reconcileMorningBrief(ctx, userId); if (await briefRow(ctx, userId)) created++; } catch (e) {
      ctx.log.warn({ err: String(e), userId }, "morning brief backfill failed");
    }
  }
  return { checked: rows.length, created };
}
