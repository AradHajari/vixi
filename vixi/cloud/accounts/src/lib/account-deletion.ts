import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { auditEvent, instance, subscription } from "@/db/schema/app";
import { deleteUserDiagnostics } from "./diagnostics";
import { requestSync } from "./jobs";
import { logger } from "./logger";
import { getModelKeyAdmin, revokeModelKey } from "./model-keys";
import { getStripe } from "./stripe/client";

/**
 * Runs inside Better Auth's delete-user flow, before the user row goes. Marks the instance for
 * teardown (container, volume, model key, backups), cancels live Stripe subscriptions now so the
 * person is not charged again, and queues the teardown. Throwing aborts the deletion, so a Stripe
 * outage leaves the account intact rather than deleting it while a subscription keeps billing.
 */
export async function onUserDeleted(userId: string): Promise<void> {
  const db = getDb();
  const stripe = getStripe();
  const live = await db
    .select({ id: subscription.id })
    .from(subscription)
    .where(
      and(
        eq(subscription.userId, userId),
        inArray(subscription.status, ["active", "trialing", "past_due", "incomplete", "unpaid"]),
      ),
    );
  if (live.length > 0) {
    if (!stripe) throw new Error("Stripe is not configured, so live subscriptions cannot be cancelled");
    for (const { id } of live) {
      await stripe.subscriptions.cancel(id, { prorate: false }, { idempotencyKey: `vixi:delete:${userId}:${id}` });
    }
  }
  // Diagnostics bundles live in object storage; their rows would cascade away and orphan them.
  await deleteUserDiagnostics(userId, { db });
  await db.update(instance).set({ status: "deleting" }).where(eq(instance.userId, userId));
  // Revoke model access now (also covers desktop-only accounts with no instance to tear down).
  await revokeModelKey(db, getModelKeyAdmin(), userId);
  // Shared chats and files leave object storage now; their rows go with the user. Imported here:
  // shares.ts reaches auth.ts (through api.ts), which imports this module.
  const { deleteSharesForUser } = await import("./shares");
  await deleteSharesForUser(userId, db);
  await db.insert(auditEvent).values({ userId, action: "account.deleted", data: { subscriptionsCancelled: live.length } });
  await requestSync(userId, "account-deleted");
  logger.info({ userId, subscriptionsCancelled: live.length }, "account deletion: teardown queued");
}
