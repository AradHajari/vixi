import { and, count, eq, gt } from "drizzle-orm";
import { getDb } from "@/db";
import { approvalRequest, notificationPrefs } from "@/db/schema/app";
import { DEFAULT_QUIET_HOURS, isTimeZone, type QuietHours } from "./quiet-hours";

/** Per-user state every notification reads: quiet hours and the "needs you" count (the badge). */

export async function getQuietHours(userId: string): Promise<QuietHours> {
  const rows = await getDb().select().from(notificationPrefs).where(eq(notificationPrefs.userId, userId)).limit(1);
  const row = rows[0];
  if (!row) return { ...DEFAULT_QUIET_HOURS };
  return {
    enabled: row.quietEnabled,
    start: row.quietStart,
    end: row.quietEnd,
    includesApprovals: row.quietIncludesApprovals,
    timeZone: isTimeZone(row.timeZone) ? row.timeZone : "UTC",
  };
}

export async function setQuietHours(userId: string, q: QuietHours): Promise<QuietHours> {
  const values = {
    quietEnabled: q.enabled,
    quietStart: q.start,
    quietEnd: q.end,
    quietIncludesApprovals: q.includesApprovals,
    timeZone: q.timeZone,
  };
  await getDb()
    .insert(notificationPrefs)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: notificationPrefs.userId, set: values });
  return getQuietHours(userId);
}

/** Approvals and questions still waiting for the user: the app icon badge and the in-app count. */
export async function needsYouCount(userId: string, now = new Date()): Promise<number> {
  const rows = await getDb()
    .select({ n: count() })
    .from(approvalRequest)
    .where(and(eq(approvalRequest.userId, userId), eq(approvalRequest.status, "pending"), gt(approvalRequest.expiresAt, now)));
  return Number(rows[0]?.n ?? 0);
}
