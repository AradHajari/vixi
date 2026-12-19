import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { pushDevice, pushMessage } from "@/db/schema/app";
import { logger } from "./logger";
import { DeviceGoneError, sendersFromEnv } from "./push-transports";
import { getQuietHours, needsYouCount } from "./notification-state";
import { interruptionFor, type Interruption } from "./quiet-hours";

/**
 * Push notifications for the owner's devices. Messages go to an outbox first (so nothing is lost
 * when a transport is down), then each registered device is tried through the sender for its
 * platform: APNs for iOS and FCM for Android when their credentials are set (src/lib/push-transports.ts),
 * the logging sender otherwise. A token the platform reports as gone is forgotten.
 */

export type PushPlatform = "ios" | "android" | "web";

export interface PushPayload {
  title: string;
  body: string;
  url?: string | undefined;
  category?: string | undefined;
  /** More string keys for the app: top-level keys in APNs, entries of the FCM `data` map. */
  data?: Record<string, string> | undefined;
  /** The "needs you" count for the app icon badge. */
  badge?: number | undefined;
  /** How loud: quiet hours make ordinary notifications `passive` (src/lib/quiet-hours.ts). */
  interruption?: Interruption | undefined;
  /** The app's notification category with buttons (`VIXI_APPROVAL`, …; CONTRACT.md "Phone approvals"). */
  actionCategory?: string | undefined;
  /** Replaces an earlier notification with the same id (APNs collapse id, FCM tag). */
  collapseId?: string | undefined;
  threadId?: string | undefined;
  /** After this the platforms may drop the message instead of delivering it late. */
  expiresAt?: Date | undefined;
  /** A background push that only carries `data` and `badge` (an approval closed elsewhere). */
  silent?: boolean | undefined;
}

export interface PushSender {
  send(device: { platform: PushPlatform; token: string }, payload: PushPayload): Promise<void>;
}

export class LogPushSender implements PushSender {
  async send(device: { platform: PushPlatform; token: string }, payload: PushPayload): Promise<void> {
    logger.info({ platform: device.platform, title: payload.title, category: payload.category }, "push (log sender)");
  }
}

let sender: PushSender | undefined;
function getSender(): PushSender {
  sender ??= sendersFromEnv(process.env, new LogPushSender());
  return sender;
}
export function setPushSenderForTests(s: PushSender | undefined): void {
  sender = s;
}

export async function registerDevice(
  userId: string,
  input: { platform: PushPlatform; token: string; deviceName: string },
): Promise<{ id: string }> {
  const rows = await getDb()
    .insert(pushDevice)
    .values({ userId, ...input })
    .onConflictDoUpdate({
      target: [pushDevice.userId, pushDevice.token],
      set: { platform: input.platform, deviceName: input.deviceName, lastSeenAt: new Date() },
    })
    .returning({ id: pushDevice.id });
  const row = rows[0];
  if (!row) throw new Error("device upsert returned nothing");
  return row;
}

export async function unregisterDevice(userId: string, id: string): Promise<boolean> {
  const rows = await getDb()
    .delete(pushDevice)
    .where(and(eq(pushDevice.id, id), eq(pushDevice.userId, userId)))
    .returning({ id: pushDevice.id });
  return rows.length > 0;
}

export interface PushResult {
  id: string;
  devices: number;
  delivered: number;
}

export type PushDevice = typeof pushDevice.$inferSelect;

/**
 * An ordinary notification for the owner's devices (`/api/internal/push`): quiet hours make it
 * silent, and it carries the current "needs you" badge.
 */
export async function sendToOwner(userId: string, payload: PushPayload): Promise<PushResult> {
  const [quiet, badge] = await Promise.all([getQuietHours(userId), needsYouCount(userId)]);
  const interruption = interruptionFor(false, new Date(), quiet);
  return fanOut(userId, payload, () => ({ ...payload, interruption, badge }));
}

/**
 * Record `outbox` and send one payload per registered device; `build` may tailor it per device (an
 * approval carries a different single-use action token to each). Tokens the platform reports as
 * gone are forgotten.
 */
export async function fanOut(
  userId: string,
  outbox: PushPayload,
  build: (device: PushDevice) => PushPayload | Promise<PushPayload>,
): Promise<PushResult> {
  const db = getDb();
  const [msg] = await db
    .insert(pushMessage)
    .values({ userId, title: outbox.title, body: outbox.body, url: outbox.url, category: outbox.category })
    .returning({ id: pushMessage.id });
  if (!msg) throw new Error("outbox insert returned nothing");
  const devices = await db.select().from(pushDevice).where(eq(pushDevice.userId, userId));
  let delivered = 0;
  const errors: string[] = [];
  for (const d of devices) {
    try {
      await getSender().send({ platform: d.platform, token: d.token }, await build(d));
      delivered++;
    } catch (err) {
      if (err instanceof DeviceGoneError) {
        await db.delete(pushDevice).where(eq(pushDevice.id, d.id));
        logger.info({ device: d.id, platform: d.platform }, "push: device token gone, unregistered");
      }
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  const status = devices.length === 0 ? "no_devices" : delivered === devices.length ? "delivered" : delivered > 0 ? "partial" : "failed";
  await db
    .update(pushMessage)
    .set({
      status,
      attempts: 1,
      lastError: errors.length ? errors.join("; ").slice(0, 1000) : null,
      deliveredAt: delivered > 0 ? new Date() : null,
    })
    .where(eq(pushMessage.id, msg.id));
  return { id: msg.id, devices: devices.length, delivered };
}

/**
 * What a notification may open (CONTRACT.md): the owner's agent URL, a path on it such as
 * `/sessions/42`, or a `vixi://` link. Links to anywhere else are refused.
 */
export function isAllowedPushUrl(url: string, ownAgentUrl: string): boolean {
  if (/[\s\\]/.test(url)) return false;
  if (url.startsWith("/")) return !url.startsWith("//");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (parsed.protocol === "vixi:") return true;
  return parsed.origin === new URL(ownAgentUrl).origin;
}
