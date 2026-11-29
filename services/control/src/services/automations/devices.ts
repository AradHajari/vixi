// Device triggers (`{type:"device", on:"online"|"offline"|"idle"}`). Presence comes from the edge: every live socket
// (apps, browsers, paired computers / nodes) is reported through POST /internal/edge/seen on connect, every 4 minutes
// and on foreground changes (devices.last_seen_at). Control has no disconnect call, so:
//   online   on a seen() when the device was not live (no state, or offline: last_seen_at older than the node window)
//            or was idle and comes to the foreground again;
//   offline  minutely sweep: last_seen_at older than NODE_ONLINE_WINDOW_MS (10 min) or revoked;
//   idle     minutely sweep: still connected but no foreground for IDLE_MS (only devices that ever reported foreground).
// State per device in Redis (devstate / devfg). Only users with an active device automation pay for any of this.
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Ctx } from "../../context";
import { automations, devices } from "../../db/schema";
import { CHANNEL_PREFIX } from "../../lib/events";
import { NODE_ONLINE_WINDOW_MS } from "../sessions";
import { emitPersonal, hasActiveSource } from "./router";

export const IDLE_MS = 30 * 60_000;
const TTL_S = 7 * 86_400;
const stateKey = (id: string) => `${CHANNEL_PREFIX}:devstate:${id}`;
const fgKey = (id: string) => `${CHANNEL_PREFIX}:devfg:${id}`;
type DevState = "online" | "offline" | "idle";
type DeviceRow = Pick<typeof devices.$inferSelect, "id" | "userId" | "name" | "os" | "platform" | "lastSeenAt" | "revokedAt">;

const cols = { id: devices.id, userId: devices.userId, name: devices.name, os: devices.os, platform: devices.platform, lastSeenAt: devices.lastSeenAt, revokedAt: devices.revokedAt };

async function emitDevice(ctx: Ctx, d: DeviceRow, kind: DevState) {
  await ctx.redis.set(stateKey(d.id), kind, "EX", TTL_S);
  await emitPersonal(ctx, d.userId, { source: "device", kind, data: { deviceId: d.id, name: d.name, os: d.os ?? d.platform, platform: d.platform, id: `${d.id}:${kind}:${ctx.clock.now()}` } });
}

/** Called by /internal/edge/seen BEFORE it stamps last_seen_at (needs the previous value). */
export async function deviceSeen(ctx: Ctx, userId: string, deviceId: string, foreground: boolean): Promise<DevState | null> {
  if (!(await hasActiveSource(ctx, userId, "device"))) return null;
  const [d] = await ctx.db.select(cols).from(devices).where(and(eq(devices.id, deviceId), eq(devices.userId, userId)));
  if (!d || d.revokedAt) return null;
  const nowMs = ctx.clock.now();
  if (foreground) await ctx.redis.set(fgKey(d.id), String(nowMs), "EX", TTL_S);
  const state = (await ctx.redis.get(stateKey(d.id))) as DevState | null;
  const wasLive = !!d.lastSeenAt && nowMs - d.lastSeenAt.getTime() <= NODE_ONLINE_WINDOW_MS;
  if (state === "offline" || (!state && !wasLive) || (state === "idle" && foreground)) { await emitDevice(ctx, d, "online"); return "online"; }
  if (!state) await ctx.redis.set(stateKey(d.id), "online", "EX", TTL_S);
  return null;
}

/** Minutely: offline / idle transitions for users with active device automations. */
export async function sweepDevices(ctx: Ctx): Promise<number> {
  const users = (await ctx.db.selectDistinct({ userId: automations.userId }).from(automations)
    .where(and(eq(automations.state, "active"), isNull(automations.deletedAt), sql`${automations.trigger}->>'type' = 'device'`)).limit(1000)).map((r) => r.userId);
  if (!users.length) return 0;
  const rows = await ctx.db.select(cols).from(devices).where(inArray(devices.userId, users));
  const nowMs = ctx.clock.now();
  let n = 0;
  for (const d of rows) {
    const state = (await ctx.redis.get(stateKey(d.id))) as DevState | null;
    const live = !d.revokedAt && !!d.lastSeenAt && nowMs - d.lastSeenAt.getTime() <= NODE_ONLINE_WINDOW_MS;
    if (!live) {
      if (state === "online" || state === "idle") { await emitDevice(ctx, d, "offline"); n++; }
      continue;
    }
    if (!state) { await ctx.redis.set(stateKey(d.id), "online", "EX", TTL_S); continue; }
    if (state === "online") {
      const fg = Number(await ctx.redis.get(fgKey(d.id)));
      if (fg && nowMs - fg >= IDLE_MS) { await emitDevice(ctx, d, "idle"); n++; }
    }
  }
  return n;
}
