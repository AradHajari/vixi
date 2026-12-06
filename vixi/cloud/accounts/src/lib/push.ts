import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { pushDevice, pushMessage } from "@/db/schema/app";
import { logger } from "./logger";

/**
 * Push notifications for the owner's devices. Messages go to an outbox first (so nothing is lost
 * when a transport is down), then each registered device is tried through the sender for its
 * platform. Phase P1 ships the outbox, the device registry and a logging sender; the APNs and FCM
 * transports arrive with the mobile apps (P2), which define the token formats.
 */

export type PushPlatform = "ios" | "android" | "web";

export interface PushPayload {
  title: string;
  body: string;
  url?: string | undefined;
  category?: string | undefined;
}

export interface PushSender {
  send(device: { platform: PushPlatform; token: string }, payload: PushPayload): Promise<void>;
}

export class LogPushSender implements PushSender {
  async send(device: { platform: PushPlatform; token: string }, payload: PushPayload): Promise<void> {
    logger.info({ platform: device.platform, title: payload.title, category: payload.category }, "push (log sender)");
  }
}

let sender: PushSender = new LogPushSender();
export function setPushSenderForTests(s: PushSender | undefined): void {
  sender = s ?? new LogPushSender();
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

export async function sendToOwner(userId: string, payload: PushPayload): Promise<PushResult> {
  const db = getDb();
  const [msg] = await db
    .insert(pushMessage)
    .values({ userId, title: payload.title, body: payload.body, url: payload.url, category: payload.category })
    .returning({ id: pushMessage.id });
  if (!msg) throw new Error("outbox insert returned nothing");
  const devices = await db.select().from(pushDevice).where(eq(pushDevice.userId, userId));
  let delivered = 0;
  const errors: string[] = [];
  for (const d of devices) {
    try {
      await sender.send({ platform: d.platform, token: d.token }, payload);
      delivered++;
    } catch (err) {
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
