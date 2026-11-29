// What control knows about a person's devices right now, from the edge (multi-device contracts C and D):
// - online:  the edge keeps `<prefix>:online:<deviceId>` while a device has a socket (TTL 6 min, refreshed every 4 min,
//            deleted 5 s after the last socket closed). Exact, where devices.last_seen_at is only "within 10 minutes".
// - viewing: `<prefix>:viewing:<userId>:<deviceId>` = the chat on that device's screen (TTL 90 s; the client repeats it
//            every 60 s while in the foreground), so a "done" / "needs your input" push is not sent for a chat being watched.
import { PRESENCE_ONLINE_TTL_S, presenceEdgeMarkerKey, presenceOnlineKey, VIEWING_TTL_S } from "@hermes/protocol";
import { and, eq, isNull, lt, notInArray, or } from "drizzle-orm";
import type { Ctx } from "../context";
import { devices } from "../db/schema";
import { CHANNEL_PREFIX } from "../lib/events";

/** Fallback only (Redis unreadable, or an edge that keeps no online keys): the edge stamps last_seen_at on connect and every 4 min. */
export const NODE_ONLINE_WINDOW_MS = 10 * 60_000;
export { PRESENCE_ONLINE_TTL_S };

/**
 * A device's last_seen_at (and its instance's last_foreground_at) is written at most this often. Every reader works in
 * minutes (the 10 min online window, "away" after 2 min, "x min ago" in Devices; worst lag 50 s + the 60 s foreground
 * repeat < 2 min), while each presence frame (a chat switch, another tab, the 4-min beat next to a foreground frame, a
 * second device in front) cost an UPDATE (relay.md §6 #5).
 */
export const SEEN_WRITE_EVERY_MS = 50_000;

/** Stamps devices.last_seen_at unless it is already newer than SEEN_WRITE_EVERY_MS. Returns whether it wrote. */
export async function stampDeviceSeen(ctx: Ctx, userId: string, deviceId: string): Promise<boolean> {
  const now = ctx.clock.now();
  const r = await ctx.db.update(devices).set({ lastSeenAt: new Date(now) })
    .where(and(eq(devices.id, deviceId), eq(devices.userId, userId), or(isNull(devices.lastSeenAt), lt(devices.lastSeenAt, new Date(now - SEEN_WRITE_EVERY_MS)))))
    .returning({ id: devices.id });
  return r.length > 0;
}

type Seen = { id: string; lastSeenAt: Date | null };
const withinWindow = (d: Seen, now: number) => !!d.lastSeenAt && now - d.lastSeenAt.getTime() <= NODE_ONLINE_WINDOW_MS;

/**
 * online for each device: its edge key exists. The keys are trusted only while the edge's marker key exists (an edge
 * that maintains them is running); otherwise, and when Redis fails, the old last_seen window answers.
 */
export async function devicesOnline(ctx: Pick<Ctx, "redis" | "clock" | "log">, rows: Seen[]): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  if (!rows.length) return out;
  const now = ctx.clock.now();
  let keys: Array<string | null> | null = null;
  try {
    const got = await ctx.redis.mget(presenceEdgeMarkerKey(CHANNEL_PREFIX), ...rows.map((d) => presenceOnlineKey(CHANNEL_PREFIX, d.id)));
    if (got[0]) keys = got.slice(1);
  } catch (err) { ctx.log.warn({ err: String(err) }, "device presence: redis read failed, using last_seen"); }
  rows.forEach((d, i) => out.set(d.id, keys ? !!keys[i] : withinWindow(d, now)));
  return out;
}

/**
 * How many of the person's own app devices (phone, web, desktop app: not computers/nodes, not browser extensions, not the
 * asking device) have a live socket: the people who can actually see a nudge.
 */
export async function attentiveDevices(ctx: Pick<Ctx, "db" | "redis" | "clock" | "log">, userId: string, exceptDeviceId?: string | null): Promise<number> {
  const rows = await ctx.db.select({ id: devices.id, lastSeenAt: devices.lastSeenAt }).from(devices)
    .where(and(eq(devices.userId, userId), isNull(devices.revokedAt), notInArray(devices.platform, ["node", "browser"])));
  const online = await devicesOnline(ctx, rows);
  return rows.filter((d) => d.id !== exceptDeviceId && online.get(d.id)).length;
}

const viewingKey = (userId: string, deviceId: string) => `${CHANNEL_PREFIX}:viewing:${userId}:${deviceId}`;

/**
 * From POST /internal/edge/seen. `viewing` undefined (the edge's own connect/4-minute beat, or an older edge) changes
 * nothing; a chat id while in the foreground is remembered for 90 s; null or a background frame forgets it.
 */
export async function setViewing(ctx: Pick<Ctx, "redis">, userId: string, deviceId: string, foreground: boolean, viewing: string | null | undefined) {
  if (viewing === undefined) return;
  if (foreground && viewing) await ctx.redis.set(viewingKey(userId, deviceId), viewing, "EX", VIEWING_TTL_S);
  else await ctx.redis.del(viewingKey(userId, deviceId));
}

/** True when some active device of the user has this chat on screen. Redis trouble = false (rather send than swallow). */
export async function sessionViewed(ctx: Pick<Ctx, "db" | "redis" | "log">, userId: string, sessionId: string): Promise<boolean> {
  try {
    const ids = (await ctx.db.select({ id: devices.id }).from(devices).where(and(eq(devices.userId, userId), isNull(devices.revokedAt)))).map((d) => d.id);
    if (!ids.length) return false;
    return (await ctx.redis.mget(...ids.map((id) => viewingKey(userId, id)))).some((v) => v === sessionId);
  } catch (err) { ctx.log.warn({ err: String(err) }, "viewing lookup failed"); return false; }
}
