import { and, desc, eq, gt, inArray, isNull, ne, or } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { instance, storeSubscription, subscription } from "@/db/schema/app";
import { randomSlug, sha256Hex } from "./crypto";
import { ENTITLED_STATUSES } from "./entitlement";
import { hasTeamPlan } from "./orgs";
import { isPlanId, type PlanId } from "./plans";

export type Instance = typeof instance.$inferSelect;

export { ENTITLED_STATUSES };

export async function slugExists(slug: string, db: Db = getDb()): Promise<boolean> {
  const rows = await db
    .select({ id: instance.id })
    .from(instance)
    .where(and(eq(instance.slug, slug), ne(instance.status, "deleting")))
    .limit(1);
  return rows.length > 0;
}

export async function getInstanceForUser(userId: string, db: Db = getDb()): Promise<Instance | undefined> {
  const rows = await db.select().from(instance).where(eq(instance.userId, userId)).limit(1);
  return rows[0];
}

export async function getInstanceByToken(token: string, db: Db = getDb()): Promise<Instance | undefined> {
  if (!token.startsWith("vxi_")) return undefined;
  const rows = await db
    .select()
    .from(instance)
    .where(and(eq(instance.instanceTokenHash, sha256Hex(token)), ne(instance.status, "deleting")))
    .limit(1);
  return rows[0];
}

export type BilledBy = "none" | "stripe" | "apple" | "google";

export interface Entitlement {
  plan: PlanId;
  billedBy: BilledBy;
  /** The status of the subscription behind the plan (Stripe's words), null on Free. */
  status: string | null;
  /** When the plan renews, or null when it will not (cancelled, payment trouble, or Free). */
  renews: Date | null;
  /** When the current period (or grace period) ends, null on Free. */
  endsAt: Date | null;
}

const PLAN_RANK: Record<PlanId, number> = { free: 0, plus: 1, pro: 2, team: 3 };
const FREE: Entitlement = { plan: "free", billedBy: "none", status: null, renews: null, endsAt: null };

/**
 * The user's own plan: the highest across their Stripe subscriptions and their App Store / Google
 * Play subscriptions (an organization's Team plan is separate: planForUser). A store subscription also stops counting at
 * `expires_at`, so a lost store notification never extends a plan past its paid period.
 */
export async function currentEntitlement(userId: string, db: Db = getDb()): Promise<Entitlement> {
  const [stripeRows, storeRows] = await Promise.all([
    db
      .select()
      .from(subscription)
      .where(and(eq(subscription.userId, userId), inArray(subscription.status, [...ENTITLED_STATUSES])))
      .orderBy(desc(subscription.updatedAt)),
    db
      .select()
      .from(storeSubscription)
      .where(
        and(
          eq(storeSubscription.userId, userId),
          inArray(storeSubscription.status, [...ENTITLED_STATUSES]),
          or(isNull(storeSubscription.expiresAt), gt(storeSubscription.expiresAt, new Date())),
        ),
      )
      .orderBy(desc(storeSubscription.updatedAt)),
  ]);
  const candidates: Entitlement[] = [];
  for (const r of stripeRows) {
    if (!isPlanId(r.plan)) continue;
    const renews = r.cancelAtPeriodEnd || r.status === "past_due" ? null : r.currentPeriodEnd;
    candidates.push({ plan: r.plan, billedBy: "stripe", status: r.status, renews, endsAt: r.currentPeriodEnd });
  }
  for (const r of storeRows) {
    if (!isPlanId(r.plan)) continue;
    const renews = r.autoRenew && r.status !== "past_due" ? r.expiresAt : null;
    candidates.push({ plan: r.plan, billedBy: r.store, status: r.status, renews, endsAt: r.expiresAt });
  }
  // Highest plan wins if more than one subscription is live; the first (newest) wins a tie.
  let best = FREE;
  for (const c of candidates) if (PLAN_RANK[c.plan] > PLAN_RANK[best.plan]) best = c;
  return best;
}

/**
 * The plan a user is entitled to right now: their organization's Team subscription first, then
 * their own (see currentEntitlement).
 */
export async function planForUser(userId: string, db: Db = getDb()): Promise<PlanId> {
  if (await hasTeamPlan(userId, db)) return "team";
  return (await currentEntitlement(userId, db)).plan;
}

/**
 * Create the user's instance row if it does not exist. Returns the row and whether it was created.
 * The provisioner does the rest; the row starts as `provisioning`.
 */
export async function ensureInstanceRow(
  userId: string,
  plan: PlanId,
  db: Db = getDb(),
): Promise<{ row: Instance; created: boolean }> {
  const existing = await getInstanceForUser(userId, db);
  if (existing) return { row: existing, created: false };
  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = randomSlug();
    const inserted = await db
      .insert(instance)
      .values({
        userId,
        slug,
        plan,
        status: "provisioning",
        containerName: `vixi-agent-${slug}`,
        volumeName: `vixi-agent-${slug}-data`,
      })
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) return { row: inserted[0], created: true };
    // Either the user got a row concurrently (return it) or the slug collided (try another).
    const raced = await getInstanceForUser(userId, db);
    if (raced) return { row: raced, created: false };
  }
  throw new Error("Could not allocate an instance slug");
}
