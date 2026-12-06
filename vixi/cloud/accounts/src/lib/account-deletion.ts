import { and, eq, inArray } from "drizzle-orm";
import { APIError } from "better-auth/api";
import { getDb } from "@/db";
import { auditEvent, instance, subscription } from "@/db/schema/app";
import { member, organization } from "@/db/schema/auth";
import { recordAudit } from "./audit";
import { deleteUserDiagnostics } from "./diagnostics";
import { requestSync, requestTeamSkillsSync } from "./jobs";
import { logger } from "./logger";
import { getModelKeyAdmin, revokeModelKey } from "./model-keys";
import { entitledOrgSubscription, membershipOf } from "./orgs";
import { getStripe } from "./stripe/client";
import { syncSeats } from "./stripe/org-seats";

/**
 * Runs inside Better Auth's delete-user flow, before the user row goes. Marks the instance for
 * teardown (container, volume, model key, backups), cancels live Stripe subscriptions now so the
 * person is not charged again, and queues the teardown. Throwing aborts the deletion, so a Stripe
 * outage leaves the account intact rather than deleting it while a subscription keeps billing.
 */
export async function onUserDeleted(userId: string): Promise<void> {
  const db = getDb();
  const stripe = getStripe();
  await leaveOrganization(userId);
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

/**
 * Before an account goes: its organization's last owner must hand over first (an organization
 * without an owner could not be managed). A sole member takes the organization with them (its Team
 * plan cancelled); otherwise they leave it and the seats follow.
 */
const isOwner = (role: string) => role.split(",").map((r) => r.trim()).includes("owner");

async function leaveOrganization(userId: string): Promise<void> {
  const db = getDb();
  const m = await membershipOf(userId, db);
  if (!m) return;
  const members = await db.select({ userId: member.userId, role: member.role }).from(member).where(eq(member.organizationId, m.orgId));
  const others = members.filter((x) => x.userId !== userId);
  if (others.length === 0) {
    const sub = await entitledOrgSubscription(m.orgId, db);
    if (sub) {
      const stripe = getStripe();
      if (!stripe) throw new Error("Stripe is not configured, so the Team plan cannot be cancelled");
      await stripe.subscriptions.cancel(sub.id, { prorate: false }, { idempotencyKey: `vixi:delete-org:${m.orgId}:${sub.id}` });
    }
    await db.delete(organization).where(eq(organization.id, m.orgId));
    await recordAudit({ userId, orgId: m.orgId, action: "org.deleted", data: { reason: "last member deleted their account" } }, db);
    await requestTeamSkillsSync(m.orgId);
    return;
  }
  if (isOwner(m.role) && !others.some((x) => isOwner(x.role))) {
    throw new APIError("BAD_REQUEST", {
      code: "LAST_OWNER",
      message: `Make someone else an owner of ${m.orgName} before you delete your account.`,
    });
  }
  await db.delete(member).where(eq(member.id, m.memberId));
  await recordAudit({ userId, orgId: m.orgId, action: "member.left", data: { reason: "account deleted" } }, db);
  await syncSeats(m.orgId).catch((err: unknown) => logger.error({ err, orgId: m.orgId }, "account deletion: seat sync failed"));
}
