// Quiet hours for automation pushes (CalendarSettings.quietHours, read by user-time.ts). Non-urgent result pushes that
// land inside the window are held in Redis (per user, capped) and released when the window ends: a delayed BullMQ
// `release` job (jobId quiet:<user>:<endMs>) plus the minutely sweep as a fallback. One held push goes out as is;
// several become one digest ("While you were away: N automation results").
import type { Ctx } from "../../context";
import type { PushMessage } from "../notify";
import { automationKeys, enqueueRelease } from "./engine";
import { inWindow, nextWindowOpen } from "./tz";
import { userTime } from "./user-time";

export const MAX_HELD = 50;
const HELD_TTL_S = 3 * 86_400;
const heldKey = (ctx: Ctx, userId: string) => `${automationKeys(ctx)}:auto-held:${userId}`;
/** Sorted set userId → release time (the sweep's index of users with held pushes). */
const heldUsers = (ctx: Ctx) => `${automationKeys(ctx)}:auto-held-users`;

/** When the user's quiet window ends, or null when it is not quiet now. */
export async function quietUntil(ctx: Ctx, userId: string): Promise<number | null> {
  const { tz, quietHours } = await userTime(ctx, userId);
  if (!quietHours || quietHours.start === quietHours.end) return null;
  const nowMs = ctx.clock.now();
  if (!inWindow(nowMs, tz, quietHours)) return null;
  return nextWindowOpen(nowMs, tz, { start: quietHours.end, end: quietHours.start });
}

/** Holds one push until `releaseAt` and makes sure a release job exists for that time. */
export async function holdPush(ctx: Ctx, m: PushMessage, releaseAt: number): Promise<void> {
  const k = heldKey(ctx, m.userId);
  await ctx.redis.multi().rpush(k, JSON.stringify(m)).ltrim(k, -MAX_HELD, -1).expire(k, HELD_TTL_S).zadd(heldUsers(ctx), releaseAt, m.userId).exec();
  await enqueueRelease(ctx, m.userId, releaseAt);
}

/** Atomically takes every held push of a user. */
export async function takeHeld(ctx: Ctx, userId: string): Promise<PushMessage[]> {
  const k = heldKey(ctx, userId);
  const r = await ctx.redis.multi().lrange(k, 0, -1).del(k).zrem(heldUsers(ctx), userId).exec();
  const raw = (r?.[0]?.[1] as string[] | undefined) ?? [];
  return raw.flatMap((x) => { try { return [JSON.parse(x) as PushMessage]; } catch { return []; } });
}

export async function heldCount(ctx: Ctx, userId: string): Promise<number> { return ctx.redis.llen(heldKey(ctx, userId)); }

/** Users whose release time has passed (sweep fallback for lost jobs). */
export async function dueHeldUsers(ctx: Ctx, limit = 200): Promise<string[]> {
  return ctx.redis.zrangebyscore(heldUsers(ctx), "-inf", ctx.clock.now(), "LIMIT", 0, limit);
}

/** Moves a user's release time later (still quiet, e.g. the window was widened). */
export async function postponeRelease(ctx: Ctx, userId: string, at: number) {
  await ctx.redis.zadd(heldUsers(ctx), at, userId);
  await enqueueRelease(ctx, userId, at);
}

/** What to send for the held pushes: the push itself for one, a digest for several. */
export function digestOf(userId: string, held: PushMessage[]): PushMessage | null {
  if (!held.length) return null;
  if (held.length === 1) return held[0]!;
  const names = [...new Set(held.map((m) => m.title).filter(Boolean))];
  return {
    userId, title: "Vixi AI", body: `While you were away: ${held.length} automation results`, url: "/app/automations", kind: "automation_digest",
    data: { count: held.length, names: names.slice(0, 10), runIds: held.map((m) => (m.data as { runId?: string } | undefined)?.runId).filter(Boolean).slice(0, 50) },
  };
}
