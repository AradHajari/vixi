// Computer / browser pairing helpers (routes/account.ts): token re-delivery after a lost poll response, re-pairing a
// computer that is already paired (same device key), unique device names, and the opportunistic purge of old pairings.
import { and, eq, isNull, lt, ne } from "drizzle-orm";
import type { Ctx } from "../context";
import { devices, nodePairings, users } from "../db/schema";
import { authResult } from "../lib/auth";
import { CHANNEL_PREFIX } from "../lib/events";
import { HttpError } from "../lib/errors";
import { PLATFORM_HELD } from "./connections";

type Db = Pick<Ctx["db"], "select">;
type Pairing = typeof nodePairings.$inferSelect;

/** Tokens are handed out at pair/poll; the same pairingId may fetch a fresh pair again for this long (a lost response). */
export const PAIR_REDELIVER_S = 120;
const deliveredKey = (pairingId: string) => `${CHANNEL_PREFIX}:pair-delivered:${pairingId}`;

/** Call right after the first delivery claimed the row. Redis trouble only costs the re-delivery window. */
export async function markPairingDelivered(ctx: Pick<Ctx, "redis" | "clock" | "log">, pairingId: string) {
  await ctx.redis.set(deliveredKey(pairingId), String(ctx.clock.now()), "EX", PAIR_REDELIVER_S)
    .catch((err: unknown) => ctx.log.warn({ err: String(err) }, "pairing: could not open the re-delivery window"));
}

/**
 * pair/poll of an already delivered pairing. Inside the window (and while the device is still active) it mints a fresh
 * token pair for the same device row: the first refresh token cannot be read back (only its hash is stored), and it
 * stays valid but unused. After the window: the old answer, no tokens.
 */
export async function redeliverPairing(ctx: Ctx, p: Pairing) {
  const plain = { state: "approved" as const, deviceId: p.deviceId };
  if (!p.deviceId || !p.userId) return plain;
  const first = Number(await ctx.redis.get(deliveredKey(p.id)).catch(() => null));
  if (!first || ctx.clock.now() - first > PAIR_REDELIVER_S * 1000) return plain;
  const [device] = await ctx.db.select().from(devices).where(and(eq(devices.id, p.deviceId), isNull(devices.revokedAt)));
  const [user] = await ctx.db.select().from(users).where(eq(users.id, p.userId));
  if (!device || !user || device.publicKey !== p.publicKey) return plain;
  const r = await authResult(ctx, user, device);
  return { state: "approved" as const, accessToken: r.accessToken, refreshToken: r.refreshToken, deviceId: device.id };
}

/** The person's active computer/browser that already holds this device key (the same machine pairing again). */
export async function pairedDeviceWithKey(db: Db, userId: string, publicKey: string, platform: "node" | "browser") {
  if (publicKey === PLATFORM_HELD) return null;
  const [d] = await db.select().from(devices)
    .where(and(eq(devices.userId, userId), eq(devices.publicKey, publicKey), eq(devices.platform, platform), isNull(devices.revokedAt)));
  return d ?? null;
}

const norm = (s: string) => s.trim().toLowerCase();
/** Computers and browser extensions are named apart from sign-in devices: the desktop app's own session is named after the
 *  host too, and the computer it pairs must not become "<HOST> 2". */
const CONNECTED = ["node", "browser"];
const isConnected = (platform: string) => CONNECTED.includes(platform);
async function activeNames(db: Db, userId: string, exceptId: string | undefined, connected: boolean) {
  const rows = await db.select({ name: devices.name, platform: devices.platform }).from(devices)
    .where(and(eq(devices.userId, userId), isNull(devices.revokedAt), ...(exceptId ? [ne(devices.id, exceptId)] : [])));
  return new Set(rows.filter((r) => isConnected(r.platform) === connected).map((r) => norm(r.name)));
}

/** A name no other active device of the same group (computers/browsers, or sign-in devices) has: "MacBook Pro", then
 *  "MacBook Pro 2", "MacBook Pro 3"... (max 80 chars). */
export async function uniqueDeviceName(db: Db, userId: string, name: string, platform: string, exceptId?: string): Promise<string> {
  const taken = await activeNames(db, userId, exceptId, isConnected(platform));
  if (!taken.has(norm(name))) return name;
  for (let n = 2; n < 1000; n++) {
    const suffix = ` ${n}`;
    const candidate = `${name.slice(0, 80 - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(norm(candidate))) return candidate;
  }
  return name;
}

/** Rename guard: 409 `name_taken` when another active device of the user in the same group already has this name. */
export async function assertDeviceNameFree(db: Db, userId: string, deviceId: string, name: string) {
  const [d] = await db.select({ platform: devices.platform }).from(devices).where(and(eq(devices.id, deviceId), eq(devices.userId, userId)));
  if (!d) return; // the caller answers 404
  if ((await activeNames(db, userId, deviceId, isConnected(d.platform))).has(norm(name))) {
    throw new HttpError(409, "name_taken", "Another of your devices already has this name. Pick a different one.");
  }
}

/** Pairings are short-lived (10 min): rows older than a day are history nobody reads. Cheap, never fails the caller. */
export async function purgeOldPairings(ctx: Pick<Ctx, "db" | "clock" | "log">) {
  await ctx.db.delete(nodePairings).where(lt(nodePairings.createdAt, new Date(ctx.clock.now() - 86_400_000)))
    .catch((err: unknown) => ctx.log.warn({ err: String(err) }, "pairing purge failed"));
}
